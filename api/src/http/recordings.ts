/**
 * Recordings: the learner's three routes and the coach's two (ADR-0035 §4 step 1, §8, §9).
 *
 * A recording arrives as the raw audio, not as JSON: the body is the bytes, its `Content-Type` says
 * what they are, and the query says which speaking prompt it answers and how long it lasts. Routes
 * are scoped to the calling learner — none takes a learner id — and the coach's, which the worker and
 * a coach both reach through `queue:work`, name the work and never the learner (`services/recordings.ts`).
 *
 * Kept in a plugin of its own so that the parser for audio bodies, and the one rule that turns a body
 * past ten megabytes into a `400`, reach these routes and no others.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireCapability } from '../auth/plugin.js';
import { MAX_RECORDING_BYTES, MAX_REPLY_BYTES, mediaTypeOf } from '../domain/recordings.js';
import { postReplySchema } from '../domain/schemas.js';
import type { Learner } from '../domain/types.js';
import * as audit from '../services/audit.js';
import * as learners from '../services/learners.js';
import * as practiceExams from '../services/practice-exams.js';
import * as recordings from '../services/recordings.js';
import type { ServiceContext } from '../services/context.js';
import { invalid } from './errors.js';
import { partNumber } from './learner.js';

const uploadQuerySchema = z.object({
  durationSeconds: z.coerce.number({ message: 'durationSeconds is the length of the recording in seconds' }),
  lessonId: z.string().min(1).max(512).optional(),
  sectionId: z.string().min(1).max(200).optional(),
  articleId: z.string().min(1).max(512).optional(),
  questionId: z.string().min(1).max(200).optional(),
});

/** A reply's body is its audio in base64 beside its text, so it may be larger than the app's default. */
const REPLY_ROUTE = { bodyLimit: Math.ceil((MAX_REPLY_BYTES * 4) / 3) + 64 * 1024 };

/** The prompt a query names: a lesson's speaking section, or an article's question — exactly one of them. */
function promptOf(query: z.infer<typeof uploadQuerySchema>): recordings.RecordingInput['prompt'] {
  const { lessonId, sectionId, articleId, questionId } = query;
  if (lessonId && sectionId && !articleId && !questionId) return { kind: 'lesson', lessonId, sectionId };
  if (articleId && questionId && !lessonId && !sectionId) return { kind: 'article', articleId, questionId };
  throw invalid('name the prompt answered: `lessonId` and `sectionId`, or `articleId` and `questionId`');
}

