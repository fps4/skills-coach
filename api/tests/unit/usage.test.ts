/**
 * What a week of model spend adds up to, and when it is past the limit (ADR-0035 §7).
 *
 * Pure rules: which ISO week an instant falls in, the sum of what was posted, and the comparison
 * with a limit. Synthetic figures only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import { isOverLimit, isoWeekOf, sumUsage, type UsageFigures } from '../../src/domain/usage.js';
import { usageSchema } from '../../src/domain/schemas.js';

const entry = (over: Partial<UsageFigures> = {}): UsageFigures => ({
  costUsd: 0.01,
  inputTokens: 100,
  outputTokens: 50,
  audioSeconds: 0,
  ...over,
});

describe('the ISO week an instant falls in', () => {
  it('starts on Monday 00:00 UTC and ends the next Monday', () => {
    const week = isoWeekOf(new Date('2026-12-09T13:30:00Z')); // a Wednesday
    expect(week.key).toBe('2026-W50');
    expect(week.start.toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(week.end.toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });

  it('puts Sunday night in the week that is ending and Monday morning in the next', () => {
    expect(isoWeekOf(new Date('2026-12-13T23:59:59Z')).key).toBe('2026-W50');
    expect(isoWeekOf(new Date('2026-12-14T00:00:00Z')).key).toBe('2026-W51');
  });

  it('counts the days around New Year in the ISO year they belong to', () => {
    expect(isoWeekOf(new Date('2027-01-01T10:00:00Z')).key).toBe('2026-W53');
    expect(isoWeekOf(new Date('2024-12-30T10:00:00Z')).key).toBe('2025-W01');
    expect(isoWeekOf(new Date('2021-01-03T10:00:00Z')).key).toBe('2020-W53');
  });
});

describe('a week’s total', () => {
  it('is the sum of what was posted, in cost, tokens and audio seconds', () => {
    const total = sumUsage([
      entry({ costUsd: 0.5, inputTokens: 1000, outputTokens: 200 }),
      entry({ costUsd: 0.25, inputTokens: 10, outputTokens: 5, audioSeconds: 42 }),
    ]);
    expect(total).toEqual({ costUsd: 0.75, inputTokens: 1010, outputTokens: 205, audioSeconds: 42 });
  });

  it('is zero with nothing posted', () => {
    expect(sumUsage([])).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0 });
  });

  it('does not let floating point drift show in the figure', () => {
    expect(sumUsage([entry({ costUsd: 0.1 }), entry({ costUsd: 0.2 })]).costUsd).toBe(0.3);
  });
});

describe('the weekly limit', () => {
  it('is not passed while the spend is at or under it', () => {
    expect(isOverLimit(4.99, 5)).toBe(false);
    expect(isOverLimit(5, 5)).toBe(false);
  });

  it('is passed once the spend is over it', () => {
    expect(isOverLimit(5.01, 5)).toBe(true);
  });

  it('holds nothing back when no limit is configured', () => {
    expect(isOverLimit(1_000_000, undefined)).toBe(false);
  });
});

describe('a usage object on a post', () => {
  const valid = { model: 'model-x', inputTokens: 1200, outputTokens: 300, audioSeconds: 12.5, costUsd: 0.0123 };

  it('carries the model, the tokens, the seconds of audio and the cost', () => {
    expect(usageSchema.parse(valid)).toEqual(valid);
  });

  it('defaults tokens and audio to zero, because a call may use only one of them', () => {
    expect(usageSchema.parse({ model: 'model-x', costUsd: 0.5 })).toEqual({
      model: 'model-x',
      inputTokens: 0,
      outputTokens: 0,
      audioSeconds: 0,
      costUsd: 0.5,
    });
  });

  it('refuses a negative figure, a fractional token count and a missing model or cost', () => {
    expect(() => usageSchema.parse({ ...valid, costUsd: -1 })).toThrow();
    expect(() => usageSchema.parse({ ...valid, inputTokens: 1.5 })).toThrow();
    expect(() => usageSchema.parse({ ...valid, audioSeconds: -1 })).toThrow();
    expect(() => usageSchema.parse({ ...valid, model: '' })).toThrow();
    expect(() => usageSchema.parse({ model: 'model-x' })).toThrow();
  });
});
