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
 *
 * **What the worker posts back, and what it is answered with.** Three posts, in order (ADR-0035 §4 steps
 * 2–4): the transcript, its correction, and a short spoken reply. Each is stored once — a second is a
 * `409` and the first stands, also when two arrive at once — and each carries the cost of making it,
 * filed against the learner by `usage.ts`. The correction goes through the same `correctPiece` a written
 * answer's does, so its mistakes are counted on their fine categories and ask for drills as writing's do
 * (ADR-0036 §9); its slips are kept as said and counted nowhere. What a post is answered with is the
 * least it can be: no transcript, no correction's items, no learner, nothing derived from one.
 */

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { conflict, invalid, notFound } from '../http/errors.js';
import { fineCategoriesOf, type ResolvedFineCategory } from '../domain/fine-categories.js';
import { pickBody } from '../domain/reading.js';
import {
  postReplySchema,
  postSpokenCorrectionSchema,
  postTranscriptSchema,
  type PostReplyInput,
  type PostSpokenCorrectionInput,
  type PostTranscriptInput,
} from '../domain/schemas.js';
import {
  ARCHIVE_AUDIO_MAX_BYTES,
  checkReplyAudio,
  splitSpokenItems,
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
import type { Correction, CorrectionItem, LearnerProfile } from '../domain/types.js';
import type { RecordingDoc, RecordingReply } from '../db/collections.js';
import { getBlock, getLesson, getLessonFor, getPack } from './content.js';
import { correctPiece } from './corrections.js';
import { newEventId, type ServiceContext } from './context.js';
import { wordsOfPiece } from './fine-categories.js';
import { currentBlockPlace } from './submissions.js';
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
  /** What was said, once the worker has posted it: the learner reads it at once. */
  transcript: { text: string; at: Date } | null;
  /** The correction of the transcript: its mistakes, and its slips marked apart. Null until posted. */
  correction: SpokenCorrection | null;
  /**
   * The short reply: its text, whether it has audio at all (`hasAudio` — a reply posted as text alone has
   * none, US-0020), and whether that audio can still be played (`audioKept`: it goes with the recording's).
   */
  reply: {
    text: string;
    hasAudio: boolean;
    mediaType: string | null;
    durationSeconds: number | null;
    at: Date;
    audioKept: boolean;
  } | null;
}

/** A transcript's correction as its learner reads it — the cost and who made it are not theirs to see. */
export interface SpokenCorrection {
  correctionId: string;
  items: CorrectionItem[];
  slips: { original: string; explanation?: string }[];
  categoryTally: Record<string, number>;
  ratings?: Correction['ratings'];
  note?: string;
  at: Date;
}

const toSpokenCorrection = (correction: Correction): SpokenCorrection => ({
  correctionId: correction.correctionId,
  items: correction.items,
  slips: correction.slips ?? [],
  categoryTally: correction.categoryTally,
  ...(correction.ratings ? { ratings: correction.ratings } : {}),
  ...(correction.note ? { note: correction.note } : {}),
  at: correction.at,
});

const toRecording = (
  doc: RecordingDoc,
  waitsForWeeklyLimit: boolean,
  unanalysedKeepDays: number,
  correction: Correction | null = null,
): Recording => ({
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
  transcript: doc.transcript ?? null,
  correction: correction ? toSpokenCorrection(correction) : null,
  reply: doc.reply
    ? {
        text: doc.reply.text,
        hasAudio: doc.reply.fileId !== undefined,
        mediaType: doc.reply.mediaType ?? null,
        durationSeconds: doc.reply.durationSeconds ?? null,
        at: doc.reply.at,
        audioKept: doc.reply.fileId !== undefined && doc.audioKept,
      }
    : null,
});

export interface RecordingInput {
  prompt:
    | { kind: 'lesson'; lessonId: string; sectionId: string }
    | { kind: 'article'; articleId: string; questionId: string };
  mediaType: string | null;
  durationSeconds: number;
  audio: Buffer;
  /** A practice exam's sitting names the recording before it is stored, so the sitting can be told first (US-0036). */
  recordingId?: string;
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