export async function registerRecordingRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  await app.register(async (scope) => {
    // Every type reaches the handler as bytes, so a type that is not audio is the handler's `400`
    // rather than the framework's `415`. JSON keeps its own parser and is refused the same way.
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_RECORDING_BYTES }, (_request, body, done) =>
      done(null, body),
    );

    // A body past ten megabytes that was sent without a length (chunked) is refused by the framework as
    // a 413 once it has read that far. For a recording the answer is the same `400` as for one that
    // declared its length (ADR-0035 §4); every other error goes to the app's handler as it would have.
    scope.setErrorHandler((error, request, reply) => {
      if ((error as { code?: string }).code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        const limit = MAX_RECORDING_BYTES / (1024 * 1024);
        return reply.status(400).send({
          error: { code: 'invalid_request', message: `a recording is at most ${limit} MB` },
        });
      }
      return app.errorHandler(error, request, reply);
    });

    const caller = async (request: FastifyRequest): Promise<Learner> => {
      const auth = requireCapability(request, 'speech:record');
      return learners.resolveLearner(ctx, auth.principal);
    };

    // --- the learner's -------------------------------------------------------

    /**
     * Store a recording and queue it as pending → `201 { recording }`. `400` for audio past ten
     * megabytes (refused by its declared length, before it is read), another media type, a length
     * past five minutes, or a prompt that is not a speaking one; `404` for another learner's prompt.
     */
    scope.post(
      '/api/v1/recordings',
      {
        bodyLimit: MAX_RECORDING_BYTES,
        onRequest: async (request) => {
          if (Number(request.headers['content-length'] ?? 0) > MAX_RECORDING_BYTES) {
            throw invalid(`a recording is at most ${MAX_RECORDING_BYTES / (1024 * 1024)} MB`);
          }
        },
      },
      async (request, reply) => {
        const learner = await caller(request);
        const query = uploadQuerySchema.parse(request.query);
        const recording = await recordings.storeRecording(ctx, learner.learnerId, {
          prompt: promptOf(query),
          mediaType: mediaTypeOf(request.headers['content-type']),
          durationSeconds: query.durationSeconds,
          audio: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        });

        const auth = requireCapability(request, 'speech:record');
        await audit.record(ctx, {
          principal: auth.principal,
          action: 'recording.create',
          resource: `recording/${recording.recordingId}`,
        });

        return reply.status(201).send({ recording });
      },
    );

    /**
     * A spoken answer to a task of a practice exam's spoken part (US-0036) → `201 { recording, practiceExam }`.
     * The audio is what `POST /api/v1/recordings` takes, and it is stored and queued as one made on an
     * article's question is; the sitting keeps its id. `409` when the part is closed or the task answered.
     */
    scope.post(
      '/api/v1/practice-exams/:practiceExamId/parts/:part/recordings',
      {
        bodyLimit: MAX_RECORDING_BYTES,
        onRequest: async (request) => {
          if (Number(request.headers['content-length'] ?? 0) > MAX_RECORDING_BYTES) {
            throw invalid(`a recording is at most ${MAX_RECORDING_BYTES / (1024 * 1024)} MB`);
          }
        },
      },
      async (request, reply) => {
        const learner = await caller(request);
        const { practiceExamId, part } = request.params as { practiceExamId: string; part: string };
        const query = z
          .object({
            taskId: z.string().min(1).max(40),
            durationSeconds: z.coerce.number({ message: 'durationSeconds is the length of the recording in seconds' }),
          })
          .parse(request.query);
        const { sitting, recording } = await practiceExams.answerSpoken(
          ctx,
          learner.learnerId,
          practiceExamId,
          partNumber(part),
          {
            taskId: query.taskId,
            mediaType: mediaTypeOf(request.headers['content-type']),
            durationSeconds: query.durationSeconds,
            audio: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
          },
        );

        const auth = requireCapability(request, 'speech:record');
        await audit.record(ctx, {
          principal: auth.principal,
          action: 'recording.create',
          resource: `recording/${recording.recordingId}`,
          meta: { practiceExamId },
        });

        return reply.status(201).send({ recording, practiceExam: sitting });
      },
    );

    /** One of the learner's own recordings, as the page reads it. Another's is a `404`. */
    scope.get('/api/v1/recordings/:recordingId', async (request) => {
      const learner = await caller(request);
      const { recordingId } = request.params as { recordingId: string };
      return { recording: await recordings.getRecording(ctx, learner.learnerId, recordingId) };
    });

    /** The learner's own audio. Another's is a `404`, and so is audio already deleted. */
    scope.get('/api/v1/recordings/:recordingId/audio', async (request, reply) => {
      const learner = await caller(request);
      const { recordingId } = request.params as { recordingId: string };
      const audio = await recordings.openOwnAudio(ctx, learner.learnerId, recordingId);
      return sendAudio(reply, audio);
    });

    /** The audio of the reply to the learner's own recording. Another's is a `404`, and so is none yet or one deleted. */
    scope.get('/api/v1/recordings/:recordingId/reply/audio', async (request, reply) => {
      const learner = await caller(request);
      const { recordingId } = request.params as { recordingId: string };
      const audio = await recordings.openOwnReplyAudio(ctx, learner.learnerId, recordingId);
      return sendAudio(reply, audio);
    });

    // --- the queue's: the worker's and a coach's -----------------------------

    /** Recordings waiting, oldest first, each with its prompt, categories and profile — and no learner. */
    scope.get('/coach/v1/recordings', async (request) => {
      requireCapability(request, 'queue:work');
      const query = z
        .object({
          status: z.enum(['pending', 'analysed']).default('pending'),
          limit: z.coerce.number().int().positive().max(200).default(50),
        })
        .parse(request.query);
      return { recordings: await recordings.listQueue(ctx, query) };
    });

    /**
     * The short reply (ADR-0035 §4 step 4): `{ text, audio (base64), mediaType, durationSeconds, usage? }`, up to
     * a minute of audio, or `{ text, usage? }` alone when the worker has no speech service (US-0020) → `201`, and
     * the recording is analysed. Some audio fields without the others is a `400` naming them. A second is a
     * `409`. It is here and not in `coach.ts` because it may carry audio: a tool cannot send it, and its body is
     * larger than a coach post's.
     */
    scope.post('/coach/v1/recordings/:recordingId/reply', REPLY_ROUTE, async (request, reply) => {
      const auth = requireCapability(request, 'queue:work');
      const { recordingId } = request.params as { recordingId: string };
      const result = await recordings.postReply(ctx, recordingId, postReplySchema.parse(request.body));

      await audit.record(ctx, {
        principal: auth.principal,
        action: 'recording.reply.post',
        resource: `recording/${recordingId}`,
        meta: { transport: 'http' },
      });
      return reply.status(201).send(result);
    });

    /** The audio of one queued recording. A `404` once it has been deleted. */
    scope.get('/coach/v1/recordings/:recordingId/audio', async (request, reply) => {
      const auth = requireCapability(request, 'queue:work');
      const { recordingId } = request.params as { recordingId: string };
      const audio = await recordings.openQueuedAudio(ctx, recordingId);

      await audit.record(ctx, {
        principal: auth.principal,
        action: 'recording.audio.read',
        resource: `recording/${recordingId}`,
        meta: { transport: 'http' },
      });
      return sendAudio(reply, audio);
    });
  });
}

/** A person's voice is not cached by anything between the store and the one who asked. */
function sendAudio(reply: FastifyReply, audio: recordings.RecordingAudio) {
  return reply
    .header('content-type', audio.mediaType)
    .header('content-length', audio.bytes)
    .header('cache-control', 'private, no-store')
    .send(audio.stream);
}
