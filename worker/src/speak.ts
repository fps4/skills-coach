/**
 * The speech port: a text in, spoken audio out (ADR-0035 §4 step 4, §5).
 *
 * It is the transcription port's other direction and is built the same way. Which service sits behind it is
 * the worker's configuration, never the runtime's (`adapters/`). The reply's audio goes through it now, and
 * the audio of a listening text will go through the same port (ADR-0035 §4, UC-20), so a request carries
 * only a text and the language it is spoken in.
 *
 * It is sent the text and nothing else: no name, no email, no learner id (ADR-0035 §8). What it returns is
 * already in a type the api accepts (`audio/wav`), with its length read from the audio itself and the cost of
 * the call worked out from the price table, so the caller posts it as it is after checking the api's limits.
 *
 * A call never throws. A timeout, a refusal and an unreadable answer come back as a value the loop can act
 * on: `retry` (try again later) or `give-up` (this text will not be accepted).
 */
import { failed, type TranscribeFailure } from './transcribe.js';

export interface SpeakRequest {
  /** What to say. Never holds the learner's name or any id; the caller wrote it from the transcript alone. */
  text: string;
  /** ISO 639-1, `nl` for the Dutch pack: the language the text is in and the voice speaks. */
  language: string;
}

export interface Speech {
  audio: Uint8Array;
  /** One of the types the api stores. */
  mediaType: string;
  /** Seconds of audio, read from the file itself; more than 0. */
  durationSeconds: number;
  /** The characters the service billed: the length of the text. */
  characters: number;
  /** What the call cost at list price, in US dollars; worked out from the price table. */
  costUsd: number;
  service: string;
  model: string;
}

/** The same failure the transcription port returns: `retry` or `give-up`, and a reason, a line for the log, no key. */
export type SpeakFailure = TranscribeFailure;

export type SpeakOutcome = { ok: true; speech: Speech } | { ok: false; failure: SpeakFailure };

export interface Speaker {
  readonly service: string;
  readonly model: string;
  speak(request: SpeakRequest): Promise<SpeakOutcome>;
}

/** A failure as a value, for an adapter to return. */
export const speakFailed = (
  kind: SpeakFailure['kind'],
  reason: SpeakFailure['reason'],
  message: string,
  retryAfterSeconds?: number,
): { ok: false; failure: SpeakFailure } => failed(kind, reason, message, retryAfterSeconds);

/**
 * The length of a WAV file in seconds, read from its header: the data chunk's bytes over the byte rate. A
 * service that streams a file may leave the data chunk's size at 0 or at its maximum; the bytes that follow
 * the header are then the audio. Undefined when it is not a PCM WAV file or holds no audio.
 */
export function wavSeconds(audio: Uint8Array): number | undefined {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const tag = (at: number) => String.fromCharCode(...audio.subarray(at, at + 4));
  if (audio.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;

  let byteRate: number | undefined;
  let at = 12;
  while (at + 8 <= audio.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ' && body + 12 <= audio.length) {
      byteRate = view.getUint32(body + 8, true);
    } else if (id === 'data') {
      const available = audio.length - body;
      const bytes = size === 0 || size > available ? available : size;
      if (!byteRate || bytes <= 0) return undefined;
      return bytes / byteRate;
    }
    at = body + size + (size % 2);
  }
  return undefined;
}

/** Seconds as posted: rounded up to a hundredth, so a clip that has sound is never posted as lasting nothing. */
export const postedSeconds = (seconds: number): number => Math.ceil(seconds * 100) / 100;
