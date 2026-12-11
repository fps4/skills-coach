/**
 * The audio of a listening text: queued once, posted through the coach API, kept, and served
 * (US-0028, ADR-0035 §1, §4, §8, §10).
 *
 * The runtime makes no audio and calls no speech service (ADR-0001). Loading a listening text queues one
 * request for its audio; the worker, or a coach, speaks the text and posts the bytes; the runtime keeps
 * them in the `listening-audio` GridFS bucket of the one MongoDB (ADR-0003) and serves them to the text's
 * learner. They are kept as long as the text is: nothing here expires them, and removing the article or
 * its pack removes them.
 *
 * **What the queue hands out is the text to speak, never the learner.** An item is a random request id,
 * the words, their language and their length. No learner id, name or email, and no article id either:
 * that embeds a hash of the owner (`context.ts`). A learner past the weekly limit has no item in it.
 *
 * **Once per wording.** A request is keyed by a digest of the words (`domain/listening-audio.ts`), unique
 * with its article, so a re-load with the same words asks for nothing and two loads at once ask once.
 * Changed words ask again; the old audio is served until the new arrives, and replaced then. A post is
 * accepted once per request: the request is claimed atomically before a byte is stored, so a second post,
 * also one at the same moment, is a `409`.
 */

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { conflict, invalid, notFound } from '../http/errors.js';
import { checkListeningAudio, decideOnLoad, spokenTextOf, wordingDigest } from '../domain/listening-audio.js';
import { usageSchema } from '../domain/schemas.js';
import type { ArticleMode } from '../domain/listening.js';
import type { ArticleBody, McqPayload } from '../domain/types.js';
import type { ListeningAudioDoc } from '../db/collections.js';
import { listeningItemId } from './listening.js';
import { newEventId, type ServiceContext } from './context.js';
import * as usage from './usage.js';

export const LISTENING_BUCKET_NAME = 'listening-audio';

/** The bucket the audio is kept in. Cheap to make, so a call makes its own. */
export const listeningBucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: LISTENING_BUCKET_NAME });

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number }).code === 11000;

/** Delete a file from the bucket; one already gone is no error. */
async function deleteFile(ctx: ServiceContext, fileId: ObjectId): Promise<void> {
  await listeningBucket(ctx.store.db)
    .delete(fileId)
    .catch((error: unknown) => {
      // The driver says "File not found for id …" when the bytes are already gone.
      if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
    });
}

/** Delete requests and the audio they hold. */
async function discard(ctx: ServiceContext, docs: ListeningAudioDoc[]): Promise<void> {
  for (const doc of docs) {
    if (doc.fileId) await deleteFile(ctx, doc.fileId);
  }
  if (docs.length > 0) {
    await ctx.store.collections.listeningAudio.deleteMany({ _id: { $in: docs.map((doc) => doc._id) } });
  }
}

// ---------------------------------------------------------------------------
// On load
// ---------------------------------------------------------------------------

export interface AudioOnLoad {
  packId: string;
  learnerId: string;
  articleId: string;
  mode: ArticleMode;
  bodies: ArticleBody[];
  contentLanguage: string;
}

/**
 * Bring an article's requests in step with the article as loaded: one waiting request for words that
 * have no audio and none waiting, the request for other words dropped, and everything taken away once
 * the article is not a listening text any more. The old audio is kept until the new arrives.
 */
export async function syncOnLoad(ctx: ServiceContext, input: AudioOnLoad): Promise<void> {
  const c = ctx.store.collections.listeningAudio;
  const spoken = input.mode === 'listen' ? spokenTextOf(input.bodies, input.contentLanguage) : null;
  const digest = spoken ? wordingDigest(spoken) : null;

  const held = await c.find({ articleId: input.articleId }).sort({ createdAt: -1 }).toArray();
  const ready = held.find((doc) => doc.status === 'ready');
  const waiting = held.find((doc) => doc.status !== 'ready');
  const decision = decideOnLoad({
    mode: input.mode,
    digest,
    ready: ready?.digest ?? null,
    pending: waiting?.digest ?? null,
  });

  if (decision.clear) {
    await discard(ctx, held);
    return;
  }
  if (decision.dropPending) {
    await c.deleteMany({ articleId: input.articleId, status: 'pending', digest: { $ne: digest as string } });
  }
  if (!decision.queue || !spoken || digest === null) return;

  try {
    await c.insertOne({
      _id: newEventId(),
      learnerId: input.learnerId,
      packId: input.packId,
      articleId: input.articleId,
      digest,
      text: spoken.text,
      language: spoken.language,
      status: 'pending',
      createdAt: ctx.now(),
    });
  } catch (error) {
    // Another load of the same words asked between the read and the write; it is the same request.
    if (!isDuplicateKey(error)) throw error;
  }
}

