/**
 * The transcription port: a recording's audio in, what was said out, word for word (ADR-0035 §4, §5).
 *
 * Which service sits behind it is the worker's configuration, never the runtime's (`adapters/`). The
 * port asks for Dutch, verbatim — no repair of punctuation, no removal of fillers or false starts —
 * wherever a service offers the setting, because a service that tidies a learner's mistake away
 * hides what the correction exists to find. It is sent the audio and its type and nothing else: no
 * name, no email, no learner id (ADR-0035 §8).
 *
 * A call never throws. A timeout, a refusal and an unreadable answer come back as a value the loop
 * can act on: `retry` (try again later) or `give-up` (this audio will not be accepted).
 */

/** The audio of one recording, as the runtime stored it. */
export interface TranscribeRequest {
  audio: Uint8Array;
  /** One of the types the runtime stores: `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`. */
  contentType: string;
  /** What the browser reported, when known; a service that does not report the length is priced on it. */
  durationSeconds?: number;
}

export interface TranscribedWord {
  text: string;
  /** Seconds from the start; absent when the service gives no timing. */
  start?: number;
  end?: number;
}

export interface Transcript {
  /** What was said, as the service heard it. Empty when the audio held no speech. */
  text: string;
  words: TranscribedWord[];
  /** Seconds of audio, as posted with the answer (ADR-0035 §7). */
  seconds: number;
  /** What the call cost at list price, in US dollars; worked out from the price table. */
  costUsd: number;
  service: string;
  model: string;
}

export type FailureReason =
  | 'timeout'
  | 'network'
  | 'rate-limited'
  | 'server-error'
  /** The key was refused or the account has no credit: the operator can mend it, so the item waits. */
  | 'account'
  /** The service will not take this audio (too large, not a type it reads, unreadable). */
  | 'rejected'
  | 'bad-response'
  /** The call was made but its cost cannot be worked out from the price table; never posted as free. */
  | 'unpriced';

export interface TranscribeFailure {
  /** `retry`: try again later. `give-up`: this audio will not be accepted; leave it to a person. */
  kind: 'retry' | 'give-up';
  reason: FailureReason;
  /** One line for the log. Holds no key and no learner data. */
  message: string;
  /** The service's own advice on when to try again, when it gave one. */
  retryAfterSeconds?: number;
}

export type TranscribeOutcome = { ok: true; transcript: Transcript } | { ok: false; failure: TranscribeFailure };

export interface Transcriber {
  readonly service: string;
  readonly model: string;
  transcribe(request: TranscribeRequest): Promise<TranscribeOutcome>;
}

export const failed = (
  kind: TranscribeFailure['kind'],
  reason: FailureReason,
  message: string,
  retryAfterSeconds?: number,
): { ok: false; failure: TranscribeFailure } => ({
  ok: false,
  failure: { kind, reason, message, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
});

/** The words of a text, without timing, for a service that gives only the text. */
export const wordsOf = (text: string): TranscribedWord[] =>
  text
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => ({ text: word }));

/** The media type without its parameters: `audio/webm;codecs=opus` is `audio/webm`. */
export const baseType = (contentType: string): string => (contentType.split(';')[0] ?? '').trim().toLowerCase();

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

/** A neutral file name for a service that wants one: the type's extension, never a learner's anything. */
export const fileNameFor = (contentType: string): string => `recording.${EXTENSIONS[baseType(contentType)] ?? 'bin'}`;
