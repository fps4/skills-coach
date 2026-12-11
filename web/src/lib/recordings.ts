/**
 * Where a learner's recording stands, and how a length reads (ADR-0035 §4, §9, §11).
 *
 * Pure, so the rule that decides what the page says is read and tested apart from the page. The clock
 * is passed in: the page asks again as time passes, and a test asks at the time it chooses.
 */

import { LATE_AFTER_MS } from './written-answers';
import type { Recording } from './types';

export type RecordingState =
  /** The worker has posted its reply, so the analysis is done. */
  | 'analysed'
  /** Held back because the learner's weekly model limit is spent. Not the worker's lateness. */
  | 'weekly-limit'
  | 'waiting'
  /** Pending ten minutes or more (ADR-0035 §11). It stays queued. */
  | 'late';

export function recordingState(recording: Recording, now: number): RecordingState {
  if (recording.status === 'analysed') return 'analysed';
  if (recording.waitsForWeeklyLimit) return 'weekly-limit';
  const waited = now - new Date(recording.createdAt).getTime();
  return waited >= LATE_AFTER_MS ? 'late' : 'waiting';
}

/** True while an analysis may still arrive, which is when the page keeps looking for it. */
export function isAwaitingAnalysis(recording: Recording): boolean {
  return recording.status === 'pending';
}

/** Where the learner's own audio, and the reply's, are read from — the same-origin proxy, never a stored copy. */
export const ownAudioPath = (recordingId: string): string => `/v1/recordings/${encodeURIComponent(recordingId)}/audio`;
export const replyAudioPath = (recordingId: string): string => `/v1/recordings/${encodeURIComponent(recordingId)}/reply/audio`;

/** A length as minutes and seconds: `0:42`, `4:05`. */
export function formatLength(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
}
