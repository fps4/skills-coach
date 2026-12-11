/**
 * A learner's recorded answer to a speaking prompt, and how long its audio is kept (ADR-0035 §4, §9).
 *
 * Pure: the service stores and deletes, this decides. The rules are three. Only audio a browser
 * records in is stored, at most ten megabytes and five minutes of it. The audio is kept thirty days
 * after the recording is analysed — the learner hears it beside the correction for that long — and
 * then deleted, while what was made of it stays. And nothing here reads a clock: every question about
 * time is asked of an instant the caller passes in.
 */

import { z } from 'zod';
import type { CorrectionItem } from './types.js';

/** What one recording may weigh and last. The size is checked on the bytes; the length is the client's word. */
export const MAX_RECORDING_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 300;

/** Days the audio is kept after its analysis (ADR-0035 §9). */
export const RETENTION_DAYS = 30;

/** Default days the audio of a recording never analysed is kept, counted from when it was made. A backstop. */
export const DEFAULT_UNANALYSED_KEEP_DAYS = 90;

/** The most audio an archive carries when the learner asks for it, in bytes; the rest is named and left out. */
export const ARCHIVE_AUDIO_MAX_BYTES = 48 * 1024 * 1024;

/** The containers a browser's recorder produces: Chrome and Firefox's, and Safari's. */
export const RECORDING_MEDIA_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
] as const;

export type RecordingStatus = 'pending' | 'analysed';

/** The speaking prompt a recording answers: a lesson's `speak` section, or one of an article's questions. */
export type RecordingPrompt =
  { kind: 'lesson'; lessonId: string; sectionId: string } | { kind: 'article'; articleId: string; questionId: string };

/** The media type of a `Content-Type` header, without its parameters and in lower case; null when it names none. */
export function mediaTypeOf(header: string | undefined): string | null {
  const type = header?.split(';')[0]?.trim().toLowerCase();
  return type ? type : null;
}

export interface RecordingCandidate {
  mediaType: string | null;
  bytes: number;
  durationSeconds: number;
}

/** What is wrong with a recording before anything is stored. Empty when nothing is. */
export function checkRecording(candidate: RecordingCandidate): string[] {
  const problems: string[] = [];
  if (!candidate.mediaType || !(RECORDING_MEDIA_TYPES as readonly string[]).includes(candidate.mediaType)) {
    problems.push(`a recording is one of ${RECORDING_MEDIA_TYPES.join(', ')}`);
  }
  if (candidate.bytes <= 0) {
    problems.push('a recording holds no audio');
  } else if (candidate.bytes > MAX_RECORDING_BYTES) {
    problems.push(`a recording is at most ${MAX_RECORDING_BYTES / (1024 * 1024)} MB`);
  }
  const seconds = candidate.durationSeconds;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_RECORDING_SECONDS) {
    problems.push(`a recording lasts more than 0 and at most ${MAX_RECORDING_SECONDS} seconds`);
  }
  return problems;
}

/**
 * What the spoken reply may weigh and last (ADR-0035 §4 step 4): a short answer that asks one thing
 * back, a minute at the most. The bytes bound what a worker's post can put in the store.
 */
export const MAX_REPLY_SECONDS = 60;
export const MAX_REPLY_BYTES = 3 * 1024 * 1024;

/** What is wrong with the audio of a reply, once decoded. Empty when nothing is. */
export function checkReplyAudio(bytes: number): string[] {
  if (bytes <= 0) return ['a reply holds no audio'];
  if (bytes > MAX_REPLY_BYTES) return [`a reply's audio is at most ${MAX_REPLY_BYTES / (1024 * 1024)} MB`];
  return [];
}

/** A mistake in what was said: counted on its fine category like one in writing (ADR-0036 §9). */
export interface SpokenMistake extends CorrectionItem {
  kind: 'mistake';
}

/**
 * A spoken slip — a restart, a filler, a word begun and dropped — that is not a mistake and is
 * counted nowhere (ADR-0035 §4 step 3, ADR-0036 §9). It is kept as said, so the learner reads it
 * marked apart, and names no category.
 */
export interface SpokenSlip {
  kind: 'slip';
  original: string;
  explanation?: string;
}

export type SpokenItem = SpokenMistake | SpokenSlip;

