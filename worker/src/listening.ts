/**
 * The audio of a listening text: read the queue, have each text spoken through the speech port, post the audio once
 * (US-0027, ADR-0035 §1, §4, §5; the api's side is `api/src/domain/listening-audio.ts`, US-0028).
 *
 * The api's queue hands the work and never the learner: a random request id, the words, their language and their
 * length. A text longer than the speech service takes in one call is split at sentence ends, each part is spoken
 * through the port as it is, and the parts are joined into one WAV file, which is posted as the request's one audio
 * with what it cost. The port is the one the spoken reply uses; nothing here knows which service sits behind it.
 *
 * The api's limits are the worker's too, and checked before the post: audio of one of its types and at most 10 MB
 * (`LISTENING_AUDIO_MAX_BYTES`). WAV is what the adapters make, so a text whose speech would pass 10 MB cannot be
 * posted. It is estimated before the first call from the characters (`BYTES_PER_CHARACTER`), and a text over is not
 * spoken; and, if the estimate was low, found out as the parts come back, when the rest is not paid for. Either way the
 * request is left queued, logged once and remembered in the process. Nothing here mends it; see `speech.md`.
 *
 * A part already spoken is kept in memory until the request is posted or let go, so a later part that fails and is
 * retried does not pay for the earlier ones again. A restart forgets them.
 *
 * Nothing logged carries a text, audio or anything naming a learner: a line holds the request's own opaque id,
 * counts, seconds, bytes, the service and its model, and the cost.
 */
import { CoachApiError } from './coach-api.js';
import type { SpeakerLoad } from './adapters/speakers.js';
import { postedSeconds, wavSeconds, type SpeakFailure, type Speaker, type Speech } from './speak.js';
import { Waits, type Logger } from './worker.js';

/** What `GET /coach/v1/listening-audio` hands out: the work, no learner. */
export interface QueuedListeningAudio {
  requestId: string;
  createdAt: string;
  /** What to speak, in the skill's content language. Never logged. */
  text: string;
  /** ISO 639-1: the language the text is in and the voice speaks. */
  contentLanguage: string;
  characters: number;
}

/** What the post carries beside the bytes: what making them cost, filed as the learner's usage for the week. */
export interface ListeningAudioPost {
  audio: Uint8Array;
  mediaType: string;
  usage: { model: string; costUsd: number; audioSeconds: number };
}

/** What the step needs of the coach api. */
export interface ListeningAudioQueue {
  listListeningAudio(limit: number): Promise<QueuedListeningAudio[]>;
  postListeningAudio(requestId: string, post: ListeningAudioPost): Promise<void>;
}

/** The api's limit on one audio (`LISTENING_AUDIO_MAX_BYTES`, as a recording's): 10 MB. */
export const LISTENING_AUDIO_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The most characters one call to the speech service carries. Under the smallest limit of the adapters (Deepgram's
 * 2 000) and well under the others'; `WORKER_LISTENING_PART_CHARACTERS` replaces it.
 */
export const DEFAULT_PART_CHARACTERS = 1800;
const SMALLEST_PART_CHARACTERS = 200;

/**
 * How many bytes of WAV a character of text becomes, by speech service: the one place the estimate is set. It is
 * worked out as the format's byte rate over a speaking rate of 14 characters a second, which is a little slower than
 * Dutch read aloud (about 150 words a minute, 15 characters a second) so the estimate leans high. The byte rates are
 * what the adapters ask for: ElevenLabs `wav_22050`, 22 050 Hz 16-bit mono, 44 100 bytes a second; Deepgram
 * `linear16` at 16 000 Hz, 32 000 bytes a second. **Unverified against a real service**: no speech has been made, and
 * the speaking rate is a figure from reading speed, not a measurement. `WORKER_LISTENING_BYTES_PER_CHARACTER`
 * replaces it for every service. A service with no figure here gets the larger.
 */
export const BYTES_PER_CHARACTER: Readonly<Record<string, number>> = Object.freeze({
  elevenlabs: Math.ceil(44_100 / 14),
  deepgram: Math.ceil(32_000 / 14),
});

/** The bytes a text of `characters` is estimated to come to, from the service's figure or the override. */
export function estimatedBytes(characters: number, service: string, override?: number): number {
  const figure = override ?? BYTES_PER_CHARACTER[service] ?? Math.max(...Object.values(BYTES_PER_CHARACTER));
  return Math.ceil(characters * figure);
}

/** The override from the environment; a value that is not a positive number is named and not used. */
export function bytesPerCharacter(env: NodeJS.ProcessEnv): { value?: number; problem?: string } {
  const raw = env.WORKER_LISTENING_BYTES_PER_CHARACTER?.trim();
  if (!raw) return {};
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return {
      problem: 'WORKER_LISTENING_BYTES_PER_CHARACTER is not a positive number; the figure for the service is used',
    };
  }
  return { value };
}

