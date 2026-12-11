/**
 * The coach API (`/coach/v1`) — the only way content and corrections enter the system (ADR-0001).
 *
 * Called today by a person driving an LLM CLI with a client-credentials token; designed so that a
 * service calling a model API can replace that caller without the contract changing.
 *
 * The service layer underneath is transport-agnostic on purpose: the planned MCP server becomes a
 * second caller of these same functions rather than a parallel implementation.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAnyCapability, requireCapability } from '../auth/plugin.js';
import { postDrillsSchema } from '../domain/drill-request.js';
import {
  learnerProfileSchema,
  packManifestSchema,
  postBlockReviewSchema,
  postCorrectionSchema,
  postSpokenCorrectionSchema,
  postTranscriptSchema,
  publishBlockSchema,
  termSuggestionSchema,
  upsertReadingSchema,
} from '../domain/schemas.js';
import * as audit from '../services/audit.js';
import * as brief from '../services/brief.js';
import * as content from '../services/content.js';
import * as corrections from '../services/corrections.js';
import * as drillDisputes from '../services/drill-disputes.js';
import * as drillRequests from '../services/drill-requests.js';
import * as learners from '../services/learners.js';
import * as reading from '../services/reading.js';
import * as recordings from '../services/recordings.js';
import * as submissions from '../services/submissions.js';
import * as termRequests from '../services/term-requests.js';
import * as writtenAnswers from '../services/written-answers.js';
import type { ServiceContext } from '../services/context.js';

const learnerQuerySchema = z.object({ learnerId: z.string().optional() });

/** Which door a write came through. Recorded so the audit trail does not fork by transport. */
const HTTP = { transport: 'http' } as const;

