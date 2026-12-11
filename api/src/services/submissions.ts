/**
 * Submissions — the learner's half of the coaching loop.
 *
 * A submission is written work waiting for a coach. It is deliberately not graded here: judging
 * free-form writing is exactly what the runtime does not do (ADR-0001).
 */

import { invalid, notFound } from '../http/errors.js';
import { createSubmissionSchema, type CreateSubmissionInput } from '../domain/schemas.js';
import { hasContent, unknownAnswerRefs } from '../domain/progression.js';
import type { Correction, Submission, SubmissionStatus } from '../domain/types.js';
import type { CorrectionDoc, SubmissionDoc } from '../db/collections.js';
import { getBlock, getLessonFor } from './content.js';
import { enroll, setPosition } from './learners.js';
import { newEventId, type ServiceContext } from './context.js';

const toSubmission = (doc: SubmissionDoc): Submission => {
  const { _id, source, ...rest } = doc;
  // A submission written before `source` existed answered a lesson, and its lesson id says which.
  return { ...rest, submissionId: _id, source: source ?? { kind: 'lesson', id: doc.lessonId ?? '' } };
};

/**
 * The lesson a submission answers, or a 404 — the lesson routes know nothing of an article's
 * written answers, which wait in their own queue (ADR-0035 §1).
 */
export function lessonOf(submission: Submission): string {
  if (submission.source.kind !== 'lesson' || !submission.lessonId) {
    throw notFound(`submission ${submission.submissionId}`);
  }
  return submission.lessonId;
}

export { toSubmission };
const toCorrection = (doc: CorrectionDoc): Correction => {
  const { _id, ...rest } = doc;
  return { ...rest, correctionId: _id };
};

export interface CreateSubmissionResult {
  submission: Submission;
  /** Answer references the lesson no longer defines. Kept, not rejected — see `progression.ts`. */
  unknownRefs: string[];
}

export async function createSubmission(
  ctx: ServiceContext,
  learnerId: string,
  lessonId: string,
  input: CreateSubmissionInput,
): Promise<CreateSubmissionResult> {
  const parsed = createSubmissionSchema.parse(input);
  // Gated on the block's owner: work submitted against somebody else's lesson would file evidence
  // against their programme and enrol the writer in a block they cannot open (ADR-0015).
  const lesson = await getLessonFor(ctx, lessonId, learnerId);

  if (!hasContent(parsed.answers)) {
    throw invalid('a submission needs at least one non-empty answer');
  }

  const unknownRefs = unknownAnswerRefs(lesson, parsed.answers);
  const now = ctx.now();

  const doc: SubmissionDoc = {
    _id: newEventId(),
    learnerId,
    packId: lesson.packId,
    source: { kind: 'lesson', id: lessonId },
    blockId: lesson.blockId,
    lessonId,
    answers: parsed.answers,
    speakingNote: parsed.speakingNote,
    status: 'pending',
    createdAt: now,
  };
  await ctx.store.collections.submissions.insertOne(doc);

  // Doing a lesson enrols you in its pack, exactly as opening the pack does — a learner who
  // arrived by deep link or a "continue" bookmark has still plainly started the pack. `enroll` is
  // idempotent, so this is a no-op for anyone who came in through the pack page.
  await enroll(ctx, learnerId, lesson.packId, lesson.blockId);

  // Submitting is what moves the learner on — lessons advance by position, never by date.
  await setPosition(ctx, learnerId, lesson.packId, {
    blockId: lesson.blockId,
    lessonOrder: lesson.order + 1,
  });

  return { submission: toSubmission(doc), unknownRefs };
}

export async function getSubmission(ctx: ServiceContext, submissionId: string): Promise<Submission> {
  const doc = await ctx.store.collections.submissions.findOne({ _id: submissionId });
  if (!doc) throw notFound(`submission ${submissionId}`);
  return toSubmission(doc);
}

export interface SessionLog {
  submission: Submission;
  correction: Correction | null;
}

/**
 * The session-log view: what the learner wrote and what came back. This is the artifact the source
 * program wrote by hand into a markdown file after every lesson.
 */