/** Take an article's requests and audio away, with the article. */
export async function removeForArticle(ctx: ServiceContext, articleId: string): Promise<void> {
  await discard(ctx, await ctx.store.collections.listeningAudio.find({ articleId }).toArray());
}

/** Take every request and audio of a pack away, for a pack removed with everyone's history in it. Re-runnable. */
export async function removeForPack(ctx: ServiceContext, packId: string): Promise<number> {
  const docs = await ctx.store.collections.listeningAudio.find({ packId }).toArray();
  await discard(ctx, docs);
  return docs.length;
}

// ---------------------------------------------------------------------------
// The learner's side
// ---------------------------------------------------------------------------

/** The articles of this learner in a pack whose audio has arrived. */
export async function readyArticleIds(ctx: ServiceContext, learnerId: string, packId: string): Promise<Set<string>> {
  const ids = await ctx.store.collections.listeningAudio.distinct('articleId', {
    learnerId,
    packId,
    status: 'ready',
  });
  return new Set(ids);
}

/** Whether the audio of one of this learner's articles has arrived. */
export async function hasAudio(ctx: ServiceContext, learnerId: string, articleId: string): Promise<boolean> {
  return (
    (await ctx.store.collections.listeningAudio.countDocuments(
      { learnerId, articleId, status: 'ready' },
      { limit: 1 },
    )) > 0
  );
}

export interface ListeningAudio {
  mediaType: string;
  bytes: number;
  stream: Readable;
}

/**
 * The audio of one of this learner's listening texts. Another's text, a text that is not for listening
 * and a text whose audio has not arrived are each a `404`: there is nothing to hand over.
 */
