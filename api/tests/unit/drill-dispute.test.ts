/**
 * What a learner may say when they dispute a drill's key, and how the disputed share is counted
 * (ADR-0036 §8). Every test is named as the rule it encodes.
 */

import { describe, expect, it } from 'vitest';
import { DISPUTE_REASON_MAX, disputeInputSchema, disputeShare } from '../../src/domain/drill-dispute.js';

describe('a dispute carries a line of why', () => {
  it('a reason is kept, trimmed', () => {
    expect(disputeInputSchema.parse({ reason: '  The key has the wrong verb form.  ' })).toEqual({
      reason: 'The key has the wrong verb form.',
    });
  });

  it('a dispute with no reason, or only spaces, is refused', () => {
    expect(disputeInputSchema.safeParse({}).success).toBe(false);
    expect(disputeInputSchema.safeParse({ reason: '   ' }).success).toBe(false);
  });

  it('a reason longer than a line is refused', () => {
    expect(disputeInputSchema.safeParse({ reason: 'x'.repeat(DISPUTE_REASON_MAX + 1) }).success).toBe(false);
    expect(disputeInputSchema.safeParse({ reason: 'x'.repeat(DISPUTE_REASON_MAX) }).success).toBe(true);
  });

  it('a field it does not know is refused rather than dropped', () => {
    expect(disputeInputSchema.safeParse({ reason: 'Wrong.', learnerId: 'someone' }).success).toBe(false);
  });
});

describe('the disputed share is disputed drills out of drills answered', () => {
  it('one disputed of four answered is a quarter', () => {
    expect(disputeShare(['a', 'b', 'c', 'd'], ['b'])).toEqual({ disputed: 1, answered: 4, share: 0.25 });
  });

  it('a drill disputed before it was answered is counted among those answered, so the share never passes one', () => {
    expect(disputeShare(['a'], ['a', 'z'])).toEqual({ disputed: 2, answered: 2, share: 1 });
  });

  it('a drill answered twice counts once', () => {
    expect(disputeShare(['a', 'a', 'b'], [])).toEqual({ disputed: 0, answered: 2, share: 0 });
  });

  it('a skill with nothing answered has no share, not a zero', () => {
    expect(disputeShare([], [])).toEqual({ disputed: 0, answered: 0, share: null });
  });
});