export async function sessionLog(ctx: ServiceContext, submissionId: string): Promise<SessionLog> {
  const submission = await getSubmission(ctx, submissionId);
  const correction = await ctx.store.collections.corrections.findOne({ submissionId });
  return { submission, correction: correction ? toCorrection(correction) : null };
}

export interface SubmissionQuery {
  learnerId?: string;
  packId?: string;
  blockId?: string;
  lessonId?: string;
  status?: SubmissionStatus;
  limit?: number;
}

/** The coach's work queue when filtered by `status: 'pending'` — oldest first, so nothing starves. */
export async function listSubmissions(ctx: ServiceContext, query: SubmissionQuery): Promise<Submission[]> {
  // The lesson queue. An article's written answers have their own (`written-answers.ts`), and carry
  // no block or lesson for these filters to mean anything to.
  const filter: Record<string, unknown> = { 'source.kind': { $ne: 'article' } };
  for (const key of ['learnerId', 'packId', 'blockId', 'lessonId', 'status'] as const) {
    if (query[key] !== undefined) filter[key] = query[key];
  }
  const docs = await ctx.store.collections.submissions
    .find(filter)
    .sort({ createdAt: query.status === 'pending' ? 1 : -1 })
    .limit(Math.min(query.limit ?? 50, 200))
    .toArray();
  return docs.map(toSubmission);
}

/** Which lessons of a block a learner has submitted, split by whether feedback has arrived. */
export async function blockSubmissionState(
  ctx: ServiceContext,
  learnerId: string,
  blockId: string,
): Promise<{ correctedOrders: number[]; pendingOrders: number[] }> {
  const submissions = await ctx.store.collections.submissions.find({ learnerId, blockId }).toArray();
  if (submissions.length === 0) return { correctedOrders: [], pendingOrders: [] };

  const lessons = await ctx.store.collections.lessons
    .find({ _id: { $in: submissions.flatMap((doc) => (doc.lessonId ? [doc.lessonId] : [])) } })
    .project<{ _id: string; order: number }>({ order: 1 })
    .toArray();
  const orderById = new Map(lessons.map((lesson) => [lesson._id, lesson.order]));

  const correctedOrders: number[] = [];
  const pendingOrders: number[] = [];
  for (const submission of submissions) {
    const order = orderById.get(submission.lessonId ?? '');
    if (order === undefined) continue;
    (submission.status === 'corrected' ? correctedOrders : pendingOrders).push(order);
  }
  return { correctedOrders, pendingOrders };
}

/**
 * Where a correction's occurrences are counted on the error log.
 *
 * The clean-block arithmetic measures a category against blocks (`domain/error-log.ts`), and a
 * lesson's answer sits in one. An article's answer sits in none, so it is counted in the block the
 * learner is on when it is corrected — the one a lesson done that day would count in — or in the
 * first when they have not started one. The occurrence then resets the clean run exactly as a
 * lesson's does, and the block's review closes it like any other (ADR-0035 §1).
 */
export async function occurrencePlace(
  ctx: ServiceContext,
  submission: Submission,
): Promise<{ blockOrder: number; ref: string }> {
  if (submission.source.kind === 'lesson' && submission.blockId) {
    const block = await getBlock(ctx, submission.blockId);
    return { blockOrder: block.order, ref: submission.lessonId ?? submission.source.id };
  }

  return currentBlockPlace(ctx, submission.learnerId, submission.packId, `article:${submission.source.id}`);
}

/** The block the learner is on in a skill — the first when they have not started one — as a place to count in. */
export async function currentBlockPlace(
  ctx: ServiceContext,
  learnerId: string,
  packId: string,
  ref: string,
): Promise<{ blockOrder: number; ref: string }> {
  const enrollment = await ctx.store.collections.enrollments.findOne({ learnerId, packId });
  const current = enrollment?.currentBlockId
    ? await ctx.store.collections.blocks.findOne({ _id: enrollment.currentBlockId }, { projection: { order: 1 } })
    : null;
  return { blockOrder: Math.max(1, current?.order ?? 1), ref };
}
