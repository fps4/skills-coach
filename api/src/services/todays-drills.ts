/**
 * A learner's drills for today (ADR-0036 §7).
 *
 * `domain/todays-drills.ts` holds the rule; this reads what it needs: where the learner's fine
 * categories stand, their drills that fix a mistake, and the answers they gave. Nothing is stored for
 * it. What is due is worked out from those each time it is read, so an answer given a moment ago is
 * already in it, and nothing here can drift from the attempts it is made of.
 *
 * The chapter the learner is on leads (US-0030): a drill whose source sentence is one corrected in
 * their written answers to that chapter is offered before the others. That link is read from what is
 * already kept — the answer's article, its correction, the drill's own source — not from a new record.
 */

import { promptFor, type DrillPrompt } from '../domain/grading.js';
import {
  selectTodaysDrills,
  sourcedFromChapter,
  type CategoryStanding,
  type DrillHistory,
} from '../domain/todays-drills.js';
import type { FineCategoryStatus } from '../domain/fine-category-state.js';
import { currentChapters } from './books.js';
import { listDrillItems } from './content.js';
import { disputedAmong } from './drill-disputes.js';
import { seedFrom } from './drills.js';
import { listFineCategoryStates } from './fine-categories.js';
import type { ServiceContext } from './context.js';

/** The category a drill is for, as the learner reads it beside the drill. */
export interface TodaysDrillCategory {
  packId: string;
  familyId: string;
  fineCategory: string;
  name: string;
  status: FineCategoryStatus;
}

/** One drill to practise today: a prompt, never its key. It is answered at `POST /drills/:id/attempts`. */
export interface TodaysDrill {
  drillItemId: string;
  stage: 1;
  prompt: DrillPrompt;
  category: TodaysDrillCategory;
}

export interface TodaysDrillsReading {
  items: TodaysDrill[];
  /** How many were due, of which `items` is the first twenty. */
  due: number;
}

const categoryKey = (packId: string, fineCategory: string): string => `${packId}:${fineCategory}`;

export async function todaysDrills(
  ctx: ServiceContext,
  learnerId: string,
  now: Date,
  packId?: string,
): Promise<TodaysDrillsReading> {
  const readings = await listFineCategoryStates(ctx, learnerId, packId);
  const needingWork = readings.filter((reading) => reading.status === 'open' || reading.status === 'practising');
  if (needingWork.length === 0) return { items: [], due: 0 };

  const categories: CategoryStanding[] = needingWork.map((reading) => ({
    key: categoryKey(reading.packId, reading.fineCategory),
    status: reading.status,
    since: reading.since,
  }));
  const readingOf = new Map(needingWork.map((reading) => [categoryKey(reading.packId, reading.fineCategory), reading]));

  // The learner's own deck: published drills and those of a block written for them, never another's.
  const listed = await listDrillItems(ctx, { learnerId, packId, kind: 'fix' });
  // A drill whose key the learner disputed is withdrawn and never offered again (ADR-0036 §8).
  const withdrawn = await disputedAmong(
    ctx,
    learnerId,
    listed.map((item) => item.drillItemId),
  );
  const candidates = listed.filter((item) => !withdrawn.has(item.drillItemId));
  const items = candidates.flatMap((item) =>
    item.payload.kind === 'fix' && readingOf.has(categoryKey(item.packId, item.payload.fineCategory))
      ? [{ item, key: categoryKey(item.packId, item.payload.fineCategory) }]
      : [],
  );
  if (items.length === 0) return { items: [], due: 0 };

  const attempts = await ctx.store.collections.attempts
    .find({ learnerId, drillItemId: { $in: items.map(({ item }) => item.drillItemId) } })
    .project<{ drillItemId: string; correct: boolean; at: Date }>({ drillItemId: 1, correct: 1, at: 1 })
    .toArray();
  const answersOf = new Map<string, { correct: boolean; at: Date }[]>();
  for (const attempt of attempts) {
    answersOf.set(attempt.drillItemId, [
      ...(answersOf.get(attempt.drillItemId) ?? []),
      { correct: attempt.correct, at: attempt.at },
    ]);
  }

  const chapterMistakes = await mistakesInCurrentChapters(ctx, learnerId, packId);

  const histories: DrillHistory[] = items.map(({ item, key }) => ({
    drillItemId: item.drillItemId,
    categoryKey: key,
    answers: answersOf.get(item.drillItemId) ?? [],
    ...(item.payload.kind === 'fix' && sourcedFromChapter(item.payload.source.original, chapterMistakes)
      ? { fromChapter: true }
      : {}),
  }));
  const itemOf = new Map(items.map(({ item }) => [item.drillItemId, item]));

  const picked = selectTodaysDrills({ now, categories, drills: histories });

  return {
    due: picked.due,
    items: picked.drills.map((drill) => {
      const item = itemOf.get(drill.drillItemId)!;
      const reading = readingOf.get(drill.categoryKey)!;
      return {
        drillItemId: item.drillItemId,
        stage: 1,
        // Seeded from the item id, as a deck's prompts are, so a reload shows the same bank.
        prompt: promptFor(item, 1, seedFrom(item.drillItemId)),
        category: {
          packId: reading.packId,
          familyId: reading.familyId,
          fineCategory: reading.fineCategory,
          name: reading.name,
          status: reading.status,
        },
      };
    }),
  };
}

/**
 * The sentences the learner wrote in answer to the chapters they are on, as their corrections kept
 * them. Only their own submissions are looked at; none when they have no book.
 */
async function mistakesInCurrentChapters(ctx: ServiceContext, learnerId: string, packId?: string): Promise<string[]> {
  const chapters = await currentChapters(ctx, learnerId, packId);
  if (chapters.length === 0) return [];
  const c = ctx.store.collections;
  const answers = await c.submissions
    .find(
      { learnerId, 'source.kind': 'article', 'source.id': { $in: chapters.map((chapter) => chapter.articleId) } },
      { projection: { _id: 1 } },
    )
    .toArray();
  if (answers.length === 0) return [];
  const corrections = await c.corrections
    .find({ learnerId, submissionId: { $in: answers.map((answer) => answer._id) } }, { projection: { items: 1 } })
    .toArray();
  return corrections.flatMap((correction) => correction.items.map((item) => item.original));
}