/** The part size from the environment; a value that is not a whole number of at least 200 is named and not used. */
export function partCharacters(env: NodeJS.ProcessEnv): { value: number; problem?: string } {
  const raw = env.WORKER_LISTENING_PART_CHARACTERS?.trim();
  if (!raw) return { value: DEFAULT_PART_CHARACTERS };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < SMALLEST_PART_CHARACTERS) {
    return {
      value: DEFAULT_PART_CHARACTERS,
      problem: `WORKER_LISTENING_PART_CHARACTERS is not a whole number of at least ${SMALLEST_PART_CHARACTERS}; using ${DEFAULT_PART_CHARACTERS}`,
    };
  }
  return { value };
}

/**
 * What the start log says of this step, once: which speech service speaks, or that the step idles and why. With no
 * service the queue is not read, so what is queued stays queued and nothing else changes.
 */
export function startNote(speaking: SpeakerLoad): {
  level: 'info' | 'warn';
  msg: string;
  fields?: Record<string, unknown>;
} {
  if (speaking.kind === 'ready') {
    return {
      level: 'info',
      msg: 'listening audio: speaking with',
      fields: { speech: `${speaking.speaker.service}/${speaking.speaker.model}` },
    };
  }
  if (speaking.kind === 'none') {
    return { level: 'info', msg: 'listening audio idles: speech is not configured, WORKER_SPEECH is not set' };
  }
  return {
    level: 'warn',
    msg: 'listening audio idles: WORKER_SPEECH cannot be used',
    fields: { problem: speaking.problem },
  };
}

// --- splitting ---------------------------------------------------------------------------------------------------

function sentencesOf(text: string, language: string): string[] {
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  } catch {
    segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  }
  return [...segmenter.segment(text)].map((s) => s.segment).filter((s) => s.trim() !== '');
}

/** A sentence longer than a part, cut at the last space that fits; a word longer than a part is cut where it must. */
function cutLong(sentence: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = sentence.trim();
  while (rest.length > max) {
    const at = rest.lastIndexOf(' ', max);
    const cut = at > 0 ? at : max;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/**
 * The text as parts of at most `max` characters, cut at sentence ends: sentences are packed into a part until the
 * next would not fit. Only a sentence that is longer than a part by itself is cut inside, at a space. Nothing is
 * dropped or reordered, so the parts read in order are the text.
 */
export function splitAtSentences(text: string, language: string, max: number): string[] {
  const body = text.trim();
  if (body === '') return [];
  if (body.length <= max) return [body];
  const parts: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) parts.push(current.trim());
    current = '';
  };
  for (const sentence of sentencesOf(body, language)) {
    const pieces = sentence.trim().length > max ? cutLong(sentence, max) : [sentence];
    // A sentence cut inside starts a part of its own, so only it is cut and the rest are cut at their ends.
    if (pieces.length > 1) flush();
    for (const piece of pieces) {
      if (current !== '' && current.length + piece.length > max) flush();
      current += piece;
    }
    if (pieces.length > 1) flush();
  }
  flush();
  return parts;
}

// --- joining -----------------------------------------------------------------------------------------------------

interface WavParts {
  /** The body of the `fmt ` chunk: the format every part must share. */
  format: Uint8Array;
  data: Uint8Array;
}

/** The format and the sound of a WAV file; read the way `wavSeconds` does, so a streamed file is joined too. */
function wavParts(audio: Uint8Array): WavParts | undefined {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const tag = (at: number) => String.fromCharCode(...audio.subarray(at, at + 4));
  if (audio.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let format: Uint8Array | undefined;
  let at = 12;
  while (at + 8 <= audio.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ' && body + size <= audio.length) {
      format = audio.subarray(body, body + size);
    } else if (id === 'data') {
      const available = audio.length - body;
      const bytes = size === 0 || size > available ? available : size;
      return format && bytes > 0 ? { format, data: audio.subarray(body, body + bytes) } : undefined;
    }
    at = body + size + (size % 2);
  }
  return undefined;
}

/**
 * One WAV file from several, in order, with a header that states its true length. Undefined when a part is not a
 * WAV file with sound, or its format differs from the first's: parts that do not match cannot be played as one.
 */
