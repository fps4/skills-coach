/**
 * What the page says of a hand-in, and when (ADR-0035 §11). Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import { handInState, isAwaiting, LATE_AFTER_MS } from './written-answers';
import type { Correction, HandIn } from './types';

const HANDED_IN = '2026-01-05T10:00:00.000Z';
const at = (offsetMs: number) => new Date(HANDED_IN).getTime() + offsetMs;

const correction = (items: Correction['items']): Correction => ({
  correctionId: 'c1',
  submissionId: 's1',
  items,
  categoryTally: {},
  at: HANDED_IN,
});

const handIn = (
  overrides: Partial<HandIn['submission']> = {},
  corrected: Correction | null = null,
  waitsForWeeklyLimit = false,
): HandIn => ({
  submission: {
    submissionId: 's1',
    packId: 'p1',
    source: { kind: 'article', id: 'a1' },
    answers: [{ ref: 'q1', text: 'Een antwoord.' }],
    status: corrected ? 'corrected' : 'pending',
    createdAt: HANDED_IN,
    ...overrides,
  },
  correction: corrected,
  waitsForWeeklyLimit,
});

describe('where a hand-in stands', () => {
  it('waits for correction while it is young', () => {
    expect(handInState(handIn(), at(0))).toBe('waiting');
    expect(handInState(handIn(), at(LATE_AFTER_MS - 1))).toBe('waiting');
  });

  it('is late once ten minutes have passed with no correction', () => {
    expect(LATE_AFTER_MS).toBe(10 * 60 * 1000);
    expect(handInState(handIn(), at(LATE_AFTER_MS))).toBe('late');
    expect(handInState(handIn(), at(3 * 60 * 60 * 1000))).toBe('late');
  });

  it('says it waits for the weekly limit, however long, and never calls that late', () => {
    const held = handIn({}, null, true);
    expect(handInState(held, at(0))).toBe('weekly-limit');
    expect(handInState(held, at(5 * LATE_AFTER_MS))).toBe('weekly-limit');
  });

  it('is corrected once a correction with mistakes is there, however long ago it was handed in', () => {
    const item = { original: 'a', corrected: 'b', categories: ['spelling'] };
    expect(handInState(handIn({}, correction([item])), at(5 * LATE_AFTER_MS))).toBe('corrected');
  });

  it('is clean when it was corrected with nothing to change, which is not the same as waiting', () => {
    expect(handInState(handIn({}, correction([])), at(0))).toBe('clean');
  });

  it('is awaited only until it is corrected', () => {
    expect(isAwaiting(handIn())).toBe(true);
    expect(isAwaiting(handIn({}, correction([])))).toBe(false);
  });
});
