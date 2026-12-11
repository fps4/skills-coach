/**
 * Recordings: a learner's spoken answer, stored, queued, and deleted thirty days after it is analysed
 * (ADR-0035 §4 step 1, §8, §9).
 *
 * The audio is a file in the `recordings` GridFS bucket of the one MongoDB (ADR-0003), named by the
 * recording's own id and carrying no metadata of its own — nothing in the bucket says whose it is.
 * What it is, and whose, is the `recordings` document beside it. Nothing here judges or transcribes
 * the audio (ADR-0001): it waits as `pending` until the worker has analysed it, which `markAnalysed`
 * records, and thirty days later `deleteExpiredAudio` removes the bytes and leaves the document, so
 * the transcript and correction that hang off it stay.
 *
 * **What the queue hands out is the work, never the learner.** An item carries the prompt, the skill's
 * fine error categories and the learner's domain profile, and no learner id, name or email. It carries
 * no lesson or article id either: those embed a hash of the owner (`context.ts`), so they are derived
 * from the learner. The id of a recording is a random uuid, opaque to the one holding it.
 */

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { invalid, notFound } from '../http/errors.js';
import { fineCategoriesOf, type ResolvedFineCategory } from '../domain/fine-categories.js';
import { pickBody } from '../domain/reading.js';
import {
  ARCHIVE_AUDIO_MAX_BYTES,
  archiveRecordingSchema,
  checkKeptAudio,
  checkRecording,
  keepUntil,
  retentionCutoff,
  unanalysedCutoff,
  unanalysedKeepUntil,
  type ArchiveRecording,
  type RecordingPrompt,
  type RecordingStatus,
} from '../domain/recordings.js';
import type { LearnerProfile } from '../domain/types.js';
import type { RecordingDoc } from '../db/collections.js';
import { getLessonFor, getPack } from './content.js';
import { newEventId, type ServiceContext } from './context.js';
import * as usage from './usage.js';

export const BUCKET_NAME = 'recordings';

/** The bucket the audio is kept in. Cheap to make, so a call makes its own. */
export const recordingBucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: BUCKET_NAME });

// ---------------------------------------------------------------------------
// The learner's side
// ---------------------------------------------------------------------------

/** A recording as its learner reads it. */
export interface Recording {
  recordingId: string;
  prompt: RecordingPrompt;
  status: RecordingStatus;
  mediaType: string;
  bytes: number;
  durationSeconds: number;
  createdAt: Date;
  analysedAt: Date | null;
  /** Whether the audio is still held. False once deleted: the recording then reads as no longer kept. */
  audioKept: boolean;
  /**
   * When the audio will be deleted while it is kept: thirty days after the analysis, and until there is
   * one, the backstop's day (`RECORDING_UNANALYSED_KEEP_DAYS` after it was made).
   */
  keptUntil: Date | null;
  audioDeletedAt: Date | null;
  /** Whether it waits on the weekly model limit, so the page can say why nothing has come (ADR-0035 §7). */
  waitsForWeeklyLimit: boolean;
}

const toRecording = (doc: RecordingDoc, waitsForWeeklyLimit: boolean, unanalysedKeepDays: number): Recording => ({
  recordingId: doc._id,
  prompt: doc.prompt,
  status: doc.status,
  mediaType: doc.mediaType,
  bytes: doc.bytes,
  durationSeconds: doc.durationSeconds,
  createdAt: doc.createdAt,
  analysedAt: doc.analysedAt ?? null,
  audioKept: doc.audioKept,
  keptUntil: !doc.audioKept
    ? null
    : doc.analysedAt
      ? keepUntil(doc.analysedAt)
      : unanalysedKeepUntil(doc.createdAt, unanalysedKeepDays),
  audioDeletedAt: doc.audioDeletedAt ?? null,
  waitsForWeeklyLimit,
});

