import { describe, expect, it } from 'vitest';

import { formatUsd, formatWeekTurn } from './usage';

describe('formatUsd', () => {
  it('shows dollars and cents', () => {
    expect(formatUsd(0.75)).toBe('$0.75');
    expect(formatUsd(5)).toBe('$5.00');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('keeps a cost under a cent from reading as nothing', () => {
    expect(formatUsd(0.0123 / 10)).toBe('$0.0012');
  });
});

describe('formatWeekTurn', () => {
  it('names the weekday, the date and the hour, in UTC', () => {
    expect(formatWeekTurn('2026-12-14T00:00:00.000Z')).toBe('Monday 14 December 2026, 00:00 UTC');
  });
});
