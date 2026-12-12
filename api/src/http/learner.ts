/**
 * The learner API (`/api/v1`).
 *
 * Routes are thin: resolve the caller, check a capability, call a service, return. Every route is
 * scoped to the calling learner — there is no route here that takes a learner id, so one learner
 * cannot reach another's work by guessing one.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireCapability } from '../auth/plugin.js';
import { forbidden, invalid } from './errors.js';
import { disputeInputSchema } from '../domain/drill-dispute.js';
import {
  answerPracticeExamSchema,
  answerQuizSchema,
  startPracticeExamSchema,
  acceptTermRequestSchema,
  createLearnerTermSchema,
  type SetTermTopicInput,
  requestChapterWordsSchema,
  requestTermsSchema,
  createArticleAnswersSchema,
  createSubmissionSchema,
  addSkillSchema,
  menuSchema,
  patchMeSchema,
  postAttemptSchema,
  revealCardSchema,
  setCurrentChapterSchema,
  setReadSchema,
  startQuizSchema,
} from '../domain/schemas.js';
import type { Learner } from '../domain/types.js';
import * as content from '../services/content.js';
import * as drills from '../services/drills.js';
import * as learnerTerms from '../services/learner-terms.js';
import * as termRequests from '../services/term-requests.js';
import * as usage from '../services/usage.js';
import * as learners from '../services/learners.js';
import * as progress from '../services/progress.js';
import * as practiceExams from '../services/practice-exams.js';
import * as quiz from '../services/quiz.js';
import * as books from '../services/books.js';
import * as reading from '../services/reading.js';
import * as submissions from '../services/submissions.js';
import * as writtenAnswers from '../services/written-answers.js';
import * as archive from '../services/archive.js';
import * as audit from '../services/audit.js';
import type { ServiceContext } from '../services/context.js';

const stageSchema = z.coerce
  .number()
  .int()
  .refine((value): value is 1 | 2 => value === 1 || value === 2, 'stage must be 1 or 2');

const drillQuerySchema = z.object({
  blockId: z.string().optional(),
  packId: z.string().optional(),
  lessonOrder: z.coerce.number().int().positive().optional(),
  kind: z.enum(['term', 'word-order', 'mcq', 'fix']).optional(),
  stage: stageSchema.optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  // Learn mode serves each card's back with its front and records nothing (ADR-0027).
  mode: z.enum(['practice', 'learn']).optional(),
  // A card's `group`, or `_none` for the cards without one (ADR-0031).
  topic: z.string().trim().min(1).max(120).optional(),
  // Open on the topic of the chapter the learner is on, when no topic is chosen (US-0030).
  lead: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

/** A comma-separated query parameter as the list it stands for. Empty means absent, not "none". */
const commaList = z
  .string()
  .optional()
  .transform((value) => {
    const entries = value
      ? value
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean)
      : [];
    return entries.length > 0 ? entries : undefined;
  });

/**
 * The library's three filters, plus which language to be served in.
 *
 * `labels` and `sources` arrive comma-separated because this is a URL, and `unread` defaults to true
 * because that is what the surface defaults to — the query string and the screen say the same thing,
 * so a bookmarked link reproduces what the learner was looking at.
 *
 * `language` is optional: absent, the article opens in the pack's content language (ADR-0025). It
 * is a parameter at all so the article page can link to an article's other variants (ADR-0017).
 */
const readingQuerySchema = z.object({
  labels: commaList,
  sources: commaList,
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value !== 'false'),
  language: z.string().min(2).max(35).optional(),
  /** `show=true`: the learner asks for the text of a listening article, which is kept back until then (US-0029). */
  show: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

/**
 * A search (ADR-0030). An empty `q` is a valid search for nothing, not an error: the bar asks as the
 * learner types, and clearing it is part of typing.
 */
const searchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  kind: z.enum(['guide', 'card']).optional(),
  skill: z.string().max(100).optional(),
  limit: z.coerce.number().int().positive().max(50).default(20),
});