export function registerCoachRoutes(app: FastifyInstance, ctx: ServiceContext): void {
  // --- publishing -----------------------------------------------------------

  app.get('/coach/v1/packs', async (request) => {
    requireCapability(request, 'lesson:read');
    return { packs: await content.listPacks(ctx) };
  });

  app.post('/coach/v1/packs', async (request) => {
    const auth = requireCapability(request, 'pack:publish');
    const pack = await content.upsertPack(ctx, packManifestSchema.parse(request.body));
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'pack.upsert',
      resource: `pack/${pack.packId}`,
      meta: { ...HTTP },
    });
    return { pack };
  });

  /**
   * Publish a block with its lessons and drill deck. Idempotent: publishing the same block again
   * updates it in place, and drill items whose text is unchanged keep their learner progress.
   */
  app.post('/coach/v1/packs/:packId/blocks', async (request, reply) => {
    const auth = requireCapability(request, 'pack:publish');
    const { packId } = request.params as { packId: string };
    const result = await content.publishBlock(ctx, packId, publishBlockSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'block.publish',
      resource: `block/${result.block.blockId}`,
      meta: {
        ...HTTP,
        lessons: result.lessonsPublished,
        drillItems: result.drillItemsPublished,
        removed: result.drillItemsRemoved,
        ignoredAlternatives: result.ignoredAlternatives,
      },
    });

    return reply.status(201).send(result);
  });

  app.post('/coach/v1/blocks/:blockId/archive', async (request) => {
    const auth = requireCapability(request, 'pack:publish');
    const { blockId } = request.params as { blockId: string };
    const block = await content.archiveBlock(ctx, blockId);
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'block.archive',
      resource: `block/${blockId}`,
      meta: { ...HTTP },
    });
    return { block };
  });

  app.get('/coach/v1/blocks/:blockId', async (request) => {
    requireCapability(request, 'lesson:read');
    const { blockId } = request.params as { blockId: string };
    return { block: await content.getBlock(ctx, blockId), lessons: await content.listLessons(ctx, blockId) };
  });

  // --- reading --------------------------------------------------------------

  /**
   * Load reading material into one learner's library (ADR-0017).
   *
   * Idempotent by slug, like publishing a block: loading the same slug again replaces the article
   * and leaves whether the learner had read it alone, so a corrected translation is a re-load
   * rather than a delete and an add.
   *
   * `pack:publish`, because this writes content into the product. That it is content for one person
   * does not make it less of a publish — it makes it a publish that needs saying whose.
   */
  app.post('/coach/v1/packs/:packId/reading', async (request, reply) => {
    const auth = requireCapability(request, 'pack:publish');
    const { packId } = request.params as { packId: string };
    const { learnerId, articles } = upsertReadingSchema.parse(request.body);
    const result = await reading.upsertArticles(ctx, packId, learnerId, articles);

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'reading.upsert',
      resource: `pack/${packId}`,
      meta: { ...HTTP, learnerId, added: result.added, updated: result.updated },
    });

    // The articles themselves are not echoed: the caller just sent them, and a response carrying
    // forty translated blog posts back is bytes nobody reads.
    return reply.status(201).send({
      added: result.added,
      updated: result.updated,
      articleIds: result.articles.map((article) => article.articleId),
    });
  });

  // --- word requests (ADR-0023) ----------------------------------------------
  //
  // Words learners asked to have filled in. The queue names the word and its languages and nothing
  // about who asked — see services/term-requests.ts for why that projection is the privacy boundary.

  app.get('/coach/v1/term-requests', async (request) => {
    // `queue:work` is the worker's; `term:suggest` is what a coach token holds, and the worker's
    // client signs in with it until the realm has the `worker` role (ADR-0035 §10).
    requireAnyCapability(request, ['queue:work', 'term:suggest']);
    const query = z
      .object({
        status: z.enum(['requested', 'suggested']).default('requested'),
        limit: z.coerce.number().int().positive().max(200).default(50),
      })
      .parse(request.query);
    return { requests: await termRequests.listQueue(ctx, query) };
  });

  app.put('/coach/v1/term-requests/:requestId/suggestion', async (request) => {
    const auth = requireCapability(request, 'term:suggest');
    const { requestId } = request.params as { requestId: string };
    const result = await termRequests.suggest(ctx, requestId, termSuggestionSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'term.suggest',
      resource: `term-request/${requestId}`,
      meta: { ...HTTP },
    });
    return { request: result };
  });

  // --- written answers (ADR-0035 §1) ------------------------------------------
  //
  // A learner's answers to the questions on an article. The queue names the work and never the
  // learner — see services/written-answers.ts. For the worker as well as a coach: both hold `queue:work`.

  app.get('/coach/v1/written-answers', async (request) => {
    requireCapability(request, 'queue:work');
    const query = z
      .object({
        status: z.enum(['pending', 'corrected']).default('pending'),
        limit: z.coerce.number().int().positive().max(200).default(50),
      })
      .parse(request.query);
    return { writtenAnswers: await writtenAnswers.listQueue(ctx, query) };
  });

  /** Same path and same conflict rule as a lesson's correction: a second one is a `409` and the first stands. */
  app.post('/coach/v1/written-answers/:answerId/correction', async (request, reply) => {
    const auth = requireCapability(request, 'queue:work');
    const { answerId } = request.params as { answerId: string };
    const result = await writtenAnswers.correctWrittenAnswer(ctx, answerId, postCorrectionSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'correction.post',
      resource: `written-answer/${answerId}`,
      meta: {
        ...HTTP,
        categories: Object.keys(result.categoryTally),
      },
    });

    return reply.status(201).send(result);
  });

  // --- recordings (ADR-0035 §4 steps 2-3, ADR-0036 §9) -------------------------
  //
  // What the worker posts for a recording in its queue (`GET /coach/v1/recordings`, in http/recordings.ts):
  // the transcript, then its correction. The reply, which carries audio, is posted from there too.
  // Each is answered with the least it can be — no words, no learner — see services/recordings.ts.

  app.post('/coach/v1/recordings/:recordingId/transcript', async (request, reply) => {
    const auth = requireCapability(request, 'queue:work');
    const { recordingId } = request.params as { recordingId: string };
    const result = await recordings.postTranscript(ctx, recordingId, postTranscriptSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'recording.transcript.post',
      resource: `recording/${recordingId}`,
      meta: { ...HTTP },
    });
    return reply.status(201).send(result);
  });

  /** The written correction's shape, each item a mistake with fine categories or a slip with none. A second is a `409`. */
  app.post('/coach/v1/recordings/:recordingId/correction', async (request, reply) => {
    const auth = requireCapability(request, 'queue:work');
    const { recordingId } = request.params as { recordingId: string };
    const result = await recordings.correctRecording(ctx, recordingId, postSpokenCorrectionSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'correction.post',
      resource: `recording/${recordingId}`,
      meta: { ...HTTP, categories: Object.keys(result.categoryTally), slips: result.slips },
    });
    return reply.status(201).send(result);
  });

  // --- drill requests (ADR-0036 §5) -------------------------------------------
  //
  // A correction naming a fine category queues a request; the worker or a coach writes six drills for
  // it. The queue names the work and never the learner — see services/drill-requests.ts.

  app.get('/coach/v1/drill-requests', async (request) => {
    requireCapability(request, 'queue:work');
    const query = z
      .object({
        status: z.enum(['requested', 'answered']).default('requested'),
        limit: z.coerce.number().int().positive().max(200).default(50),
      })
      .parse(request.query);
    return { drillRequests: await drillRequests.listQueue(ctx, query) };
  });

  /** Six drills for a request. Checked whole before any is stored; a request answered is a `409`. */
  app.post('/coach/v1/drill-requests/:requestId/drills', async (request, reply) => {
    const auth = requireCapability(request, 'queue:work');
    const { requestId } = request.params as { requestId: string };
    const result = await drillRequests.postDrills(ctx, requestId, postDrillsSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'drills.post',
      resource: `drill-request/${requestId}`,
      meta: { ...HTTP, stored: result.stored },
    });

    return reply.status(201).send(result);
  });

  /** What a learner has been given, titles and labels only. About a person, so gated as one. */
  app.get('/coach/v1/packs/:packId/reading', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { packId } = request.params as { packId: string };
    const { learnerId } = z.object({ learnerId: z.string().min(1) }).parse(request.query);
    return { articles: await reading.listForCoach(ctx, packId, learnerId) };
  });

  app.delete('/coach/v1/reading/:articleId', async (request, reply) => {
    const auth = requireCapability(request, 'pack:publish');
    const { articleId } = request.params as { articleId: string };
    const { learnerId } = z.object({ learnerId: z.string().min(1) }).parse(request.query);
    await reading.removeArticle(ctx, learnerId, articleId);

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'reading.remove',
      resource: `article/${articleId}`,
      meta: { ...HTTP, learnerId },
    });

    return reply.status(204).send();
  });

  // --- the work queue -------------------------------------------------------

  /** What fell under any family's other: original and corrected sentence and the family, never a learner (ADR-0036 §3). */
  app.get('/coach/v1/packs/:packId/unfiled', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { packId } = request.params as { packId: string };
    return { unfiled: await corrections.listUnfiled(ctx, packId) };
  });

  /**
   * The drills a learner disputed in a skill (a coach's, not the worker's: it holds only the queues, ADR-0035 §10): each with its form, key, the reason and its category, and
   * never the learner; and the share of the skill's drills disputed out of those answered (ADR-0036 §8).
   */
  app.get('/coach/v1/packs/:packId/disputed-drills', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { packId } = request.params as { packId: string };
    const query = z.object({ limit: z.coerce.number().int().positive().max(200).default(50) }).parse(request.query);
    return drillDisputes.listDisputedDrills(ctx, packId, query);
  });

  /** Pending submissions, oldest first — the queue a coach works through. */
  app.get('/coach/v1/submissions', async (request) => {
    requireCapability(request, 'submission:read-all');
    const query = z
      .object({
        status: z.enum(['pending', 'corrected']).optional(),
        packId: z.string().optional(),
        blockId: z.string().optional(),
        learnerId: z.string().optional(),
        limit: z.coerce.number().int().positive().max(200).optional(),
      })
      .parse(request.query);
    return { submissions: await submissions.listSubmissions(ctx, query) };
  });

  /** One submission with its lesson, so a coach has the prompts alongside the answers. */
  app.get('/coach/v1/submissions/:submissionId', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { submissionId } = request.params as { submissionId: string };
    const log = await submissions.sessionLog(ctx, submissionId);
    return { ...log, lesson: await content.getLesson(ctx, submissions.lessonOf(log.submission)) };
  });

  /**
   * Post a correction. The runtime derives the error-log changes from the categories supplied —
   * the caller reports occurrences, it never writes counters (ADR-0001).
   */
  app.post('/coach/v1/submissions/:submissionId/correction', async (request, reply) => {
    const auth = requireCapability(request, 'correction:write');
    const { submissionId } = request.params as { submissionId: string };
    const result = await corrections.postCorrection(ctx, submissionId, postCorrectionSchema.parse(request.body));

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'correction.post',
      resource: `submission/${submissionId}`,
      meta: {
        ...HTTP,
        items: result.correction.items.length,
        categories: Object.keys(result.correction.categoryTally),
      },
    });

    return reply.status(201).send(result);
  });

  // --- review and brief -----------------------------------------------------

  /** Posting a review also closes the block on the error log, which is what retires a category. */
  app.post('/coach/v1/blocks/:blockId/review', async (request, reply) => {
    const auth = requireCapability(request, 'review:write');
    const { blockId } = request.params as { blockId: string };
    const body = z
      .object({ learnerId: z.string().min(1) })
      .and(postBlockReviewSchema)
      .parse(request.body);

    const { learnerId, ...review } = body;
    const result = await brief.postBlockReview(ctx, blockId, learnerId, review);

    await audit.record(ctx, {
      principal: auth.principal,
      action: 'block.review',
      resource: `block/${blockId}`,
      meta: { ...HTTP, learnerId, transitioned: result.transitioned },
    });

    return reply.status(201).send(result);
  });

  /**
   * The assembled brief for authoring the next block: how the learner did, the next rung on the
   * ramp, and the program goal. Aggregation, not generation.
   *
   * `submission:read-all`, not `lesson:read`. A brief is *about a learner* — it carries their error
   * log and their lesson record — so the capability that guards it has to be the one that means
   * "may see work that is not yours". `lesson:read` means "may read published content", and every
   * learner holds it.
   */
  app.get('/coach/v1/blocks/:blockId/brief', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { blockId } = request.params as { blockId: string };
    const { learnerId } = learnerQuerySchema.parse(request.query);
    return brief.buildBrief(ctx, blockId, await brief.resolveLearnerId(ctx, blockId, learnerId));
  });

  /** Also about a learner, and gated the same way. */
  app.get('/coach/v1/blocks/:blockId/review', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { blockId } = request.params as { blockId: string };
    const { learnerId } = learnerQuerySchema.parse(request.query);
    return { review: await brief.getBlockReview(ctx, blockId, await brief.resolveLearnerId(ctx, blockId, learnerId)) };
  });

  /**
   * The brief before there is a block to read one from.
   *
   * `buildBrief` reads *from* a completed block, which leaves block 1 with nowhere to come from —
   * the one block an author had to write blind. Same payload, evidence half empty (ADR-0015).
   */
  app.get('/coach/v1/packs/:packId/brief', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { packId } = request.params as { packId: string };
    const { learnerId } = z.object({ learnerId: z.string().min(1) }).parse(request.query);
    return brief.buildFirstBrief(ctx, packId, learnerId);
  });

  /**
   * Learner identifiers and display names — the minimum a coach needs to address a brief or a
   * review to someone. No email, and nothing identity-service owns.
   */
  app.get('/coach/v1/learners', async (request) => {
    requireCapability(request, 'submission:read-all');
    return { learners: await learners.listLearnerSummaries(ctx) };
  });

  /**
   * The working world a learner's blocks are written about (ADR-0015).
   *
   * Gated on `pack:publish` rather than a capability of its own: this is authoring context, and it
   * carries exactly the authority of publishing the blocks written from it.
   */
  app.get('/coach/v1/learners/:learnerId/profile', async (request) => {
    requireCapability(request, 'submission:read-all');
    const { learnerId } = request.params as { learnerId: string };
    const learner = await learners.getLearner(ctx, learnerId);
    return { learnerId, displayName: learner.displayName, profile: learner.profile ?? null };
  });

  app.put('/coach/v1/learners/:learnerId/profile', async (request) => {
    const auth = requireCapability(request, 'pack:publish');
    const { learnerId } = request.params as { learnerId: string };
    const learner = await learners.setLearnerProfile(ctx, learnerId, learnerProfileSchema.parse(request.body));
    await audit.record(ctx, {
      principal: auth.principal,
      action: 'learner.profile.set',
      resource: `learner/${learnerId}`,
      meta: { ...HTTP },
    });
    return { learnerId, displayName: learner.displayName, profile: learner.profile };
  });
}
