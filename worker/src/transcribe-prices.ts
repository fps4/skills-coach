/**
 * What a transcription call costs, at list price (ADR-0035 §7), worked out the way `prices.ts` does it
 * for a model: one table, documented defaults, `WORKER_TRANSCRIBE_PRICES` laid over it without a release.
 *
 * A service bills by the minute of audio or by tokens, so a price is one or the other, keyed
 * `<service>/<model>`: `{"deepgram/nova-3": {"perMinute": 0.0043}}` or
 * `{"openai/gpt-transcribe": {"audioInputPerMTok": 1, "outputPerMTok": 5}}`. US dollars.
 *
 * Only prices read from the service's own published list are defaults. A model with none has to be set
 * in `WORKER_TRANSCRIBE_PRICES`, and the worker leaves the recordings queue idle until it is, because
 * an unpriced call posted as free would skew the weekly limit.
 */

export interface TranscribePrice {
  /** US dollars per minute of audio. */
  perMinute?: number;
  /** US dollars per million audio input tokens. */
  audioInputPerMTok?: number;
  /** US dollars per million text input tokens; the audio rate when not given. */
  textInputPerMTok?: number;
  /** US dollars per million output tokens. */
  outputPerMTok?: number;
}

export type TranscribePriceTable = Record<string, TranscribePrice>;

/**
 * Read 2026-12-11 from the services' public price pages (see `docs/guides/transcription.md`) and to be
 * checked against them again before the cost is relied on.
 */
export const DEFAULT_TRANSCRIBE_PRICES: Readonly<TranscribePriceTable> = Object.freeze({
  // Deepgram: Nova-3 monolingual, pre-recorded, pay as you go, $0.0043 per minute.
  'deepgram/nova-3': { perMinute: 0.0043 },
  // ElevenLabs: Scribe v2 and v3, $0.20 per hour.
  'elevenlabs/scribe_v2': { perMinute: 0.2 / 60 },
  'elevenlabs/scribe_v3': { perMinute: 0.2 / 60 },
});

/** What a call used, as far as the service reported it. */
export interface TranscribeUsage {
  seconds: number;
  audioInputTokens?: number;
  textInputTokens?: number;
  outputTokens?: number;
}

const isRate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const priceError = (detail: string) => new Error(`WORKER_TRANSCRIBE_PRICES ${detail}`);

/** The default table with `WORKER_TRANSCRIBE_PRICES` laid over it. Throws on a value that is not a price. */
export function transcribePriceTable(env: NodeJS.ProcessEnv): TranscribePriceTable {
  const raw = env.WORKER_TRANSCRIBE_PRICES?.trim();
  if (!raw) return { ...DEFAULT_TRANSCRIBE_PRICES };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw priceError('is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw priceError('is not an object');
  const table: TranscribePriceTable = { ...DEFAULT_TRANSCRIBE_PRICES };
  for (const [key, value] of Object.entries(parsed)) {
    const price = (value ?? {}) as TranscribePrice;
    const perMinute = isRate(price.perMinute);
    const tokens = isRate(price.audioInputPerMTok) && isRate(price.outputPerMTok);
    const optionalOk =
      (price.perMinute === undefined || perMinute) &&
      (price.audioInputPerMTok === undefined || isRate(price.audioInputPerMTok)) &&
      (price.textInputPerMTok === undefined || isRate(price.textInputPerMTok)) &&
      (price.outputPerMTok === undefined || isRate(price.outputPerMTok));
    if (!optionalOk || (!perMinute && !tokens)) {
      throw priceError(`needs perMinute, or audioInputPerMTok and outputPerMTok, as non-negative numbers, for ${key}`);
    }
    table[key] = {
      ...(perMinute ? { perMinute: price.perMinute as number } : {}),
      ...(price.audioInputPerMTok === undefined ? {} : { audioInputPerMTok: price.audioInputPerMTok }),
      ...(price.textInputPerMTok === undefined ? {} : { textInputPerMTok: price.textInputPerMTok }),
      ...(price.outputPerMTok === undefined ? {} : { outputPerMTok: price.outputPerMTok }),
    };
  }
  return table;
}

/** The price of a `<service>/<model>`, by its key or by the key it is a dated release of. */
export function transcribePriceOf(
  table: TranscribePriceTable,
  service: string,
  model: string,
): TranscribePrice | undefined {
  const key = `${service}/${model}`;
  if (table[key]) return table[key];
  const family = Object.keys(table)
    .filter((known) => key.startsWith(`${known}-`))
    .sort((a, b) => b.length - a.length)[0];
  return family ? table[family] : undefined;
}

/** Dollars for a call, rounded to the millionth; undefined when the usage the service gave cannot be priced. */
export function transcribeCost(price: TranscribePrice, usage: TranscribeUsage): number | undefined {
  let dollars: number;
  if (price.perMinute !== undefined) {
    dollars = (usage.seconds / 60) * price.perMinute;
  } else if (
    price.audioInputPerMTok !== undefined &&
    price.outputPerMTok !== undefined &&
    usage.audioInputTokens !== undefined &&
    usage.outputTokens !== undefined
  ) {
    const text = usage.textInputTokens ?? 0;
    dollars =
      (usage.audioInputTokens * price.audioInputPerMTok +
        text * (price.textInputPerMTok ?? price.audioInputPerMTok) +
        usage.outputTokens * price.outputPerMTok) /
      1_000_000;
  } else {
    return undefined;
  }
  return Math.round(dollars * 1_000_000) / 1_000_000;
}