export function joinWav(files: Uint8Array[]): Uint8Array | undefined {
  const parts = files.map(wavParts);
  const first = parts[0];
  if (!first) return undefined;
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
  const data: Uint8Array[] = [];
  for (const part of parts) {
    if (!part || !same(part.format, first.format)) return undefined;
    data.push(part.data);
  }
  const sound = data.reduce((sum, d) => sum + d.length, 0);
  const pad = first.format.length % 2;
  const out = new Uint8Array(12 + 8 + first.format.length + pad + 8 + sound + (sound % 2));
  const view = new DataView(out.buffer);
  const put = (at: number, text: string) => [...text].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  put(0, 'RIFF');
  view.setUint32(4, out.length - 8, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, first.format.length, true);
  out.set(first.format, 20);
  const dataAt = 20 + first.format.length + pad;
  put(dataAt, 'data');
  view.setUint32(dataAt + 4, sound, true);
  let at = dataAt + 8;
  for (const d of data) {
    out.set(d, at);
    at += d.length;
  }
  return out;
}

// --- the step ----------------------------------------------------------------------------------------------------

export interface ListeningCycleResult {
  /** Audio posted in this pass. */
  posted: number;
  /** Requests that failed in this pass, or were let go: counted once. */
  failed: number;
  /** Waiting out a failure, or left queued after a give-up. */
  deferred: number;
}

/** The api's most: a request left queued after a give-up keeps its place, and the window is wide enough to see past it. */
const LISTENING_BATCH = 200;

type Spoken =
  | { kind: 'spoken'; speeches: Speech[] }
  | { kind: 'failed'; failure: SpeakFailure }
  | { kind: 'unpostable'; problem: string; costUsd: number };

/** The step: the listening-audio queue, worked with its own waits, one request at a time, oldest first. */
export class ListeningAudioWorker {
  private readonly waits: Waits;
  /** Requests the speech service will not take or whose audio the api could not take: not asked about again by this process. */
  private readonly leftQueued = new Set<string>();
  /** The parts of a request already spoken and paid for, by request id. */
  private readonly spoken = new Map<string, Speech[]>();

  constructor(
    private readonly queue: ListeningAudioQueue,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
    private readonly maxPartCharacters: number = DEFAULT_PART_CHARACTERS,
    /** Replaces the estimate's figure for every service. */
    private readonly bytesPerCharacterOverride?: number,
  ) {
    this.waits = new Waits(now);
  }

  async cycle(speaker: Speaker): Promise<ListeningCycleResult> {
    const result: ListeningCycleResult = { posted: 0, failed: 0, deferred: 0 };
    const items = await this.queue.listListeningAudio(LISTENING_BATCH);
    const ids = new Set(items.map((item) => item.requestId));
    this.waits.keepOnly(ids);
    for (const id of [...this.leftQueued]) if (!ids.has(id)) this.leftQueued.delete(id);
    for (const id of [...this.spoken.keys()]) if (!ids.has(id)) this.spoken.delete(id);

    for (const item of items) {
      if (this.leftQueued.has(item.requestId) || this.waits.waiting(item.requestId)) {
        result.deferred += 1;
        continue;
      }
      if (await this.make(speaker, item)) result.posted += 1;
      else result.failed += 1;
    }
    return result;
  }

  private async make(speaker: Speaker, item: QueuedListeningAudio): Promise<boolean> {
    const started = this.now();
    const id = item.requestId;
    const parts = splitAtSentences(item.text, item.contentLanguage, this.maxPartCharacters);
    if (parts.length === 0) {
      this.leaveQueued(id, 'the text holds no words');
      return false;
    }

    // Before the first call, so nothing is spent on a text the api could not take: from the characters and the
    // service's format. A request already being spoken passed this once.
    if (!this.spoken.has(id)) {
      const characters = parts.reduce((sum, part) => sum + part.length, 0);
      const estimate = estimatedBytes(characters, speaker.service, this.bytesPerCharacterOverride);
      if (estimate > LISTENING_AUDIO_MAX_BYTES) {
        this.leaveQueued(
          id,
          `the speech is estimated past the api's ${LISTENING_AUDIO_MAX_BYTES / (1024 * 1024)} MB; nothing was spoken`,
          { characters, estimatedBytes: estimate },
        );
        return false;
      }
    }

    const done = await this.speak(speaker, item, parts);
    if (done.kind === 'failed') {
      this.speechFailed(id, done.failure);
      return false;
    }
    if (done.kind === 'unpostable') {
      this.leaveQueued(id, done.problem, { costUsd: done.costUsd });
      return false;
    }

    const audio = joinWav(done.speeches.map((s) => s.audio));
    const seconds = audio ? wavSeconds(audio) : undefined;
    if (!audio || seconds === undefined) {
      this.leaveQueued(id, 'the parts could not be joined into one WAV file', { costUsd: costOf(done.speeches) });
      return false;
    }
    const unpostable = this.limitsBroken(audio.length, seconds);
    const costUsd = costOf(done.speeches);
    if (unpostable) {
      this.leaveQueued(id, unpostable, { costUsd });
      return false;
    }
    const usage = {
      model: `${speaker.service}/${speaker.model}`.slice(0, 100),
      costUsd,
      audioSeconds: postedSeconds(seconds),
    };

    try {
      await this.queue.postListeningAudio(id, { audio, mediaType: 'audio/wav', usage });
    } catch (error) {
      return this.postFailed(id, error);
    }
    this.spoken.delete(id);
    this.waits.clear(id);
    this.log.info('listening audio posted', {
      requestId: id,
      parts: parts.length,
      characters: parts.reduce((sum, p) => sum + p.length, 0),
      seconds: usage.audioSeconds,
      bytes: audio.length,
      speaker: usage.model,
      costUsd,
      ms: this.now() - started,
    });
    return true;
  }

