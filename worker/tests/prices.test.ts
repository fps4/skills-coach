import { describe, expect, it } from 'vitest';
import { DEFAULT_PRICES, costOf, priceOf, priceTable } from '../src/prices.js';

describe('what a call costs', () => {
  it('works the cost out from tokens at the model’s price per million', () => {
    const table = priceTable({});
    const { inputPerMTok, outputPerMTok } = DEFAULT_PRICES['claude-haiku-5-5']!;
    expect(costOf(table, 'claude-haiku-5-5', 1_000_000, 0)).toBe(inputPerMTok);
    expect(costOf(table, 'claude-haiku-5-5', 0, 1_000_000)).toBe(outputPerMTok);
    expect(costOf(table, 'claude-haiku-5-5', 900, 120)).toBeCloseTo(
      (900 * inputPerMTok + 120 * outputPerMTok) / 1e6,
      8,
    );
  });

  it('prices a dated release of a model like the model', () => {
    expect(priceOf(priceTable({}), 'claude-haiku-5-5-20261001')).toEqual(DEFAULT_PRICES['claude-haiku-5-5']);
  });

  it('lets WORKER_PRICES replace a price or add a model, without a release', () => {
    const table = priceTable({
      WORKER_PRICES:
        '{"claude-haiku-5-5":{"inputPerMTok":2,"outputPerMTok":8},"other-model":{"inputPerMTok":1,"outputPerMTok":1}}',
    });
    expect(costOf(table, 'claude-haiku-5-5', 1_000_000, 1_000_000)).toBe(10);
    expect(costOf(table, 'other-model', 1_000_000, 0)).toBe(1);
    expect(table['claude-opus-5-5']).toEqual(DEFAULT_PRICES['claude-opus-5-5']);
  });

  it('refuses a price it cannot read, and a model with no price, rather than post a call as free', () => {
    expect(() => priceTable({ WORKER_PRICES: 'nope' })).toThrow(/not JSON/);
    expect(() => priceTable({ WORKER_PRICES: '{"m":{"inputPerMTok":-1,"outputPerMTok":1}}' })).toThrow(/non-negative/);
    expect(() => costOf(priceTable({}), 'unknown-model', 1, 1)).toThrow(/no price for model unknown-model/);
  });
});
