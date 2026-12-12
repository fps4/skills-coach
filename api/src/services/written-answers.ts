/**
 * Written answers to an article's questions, and the queue they wait in (ADR-0035 §1, §3).
 *
 * A written answer is a submission whose source is an article (`source: { kind: 'article', id }`)
 * and which belongs to no block. It is stored as pending and waits; nothing here judges it
 * (ADR-0001). The worker, or a coach in a session, reads the queue through `/coach/v1`, corrects
 * through the same `postCorrection` a lesson's answer goes through — the same conflict rule, the
 * same counters — and the learner reads the correction back.
 *
 * **What the queue hands out is the work, never the learner.** An item carries the article's text in
 * the skill's content language, its questions, the answers, the skill's fine error categories and the
 * learner's domain profile — and no learner id, name or email. The profile is what a corrector writes
 * for; who it belongs to is not. An item's id is the submission's, opaque to the one holding it.
 */

import { invalid, notFound } from '../http/errors.js';
import {
  createArticleAnswersSchema,
  type CreateArticleAnswersInput,
  type PostCorrectionInput,
} from '../domain/schemas.js';
import { fineCategoriesOf, type ResolvedFineCategory } from '../domain/fine-categories.js';
import { pickBody } from '../domain/reading.js';
import { checkArticleAnswers } from '../domain/written-answers.js';
import type { ArticleQuestion, LearnerProfile, Submission, SubmissionStatus } from '../domain/types.js';
import type { SubmissionDoc } from '../db/collections.js';
import { getPack } from './content.js';
import { postCorrection } from './corrections.js';
import { newEventId, type ServiceContext } from './context.js';
import { sessionLog, toSubmission, type SessionLog } from './submissions.js';
import * as usage from './usage.js';

// ---------------------------------------------------------------------------
// The learner's side
// ---------------------------------------------------------------------------

/**
 * Hand in written answers to an article's questions.
 *
 * The article is found by the filter `{ _id, learnerId }`, so another learner's article is a 404 and
 * never a hint that it exists. Answers with no text are dropped; none left is a 400 and nothing is
 * stored. An answer to a question the article does not carry is a 400 too — an id the coach has
 * never published is a client's mistake, and storing it would leave the corrector a question with no
 * prompt.
 */
export async function createArticleAnswers(
  ctx: ServiceContext,
  learnerId: string,
  articleId: string,
  input: CreateArticleAnswersInput,
  /** A practice exam's sitting names the submission before it is stored, so the sitting can be told first (US-0036). */
  { submissionId }: { submissionId?: string } = {},
): Promise<Submission> {
  const parsed = createArticleAnswersSchema.parse(input);
  const article = await ctx.store.collections.articles.findOne({ _id: articleId, learnerId });
  if (!article) throw notFound(`article ${articleId}`);

  const questions = article.questions ?? [];
  if (questions.length === 0) throw invalid('this article carries no questions');

  const check = checkArticleAnswers(questions, parsed.answers);
  if (check.unknown.length > 0) {
    throw invalid(`this article has no question ${check.unknown.join(', ')}`, { unknownQuestions: check.unknown });
  }
  if (check.empty) throw invalid('written answers need at least one non-empty answer');

  const given = parsed.answers.filter((answer) => answer.text.trim().length > 0);
  const ids = given.map((answer) => answer.questionId);
  if (new Set(ids).size !== ids.length) throw invalid('a question can be answered once in a hand-in');

  const doc: SubmissionDoc = {
    _id: submissionId ?? newEventId(),
    learnerId,
    packId: article.packId,
    source: { kind: 'article', id: articleId },
    answers: given.map((answer) => ({ ref: answer.questionId, text: answer.text })),
    status: 'pending',
    createdAt: ctx.now(),
  };
  await ctx.store.collections.submissions.insertOne(doc);
  return toSubmission(doc);
}

/** One hand-in as the learner reads it: the session log, and whether it waits on the weekly limit. */
export type HandIn = SessionLog & { waitsForWeeklyLimit: boolean };

/**
 * The learner's own hand-ins to one article, newest first, each with the correction that came back
 * (null while it waits) and `waitsForWeeklyLimit`, as `GET /submissions/:id` says it. This is how the article page shows a learner what they handed in and what
 * was said of it when they return — the lesson routes leave an article's answers out on purpose.
 *
 * Found by `{ _id, learnerId }` like the article itself, so another learner's article is a 404.
 */
