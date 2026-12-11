/**
 * Which speech adapter the worker uses, chosen by configuration (ADR-0035 §5).
 *
 * `WORKER_SPEECH` names it: `deepgram` or `elevenlabs`. Each reads its own key, held by name in the environment as a
 * deployment secret and never logged: `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` (the same names as for transcription).
 * `WORKER_SPEECH_MODEL` replaces the adapter's default model, `WORKER_SPEECH_VOICE` is the voice ElevenLabs needs
 * (Deepgram's voice is its model), `WORKER_SPEECH_TIMEOUT_SECONDS` replaces the 90 seconds and `WORKER_SPEECH_PRICES`
 * the price table.
 *
 * Nothing is chosen here by quality, and there is no default service: until it is set the reply step idles
 * (`docs/guides/speech.md`).
 */
import { speakPriceOf, speakPriceTable } from '../speak-prices.js';
import type { Speaker } from '../speak.js';
import { DEEPGRAM_SPEAK_DEFAULT_MODEL, DeepgramSpeaker } from './deepgram-speak.js';
import { ELEVENLABS_SPEAK_DEFAULT_MODEL, ElevenLabsSpeaker } from './elevenlabs-speak.js';
import { DEFAULT_TIMEOUT_MS, type Fetch } from './http.js';

export const SPEAK_SERVICES: readonly string[] = ['deepgram', 'elevenlabs'];

const KEY_NAMES: Record<string, string> = { deepgram: 'DEEPGRAM_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY' };
const DEFAULT_MODELS: Record<string, string> = {
  deepgram: DEEPGRAM_SPEAK_DEFAULT_MODEL,
  elevenlabs: ELEVENLABS_SPEAK_DEFAULT_MODEL,
};

export type SpeakerBuild = { speaker: Speaker } | { problem: string };

const read = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name]?.trim() || undefined;

/** The adapter for one named service, or the one thing that is missing. Never throws, never names a key's value. */
export function buildSpeaker(service: string, env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): SpeakerBuild {
  const keyName = KEY_NAMES[service];
  if (!keyName) return { problem: `WORKER_SPEECH names "${service}"; the adapters are ${SPEAK_SERVICES.join(', ')}` };
  const key = read(env, keyName);
  if (!key) return { problem: `${keyName} is not set` };
  const model = read(env, 'WORKER_SPEECH_MODEL') ?? (DEFAULT_MODELS[service] as string);
  const voice = read(env, 'WORKER_SPEECH_VOICE');
  if (service === 'elevenlabs' && !voice) return { problem: 'WORKER_SPEECH_VOICE is not set (an ElevenLabs voice id)' };

  let table;
  try {
    table = speakPriceTable(env);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
  const price = speakPriceOf(table, service, model);
  if (!price) return { problem: `no price for ${service}/${model}; add it to WORKER_SPEECH_PRICES` };

  const seconds = Number(read(env, 'WORKER_SPEECH_TIMEOUT_SECONDS') ?? DEFAULT_TIMEOUT_MS / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0)
    return { problem: 'WORKER_SPEECH_TIMEOUT_SECONDS is not a positive number' };
  const timeoutMs = seconds * 1000;

  return {
    speaker:
      service === 'elevenlabs'
        ? new ElevenLabsSpeaker(key, model, voice as string, price, fetchImpl, timeoutMs)
        : new DeepgramSpeaker(key, model, price, fetchImpl, timeoutMs),
  };
}

export type SpeakerLoad =
  /** `WORKER_SPEECH` is not set: the reply step idles. */
  | { kind: 'none' }
  | { kind: 'ready'; speaker: Speaker }
  /** It is set to something the worker cannot use: the reply step idles, and `problem` says why. */
  | { kind: 'misconfigured'; problem: string };

/** The adapter `WORKER_SPEECH` names. */
export function loadSpeaker(env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): SpeakerLoad {
  const name = read(env, 'WORKER_SPEECH')?.toLowerCase();
  if (!name) return { kind: 'none' };
  const built = buildSpeaker(name, env, fetchImpl);
  return 'speaker' in built
    ? { kind: 'ready', speaker: built.speaker }
    : { kind: 'misconfigured', problem: built.problem };
}
