/**
 * Where one fine category stands for one learner: Open, Practising, Resting or Closed (ADR-0036 §6, §9).
 *
 * A mistake is finished when it has stopped, not when it has been explained. A category is **Open**
 * when a correction names it, **Practising** once its first drill is answered, **Resting** after a
 * run of right drill answers on enough different days, and **Closed** after enough later corrected
 * pieces of enough words in which it does not appear. A correction that names it again — in any
 * state — returns it to Open.
 *
 * Pure: no I/O, and no clock read — every transition is handed the moment it happened. The numbers
 * are the skill's own (`closingRuleOf`), passed in. The state is advisory, a learning aid and never a
 * score about a person (AGENTS.md).
 */

import type { ClosingRule } from './types.js';

export const FINE_CATEGORY_STATUSES = ['open', 'practising', 'resting', 'closed'] as const;

export type FineCategoryStatus = (typeof FINE_CATEGORY_STATUSES)[number];

export interface FineCategoryState {
  status: FineCategoryStatus;
  /** Right drill answers in a row, unbroken by a wrong one. Counted while Practising; zero otherwise. */
  run: number;
  /** The distinct days (UTC, `YYYY-MM-DD`) those answers were given on, oldest first. */
  days: string[];
  /** Corrected pieces long enough, without a mistake of this category, since it began Resting. */
  cleanPieces: number;
  /** When it last changed status — what "most recently" is measured from. */
  since: Date;
}

/** One answer to a drill for the category. A verdict the learner overrode is `correct` here too. */
export interface DrillAnswer {
  correct: boolean;
  at: Date;
}

/** One piece of written work once corrected, seen from one category. */
export interface CorrectedPiece {
  /** The correction names this category (or its family, which files under the category's other). */
  names: boolean;
  /** The words of the learner's own piece, not of the corrections. */
  words: number;
  at: Date;
}

/** The day an answer belongs to. UTC, so the same answer is on the same day wherever it is read. */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The words of a text: runs of letters or digits, so a lone dash or a stray mark is not one. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

const opened = (at: Date): FineCategoryState => ({ status: 'open', run: 0, days: [], cleanPieces: 0, since: at });

/**
 * A drill for the category was answered.
 *
 * Only Open and Practising move on a drill: a Resting or Closed category is waiting on written work,
 * and a slip in a drill is not a recurrence — a recurrence is a correction naming it. A drill answered
 * for a category nothing has named opens it and starts it Practising.
 */
export function drillAnswered(
  state: FineCategoryState | undefined,
  answer: DrillAnswer,
  rule: ClosingRule,
): FineCategoryState {
  const current = state ?? opened(answer.at);

  if (current.status === 'resting' || current.status === 'closed') return current;

  const practising: FineCategoryState =
    current.status === 'open' ? { ...current, status: 'practising', since: answer.at } : current;

  // A wrong answer puts the run back at nothing, and the days with it: they belonged to that run.
  if (!answer.correct) return { ...practising, run: 0, days: [] };

  const day = dayOf(answer.at);
  const days = practising.days.includes(day) ? practising.days : [...practising.days, day];
  const run = practising.run + 1;

  if (run >= rule.run && days.length >= rule.days) {
    return { status: 'resting', run: 0, days: [], cleanPieces: 0, since: answer.at };
  }
  return { ...practising, run, days };
}

/**
 * A piece of the learner's writing was corrected.
 *
 * If the correction names the category it is Open again, whatever it was: a mistake that has come back
 * is not finished. If it does not, only a Resting category is moved, and only by a piece of at least
 * `minWords` words; a shorter piece neither counts nor undoes the pieces that did. `undefined` comes
 * back only when nothing is known of the category and the piece does not name it.
 */
export function pieceCorrected(
  state: FineCategoryState | undefined,
  piece: CorrectedPiece,
  rule: ClosingRule,
): FineCategoryState | undefined {
  if (piece.names) {
    // Already Open and named again: the same state, not a new beginning.
    return state?.status === 'open' ? state : opened(piece.at);
  }

  if (state?.status !== 'resting' || piece.words < rule.minWords) return state;

  const cleanPieces = state.cleanPieces + 1;
  return cleanPieces >= rule.cleanPieces
    ? { ...state, status: 'closed', cleanPieces, since: piece.at }
    : { ...state, cleanPieces };
}

/**
 * Where a category stands once only the answers that count are taken into it.
 *
 * A drill whose key a learner disputed is withdrawn and its answers are not counted (ADR-0036 §8), so
 * the state is worked out again from the answers that remain: the ones given since the category was
 * last opened, oldest first, each by the same rule as it was given. Open and Practising are only ever
 * the answers since the category opened, so this gives exactly what the rules would have given had the
 * withdrawn answers never been made. The caller leaves the withdrawn answers out; this does not know
 * them.
 */
export function replayDrillAnswers(
  openedAt: Date,
  answers: readonly DrillAnswer[],
  rule: ClosingRule,
): FineCategoryState {
  return [...answers]
    .filter((answer) => answer.at.getTime() >= openedAt.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .reduce((state, answer) => drillAnswered(state, answer, rule), opened(openedAt));
}