export async function listForArticle(
  ctx: ServiceContext,
  learnerId: string,
  articleId: string,
  { limit = 20 }: { limit?: number } = {},
): Promise<HandIn[]> {
  const c = ctx.store.collections;
  const article = await c.articles.findOne({ _id: articleId, learnerId }, { projection: { _id: 1 } });
  if (!article) throw notFound(`article ${articleId}`);

  const docs = await c.submissions
    .find({ learnerId, 'source.kind': 'article', 'source.id': articleId })
    .sort({ createdAt: -1 })
    .limit(Math.min(Math.max(limit, 1), 50))
    .toArray();
  return Promise.all(
    docs.map(async (doc) => {
      const log = await sessionLog(ctx, doc._id);
      return { ...log, waitsForWeeklyLimit: await waitsForWeeklyLimit(ctx, log.submission) };
    }),
  );
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/** One written answer as the worker or a coach reads it: the work, and nothing about who wrote it. */
export interface QueuedWrittenAnswer {
  answerId: string;
  status: SubmissionStatus;
  createdAt: Date;
  /** The language the article is read in and the answers are written in. */
  contentLanguage: string;
  article: { title: string; language: string; text: string };
  questions: ArticleQuestion[];
  answers: { questionId: string; text: string }[];
  /** The skill's fine error categories — what a correction names. Every family's `.other` included. */
  fineCategories: ResolvedFineCategory[];
  /** The learner's working world, so the correction can be written for it. Null when they gave none. */
  profile: LearnerProfile | null;
}

/**
 * Whether this answer waits on the weekly model limit (ADR-0035 §7): it is an article's, still
 * pending, and its learner is past the limit — so the worker's queue leaves it out. What the learner
 * reads back with it, so the page can say why nothing has come.
 */
export async function waitsForWeeklyLimit(ctx: ServiceContext, submission: Submission): Promise<boolean> {
  if (submission.source.kind !== 'article' || submission.status !== 'pending') return false;
  return usage.overLimit(ctx, submission.learnerId);
}

/**
 * Written answers in the queue, oldest first so nothing starves. A learner past the weekly model
 * limit has none in it; they stay pending and are listed again once the week turns.
 */
export async function listQueue(
  ctx: ServiceContext,
  { status = 'pending', limit = 50 }: { status?: SubmissionStatus; limit?: number } = {},
): Promise<QueuedWrittenAnswer[]> {
  const c = ctx.store.collections;
  const held = await usage.heldLearners(ctx);
  const docs = await c.submissions
    .find({ 'source.kind': 'article', status, ...(held.length > 0 ? { learnerId: { $nin: held } } : {}) })
    .sort({ createdAt: 1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .toArray();

  const packs = new Map<string, Awaited<ReturnType<typeof getPack>> | null>();
  const queued: QueuedWrittenAnswer[] = [];
  for (const doc of docs) {
    const source = doc.source;
    if (source?.kind !== 'article') continue;

    if (!packs.has(doc.packId)) packs.set(doc.packId, await getPack(ctx, doc.packId).catch(() => null));
    const pack = packs.get(doc.packId);
    const article = await c.articles.findOne({ _id: source.id });
    // The skill or the article is gone; there is nothing left to correct against.
    if (!pack || !article) continue;
    const picked = pickBody(article.bodies, pack.contentLanguage, pack.contentLanguage);
    if (!picked) continue;

    const learner = await c.learners.findOne({ _id: doc.learnerId }, { projection: { profile: 1 } });
    queued.push({
      answerId: doc._id,
      status: doc.status,
      createdAt: doc.createdAt,
      contentLanguage: pack.contentLanguage,
      article: { title: picked.body.title, language: picked.body.language, text: picked.body.body },
      questions: article.questions ?? [],
      answers: doc.answers.map((answer) => ({ questionId: answer.ref, text: answer.text })),
      fineCategories: fineCategoriesOf(pack),
      profile: learner?.profile ?? null,
    });
  }
  return queued;
}

// ---------------------------------------------------------------------------
// The correction
// ---------------------------------------------------------------------------

/**
 * What posting a correction of a written answer returns: that it was stored, and the counts by
 * category of this correction. Nothing else — no error-log entry (its examples are the learner's
 * earlier sentences and its references derive from their id), and no echo of the items.
 */
export interface WrittenAnswerCorrection {
  answerId: string;
  status: 'corrected';
  correctionId: string;
  categoryTally: Record<string, number>;
  at: Date;
}

/**
 * Correct a written answer. It is `postCorrection` — the same validation of categories, the same
 * counting on the error log, the same `409` on a second correction with the first left standing — and
 * only the shape handed back differs, because the one posting is the worker and has no business with
 * the learner: not their id, and not what their error log holds.
 */
export async function correctWrittenAnswer(
  ctx: ServiceContext,
  answerId: string,
  input: PostCorrectionInput,
): Promise<WrittenAnswerCorrection> {
  const doc = await ctx.store.collections.submissions.findOne({ _id: answerId });
  if (!doc || doc.source?.kind !== 'article') throw notFound(`written answer ${answerId}`);

  const { correction } = await postCorrection(ctx, answerId, input);
  return {
    answerId,
    status: 'corrected',
    correctionId: correction.correctionId,
    categoryTally: correction.categoryTally,
    at: correction.at,
  };
}
