/**
 * A learner disputes a drill's key (ADR-0036 §8).
 *
 * A key is written by a worker or a coach and stored before the learner sees the drill; nothing is
 * judged while they practise. A learner who finds the key wrong says so with a line of why. The drill
 * is withdrawn at once and never offered again, its answers are left out of its category's state, and
 * a coach reads it. The share of drills disputed per skill is the test of whether generated keys can be
 * trusted, and it is counted from the first dispute.
 *
 * Pure: no I/O, no clock.
 */

import { z } from 'zod';

/** One line of why: long enough to say what is wrong with a key, short enough to be a line. */
export const DISPUTE_REASON_MAX = 300;

export const disputeInputSchema = z.object({ reason: z.string().trim().min(1).max(DISPUTE_REASON_MAX) }).strict();

export type DisputeInput = z.infer<typeof disputeInputSchema>;

/** How many drills of a skill were disputed, of how many were answered, and the share between them. */
export interface DisputeShare {
  disputed: number;
  answered: number;
  /** `disputed / answered`, or `null` while nothing has been answered: no figure is not a zero. */
  share: number | null;
}

/**
 * The disputed share of one skill. A drill disputed before it was answered still counts among those
 * answered, so the share cannot pass one; a drill answered more than once counts once. Identifiers are
 * the drills' own, and say nothing about whose they are.
 */
export function disputeShare(answeredIds: Iterable<string>, disputedIds: Iterable<string>): DisputeShare {
  const disputed = new Set(disputedIds);
  const answered = new Set([...answeredIds, ...disputed]);
  return {
    disputed: disputed.size,
    answered: answered.size,
    share: answered.size === 0 ? null : disputed.size / answered.size,
  };
}