/** A part's place in the sitting, from 1, as it is written in a path. */
export const partNumber = (value: string): number => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw invalid('a part is a whole number from 1');
  return number;
};

/** Stamped into every archive, so a file found later says which build wrote it. */
const GENERATOR = 'skills-coach-api';

export function registerLearnerRoutes(app: FastifyInstance, ctx: ServiceContext): void {
  /** Every learner route starts here, which is also what lazily creates the profile. */
  const caller = async (
    request: FastifyRequest,
    capability: Parameters<typeof requireCapability>[1],
  ): Promise<Learner> => {
    const auth = requireCapability(request, capability);
    return learners.resolveLearner(ctx, auth.principal);
  };

  // --- identity and position ------------------------------------------------

  app.get('/api/v1/me', async (request) => {
    const learner = await caller(request, 'progress:read');
    return { learner, enrollments: await learners.listEnrollments(ctx, learner.learnerId) };
  });

  app.patch('/api/v1/me', async (request) => {
    const learner = await caller(request, 'progress:read');
    const updated = await learners.updateLearner(ctx, learner.learnerId, patchMeSchema.parse(request.body));
    return { learner: updated };
  });

  /**
   * This week's model spend on this learner's work, added up from what was posted (ADR-0035 §7): the
   * cost, tokens and audio seconds, the weekly limit and whether it is passed. Only the caller's own.
   */
  app.get('/api/v1/me/usage', async (request) => {
    const learner = await caller(request, 'progress:read');
    return { usage: await usage.usageOf(ctx, learner.learnerId) };
  });

  // The learner's own arrangement of their skills (ADR-0021). Same capability as the rest of `/me`:
  // it is theirs, and it decides nothing about their work.
  app.get('/api/v1/me/menu', async (request) => {
    const learner = await caller(request, 'progress:read');
    return { menu: await learners.getMenu(ctx, learner.learnerId) };
  });

  app.put('/api/v1/me/menu', async (request) => {
    const learner = await caller(request, 'progress:read');
    return { menu: await learners.setMenu(ctx, learner.learnerId, menuSchema.parse(request.body)) };
  });

  // Adding a skill from the library starts it (ADR-0024). `lesson:read`, like opening one — which
  // enrols the same way.
  app.post('/api/v1/me/menu/skills', async (request) => {
    const learner = await caller(request, 'lesson:read');
    return { menu: await learners.addSkill(ctx, learner.learnerId, addSkillSchema.parse(request.body)) };
  });

  // --- search ---------------------------------------------------------------

  // Request logging is held to `warn` on this route: the query is in the URL, and what a learner
  // searched for is theirs, with no product use in keeping it. How many results, and how fast, is
  // logged instead (ADR-0030). Search records nothing — no attempt, no state, no audit event.
  app.get('/api/v1/search', { logLevel: 'warn' }, async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { q, kind, skill, limit } = searchQuerySchema.parse(request.query);
    const started = performance.now();
    const response = q ? ctx.search?.query(learner.learnerId, q, { kind, skill, limit }) : undefined;
    app.log.info(
      { route: '/api/v1/search', results: response?.total ?? 0, ms: Math.round(performance.now() - started) },
      'search',
    );
    return response ?? { query: q, hits: [], total: 0, counts: { guide: 0, card: 0 }, skills: [] };
  });

  // --- content --------------------------------------------------------------

  app.get('/api/v1/packs', async (request) => {
    await caller(request, 'lesson:read');
    return { packs: await content.listPacks(ctx) };
  });

  app.get('/api/v1/packs/:packId', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { packId } = request.params as { packId: string };
    const pack = await content.getPack(ctx, packId);
    const blocks = await content.listBlocks(ctx, packId, { learnerId: learner.learnerId });

    // Opening a pack is what enrols a learner in it — there is nothing to sign up for.
    await learners.enroll(ctx, learner.learnerId, packId, blocks[0]?.blockId);
    return { pack, blocks };
  });

  app.get('/api/v1/packs/:packId/blocks', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { packId } = request.params as { packId: string };
    return { blocks: await content.listBlocks(ctx, packId, { learnerId: learner.learnerId }) };
  });

  app.get('/api/v1/blocks/:blockId', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { blockId } = request.params as { blockId: string };
    // A block written for somebody else is a 404, not a 403 (ADR-0015).
    await content.getBlockFor(ctx, blockId, learner.learnerId);
    const lessons = await content.listLessons(ctx, blockId);
    const state = await progress.progressForBlock(ctx, learner.learnerId, blockId);
    return {
      ...state,
      // The index only — a lesson's sections come from the lesson route.
      lessons: lessons.map(({ sections: _sections, ...rest }) => rest),
    };
  });

  app.get('/api/v1/lessons/:lessonId', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { lessonId } = request.params as { lessonId: string };
    const lesson = await content.getLessonFor(ctx, lessonId, learner.learnerId);
    const mine = await submissions.listSubmissions(ctx, { learnerId: learner.learnerId, lessonId });
    return { lesson, submissions: mine };
  });

  // --- reading --------------------------------------------------------------
  //
  // A learner's own library (ADR-0017). Every route resolves through the calling learner, so there
  // is no path here to material loaded for somebody else — one learner's reading list is not
  // another's, and an id is not a permission.

  app.get('/api/v1/packs/:packId/reading', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { packId } = request.params as { packId: string };
    const { labels, sources, unread, language } = readingQuerySchema.parse(request.query);
    return reading.library(ctx, learner.learnerId, packId, { labels, sources, unreadOnly: unread }, language);
  });

  app.get('/api/v1/reading/:articleId', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { articleId } = request.params as { articleId: string };
    const { language, show } = readingQuerySchema.parse(request.query);
    return { article: await reading.getArticle(ctx, learner.learnerId, articleId, language, show) };
  });

  app.post('/api/v1/reading/:articleId/read', async (request) => {
    const learner = await caller(request, 'reading:track');
    const { articleId } = request.params as { articleId: string };
    const { read } = setReadSchema.parse(request.body ?? {});
    return reading.setRead(ctx, learner.learnerId, articleId, read);
  });

  // A textbook: the chapters of a book in order, and the one the learner is on (US-0034). A book is
  // the learner's own articles that name it, so another learner's is a `404`.

  app.get('/api/v1/packs/:packId/books/:book', async (request) => {
    const learner = await caller(request, 'lesson:read');
    const { packId, book } = request.params as { packId: string; book: string };
    const { language } = readingQuerySchema.parse(request.query);
    return { book: await books.getBook(ctx, learner.learnerId, packId, book, language) };
  });

  app.put('/api/v1/packs/:packId/books/:book/current', async (request) => {
    const learner = await caller(request, 'reading:track');
    const { packId, book } = request.params as { packId: string; book: string };
    const { articleId } = setCurrentChapterSchema.parse(request.body);
    return { book: await books.setCurrentChapter(ctx, learner.learnerId, packId, book, articleId) };
  });

  /**
   * Hand in written answers to an article's questions (ADR-0035 §1). They wait in the written-answer
   * queue for a correction. Another learner's article is a `404`, as it is for reading it.
   */
  app.post('/api/v1/reading/:articleId/answers', async (request, reply) => {
    const learner = await caller(request, 'submission:write');
    const { articleId } = request.params as { articleId: string };
    const submission = await writtenAnswers.createArticleAnswers(
      ctx,
      learner.learnerId,
      articleId,
      createArticleAnswersSchema.parse(request.body),
    );

    const auth = requireCapability(request, 'submission:write');
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'written-answer.create',
      resource: `submission/${submission.submissionId}`,
      meta: { articleId },
    });

    return reply.status(201).send({ submission });
  });

  /**
   * The learner's own hand-ins to this article's questions, newest first, each with its correction
   * or null while it waits. Another learner's article is a `404`.
   */
  app.get('/api/v1/reading/:articleId/answers', async (request) => {
    const learner = await caller(request, 'submission:write');
    const { articleId } = request.params as { articleId: string };
    return { handIns: await writtenAnswers.listForArticle(ctx, learner.learnerId, articleId) };
  });

  // --- submissions ----------------------------------------------------------

  app.post('/api/v1/lessons/:lessonId/submissions', async (request, reply) => {
    const learner = await caller(request, 'submission:write');
    const { lessonId } = request.params as { lessonId: string };
    const result = await submissions.createSubmission(
      ctx,
      learner.learnerId,
      lessonId,
      createSubmissionSchema.parse(request.body),
    );

    const auth = requireCapability(request, 'submission:write');
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'submission.create',
      resource: `submission/${result.submission.submissionId}`,
      meta: { lessonId },
    });

    return reply.status(201).send(result);
  });

  app.get('/api/v1/submissions', async (request) => {
    const learner = await caller(request, 'submission:write');
    const query = z
      .object({
        lessonId: z.string().optional(),
        blockId: z.string().optional(),
        status: z.enum(['pending', 'corrected']).optional(),
      })
      .parse(request.query);
    return { submissions: await submissions.listSubmissions(ctx, { ...query, learnerId: learner.learnerId }) };
  });

  /** The session log: what the learner wrote, and what came back. */
  app.get('/api/v1/submissions/:submissionId', async (request) => {
    const learner = await caller(request, 'submission:write');
    const { submissionId } = request.params as { submissionId: string };
    const log = await submissions.sessionLog(ctx, submissionId);
    if (log.submission.learnerId !== learner.learnerId) {
      // Deliberately a 403 rather than a 404: the caller is authenticated and the resource exists.
      throw forbidden('this submission belongs to another learner');
    }
    return { ...log, waitsForWeeklyLimit: await writtenAnswers.waitsForWeeklyLimit(ctx, log.submission) };
  });

  // --- drills ---------------------------------------------------------------

  app.get('/api/v1/drills', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const query = drillQuerySchema.parse(request.query);
    if (!query.blockId && !query.packId) throw invalid('a drill query needs blockId or packId');
    return drills.nextItems(ctx, { ...query, learnerId: learner.learnerId });
  });

  app.post('/api/v1/drills/:drillItemId/attempts', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { drillItemId } = request.params as { drillItemId: string };
    return drills.recordAttempt(ctx, learner.learnerId, drillItemId, postAttemptSchema.parse(request.body));
  });

  // A learner marks a drill's key as wrong (ADR-0036 §8). Withdrawn at once; a coach reads it. The id
  // is the caller's own drill's: someone else's is a 404, like every drill route.
  app.post('/api/v1/drills/:drillItemId/dispute', async (request, reply) => {
    const learner = await caller(request, 'drill:practice');
    const { drillItemId } = request.params as { drillItemId: string };
    const { filed, ...outcome } = await drills.disputeDrill(
      ctx,
      learner.learnerId,
      drillItemId,
      disputeInputSchema.parse(request.body),
    );
    return reply.status(filed ? 201 : 200).send(outcome);
  });

  // Turning a card over on a self-graded pack. Records nothing — the learner's verdict that follows
  // is the attempt (ADR-0027). Logged, so a reveal is visible in the request log like any read.
  app.post('/api/v1/drills/:drillItemId/reveal', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { drillItemId } = request.params as { drillItemId: string };
    const { stage } = revealCardSchema.parse(request.body ?? {});
    const outcome = await drills.revealAnswer(ctx, learner.learnerId, drillItemId, stage);
    request.log.info({ drillItemId, stage }, 'card revealed');
    return outcome;
  });

  // --- quiz sittings --------------------------------------------------------
  //
  // A sitting is a way of grouping drill practice, so it sits behind `drill:practice` and every
  // route resolves the session through the calling learner — one learner cannot read another's
  // sitting by guessing an id.

  app.post('/api/v1/quiz/sessions', async (request, reply) => {
    const learner = await caller(request, 'drill:practice');
    const result = await quiz.startSession(ctx, learner.learnerId, startQuizSchema.parse(request.body));
    return reply.status(201).send(result);
  });

  app.get('/api/v1/quiz/sessions', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const scope = z
      .object({
        packId: z.string().optional(),
        blockId: z.string().optional(),
        limit: z.coerce.number().int().positive().max(100).optional(),
      })
      .parse(request.query);
    return { sessions: await quiz.listSessions(ctx, learner.learnerId, scope) };
  });

  app.get('/api/v1/quiz/sessions/:sessionId', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { sessionId } = request.params as { sessionId: string };
    return quiz.results(ctx, await quiz.getSession(ctx, learner.learnerId, sessionId));
  });

  app.post('/api/v1/quiz/sessions/:sessionId/answers', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { sessionId } = request.params as { sessionId: string };
    return quiz.answer(ctx, learner.learnerId, sessionId, answerQuizSchema.parse(request.body));
  });

  app.post('/api/v1/quiz/sessions/:sessionId/finish', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { sessionId } = request.params as { sessionId: string };
    return quiz.finish(ctx, learner.learnerId, sessionId);
  });

  // --- practice exam sittings (US-0036) ---------------------------------------
  //
  // A sitting of the exam a skill declares in its manifest: drawn per part, timed by the runtime part
  // by part, its keyed parts graded by key and its written and spoken parts queued where those
  // answers already are. Every route resolves the sitting through the calling learner, so another
  // learner's is a 404. The recording of a spoken answer arrives as audio, on a route in
  // `http/recordings.ts` beside the other uploads.

  app.post('/api/v1/practice-exams', async (request, reply) => {
    const learner = await caller(request, 'drill:practice');
    const { packId } = startPracticeExamSchema.parse(request.body);
    const sitting = await practiceExams.startExam(ctx, learner.learnerId, packId);

    const auth = requireCapability(request, 'drill:practice');
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'practice-exam.start',
      resource: `practice-exam/${sitting.practiceExamId}`,
      meta: { packId },
    });
    return reply.status(201).send({ practiceExam: sitting });
  });

  app.get('/api/v1/practice-exams', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const scope = z
      .object({ packId: z.string().optional(), limit: z.coerce.number().int().positive().max(100).optional() })
      .parse(request.query);
    return { practiceExams: await practiceExams.listExams(ctx, learner.learnerId, scope) };
  });

  app.get('/api/v1/practice-exams/:practiceExamId', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { practiceExamId } = request.params as { practiceExamId: string };
    return { practiceExam: await practiceExams.getExam(ctx, learner.learnerId, practiceExamId) };
  });

  app.post('/api/v1/practice-exams/:practiceExamId/parts/next', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { practiceExamId } = request.params as { practiceExamId: string };
    return { practiceExam: await practiceExams.startNextPart(ctx, learner.learnerId, practiceExamId) };
  });

  app.post('/api/v1/practice-exams/:practiceExamId/parts/:part/answers', async (request, reply) => {
    const { practiceExamId, part } = request.params as { practiceExamId: string; part: string };
    const body = answerPracticeExamSchema.parse(request.body);
    const number = partNumber(part);
    // A keyed answer is a drill's, a written one is a hand-in; each is held to the capability it is elsewhere.
    const written = body.text !== undefined;
    const learner = await caller(request, written ? 'submission:write' : 'drill:practice');
    const sitting = written
      ? await practiceExams.answerWritten(ctx, learner.learnerId, practiceExamId, number, {
          taskId: body.taskId,
          text: body.text as string,
        })
      : await practiceExams.answerKeyed(ctx, learner.learnerId, practiceExamId, number, {
          taskId: body.taskId,
          chosen: body.chosen ?? [],
        });

    if (written) {
      const auth = requireCapability(request, 'submission:write');
      await audit.record(ctx, {
        principal: auth.principal,
        action: 'written-answer.create',
        resource: `practice-exam/${practiceExamId}`,
        meta: { part: number, taskId: body.taskId },
      });
    }
    return reply.status(201).send({ practiceExam: sitting });
  });

  app.post('/api/v1/practice-exams/:practiceExamId/parts/:part/finish', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { practiceExamId, part } = request.params as { practiceExamId: string; part: string };
    return { practiceExam: await practiceExams.finishPart(ctx, learner.learnerId, practiceExamId, partNumber(part)) };
  });

  app.post('/api/v1/practice-exams/:practiceExamId/end', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { practiceExamId } = request.params as { practiceExamId: string };
    return { practiceExam: await practiceExams.endExam(ctx, learner.learnerId, practiceExamId) };
  });

  app.get('/api/v1/practice-exams/:practiceExamId/result', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const { practiceExamId } = request.params as { practiceExamId: string };
    return { result: await practiceExams.readResult(ctx, learner.learnerId, practiceExamId) };
  });

  // --- word requests (ADR-0023) ----------------------------------------------
  //
  // The learner names words; a coach fills them in through /coach/v1; the learner accepts, edits or
  // throws away what came back. Accepting goes through the same path as adding a word by hand.

  app.post('/api/v1/blocks/:blockId/term-requests', async (request, reply) => {
    const learner = await caller(request, 'drill:curate');
    const { blockId } = request.params as { blockId: string };
    const requests = await termRequests.requestTerms(
      ctx,
      learner.learnerId,
      blockId,
      requestTermsSchema.parse(request.body),
    );
    return reply.code(201).send({ requests });
  });

  // A chapter's words become word requests under its topic (US-0032).
  app.post('/api/v1/reading/:articleId/words', async (request, reply) => {
    const learner = await caller(request, 'drill:curate');
    const { articleId } = request.params as { articleId: string };
    const input = requestChapterWordsSchema.parse(request.body ?? {});
    return reply.code(201).send(await termRequests.requestChapterWords(ctx, learner.learnerId, articleId, input));
  });

  app.get('/api/v1/blocks/:blockId/term-requests', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { blockId } = request.params as { blockId: string };
    // What was resolved in the last week stays in view, so "added today" is still there tomorrow.
    const resolvedSince = new Date(ctx.now().getTime() - 7 * 24 * 60 * 60 * 1000);
    return { requests: await termRequests.listRequests(ctx, learner.learnerId, blockId, { resolvedSince }) };
  });

  app.post('/api/v1/term-requests/:requestId/accept', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { requestId } = request.params as { requestId: string };
    return termRequests.acceptRequest(
      ctx,
      learner.learnerId,
      requestId,
      acceptTermRequestSchema.parse(request.body ?? {}),
    );
  });

  app.post('/api/v1/term-requests/:requestId/retry', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { requestId } = request.params as { requestId: string };
    return { request: await termRequests.retryRequest(ctx, learner.learnerId, requestId) };
  });

  app.delete('/api/v1/term-requests/:requestId', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { requestId } = request.params as { requestId: string };
    return { request: await termRequests.discardRequest(ctx, learner.learnerId, requestId) };
  });

  // --- the learner's own words ----------------------------------------------

  app.post('/api/v1/blocks/:blockId/terms', async (request, reply) => {
    const learner = await caller(request, 'drill:curate');
    const { blockId } = request.params as { blockId: string };
    const item = await learnerTerms.addTerm(
      ctx,
      learner.learnerId,
      blockId,
      createLearnerTermSchema.parse(request.body),
    );
    return reply.status(201).send({ term: item });
  });

  app.get('/api/v1/blocks/:blockId/terms', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { blockId } = request.params as { blockId: string };
    return { terms: await learnerTerms.listTerms(ctx, learner.learnerId, blockId) };
  });

  // Moving an own card to another topic, or out of any (ADR-0031). Nothing else about it changes.
  app.patch('/api/v1/terms/:drillItemId', async (request) => {
    const learner = await caller(request, 'drill:curate');
    const { drillItemId } = request.params as { drillItemId: string };
    return {
      term: await learnerTerms.setTermTopic(ctx, learner.learnerId, drillItemId, request.body as SetTermTopicInput),
    };
  });

  app.delete('/api/v1/terms/:drillItemId', async (request, reply) => {
    const learner = await caller(request, 'drill:curate');
    const { drillItemId } = request.params as { drillItemId: string };
    await learnerTerms.removeTerm(ctx, learner.learnerId, drillItemId);
    return reply.status(204).send();
  });

  app.post('/api/v1/drills/reset', async (request) => {
    const learner = await caller(request, 'drill:practice');
    const scope = z.object({ blockId: z.string().optional(), packId: z.string().optional() }).parse(request.body ?? {});
    if (!scope.blockId && !scope.packId)
      throw invalid('a reset needs blockId or packId — refusing to clear everything');
    return { reset: await drills.resetProgress(ctx, learner.learnerId, scope) };
  });

  // --- progress -------------------------------------------------------------

  app.get('/api/v1/progress', async (request) => {
    const learner = await caller(request, 'progress:read');
    const { packId } = z.object({ packId: z.string().optional() }).parse(request.query);
    if (packId) return progress.packProgress(ctx, learner.learnerId, packId);
    return progress.overview(ctx, learner.learnerId);
  });

  // --- the portable archive -------------------------------------------------
  //
  // Leaving with your work is not a feature that should need anybody's permission, so the download
  // sits behind the same capability as reading your own progress: it is a read of exactly that, in
  // a form you can keep. Putting one back is its own capability — see `auth/capabilities.ts`.

  app.get('/api/v1/archive', async (request, reply) => {
    const learner = await caller(request, 'progress:read');
    const withAudio = ['1', 'true'].includes(String((request.query as { audio?: string }).audio ?? ''));
    const file = await archive.exportArchive(ctx, learner.learnerId, GENERATOR, { audio: withAudio });

    // Named for the day rather than the learner: this lands in a downloads folder, and a filename is
    // the one part of the transfer that gets read over somebody's shoulder.
    const stamp = file.exportedAt.toISOString().slice(0, 10);
    return (
      reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="skills-coach-${stamp}.json"`)
        // Pretty-printed on purpose. The file is the learner's, they may well open it, and two spaces
        // is the difference between something readable and a single unbroken line.
        .send(JSON.stringify(file, null, 2))
    );
  });

  app.post(
    '/api/v1/archive/import',
    {
      // Well above the app-wide 2 MB. An archive is dominated by `attempts`, one row per answer ever
      // given, and a learner two years into a pack legitimately has tens of thousands. Refusing their
      // own history at the door because it got long would defeat the point of keeping it.
      bodyLimit: 32 * 1024 * 1024,
    },
    async (request) => {
      const learner = await caller(request, 'progress:restore');
      const { dryRun } = z
        .object({ dryRun: z.enum(['true', 'false']).optional() })
        .transform((value) => ({ dryRun: value.dryRun === 'true' }))
        .parse(request.query);

      const report = await archive.importArchive(ctx, learner.learnerId, request.body, { dryRun });

      // A dry run decided nothing, so there is nothing to record. A real one rewrote a person's whole
      // history in one call, which is exactly the kind of thing an audit trail exists for.
      if (!dryRun) {
        const auth = requireCapability(request, 'progress:restore');
        await audit.record(ctx, {
          principal: auth.principal,
          action: 'archive.import',
          resource: `learner/${learner.learnerId}`,
          meta: {
            archiveVersion: report.archive.version,
            exportedAt: report.archive.exportedAt.toISOString(),
            applied: Object.fromEntries(
              Object.entries(report.sections).map(([name, counts]) => [name, counts.applied]),
            ),
          },
        });
      }

      return report;
    },
  );
}
