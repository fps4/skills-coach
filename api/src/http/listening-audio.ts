/**
 * The audio of a listening text: the learner's one route and the coach's two (US-0028, ADR-0035 §1, §4, §10).
 *
 * The audio arrives as the raw bytes, not as JSON: the body is the audio, its `Content-Type` says what it
 * is, and what making it cost is in the query. The queue's two routes — which the worker and a coach both
 * reach through `queue:work` — name the work and never the learner (`services/listening-audio.ts`).
 * The learner's route is scoped to the calling learner and takes no learner id.
 *
 * Kept in a plugin of its own so that the parser for audio bodies, and the one rule that turns a body past
 * the limit into a `400`, reach these routes and no others — the way `http/recordings.ts` does.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireCapability } from '../auth/plugin.js';
import { LISTENING_AUDIO_MAX_BYTES } from '../domain/listening-audio.js';
import { mediaTypeOf } from '../domain/recordings.js';
import type { Learner } from '../domain/types.js';
import * as audit from '../services/audit.js';
import * as learners from '../services/learners.js';
import * as listeningAudio from '../services/listening-audio.js';
import type { ServiceContext } from '../services/context.js';
import { invalid } from './errors.js';

/** What making the audio cost, beside it: all three absent, or `model` and `costUsd` at least. */
const costQuerySchema = z.object({
  model: z.string().trim().min(1).max(100).optional(),
  costUsd: z.coerce.number().nonnegative().optional(),
  audioSeconds: z.coerce.number().nonnegative().optional(),
});

function costOf(query: unknown): { model: string; costUsd: number; audioSeconds?: number } | undefined {
  const { model, costUsd, audioSeconds } = costQuerySchema.parse(query);
  if (model === undefined && costUsd === undefined && audioSeconds === undefined) return undefined;
  if (model === undefined || costUsd === undefined) {
    throw invalid('the cost of the audio is `model` and `costUsd`, with `audioSeconds` if it is known');
  }
  return { model, costUsd, ...(audioSeconds !== undefined ? { audioSeconds } : {}) };
}

export async function registerListeningAudioRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  const limitMb = LISTENING_AUDIO_MAX_BYTES / (1024 * 1024);

  await app.register(async (scope) => {
    // Every type reaches the handler as bytes, so a type that is not audio is the handler's `400` rather
    // than the framework's `415`. The bytes are never read past the limit: the framework stops there.
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: LISTENING_AUDIO_MAX_BYTES },
      (_request, body, done) => done(null, body),
    );

    // A body past the limit that was sent without a length (chunked) is a `413` from the framework once it
    // has read that far; here it is the same `400` as one that declared its length.
    scope.setErrorHandler((error, request, reply) => {
      if ((error as { code?: string }).code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply
          .status(400)
          .send({ error: { code: 'invalid_request', message: `the audio is at most ${limitMb} MB` } });
      }
      return app.errorHandler(error, request, reply);
    });

    const caller = async (request: FastifyRequest): Promise<Learner> => {
      const auth = requireCapability(request, 'lesson:read');
      return learners.resolveLearner(ctx, auth.principal);
    };

    // --- the learner's -------------------------------------------------------

    /** The audio of the learner's own listening text. Another's, and one whose audio has not arrived, are a `404`. */
    scope.get('/api/v1/reading/:articleId/audio', async (request, reply) => {
      const learner = await caller(request);
      const { articleId } = request.params as { articleId: string };
      const audio = await listeningAudio.openOwnAudio(ctx, learner.learnerId, articleId);
      return reply
        .header('content-type', audio.mediaType)
        .header('content-length', audio.bytes)
        .header('cache-control', 'private, no-cache')
        .send(audio.stream);
    });

    // --- the queue's: the worker's and a coach's -----------------------------

    /** Texts waiting for their audio, oldest first, each with the words and their language — and no learner. */
    scope.get('/coach/v1/listening-audio', async (request) => {
      requireCapability(request, 'queue:work');
      const query = z.object({ limit: z.coerce.number().int().positive().max(200).default(50) }).parse(request.query);
      return { requests: await listeningAudio.listQueue(ctx, query) };
    });

    /**
     * Post the audio of one request → `201 { audio }`. The body is the bytes; `?model&costUsd&audioSeconds`
     * say what making them cost. `400` for another media type, no audio or audio past the limit; `404` for
     * a request that is not there; `409` when the request already has its audio, or is being given it.
     */
    scope.post(
      '/coach/v1/listening-audio/:requestId',
      {
        bodyLimit: LISTENING_AUDIO_MAX_BYTES,
        onRequest: async (request) => {
          if (Number(request.headers['content-length'] ?? 0) > LISTENING_AUDIO_MAX_BYTES) {
            throw invalid(`the audio is at most ${limitMb} MB`);
          }
        },
      },
      async (request, reply) => {
        const auth = requireCapability(request, 'queue:work');
        const { requestId } = request.params as { requestId: string };
        const stored = await listeningAudio.storeAudio(ctx, requestId, {
          mediaType: mediaTypeOf(request.headers['content-type']),
          audio: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
          usage: costOf(request.query),
        });
        await audit.record(ctx, {
          principal: auth.principal,
          action: 'listening-audio.store',
          resource: `listening-audio/${requestId}`,
          meta: { transport: 'http' },
        });
        return reply.status(201).send({ audio: stored });
      },
    );
  });
}
