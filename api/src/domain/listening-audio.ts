/**
 * The audio of a listening text: asked for once, kept, asked for again only when the wording changes
 * (US-0028, ADR-0035 §1, §4).
 *
 * Pure: the service queues, stores and serves, this decides. The runtime makes no audio (ADR-0001); it
 * keeps what the worker or a coach posts. Four rules live here. What is spoken is the article's body in
 * the skill's content language. A request is keyed by a digest of that wording, so a re-load with the
 * same words asks for nothing. Changed words ask once more, and the old audio stays until the new
 * arrives. And the audio posted is held to the limits a recording is (`domain/recordings.ts`).
 */

import { createHash } from 'node:crypto';
import { MAX_RECORDING_BYTES, RECORDING_MEDIA_TYPES } from './recordings.js';
import { pickBody } from './reading.js';
import type { ArticleMode } from './listening.js';
import type { ArticleBody } from './types.js';

/** The size a posted audio may weigh, and the types it may be: as a recording's. */
export const LISTENING_AUDIO_MAX_BYTES = MAX_RECORDING_BYTES;
export const LISTENING_AUDIO_MEDIA_TYPES = RECORDING_MEDIA_TYPES;

/** What is to be spoken: the words and the language they are in. */
export interface SpokenText {
  language: string;
  text: string;
}

/** The body in the skill's content language; failing that the first variant. Null when there is none. */
export function spokenTextOf(bodies: ArticleBody[], contentLanguage: string): SpokenText | null {
  const picked = pickBody(bodies, contentLanguage, contentLanguage);
  return picked ? { language: picked.body.language, text: picked.body.body } : null;
}

/** A digest of the wording and its language, and of nothing else: it names no learner and no article. */
export const wordingDigest = (spoken: SpokenText): string =>
  createHash('sha256').update(`${spoken.language}\n${spoken.text}`).digest('hex');

export interface OnLoadState {
  mode: ArticleMode;
  /** The digest of the wording now loaded; null for a text that is not spoken. */
  digest: string | null;
  /** The digest of the audio the article holds, and of the request still waiting; null for none. */
  ready: string | null;
  pending: string | null;
}

export interface OnLoadDecision {
  /** Queue one request for this wording. */
  queue: boolean;
  /** Drop the request that was waiting for other wording. */
  dropPending: boolean;
  /** Drop every request and every audio: the text is not spoken any more. */
  clear: boolean;
}

/** What a load does about the audio. Same words ask for nothing; changed words ask once. */
export function decideOnLoad(state: OnLoadState): OnLoadDecision {
  if (state.mode !== 'listen' || state.digest === null) return { queue: false, dropPending: false, clear: true };
  if (state.digest === state.ready) return { queue: false, dropPending: state.pending !== null, clear: false };
  if (state.digest === state.pending) return { queue: false, dropPending: false, clear: false };
  return { queue: true, dropPending: state.pending !== null, clear: false };
}

export type AudioStatus = 'preparing' | 'ready';

/** What a learner is told of a text's audio: nothing for a reading text; the audio's state for a listening one. */
export function audioStatusOf(mode: ArticleMode, held: { ready: boolean }): AudioStatus | undefined {
  if (mode !== 'listen') return undefined;
  return held.ready ? 'ready' : 'preparing';
}

/** What is wrong with the audio posted. Empty when nothing is. */
export function checkListeningAudio(candidate: { mediaType: string | null; bytes: number }): string[] {
  const problems: string[] = [];
  if (!candidate.mediaType || !(LISTENING_AUDIO_MEDIA_TYPES as readonly string[]).includes(candidate.mediaType)) {
    problems.push(`the audio is one of ${LISTENING_AUDIO_MEDIA_TYPES.join(', ')}`);
  }
  if (candidate.bytes <= 0) {
    problems.push('the audio holds no sound');
  } else if (candidate.bytes > LISTENING_AUDIO_MAX_BYTES) {
    problems.push(`the audio is at most ${LISTENING_AUDIO_MAX_BYTES / (1024 * 1024)} MB`);
  }
  return problems;
}
