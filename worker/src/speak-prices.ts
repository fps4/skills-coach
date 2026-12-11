/**
 * What a speech call costs, at list price (ADR-0035 §7), worked out the way `transcribe-prices.ts` does it for a
 * transcription: one table, documented defaults, `WORKER_SPEECH_PRICES` laid over it without a release.
 *
 * Both services bill by the thousand characters of the text sent, so a price is one number, keyed
 * `<service>/<model>`: `{"elevenlabs/eleven_multilingual_v2": {"perThousandCharacters": 0.08}}`. US dollars. A
 * key that is the start of a model's id (`deepgram/aura-2` for `aura-2-rhea-nl`, whose model id carries the voice)
 * prices every model that starts with it.
 *
 * Only prices read from a service's own published list are defaults. A model with none has to be set in
 * `WORKER_SPEECH_PRICES`, and the reply step idles until it is, because an unpriced call posted as free would skew
 * the weekly limit.
 */

export interface SpeakPrice {
  /** US dollars per thousand characters of the text spoken. */
  perThousandCharacters: number;
}

export type SpeakPriceTable = Record<string, SpeakPrice>;

/**
 * Read 2026-12-11 from the services' public price pages (see `docs/guides/speech.md`) and to be checked against
 * them again before the cost is relied on.
 */
export const DEFAULT_SPEAK_PRICES: Readonly<SpeakPriceTable> = Object.freeze({
  // ElevenLabs, elevenlabs.io/pricing/api, Text to Speech, per 1K characters: v2 Multilingual $0.08, Flash / Turbo $0.04.
  'elevenlabs/eleven_multilingual_v2': { perThousandCharacters: 0.08 },
  'elevenlabs/eleven_flash_v2_5': { perThousandCharacters: 0.04 },
  // Deepgram, deepgram.com/pricing, Text-to-speech, pay as you go, Aura-2, per 1k characters.
  'deepgram/aura-2': { perThousandCharacters: 0.03 },
});

const isRate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const priceError = (detail: string) => new Error(`WORKER_SPEECH_PRICES ${detail}`);

/** The default table with `WORKER_SPEECH_PRICES` laid over it. Throws on a value that is not a price. */
export function speakPriceTable(env: NodeJS.ProcessEnv): SpeakPriceTable {
  const raw = env.WORKER_SPEECH_PRICES?.trim();
  if (!raw) return { ...DEFAULT_SPEAK_PRICES };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw priceError('is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw priceError('is not an object');
  const table: SpeakPriceTable = { ...DEFAULT_SPEAK_PRICES };
  for (const [key, value] of Object.entries(parsed)) {
    const rate = (value as Partial<SpeakPrice> | null)?.perThousandCharacters;
    if (!isRate(rate)) throw priceError(`needs perThousandCharacters, as a non-negative number, for ${key}`);
    table[key] = { perThousandCharacters: rate };
  }
  return table;
}

/** The price of a model, by its key or by the longest key its id starts with; undefined when none is known. */
export function speakPriceOf(table: SpeakPriceTable, service: string, model: string): SpeakPrice | undefined {
  const key = `${service}/${model}`;
  if (table[key]) return table[key];
  const family = Object.keys(table)
    .filter((known) => key.startsWith(`${known}-`))
    .sort((a, b) => b.length - a.length)[0];
  return family ? table[family] : undefined;
}

/** Dollars for a call, rounded to the millionth. */
export function speakCost(price: SpeakPrice, characters: number): number {
  return Math.round(((characters * price.perThousandCharacters) / 1000) * 1_000_000) / 1_000_000;
}
