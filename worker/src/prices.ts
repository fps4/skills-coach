/**
 * What a model call costs, at list price (ADR-0035 §6, §7).
 *
 * The runtime holds no price list; the worker works the cost out and posts it with the correction.
 * The prices are configuration, in one place: `DEFAULT_PRICES` below, replaced model by model by
 * `WORKER_PRICES` (a JSON object, `{"<model>": {"inputPerMTok": 1, "outputPerMTok": 5}}`) when the
 * list price changes — without a release. US dollars per million tokens.
 *
 * These defaults are the figures this was written with and MUST be checked against the provider's
 * current price list before the worker's cost is relied on: a wrong price skews the weekly limit.
 */

export interface Price {
  inputPerMTok: number;
  outputPerMTok: number;
}

export type PriceTable = Record<string, Price>;

/** The Claude 5 family's ids with their list prices. Check against the current price list. */
export const DEFAULT_PRICES: Readonly<PriceTable> = Object.freeze({
  'claude-haiku-5-5': { inputPerMTok: 1, outputPerMTok: 5 },
  'claude-sonnet-5-5': { inputPerMTok: 3, outputPerMTok: 15 },
  'claude-opus-5-5': { inputPerMTok: 5, outputPerMTok: 25 },
});

const priceSchemaError = (detail: string) => new Error(`WORKER_PRICES ${detail}`);

/** The default table with `WORKER_PRICES` laid over it. Throws on a value that is not a price. */
export function priceTable(env: NodeJS.ProcessEnv): PriceTable {
  const raw = env.WORKER_PRICES?.trim();
  if (!raw) return { ...DEFAULT_PRICES };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw priceSchemaError('is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw priceSchemaError('is not an object');
  const table: PriceTable = { ...DEFAULT_PRICES };
  for (const [model, price] of Object.entries(parsed)) {
    const { inputPerMTok, outputPerMTok } = (price ?? {}) as Partial<Price>;
    if (!isRate(inputPerMTok) || !isRate(outputPerMTok)) {
      throw priceSchemaError(`needs inputPerMTok and outputPerMTok, as non-negative numbers, for ${model}`);
    }
    table[model] = { inputPerMTok, outputPerMTok };
  }
  return table;
}

const isRate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The price of a model, by its id or by the id it is a dated release of; undefined when none is known. */
export function priceOf(table: PriceTable, model: string): Price | undefined {
  if (table[model]) return table[model];
  const family = Object.keys(table)
    .filter((known) => model.startsWith(`${known}-`))
    .sort((a, b) => b.length - a.length)[0];
  return family ? table[family] : undefined;
}

/** Dollars for a call, rounded to the millionth. Throws for a model with no price: an unpriced call is never posted as free. */
export function costOf(table: PriceTable, model: string, inputTokens: number, outputTokens: number): number {
  const price = priceOf(table, model);
  if (!price) throw new Error(`no price for model ${model}; add it to WORKER_PRICES`);
  const dollars = (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1_000_000;
  return Math.round(dollars * 1_000_000) / 1_000_000;
}