  /** Every part of the text, spoken through the port: those already paid for kept, the rest asked for in order. */
  private async speak(speaker: Speaker, item: QueuedListeningAudio, parts: string[]): Promise<Spoken> {
    const speeches = this.spoken.get(item.requestId) ?? [];
    this.spoken.set(item.requestId, speeches);
    for (let at = speeches.length; at < parts.length; at += 1) {
      const outcome = await speaker.speak({ text: parts[at] as string, language: item.contentLanguage });
      if (!outcome.ok) return { kind: 'failed', failure: outcome.failure };
      speeches.push(outcome.speech);
      // Past the api's limit already: the rest of the text is not paid for, since nothing can be posted.
      const bytes = speeches.reduce((sum, s) => sum + s.audio.length, 0);
      if (bytes > LISTENING_AUDIO_MAX_BYTES) {
        return {
          kind: 'unpostable',
          problem: `the speech passes the api's ${LISTENING_AUDIO_MAX_BYTES / (1024 * 1024)} MB after ${speeches.length} of ${parts.length} parts`,
          costUsd: costOf(speeches),
        };
      }
    }
    return { kind: 'spoken', speeches };
  }

  private limitsBroken(bytes: number, seconds: number): string | undefined {
    if (bytes > LISTENING_AUDIO_MAX_BYTES) {
      return `the audio is ${bytes} bytes, past the api's ${LISTENING_AUDIO_MAX_BYTES / (1024 * 1024)} MB`;
    }
    if (!(seconds > 0)) return 'the audio holds no sound';
    return undefined;
  }

  /** `retry` waits like any failure; `give-up` is left queued, for a person, and not asked about again by this process. */
  private speechFailed(id: string, failure: SpeakFailure): void {
    if (failure.kind === 'give-up') {
      this.leaveQueued(id, failure.message, { reason: failure.reason });
      return;
    }
    const { count, wait } = this.waits.fail(id);
    this.log.warn('listening audio not spoken; will retry', {
      requestId: id,
      attempt: count,
      retryInSeconds: Math.round(wait / 1000),
      reason: failure.reason,
      message: failure.message,
    });
    // A refused key or an empty account fails every request alike: say so once, loudly, and back the pass off.
    if (failure.reason === 'account') throw new Error(`speech: ${failure.message}`);
  }

  /**
   * The post failed. A `409` (someone else posted, or it is being given its audio) or a `404` (gone) is not an error:
   * the first stands. A `400` is the api refusing this audio, which another try would not change. Anything else waits.
   */
  private postFailed(id: string, error: unknown): boolean {
    if (error instanceof CoachApiError && (error.status === 404 || error.status === 409)) {
      this.spoken.delete(id);
      this.waits.clear(id);
      this.log.info('listening audio no longer waiting', { requestId: id, status: error.status });
      return false;
    }
    if (error instanceof CoachApiError && error.status === 400) {
      this.leaveQueued(id, `the api refused the audio: ${error.detail ?? '400'}`);
      return false;
    }
    const { count, wait } = this.waits.fail(id);
    this.log.warn('listening audio not posted; will retry', {
      requestId: id,
      attempt: count,
      retryInSeconds: Math.round(wait / 1000),
      reason: String(error instanceof Error ? error.message : error),
    });
    return false;
  }

  private leaveQueued(id: string, problem: string, fields: Record<string, unknown> = {}): void {
    this.waits.clear(id);
    this.spoken.delete(id);
    this.leftQueued.add(id);
    this.log.warn('listening audio could not be made; left in the queue', { requestId: id, problem, ...fields });
  }
}

/** What the parts cost at list price, added and rounded to the millionth. */
function costOf(speeches: Speech[]): number {
  return Math.round(speeches.reduce((sum, s) => sum + s.costUsd, 0) * 1_000_000) / 1_000_000;
}