export async function openOwnAudio(ctx: ServiceContext, learnerId: string, articleId: string): Promise<ListeningAudio> {
  const article = await ctx.store.collections.articles.findOne(
    { _id: articleId, learnerId },
    { projection: { mode: 1 } },
  );
  if (!article || article.mode !== 'listen') throw notFound(`audio of article ${articleId}`);
  const [doc] = await ctx.store.collections.listeningAudio
    .find({ articleId, learnerId, status: 'ready' })
    .sort({ createdAt: -1 })
    .limit(1)
    .toArray();
  if (!doc?.fileId) throw notFound(`audio of article ${articleId}`);
  return {
    mediaType: doc.mediaType as string,
    bytes: doc.bytes as number,
    stream: listeningBucket(ctx.store.db).openDownloadStream(doc.fileId),
  };
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/** One request as the worker or a coach reads it: the words to speak, and nothing about who will hear them. */
export interface QueuedListeningAudio {
  requestId: string;
  createdAt: Date;
  text: string;
  /** The language the text is in: the skill's content language. */
  contentLanguage: string;
  characters: number;
}

/**
 * Requests waiting for audio, oldest first so nothing starves. A learner past the weekly model limit has
 * none in it; theirs wait and are listed once the week turns (ADR-0035 §7).
 */
export async function listQueue(
  ctx: ServiceContext,
  { limit = 50 }: { limit?: number } = {},
): Promise<QueuedListeningAudio[]> {
  const held = await usage.heldLearners(ctx);
  const docs = await ctx.store.collections.listeningAudio
    .find({ status: 'pending', ...(held.length > 0 ? { learnerId: { $nin: held } } : {}) })
    .sort({ createdAt: 1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .toArray();
  return docs.map((doc) => ({
    requestId: doc._id,
    createdAt: doc.createdAt,
    text: doc.text,
    contentLanguage: doc.language,
    characters: doc.text.length,
  }));
}

export interface ListeningAudioInput {
  mediaType: string | null;
  audio: Buffer;
  /** What making it cost, worked out by whoever made it; filed against the learner it was made for. */
  usage?: unknown;
}

/**
 * Keep the audio of a request and offer the text to its learner.
 *
 * Refused before the request is touched when the type or size is wrong. A request takes audio once: it
 * is claimed (`pending` → `receiving`) in one atomic update before the bytes are written, so of two
 * posts at once one wins and the other is a `409`, and a request already holding audio is a `409` too.
 * A write that fails gives the claim back, so the post can be made again. When the audio is in, the
 * article's older audio is replaced.
 */
export async function storeAudio(
  ctx: ServiceContext,
  requestId: string,
  input: ListeningAudioInput,
): Promise<{ requestId: string; mediaType: string; bytes: number }> {
  const problems = checkListeningAudio({ mediaType: input.mediaType, bytes: input.audio.length });
  if (problems.length > 0) throw invalid(problems.join('; '), { problems });
  const cost = input.usage === undefined ? undefined : usageSchema.parse(input.usage);

  const c = ctx.store.collections.listeningAudio;
  const claimed = await c.findOneAndUpdate({ _id: requestId, status: 'pending' }, { $set: { status: 'receiving' } });
  if (!claimed) {
    if (await c.findOne({ _id: requestId }, { projection: { _id: 1 } })) {
      throw conflict(`request ${requestId} has its audio, or is being given it`);
    }
    throw notFound(`audio request ${requestId}`);
  }

  const fileId = new ObjectId();
  const bucket = listeningBucket(ctx.store.db);
  try {
    await pipeline(Readable.from([input.audio]), bucket.openUploadStreamWithId(fileId, requestId));
    const stored = await c.updateOne(
      { _id: requestId, status: 'receiving' },
      {
        $set: {
          status: 'ready',
          fileId,
          mediaType: input.mediaType as string,
          bytes: input.audio.length,
          storedAt: ctx.now(),
        },
      },
    );
    // The article, or its pack, was removed while the bytes were arriving.
    if (stored.matchedCount === 0) throw notFound(`audio request ${requestId}`);
  } catch (error) {
    await deleteFile(ctx, fileId).catch(() => undefined);
    await c.updateOne({ _id: requestId, status: 'receiving' }, { $set: { status: 'pending' } }).catch(() => undefined);
    throw error;
  }

  // Of the audio an article holds, the newest request's stays; the older is replaced.
  const ready = await c.find({ articleId: claimed.articleId, status: 'ready' }).sort({ createdAt: -1 }).toArray();
  await discard(ctx, ready.slice(1));

  if (cost) await usage.recordUsage(ctx, claimed.learnerId, cost, { kind: 'listening-audio', id: requestId });
  return { requestId, mediaType: input.mediaType as string, bytes: input.audio.length };
}

// ---------------------------------------------------------------------------
// The questions wait for the audio
// ---------------------------------------------------------------------------

/**
 * The ids of this learner's listening questions that are not to be offered yet: those of a listening
 * text whose audio has never arrived. Derived on every read from the articles and the audio, never kept.
 * A text whose audio is being made again after its wording changed still has the old audio, which still
 * plays, so its questions — the ones the load left it with — stay offered until the new arrives (US-0028).
 * An item two texts both ask is withheld only while neither has audio.
 */
export async function withheldQuestionIds(ctx: ServiceContext, learnerId: string): Promise<Set<string>> {
  const c = ctx.store.collections;
  const articles = await c.articles
    .find({ learnerId, mode: 'listen' })
    .project<{ _id: string; packId: string; listeningQuestions?: McqPayload[] }>({
      packId: 1,
      listeningQuestions: 1,
    })
    .toArray();
  if (articles.length === 0) return new Set();

  const ready = new Set(await c.listeningAudio.distinct('articleId', { learnerId, status: 'ready' }));
  const idsOf = (article: (typeof articles)[number]): string[] =>
    (article.listeningQuestions ?? []).map((payload) => listeningItemId(article.packId, learnerId, payload));
  const offered = new Set(articles.filter((article) => ready.has(article._id)).flatMap(idsOf));
  return new Set(
    articles
      .filter((article) => !ready.has(article._id))
      .flatMap(idsOf)
      .filter((id) => !offered.has(id)),
  );
}

/** The message a learner is given for a question whose text has no audio yet. */
export const AUDIO_PREPARING =
  'the audio of this listening text is being prepared; its questions open when it is ready';

/** Refuse an attempt at a listening question whose audio is still being prepared (`409`). */
export async function assertQuestionOffered(
  ctx: ServiceContext,
  learnerId: string,
  drillItemId: string,
): Promise<void> {
  if ((await withheldQuestionIds(ctx, learnerId)).has(drillItemId)) throw conflict(AUDIO_PREPARING);
}