  const id = input.recordingId ?? newEventId();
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
  const correction = doc.correctedAt
    ? await ctx.store.collections.corrections.findOne({ submissionId: doc._id })
    : null;
  return toRecording(
    doc,
    waits,
    ctx.config.recordings.unanalysedKeepDays,
    correction ? { ...correction, correctionId: correction._id } : null,
  );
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

/**
 * The audio of the reply to one of this learner's recordings. Another's is a `404`, and so is a
 * recording with no reply yet or whose audio has been deleted.
 */
export async function openOwnReplyAudio(
  ctx: ServiceContext,
  learnerId: string,
  recordingId: string,
): Promise<RecordingAudio> {
  const doc = await ownDoc(ctx, learnerId, recordingId);
  const { reply } = doc;
  // A reply posted as text alone has no file: nothing to play.
  if (!reply || !doc.audioKept || !reply.fileId || !reply.mediaType || reply.bytes === undefined) {
    throw notFound(`audio of the reply to recording ${recordingId}`);
  }
  return {
    mediaType: reply.mediaType,
    bytes: reply.bytes,
    stream: recordingBucket(ctx.store.db).openDownloadStream(reply.fileId),
  };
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
  /**
   * Where the worker has got to, so it picks up where it left off and posts nothing twice: the
   * transcript once posted (the work its correction and reply are made from), and whether each of the
   * other two has been.
   */
  transcript: string | null;
  corrected: boolean;
  replied: boolean;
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
      transcript: doc.transcript?.text ?? null,
      corrected: doc.correctedAt !== undefined,
      replied: doc.reply !== undefined,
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
// What the worker posts: the transcript, its correction, a reply (ADR-0035 §4 steps 2-4)
// ---------------------------------------------------------------------------

/** What posting a transcript answers: that it was stored. The words are not echoed back. */
export interface PostedTranscript {
  recordingId: string;
  stored: 'transcript';
  at: Date;
}

/** What posting a correction answers: that it was stored, and the counts of its mistakes by category. */
export interface PostedSpokenCorrection {
  recordingId: string;
  stored: 'correction';
  correctionId: string;
  categoryTally: Record<string, number>;
  /** How many slips it set apart — counted here only as a number, and nowhere on the learner's record. */
  slips: number;
  at: Date;
}

/** What posting a reply answers: that it was stored, and that the recording is analysed. */
export interface PostedReply {
  recordingId: string;
  stored: 'reply';
  status: 'analysed';
  at: Date;
}

/** A recording by its id, for the one posting: the worker or a coach, who is never told whose it is. */
async function queuedDoc(ctx: ServiceContext, recordingId: string): Promise<RecordingDoc> {
  const doc = await ctx.store.collections.recordings.findOne({ _id: recordingId });
  if (!doc) throw notFound(`recording ${recordingId}`);
  return doc;
}

/**
 * Store what was said, as posted (step 2). The learner can read it at once. A second transcript is a
 * `409` and the first stands: the write is conditioned on there being none, so two posts at once
 * cannot both be stored. What it cost is filed against the learner, after it is stored.
 */
export async function postTranscript(
  ctx: ServiceContext,
  recordingId: string,
  input: PostTranscriptInput,
): Promise<PostedTranscript> {
  const parsed = postTranscriptSchema.parse(input);
  const doc = await queuedDoc(ctx, recordingId);

  const at = ctx.now();
  const stored = await ctx.store.collections.recordings.updateOne(
    { _id: recordingId, transcript: { $exists: false } },
    { $set: { transcript: { text: parsed.text, at } } },
  );
  if (stored.matchedCount === 0) {
    // Another post got there first, or the recording went in between.
    await queuedDoc(ctx, recordingId);
    throw conflict(`recording ${recordingId} already has its transcript`);
  }

  if (parsed.usage) await usage.recordUsage(ctx, doc.learnerId, parsed.usage, { kind: 'transcript', id: recordingId });
  return { recordingId, stored: 'transcript', at };
}

/**
 * Correct the transcript (step 3). It is `correctPiece` — the same validation of categories, the same
 * counting on the error log and on the fine categories' states, the same request for drills, the same
 * `409` on a second with the first left standing — fed the mistakes only. Slips are kept on the
 * correction as said and are counted nowhere. The transcript must be there first: a correction is of it.
 */
export async function correctRecording(
  ctx: ServiceContext,
  recordingId: string,
  input: PostSpokenCorrectionInput,
): Promise<PostedSpokenCorrection> {
  const parsed = postSpokenCorrectionSchema.parse(input);
  const doc = await queuedDoc(ctx, recordingId);
  if (!doc.transcript) throw conflict(`recording ${recordingId} has no transcript to correct yet`);
  const transcript = doc.transcript.text;

  const { mistakes, slips } = splitSpokenItems(parsed.items);
  const { correction } = await correctPiece(
    ctx,
    {
      id: recordingId,
      what: `recording ${recordingId}`,
      learnerId: doc.learnerId,
      packId: doc.packId,
      words: wordsOfPiece([{ ref: 'transcript', text: transcript }]),
      place: () => placeOf(ctx, doc),
      stored: async (now) => {
        await ctx.store.collections.recordings.updateOne({ _id: recordingId }, { $set: { correctedAt: now } });
      },
      slips: slips.map(({ original, explanation }) => ({ original, ...(explanation ? { explanation } : {}) })),
    },
    { ...parsed, items: mistakes },
  );
  return {
    recordingId,
    stored: 'correction',
    correctionId: correction.correctionId,
    categoryTally: correction.categoryTally,
    slips: slips.length,
    at: correction.at,
  };
}

/**
 * Where a recording's mistakes are counted, as a written answer's are: in the block of the lesson it
 * answered, or — for an article's question, or a lesson since taken down — in the block the learner is on.
 */
async function placeOf(ctx: ServiceContext, doc: RecordingDoc): Promise<{ blockOrder: number; ref: string }> {
  if (doc.prompt.kind === 'lesson') {
    const lesson = await getLesson(ctx, doc.prompt.lessonId).catch(() => null);
    const block = lesson ? await getBlock(ctx, lesson.blockId).catch(() => null) : null;
    if (block) return { blockOrder: block.order, ref: doc.prompt.lessonId };
  }
  const ref = doc.prompt.kind === 'lesson' ? doc.prompt.lessonId : `article:${doc.prompt.articleId}`;
  return currentBlockPlace(ctx, doc.learnerId, doc.packId, ref);
}

/**
 * Store the short reply (step 4): its text, and — when the worker has a speech service — its audio, a
 * minute at the most, held beside the recording's own. A reply may be text alone (US-0020 AC-2): it
 * stores no file, and the learner reads that it has no audio. Storing it finishes the analysis, so in the
 * same write the recording is analysed and its thirty days start (ADR-0035 §9) — the first instant
 * stands, as `markAnalysed` leaves it. A second reply, of either kind, is a `409`: the write is
 * conditioned on there being none, and the audio that lost the race goes out again, so a refused post
 * leaves nothing behind. The transcript must be there first: a reply answers what was said.
 */
export async function postReply(ctx: ServiceContext, recordingId: string, input: PostReplyInput): Promise<PostedReply> {
  const parsed = postReplySchema.parse(input);
  const doc = await queuedDoc(ctx, recordingId);
  if (!doc.transcript) throw conflict(`recording ${recordingId} has no transcript to reply to yet`);
  if (doc.reply) throw conflict(`recording ${recordingId} already has its reply`);
  if (!doc.audioKept) throw conflict(`recording ${recordingId} no longer keeps its audio, so it takes no reply`);

  const at = ctx.now();
  const bucket = recordingBucket(ctx.store.db);
  // The schema holds that the three audio fields come together.
  const spoken =
    parsed.audio !== undefined && parsed.mediaType !== undefined && parsed.durationSeconds !== undefined
      ? {
          audio: Buffer.from(parsed.audio, 'base64'),
          mediaType: parsed.mediaType,
          durationSeconds: parsed.durationSeconds,
        }
      : null;
  let stored: RecordingReply = { text: parsed.text, at };
  let fileId: ObjectId | null = null;
  if (spoken) {
    const problems = checkReplyAudio(spoken.audio.length);
    if (problems.length > 0) throw invalid(problems.join('; '), { problems });
    fileId = new ObjectId();
    await pipeline(Readable.from([spoken.audio]), bucket.openUploadStreamWithId(fileId, `${recordingId}.reply`));
    stored = {
      text: parsed.text,
      fileId,
      mediaType: spoken.mediaType,
      bytes: spoken.audio.length,
      durationSeconds: spoken.durationSeconds,
      at,
    };
  }

  const dropFile = async () => {
    if (fileId) await bucket.delete(fileId).catch(() => undefined);
  };
  let written;
  try {
    written = await ctx.store.collections.recordings.updateOne(
      // `audioKept` is part of the condition: a reply stored after the clean-up has been through would
      // hold audio that no later run selects, so it would never be deleted.
      { _id: recordingId, audioKept: true, transcript: { $exists: true }, reply: { $exists: false } },
      { $set: { reply: stored, status: 'analysed' as const, analysedAt: doc.analysedAt ?? at } },
    );
  } catch (error) {
    await dropFile();
    throw error;
  }
  if (written.matchedCount === 0) {
    await dropFile();
    const now = await queuedDoc(ctx, recordingId);
    if (!now.audioKept) throw conflict(`recording ${recordingId} no longer keeps its audio, so it takes no reply`);
    throw conflict(`recording ${recordingId} already has its reply`);
  }

  if (parsed.usage) await usage.recordUsage(ctx, doc.learnerId, parsed.usage, { kind: 'reply', id: recordingId });
  return { recordingId, stored: 'reply', status: 'analysed', at };
}

// ---------------------------------------------------------------------------
// Analysis, and thirty days after it
// ---------------------------------------------------------------------------

/**
 * Record that a recording has been analysed, which starts its thirty days (ADR-0035 §9). It never has
 * a route of its own: `postReply` finishes an analysis and says so in the same write that stores the
 * reply, so a reply is never stored without its thirty days started. Marking one already analysed
 * leaves its first instant standing, as a second correction leaves the first.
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

/** The driver says "File not found for id …" when the bytes are already gone, which is no error here. */
function ignoreMissingFile(error: unknown): void {
  if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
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
        for (const fileId of [doc.fileId, ...(doc.reply?.fileId ? [doc.reply.fileId] : [])]) {
          await bucket.delete(fileId).catch((error: unknown) => {
            // The driver says "File not found for id …" when the bytes are already gone.
            if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
          });
        }
        // The document as it is once marked: a reply stored after this run read the recording is seen
        // here and its audio goes too; one that comes later is refused, because the audio is not kept.
        const marked = await c.recordings.findOneAndUpdate(
          { _id: doc._id },
          { $set: { audioKept: false, audioDeletedAt: now } },
          { returnDocument: 'after' },
        );
        if (marked?.reply?.fileId && !doc.reply) await bucket.delete(marked.reply.fileId).catch(ignoreMissingFile);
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
  const docs = await c.recordings.find({ packId }, { projection: { fileId: 1, reply: 1 } }).toArray();
  for (const doc of docs) {
    for (const fileId of [doc.fileId, ...(doc.reply?.fileId ? [doc.reply.fileId] : [])]) {
      await bucket.delete(fileId).catch((error: unknown) => {
        if (!/file not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
      });
    }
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
    const correction = doc.correctedAt
      ? await ctx.store.collections.corrections.findOne({ submissionId: doc._id })
      : null;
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
        ...(doc.transcript ? { transcript: doc.transcript.text } : {}),
        ...(correction
          ? {
              correction: {
                items: correction.items,
                slips: correction.slips ?? [],
                ...(correction.note ? { note: correction.note } : {}),
                at: correction.at,
              },
            }
          : {}),
        ...(doc.reply ? { replyText: doc.reply.text } : {}),
      }),
    );
  }
  return entries;
}