export interface RecordingInput {
  prompt:
    | { kind: 'lesson'; lessonId: string; sectionId: string }
    | { kind: 'article'; articleId: string; questionId: string };
  mediaType: string | null;
  durationSeconds: number;
  audio: Buffer;
}

/**
 * Store a recording and queue it as pending.
 *
 * The prompt is found by `{ _id, learnerId }` — a lesson through its block's owner — so another
 * learner's lesson or article is a 404 and never a hint that it exists. A section that is not a
 * speaking prompt, and an article question that does not exist, are a 400, as an unknown question is
 * for a written answer. The audio goes in before the document, and goes out again if the document
 * cannot be written, so a failed request leaves nothing behind.
 */
export async function storeRecording(
  ctx: ServiceContext,
  learnerId: string,
  input: RecordingInput,
): Promise<Recording> {
  const problems = checkRecording({
    mediaType: input.mediaType,
    bytes: input.audio.length,
    durationSeconds: input.durationSeconds,
  });
  if (problems.length > 0) throw invalid(problems.join('; '), { problems });

  const resolved = await resolvePrompt(ctx, learnerId, input.prompt);

  // What one learner may hold as kept audio. A person's voice is not stored without a bound.
  const held = await keptAudioOf(ctx, learnerId);
  const { maxCount, maxKeptBytes } = {
    maxCount: ctx.config.recordings.maxKeptCount,
    maxKeptBytes: ctx.config.recordings.maxKeptBytes,
  };
  const refusal = checkKeptAudio(held, input.audio.length, { maxCount, maxBytes: maxKeptBytes });
  if (refusal) throw invalid(refusal, { kept: held });

  const id = newEventId();
  const fileId = new ObjectId();
  const doc: RecordingDoc = {
    _id: id,
    learnerId,
    packId: resolved.packId,
    prompt: input.prompt,
    promptText: resolved.text,
    ...(resolved.requirements?.length ? { requirements: resolved.requirements } : {}),
    fileId,
    mediaType: input.mediaType as string,
    bytes: input.audio.length,
    durationSeconds: input.durationSeconds,
    status: 'pending',
    createdAt: ctx.now(),
    audioKept: true,
  };

  const bucket = recordingBucket(ctx.store.db);
  await pipeline(Readable.from([input.audio]), bucket.openUploadStreamWithId(fileId, id));
  try {
    await ctx.store.collections.recordings.insertOne(doc);
  } catch (error) {
    await bucket.delete(fileId).catch(() => undefined);
    throw error;
  }
  return toRecording(doc, false, ctx.config.recordings.unanalysedKeepDays);
}

