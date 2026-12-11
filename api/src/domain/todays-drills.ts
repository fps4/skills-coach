/**
 * Which drills a learner is given today (ADR-0036 §7).
 *
 * Only the drills of categories that still need work are offered: Open and Practising. A Resting
 * category is waiting on written work and a Closed one is finished. Of those, a drill is due when it
 * has not been answered, when its last answer was wrong, or when enough days have passed since it was
 * answered right: one day after the first right answer, three after the second in a row, seven after
 * the third and every one after. Never the same drill twice in a day, whatever the verdict, and at
 * most twenty a day, the category most recently wrong first.
 *
 * Pure: no I/O, and no clock read: the moment is handed in. Derived on every read from the answers
 * given; nothing here is stored, and nothing in it scores a person (AGENTS.md).
 */

import { dayOf, type FineCategoryStatus } from './fine-category-state.js';
import { normalize } from './matching.js';

/** The most drills one day offers. */
export const DAILY_LIMIT = 20;

/** Days until a drill returns after its first, second and third (and every later) right answer in a row. */
export const RETURN_AFTER_DAYS = [1, 3, 7] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** One answer to a drill. A verdict the learner overrode is `correct` here too. */
export interface DrillAnswer {
  correct: boolean;
  at: Date;
}

/** Where one fine category stands. `key` is whatever names it across skills, and the drills carry it. */
export interface CategoryStanding {
  key: string;
  status: FineCategoryStatus;
  /** When it last changed status. */
  since: Date;
}

/** One drill for a category, with every answer the learner gave it, in any order. */
export interface DrillHistory {
  drillItemId: string;
  categoryKey: string;
  answers: readonly DrillAnswer[];
  /** The mistake it fixes came from an answer to the learner's current chapter (`sourcedFromChapter`). */
  fromChapter?: boolean;
}

export interface TodaysDrillsInput {
  now: Date;
  categories: readonly CategoryStanding[];
  drills: readonly DrillHistory[];
}

export interface TodaysDrills {
  /** The drills to offer, in the order to offer them: at most `DAILY_LIMIT`. */
  drills: DrillHistory[];
  /** How many were due before the limit cut them: what is waiting, not only what is offered. */
  due: number;
}

/** Whole UTC calendar days from `from` to `to`, so an answer at 23:59 is a day old at 00:01. */
export function daysBetween(from: Date, to: Date): number {
  const start = Date.parse(`${dayOf(from)}T00:00:00Z`);
  const end = Date.parse(`${dayOf(to)}T00:00:00Z`);
  return Math.round((end - start) / DAY_MS);
}

const inOrder = (answers: readonly DrillAnswer[]): DrillAnswer[] =>
  [...answers].sort((a, b) => a.at.getTime() - b.at.getTime());

/** Right answers in a row at the end of the answers, unbroken by a wrong one. */
export function rightRun(answers: readonly DrillAnswer[]): number {
  let run = 0;
  for (const answer of inOrder(answers).reverse()) {
    if (!answer.correct) break;
    run += 1;
  }
  return run;
}

/** Days a drill rests after `run` right answers in a row. */
export function restAfter(run: number): number {
  return RETURN_AFTER_DAYS[Math.min(Math.max(run, 1), RETURN_AFTER_DAYS.length) - 1]!;
}

function isDue(history: DrillHistory, status: FineCategoryStatus, now: Date): boolean {
  const answers = inOrder(history.answers);
  const last = answers[answers.length - 1];
  if (!last) return true;

  const age = daysBetween(last.at, now);
  if (age < 1) return false; // answered today, right or wrong

  // The schedule belongs to a category being practised. One a correction has opened again has a
  // mistake that came back, and what rested for days is asked again.
  if (!last.correct || status === 'open') return true;
  return age >= restAfter(rightRun(answers));
}

/** When a category was last wrong: a drill answered wrong, or a correction that opened it. */
function lastWrong(category: CategoryStanding, drills: readonly DrillHistory[]): number {
  const wrong = drills.flatMap((drill) => drill.answers.filter((answer) => !answer.correct).map((a) => a.at.getTime()));
  // An Open category was just named by a correction; a Practising one has no later mark than its first answer.
  if (category.status === 'open') wrong.push(category.since.getTime());
  return wrong.length > 0 ? Math.max(...wrong) : category.since.getTime();
}

/**
 * Whether a drill's source sentence is one the learner wrote in answer to the chapter: the same
 * sentence as one of the originals corrected in those answers, compared as a drill's free text is
 * (`matching.ts::normalize`, nothing looser). A drill with no source sentence is from no chapter.
 */
export function sourcedFromChapter(sourceOriginal: string | undefined, chapterOriginals: readonly string[]): boolean {
  if (!sourceOriginal || normalize(sourceOriginal) === '') return false;
  const wanted = normalize(sourceOriginal);
  return chapterOriginals.some((original) => normalize(original) === wanted);
}

const lastAnswered = (history: DrillHistory): number =>
  history.answers.reduce((latest, answer) => Math.max(latest, answer.at.getTime()), Number.NEGATIVE_INFINITY);

/**
 * The drills to give today. Open and Practising categories only; the due drills of the category most
 * recently wrong first, and within one the drill left longest (never answered, first), then by id so the
 * same answers give the same day. The drills from the current chapter's answers come first, in that same
 * order among themselves, and only then the rest — before the limit cuts the list.
 */
export function selectTodaysDrills(input: TodaysDrillsInput): TodaysDrills {
  const byCategory = new Map<string, DrillHistory[]>();
  for (const drill of input.drills) {
    byCategory.set(drill.categoryKey, [...(byCategory.get(drill.categoryKey) ?? []), drill]);
  }

  const needingWork = input.categories
    .filter((category) => category.status === 'open' || category.status === 'practising')
    .map((category) => ({ category, drills: byCategory.get(category.key) ?? [] }))
    .sort(
      (a, b) =>
        lastWrong(b.category, b.drills) - lastWrong(a.category, a.drills) ||
        a.category.key.localeCompare(b.category.key),
    );

  const due = needingWork.flatMap(({ category, drills }) =>
    drills
      .filter((drill) => isDue(drill, category.status, input.now))
      .sort((a, b) => lastAnswered(a) - lastAnswered(b) || a.drillItemId.localeCompare(b.drillItemId)),
  );

  const ordered = [...due.filter((drill) => drill.fromChapter), ...due.filter((drill) => !drill.fromChapter)];

  return { drills: ordered.slice(0, DAILY_LIMIT), due: ordered.length };
}
