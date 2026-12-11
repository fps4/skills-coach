/**
 * Where a learner's hand-in to an article's questions stands (ADR-0035 §11).
 *
 * Pure, so the rule that decides what the page says is read and tested apart from the page. The
 * clock is passed in: the page asks again as time passes, and a test asks at the time it chooses.
 */

import type { HandIn } from './types';

/** After this long without a correction the page says it is late (ADR-0035 §11). */
export const LATE_AFTER_MS = 10 * 60 * 1000;

export type HandInState =
  /** Corrected, with mistakes to read. */
  | 'corrected'
  /** Corrected, and there was nothing to change — not the same as waiting. */
  | 'clean'
  /** Held back because the learner's weekly model limit is spent. Not the worker's lateness. */
  | 'weekly-limit'
  | 'waiting'
  | 'late';

export function handInState(handIn: HandIn, now: number): HandInState {
  if (handIn.correction) return handIn.correction.items.length === 0 ? 'clean' : 'corrected';
  if (handIn.submission.waitingFor === 'weekly-limit') return 'weekly-limit';
  const waited = now - new Date(handIn.submission.createdAt).getTime();
  return waited >= LATE_AFTER_MS ? 'late' : 'waiting';
}

/** True while a correction may still arrive, which is when the page keeps looking for it. */
export function isAwaiting(handIn: HandIn): boolean {
  return handIn.correction === null;
}