/**
 * Set the slips apart from the mistakes. What is handed on to be counted is the mistakes only, in the
 * shape a written correction's items have; a slip never reaches the error log, the states of the
 * fine categories or a request for drills.
 */
export function splitSpokenItems(items: readonly SpokenItem[]): { mistakes: CorrectionItem[]; slips: SpokenSlip[] } {
  const mistakes: CorrectionItem[] = [];
  const slips: SpokenSlip[] = [];
  for (const item of items) {
    if (item.kind === 'slip') {
      slips.push(item);
      continue;
    }
    const { kind: _kind, ...mistake } = item;
    mistakes.push(mistake);
  }
  return { mistakes, slips };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the audio of a recording analysed at this instant stops being kept. */
export const keepUntil = (analysedAt: Date): Date => new Date(analysedAt.getTime() + RETENTION_DAYS * DAY_MS);

/** The instant a recording analysed at or before is due for deletion. */
export const retentionCutoff = (now: Date): Date => new Date(now.getTime() - RETENTION_DAYS * DAY_MS);

/** Whether the audio is due for deletion: analysed, and thirty days ago or more. One not analysed is never due. */
export const isAudioDue = (analysedAt: Date | undefined, now: Date): boolean =>
  analysedAt !== undefined && analysedAt.getTime() <= retentionCutoff(now).getTime();

/** When the audio of a recording never analysed, made at this instant, is deleted. */
export const unanalysedKeepUntil = (createdAt: Date, days: number): Date =>
  new Date(createdAt.getTime() + days * DAY_MS);

/** The instant a recording never analysed, made at or before, is due for deletion. */
export const unanalysedCutoff = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

/** What one learner holds as kept audio, against what they may hold. Empty when a further recording fits. */
export function checkKeptAudio(
  held: { count: number; bytes: number },
  adding: number,
  limit: { maxCount: number; maxBytes: number },
): string | null {
  const mb = (bytes: number) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (held.count >= limit.maxCount) {
    return `you hold ${held.count} recordings with their audio kept, which is the most (${limit.maxCount}); a recording's audio is deleted 30 days after it is analysed, then you can record more`;
  }
  if (held.bytes + adding > limit.maxBytes) {
    return `this recording would take your kept audio to ${mb(held.bytes + adding)}, past the most (${mb(limit.maxBytes)}); a recording's audio is deleted 30 days after it is analysed, then you can record more`;
  }
  return null;
}

/**
 * One recording in a learner's archive (ADR-0020). The audio rides in the file only while it is kept
 * (`audio` holds its base64); once deleted `audio` is null and the entry says when. The prompt is a
 * reference — a section id or a question id — never the pack's words.
 */
export const archiveRecordingSchema = z.object({
  id: z.string().min(1).max(120),
  prompt: z.object({ kind: z.enum(['lesson', 'article']), ref: z.string().min(1).max(200) }),
  mediaType: z.string().min(1).max(100),
  durationSeconds: z.number().positive().max(MAX_RECORDING_SECONDS),
  status: z.enum(['pending', 'analysed']),
  createdAt: z.coerce.date(),
  analysedAt: z.coerce.date().optional(),
  /** The audio, base64, when the learner asked for it and it is kept; otherwise null. */
  audio: z.string().nullable(),
  /** Whether the audio is still held by the runtime — true with `audio: null` means it was left out of this file. */
  audioKept: z.boolean(),
  audioDeletedAt: z.coerce.date().optional(),
  /** What was said, once transcribed — the learner's own words, which stay after the audio goes. */
  transcript: z.string().optional(),
  /** The correction of the transcript: its mistakes, and its slips marked apart. */
  correction: z
    .object({
      items: z.array(
        z.object({
          original: z.string(),
          corrected: z.string(),
          categories: z.array(z.string()),
          explanation: z.string().optional(),
        }),
      ),
      slips: z.array(z.object({ original: z.string(), explanation: z.string().optional() })),
      note: z.string().optional(),
      at: z.coerce.date(),
    })
    .optional(),
  /** The text of the spoken reply; its audio is not carried. */
  replyText: z.string().optional(),
});

export type ArchiveRecording = z.infer<typeof archiveRecordingSchema>;
