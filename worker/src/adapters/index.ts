/**
 * Which adapter the worker uses, chosen by configuration (ADR-0035 §5).
 *
 * `WORKER_TRANSCRIBE` names it: `openai`, `deepgram` or `elevenlabs`. Each reads its own key, held by
 * name in the environment as a deployment secret and never logged: `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`,
 * `ELEVENLABS_API_KEY`. `WORKER_TRANSCRIBE_MODEL` replaces the adapter's default model,
 * `WORKER_TRANSCRIBE_TIMEOUT_SECONDS` its 90 seconds, and `WORKER_TRANSCRIBE_PRICES` the price table.
 *
 * Nothing is chosen here by quality: the first service is the one the check on real recordings keeps
 * (`docs/guides/transcription.md`), and until it is set the recordings queue idles.
 */
import type { Transcriber } from '../transcribe.js';
import { transcribePriceOf, transcribePriceTable } from '../transcribe-prices.js';
import { DeepgramTranscriber, DEEPGRAM_DEFAULT_MODEL } from './deepgram.js';
import { ElevenLabsTranscriber, ELEVENLABS_DEFAULT_MODEL } from './elevenlabs.js';
import { DEFAULT_TIMEOUT_MS, type Fetch } from './http.js';
import { OpenAiTranscriber, OPENAI_DEFAULT_MODEL } from './openai.js';

interface Service {
  keyName: string;
  defaultModel: string;
  build(
    key: string,
    model: string,
    price: ConstructorParameters<typeof OpenAiTranscriber>[2],
    fetchImpl: Fetch,
    timeoutMs: number,
  ): Transcriber;
}

const SERVICES: Record<string, Service> = {
  openai: {
    keyName: 'OPENAI_API_KEY',
    defaultModel: OPENAI_DEFAULT_MODEL,
    build: (key, model, price, fetchImpl, timeoutMs) => new OpenAiTranscriber(key, model, price, fetchImpl, timeoutMs),
  },
  deepgram: {
    keyName: 'DEEPGRAM_API_KEY',
    defaultModel: DEEPGRAM_DEFAULT_MODEL,
    build: (key, model, price, fetchImpl, timeoutMs) =>
      new DeepgramTranscriber(key, model, price, fetchImpl, timeoutMs),
  },
  elevenlabs: {
    keyName: 'ELEVENLABS_API_KEY',
    defaultModel: ELEVENLABS_DEFAULT_MODEL,
    build: (key, model, price, fetchImpl, timeoutMs) =>
      new ElevenLabsTranscriber(key, model, price, fetchImpl, timeoutMs),
  },
};

export const TRANSCRIBE_SERVICES: readonly string[] = Object.keys(SERVICES);

export type TranscriberBuild = { transcriber: Transcriber } | { problem: string };

const read = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name]?.trim() || undefined;

/** The adapter for one named service, or the one thing that is missing. Never throws, never names a key's value. */
export function buildTranscriber(service: string, env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): TranscriberBuild {
  const known = SERVICES[service];
  if (!known)
    return { problem: `WORKER_TRANSCRIBE names "${service}"; the adapters are ${TRANSCRIBE_SERVICES.join(', ')}` };
  const key = read(env, known.keyName);
  if (!key) return { problem: `${known.keyName} is not set` };
  const model = read(env, 'WORKER_TRANSCRIBE_MODEL') ?? known.defaultModel;

  let table;
  try {
    table = transcribePriceTable(env);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
  const price = transcribePriceOf(table, service, model);
  if (!price) return { problem: `no price for ${service}/${model}; add it to WORKER_TRANSCRIBE_PRICES` };

  const seconds = Number(read(env, 'WORKER_TRANSCRIBE_TIMEOUT_SECONDS') ?? DEFAULT_TIMEOUT_MS / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0)
    return { problem: 'WORKER_TRANSCRIBE_TIMEOUT_SECONDS is not a positive number' };
  return { transcriber: known.build(key, model, price, fetchImpl, seconds * 1000) };
}

export type TranscriberLoad =
  /** `WORKER_TRANSCRIBE` is not set: the recordings queue idles. */
  | { kind: 'none' }
  | { kind: 'ready'; transcriber: Transcriber }
  /** It is set to something the worker cannot use: the queue idles, and `problem` says why. */
  | { kind: 'misconfigured'; problem: string };

/** The adapter `WORKER_TRANSCRIBE` names. */
export function loadTranscriber(env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): TranscriberLoad {
  const name = read(env, 'WORKER_TRANSCRIBE')?.toLowerCase();
  if (!name) return { kind: 'none' };
  const built = buildTranscriber(name, env, fetchImpl);
  return 'transcriber' in built
    ? { kind: 'ready', transcriber: built.transcriber }
    : { kind: 'misconfigured', problem: built.problem };
}