/** How many recordings this learner has whose audio is kept, and how many bytes that is. */
async function keptAudioOf(ctx: ServiceContext, learnerId: string): Promise<{ count: number; bytes: number }> {
  const [row] = await ctx.store.collections.recordings
    .aggregate<{ count: number; bytes: number }>([
      { $match: { learnerId, audioKept: true } },
      { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$bytes' } } },
    ])
    .toArray();
  return { count: row?.count ?? 0, bytes: row?.bytes ?? 0 };
}

async function resolvePrompt(
  ctx: ServiceContext,
  learnerId: string,
  prompt: RecordingInput['prompt'],
): Promise<{ packId: string; text: string; requirements?: string[] }> {
  if (prompt.kind === 'lesson') {
    const lesson = await getLessonFor(ctx, prompt.lessonId, learnerId);
    const section = lesson.sections.find((candidate) => candidate.id === prompt.sectionId);
    if (!section || section.kind !== 'speak')
      throw invalid(`lesson ${prompt.lessonId} has no speaking prompt ${prompt.sectionId}`);
    return { packId: lesson.packId, text: section.prompt, requirements: section.requirements };
  }

  const article = await ctx.store.collections.articles.findOne({ _id: prompt.articleId, learnerId });
  if (!article) throw notFound(`article ${prompt.articleId}`);
  const question = (article.questions ?? []).find((candidate) => candidate.id === prompt.questionId);
  if (!question) throw invalid(`this article has no question ${prompt.questionId}`);
  return { packId: article.packId, text: question.prompt };
}

/** One of this learner's recordings. Another's, or none, is a 404. */
export async function getRecording(ctx: ServiceContext, learnerId: string, recordingId: string): Promise<Recording> {
  const doc = await ownDoc(ctx, learnerId, recordingId);
  const waits = doc.status === 'pending' && (await usage.overLimit(ctx, learnerId));
  return toRecording(doc, waits, ctx.config.recordings.unanalysedKeepDays);
}

async function ownDoc(ctx: ServiceContext, learnerId: string, recordingId: string): Promise<RecordingDoc> {
  const doc = await ctx.store.collections.recordings.findOne({ _id: recordingId, learnerId });
  if (!doc) throw notFound(`recording ${recordingId}`);
  return doc;
}

export interface RecordingAudio {
  mediaType: string;
  bytes: number;
  stream: Readable;
}

function openAudio(ctx: ServiceContext, doc: RecordingDoc): RecordingAudio {
  // Deleted audio is gone for everyone: the document stays, the bytes do not.
  if (!doc.audioKept) throw notFound(`audio of recording ${doc._id}`);
  return {
    mediaType: doc.mediaType,
    bytes: doc.bytes,
    stream: recordingBucket(ctx.store.db).openDownloadStream(doc.fileId),
  };
}

/**
 * The audio of one of this learner's recordings. Another's is a 404, and so is one whose audio has
 * been deleted: there is nothing left to hand over.
 */
export async function openOwnAudio(
  ctx: ServiceContext,
  learnerId: string,
  recordingId: string,
): Promise<RecordingAudio> {
  return openAudio(ctx, await ownDoc(ctx, learnerId, recordingId));
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/** One recording as the worker or a coach reads it: the work, and nothing about who spoke. */
export interface QueuedRecording {
  recordingId: string;
  status: RecordingStatus;
  createdAt: Date;
  mediaType: string;
  bytes: number;
  durationSeconds: number;
  /** The language the skill is taught in, and so the language the answer is spoken in. */
  contentLanguage: string;
  prompt: { text: string; requirements: string[] };
  /** The article a question is asked on, when the prompt is one, so the answer can be read against it. */
  article: { title: string; language: string; text: string } | null;
  /** The skill's fine error categories — what a correction names. Every family's `.other` included. */
  fineCategories: ResolvedFineCategory[];
  /** The learner's working world, so the correction can be written for it. Null when they gave none. */
  profile: LearnerProfile | null;
}

/**
 * Recordings in the queue whose audio is still kept, oldest first so nothing starves. A learner past
 * the weekly model limit has none in it; they stay pending and are listed again once the week turns
 * (ADR-0035 §7).
 */
export async function listQueue(
  ctx: ServiceContext,
  { status = 'pending', limit = 50 }: { status?: RecordingStatus; limit?: number } = {},
): Promise<QueuedRecording[]> {
  const c = ctx.store.collections;
  const held = await usage.heldLearners(ctx);
  const wanted = Math.min(Math.max(limit, 1), 200);
  const cursor = c.recordings
    .find({ status, audioKept: true, ...(held.length > 0 ? { learnerId: { $nin: held } } : {}) })
    .sort({ createdAt: 1 });

  const packs = new Map<string, Awaited<ReturnType<typeof getPack>> | null>();
  const queued: QueuedRecording[] = [];
  // Read on until `limit` items are filled: one that is skipped must not use up a place.
  for await (const doc of cursor) {
    if (!packs.has(doc.packId)) packs.set(doc.packId, await getPack(ctx, doc.packId).catch(() => null));
    const pack = packs.get(doc.packId);
    // The skill is gone; there is nothing left to correct against.
    if (!pack) continue;

    let article: QueuedRecording['article'] = null;
    if (doc.prompt.kind === 'article') {
      const found = await c.articles.findOne({ _id: doc.prompt.articleId });
      const picked = found ? pickBody(found.bodies, pack.contentLanguage, pack.contentLanguage) : null;
      if (picked) article = { title: picked.body.title, language: picked.body.language, text: picked.body.body };
    }

    const learner = await c.learners.findOne({ _id: doc.learnerId }, { projection: { profile: 1 } });
    queued.push({
      recordingId: doc._id,
      status: doc.status,
      createdAt: doc.createdAt,
      mediaType: doc.mediaType,
      bytes: doc.bytes,
      durationSeconds: doc.durationSeconds,
      contentLanguage: pack.contentLanguage,
      prompt: { text: doc.promptText, requirements: doc.requirements ?? [] },
      article,
      fineCategories: fineCategoriesOf(pack),
      profile: learner?.profile ?? null,
    });
    if (queued.length >= wanted) break;
  }
  return queued;
}

/** The audio of a recording in the queue, for the worker or a coach. A 404 once it is deleted. */
export async function openQueuedAudio(ctx: ServiceContext, recordingId: string): Promise<RecordingAudio> {
  const doc = await ctx.store.collections.recordings.findOne({ _id: recordingId });
  if (!doc) throw notFound(`recording ${recordingId}`);
  return openAudio(ctx, doc);
}

// ---------------------------------------------------------------------------
// Analysis, and thirty days after it
// ---------------------------------------------------------------------------

/**
 * Record that a recording has been analysed, which starts its thirty days (ADR-0035 §9). Called by
 * the posts that finish an analysis — the transcript and the correction (US-0022) — never by a route
 * of its own. Marking one already analysed leaves its first instant standing, as a second correction
 * leaves the first.
 */
export async function markAnalysed(ctx: ServiceContext, recordingId: string): Promise<void> {
  const result = await ctx.store.collections.recordings.updateOne(
    { _id: recordingId, status: 'pending' },
    { $set: { status: 'analysed', analysedAt: ctx.now() } },
  );
  if (
    result.matchedCount === 0 &&
    !(await ctx.store.collections.recordings.findOne({ _id: recordingId }, { projection: { _id: 1 } }))
  ) {
    throw notFound(`recording ${recordingId}`);
  }
}

/**
 * Delete the audio that is due, and say each recording holding it no longer does.
 *
 * Due is: analysed thirty days before `now` or earlier (ADR-0035 §9); or never analysed and made
 * `RECORDING_UNANALYSED_KEEP_DAYS` before `now` or earlier (default 90) — a backstop, so a worker that
 * never comes does not leave a voice stored without end. The bytes go first and the document is marked
 * after, so a run cut short leaves a recording still saying it is kept, which the next run finishes — a
 * file already gone is no error. Everything else of the recording stays, which is where its transcript
 * and correction are read from.
 *
 * Run daily by `createAudioRetention`; `now` is passed in so a test can stand on any day.
 */
export async function deleteExpiredAudio(ctx: ServiceContext, now: Date = ctx.now()): Promise<{ deleted: number }> {
  const c = ctx.store.collections;
  const bucket = recordingBucket(ctx.store.db);
  const staleBefore = unanalysedCutoff(now, ctx.config.recordings.unanalysedKeepDays);
  const due = [
    { audioKept: true, status: 'analysed' as const, analysedAt: { $lte: retentionCutoff(now) } },
    { audioKept: true, status: 'pending' as const, createdAt: { $lte: staleBefore } },
  ];
  let deleted = 0;
  for (const filter of due) {
    for (;;) {
      const docs = await c.recordings.find(filter).limit(100).toArray();
      if (docs.length === 0) break;
      for (const doc of docs) {
        await bucket.delete(doc.fileId).catch((error: unknown) => {
          // The driver says "File not found for id …" when the bytes are already gone.
          if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
        });
        await c.recordings.updateOne({ _id: doc._id }, { $set: { audioKept: false, audioDeletedAt: now } });
        deleted += 1;
      }
    }
  }
  return { deleted };
}

/**
 * Delete every recording of a pack, audio and all — for a pack removed with everyone's history in it
 * (`services/pack-removal.ts`). Re-runnable: a second run finds nothing.
 */
export async function deleteRecordingsOfPack(ctx: ServiceContext, packId: string): Promise<number> {
  const c = ctx.store.collections;
  const bucket = recordingBucket(ctx.store.db);
  const docs = await c.recordings.find({ packId }, { projection: { fileId: 1, audioKept: 1 } }).toArray();
  for (const doc of docs) {
    await bucket.delete(doc.fileId).catch((error: unknown) => {
      if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
    });
  }
  return (await c.recordings.deleteMany({ packId })).deletedCount;
}

export interface AudioRetention {
  start(): void;
  stop(): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The daily clean-up (ADR-0035 §9), run on a timer inside the api as the search index's rebuild is.
 * With `runAtStart` it also runs once when the process starts, so a deployment that was down over the
 * day it was due catches up at once rather than a day later. A failed run is logged and tried again
 * at the next one; the timer never keeps the process alive.
 */
export function createAudioRetention(options: {
  ctx: ServiceContext;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
  runAtStart: boolean;
  everyMs?: number;
}): AudioRetention {
  const { ctx, log, runAtStart, everyMs = DAY_MS } = options;
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const { deleted } = await deleteExpiredAudio(ctx);
      if (deleted > 0) log.info({ deleted }, 'recordings: expired audio deleted');
    } catch (error) {
      log.error({ err: error }, 'recordings: clean-up failed; the next run tries again');
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => void run(), everyMs);
      timer.unref();
      if (runAtStart) void run();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

// ---------------------------------------------------------------------------
// The archive
// ---------------------------------------------------------------------------

/**
 * A learner's recordings for their archive (ADR-0020). By default each entry is the record without its
 * bytes: `audio: null`, and `audioKept` saying whether the runtime still holds the audio, so a file of
 * a few kilobytes says what there is. With `withAudio` the base64 audio of the ones still kept is in
 * the file, up to {@link ARCHIVE_AUDIO_MAX_BYTES} in all, oldest first; one past that is left out as
 * it is by default. Such a file can be larger than an import takes. The prompt is a reference (a
 * section or a question id), never the pack's words.
 */
export async function archiveRecordings(
  ctx: ServiceContext,
  learnerId: string,
  { withAudio = false }: { withAudio?: boolean } = {},
): Promise<ArchiveRecording[]> {
  const docs = await ctx.store.collections.recordings.find({ learnerId }).sort({ createdAt: 1 }).toArray();
  const bucket = recordingBucket(ctx.store.db);
  const entries: ArchiveRecording[] = [];
  let carried = 0;
  for (const doc of docs) {
    let audio: string | null = null;
    if (withAudio && doc.audioKept && carried + doc.bytes <= ARCHIVE_AUDIO_MAX_BYTES) {
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of bucket.openDownloadStream(doc.fileId)) chunks.push(chunk as Buffer);
        audio = Buffer.concat(chunks).toString('base64');
        carried += doc.bytes;
      } catch {
        // The file is not there (a clean-up cut short, or a restore of the database without it): the
        // entry says so rather than fail the whole archive.
        audio = null;
      }
    }
    entries.push(
      archiveRecordingSchema.parse({
        id: doc._id,
        prompt: {
          kind: doc.prompt.kind,
          ref: doc.prompt.kind === 'lesson' ? doc.prompt.sectionId : doc.prompt.questionId,
        },
        mediaType: doc.mediaType,
        durationSeconds: doc.durationSeconds,
        status: doc.status,
        createdAt: doc.createdAt,
        ...(doc.analysedAt ? { analysedAt: doc.analysedAt } : {}),
        audio,
        audioKept: doc.audioKept,
        ...(doc.audioDeletedAt ? { audioDeletedAt: doc.audioDeletedAt } : {}),
      }),
    );
  }
  return entries;
}
