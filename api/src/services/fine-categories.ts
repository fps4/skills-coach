/**
 * Where each of a learner's fine categories stands (ADR-0036 §6, §9).
 *
 * `domain/fine-category-state.ts` holds the rules; this is where they meet the database. A state moves
 * on two events and is written nowhere else: a drill answered (`recordDrillAnswer`, from
 * `services/drills.ts`) and a piece corrected (`recordCorrectedPiece`, from `services/corrections.ts`).
 * The numbers that close a category are the skill's own, read from its manifest each time.
 */

import { closingRuleOf, fineCategoriesOf, familyOfFine } from '../domain/fine-categories.js';
import {
  drillAnswered,
  pieceCorrected,
  wordCount,
  type FineCategoryState,
  type FineCategoryStatus,
} from '../domain/fine-category-state.js';
import type { ClosingRule, DrillItem, SubmissionAnswer } from '../domain/types.js';
import type { FineCategoryStateDoc } from '../db/collections.js';
import { getPack } from './content.js';
import type { ServiceContext } from './context.js';

export const fineCategoryStateIdFor = (learnerId: string, packId: string, fineCategory: string): string =>
  `${learnerId}:${packId}:${fineCategory}`;

const toState = (doc: FineCategoryStateDoc): FineCategoryState => ({
  status: doc.status,
  run: doc.run,
  days: doc.days,
  cleanPieces: doc.cleanPieces,
  since: doc.since,
});

async function save(
  ctx: ServiceContext,
  key: { learnerId: string; packId: string; fineCategory: string; familyId: string },
  state: FineCategoryState,
  now: Date,
): Promise<void> {
  const _id = fineCategoryStateIdFor(key.learnerId, key.packId, key.fineCategory);
  await ctx.store.collections.fineCategoryState.replaceOne(
    { _id },
    { ...key, ...state, updatedAt: now },
    { upsert: true },
  );
}

/**
 * A drill that fixes a mistake was answered: move its category by the rule. Any other drill is not
 * this story's, and nothing is written for it. `correct` is the verdict that counted, an override
 * included.
 */
export async function recordDrillAnswer(
  ctx: ServiceContext,
  learnerId: string,
  item: DrillItem,
  correct: boolean,
  now: Date,
): Promise<void> {
  if (item.payload.kind !== 'fix') return;
  const fineCategory = item.payload.fineCategory;

  const pack = await getPack(ctx, item.packId);
  const familyId = familyOfFine(pack, fineCategory);
  // Publishing refuses a drill for a category the skill does not declare; a skill edited since is the
  // only way here, and a state for a category the skill no longer has would be shown under no family.
  if (familyId === undefined) return;

  const existing = await ctx.store.collections.fineCategoryState.findOne({
    _id: fineCategoryStateIdFor(learnerId, item.packId, fineCategory),
  });
  const next = drillAnswered(existing ? toState(existing) : undefined, { correct, at: now }, closingRuleOf(pack));
  await save(ctx, { learnerId, packId: item.packId, fineCategory, familyId }, next, now);
}

/** The words of a learner's own piece: what they wrote, not what a coach put right. */
export function wordsOfPiece(answers: readonly SubmissionAnswer[]): number {
  return answers.reduce((total, answer) => total + wordCount(answer.text), 0);
}

export interface CorrectedPieceInput {
  learnerId: string;
  packId: string;
  /** The categories the correction named, as the correction filed them (fine ids, others, or families). */
  categories: string[];
  /** The words of the learner's own piece. */
  words: number;
  now: Date;
}

/**
 * A piece was corrected. Every fine category it names is Open again; every Resting category it does
 * not name is one clean piece nearer closing, if the piece was long enough. Returns the categories
 * the correction opened, which the drill request of its own story reads.
 */
export async function recordCorrectedPiece(ctx: ServiceContext, input: CorrectedPieceInput): Promise<string[]> {
  const pack = await getPack(ctx, input.packId);
  const rule = closingRuleOf(pack);
  const c = ctx.store.collections.fineCategoryState;

  const named = new Map<string, string>();
  for (const id of input.categories) {
    const familyId = familyOfFine(pack, id);
    if (familyId !== undefined) named.set(id, familyId);
  }

  for (const [fineCategory, familyId] of named) {
    const _id = fineCategoryStateIdFor(input.learnerId, input.packId, fineCategory);
    const existing = await c.findOne({ _id });
    const next = pieceCorrected(
      existing ? toState(existing) : undefined,
      { names: true, words: input.words, at: input.now },
      rule,
    );
    if (next)
      await save(ctx, { learnerId: input.learnerId, packId: input.packId, fineCategory, familyId }, next, input.now);
  }

  const resting = await c.find({ learnerId: input.learnerId, packId: input.packId, status: 'resting' }).toArray();
  for (const doc of resting) {
    if (named.has(doc.fineCategory)) continue;
    const next = pieceCorrected(toState(doc), { names: false, words: input.words, at: input.now }, rule);
    if (next) await save(ctx, doc, next, input.now);
  }

  return [...named.keys()];
}

/** One category as the learner reads it: where it stands, and what is left before it moves on. */
export interface FineCategoryReading {
  packId: string;
  familyId: string;
  fineCategory: string;
  name: string;
  status: FineCategoryStatus;
  /** Right drill answers in a row, and the distinct days among them — what Practising is counting. */
  run: number;
  daysRight: number;
  /** Corrected pieces long enough, without it, since it began Resting. */
  cleanPieces: number;
  since: Date;
  /** The skill's numbers: what the three counts above are counting towards. */
  closing: ClosingRule;
}

const ORDER: Record<FineCategoryStatus, number> = { open: 0, practising: 1, resting: 2, closed: 3 };

/**
 * A learner's own fine categories and where each stands, derived from the states on record. Those
 * that need work come first (Open, then Practising), then by family and id so the order is stable.
 * A category nothing has named has no state and is not listed.
 */
export async function listFineCategoryStates(
  ctx: ServiceContext,
  learnerId: string,
  packId?: string,
): Promise<FineCategoryReading[]> {
  const docs = await ctx.store.collections.fineCategoryState
    .find({ learnerId, ...(packId ? { packId } : {}) })
    .toArray();

  const packs = new Map<string, Awaited<ReturnType<typeof getPack>> | null>();
  for (const id of new Set(docs.map((doc) => doc.packId))) {
    packs.set(id, await getPack(ctx, id).catch(() => null));
  }

  const readings: FineCategoryReading[] = docs.flatMap((doc) => {
    const pack = packs.get(doc.packId);
    // A pack taken away leaves its states behind with nothing to name them by; they are not read.
    if (!pack) return [];
    const declared = fineCategoriesOf(pack).find((fine) => fine.id === doc.fineCategory);
    return [
      {
        packId: doc.packId,
        familyId: doc.familyId,
        fineCategory: doc.fineCategory,
        name: declared?.name ?? doc.fineCategory,
        status: doc.status,
        run: doc.run,
        daysRight: doc.days.length,
        cleanPieces: doc.cleanPieces,
        since: doc.since,
        closing: closingRuleOf(pack),
      },
    ];
  });

  return readings.sort(
    (a, b) =>
      ORDER[a.status] - ORDER[b.status] ||
      a.packId.localeCompare(b.packId) ||
      a.familyId.localeCompare(b.familyId) ||
      a.fineCategory.localeCompare(b.fineCategory),
  );
}
