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
  replayDrillAnswers,
  wordCount,
  type FineCategoryState,
  type FineCategoryStatus,
} from '../domain/fine-category-state.js';
import type { ClosingRule, DrillItem, SubmissionAnswer } from '../domain/types.js';
import type { FineCategoryStateDoc } from '../db/collections.js';
import { conflict } from '../http/errors.js';
import { getPack } from './content.js';
import { disputedAmong } from './drill-disputes.js';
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

const WRITE_ATTEMPTS = 12;

interface StateKey {
  learnerId: string;
  packId: string;
  fineCategory: string;
  familyId: string;
}

/**
 * Read a category's state, compute the next one, and write it only if nobody wrote in between.
 *
 * Two answers from one learner can arrive together, and a plain read-then-replace would let the second
 * overwrite the first. The write names the revision it read (or, for a first write, relies on the
 * unique key); on a miss the whole read-compute-write runs again against what the other left, so every
 * answer is counted. `next` returns `undefined` for nothing to write; it may read what it needs, and
 * is called again on each retry.
 *
 * `openedAt` is kept beside the state: it is when a correction last named the category, and moves only
 * when the state is Open again — an answer or a rest leaves it where it was.
 */
async function update(
  ctx: ServiceContext,
  key: StateKey,
  now: Date,
  next: (
    current: FineCategoryState | undefined,
    doc: FineCategoryStateDoc | null,
  ) => FineCategoryState | undefined | Promise<FineCategoryState | undefined>,
): Promise<void> {
  const c = ctx.store.collections.fineCategoryState;
  const _id = fineCategoryStateIdFor(key.learnerId, key.packId, key.fineCategory);

  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const existing = await c.findOne({ _id });
    const state = await next(existing ? toState(existing) : undefined, existing);
    if (!state) return;
    const openedAt =
      state.status === 'open'
        ? state.since
        : (existing?.openedAt ?? (existing?.status === 'open' ? existing.since : state.since));

    if (!existing) {
      try {
        await c.insertOne({ _id, ...key, ...state, openedAt, updatedAt: now, rev: 0 });
        return;
      } catch (error) {
        if ((error as { code?: number }).code === 11000) continue;
        throw error;
      }
    }

    const written = await c.replaceOne(
      { _id, rev: existing.rev },
      { ...key, ...state, openedAt, updatedAt: now, rev: existing.rev + 1 },
    );
    if (written.matchedCount === 1) return;
  }
  throw conflict(`fine category ${key.fineCategory} is being written too fast to keep up; try again`);
}

/**
 * A drill that fixes a mistake was answered: move its category by the rule. Any other drill is not
 * this story's, and nothing is written for it. `correct` is the verdict that counted, an override
 * included.
 *
 * Once a learner has disputed any drill of the category, the state is worked out again from the
 * answers that count (`workedOut`) instead of moved by this one answer. That is what keeps an answer
 * and a dispute at once from counting it twice: the answer's row is already written, so a dispute that
 * worked the state out a moment before has counted it, and moving the state by it again would be the
 * second time.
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
  // A drill whose key was disputed is withdrawn: an answer that reached here a moment before it was is not counted.
  if ((await disputedAmong(ctx, learnerId, [item.drillItemId])).size > 0) return;

  const pack = await getPack(ctx, item.packId);
  const familyId = familyOfFine(pack, fineCategory);
  // Publishing refuses a drill for a category the skill does not declare; a skill edited since is the
  // only way here, and a state for a category the skill no longer has would be shown under no family.
  if (familyId === undefined) return;
  const rule = closingRuleOf(pack);
  const key = { learnerId, packId: item.packId, fineCategory, familyId };

  await update(ctx, key, now, async (current, doc) => {
    // Read inside the write, so a dispute filed after it is seen on the retry its own write forces.
    if (current && doc && (await hasDispute(ctx, key))) {
      const worked = await workedOut(ctx, key, current, doc, rule);
      if (worked) return worked.state;
    }
    return drillAnswered(current, { correct, at: now }, rule);
  });
}

const hasDispute = async (ctx: ServiceContext, { learnerId, packId, fineCategory }: StateKey): Promise<boolean> =>
  (await ctx.store.collections.drillDisputes.countDocuments({ learnerId, packId, fineCategory }, { limit: 1 })) > 0;

/**
 * Where a category stands on the answers that count: those of this learner's drills for it that are
 * not withdrawn, given since a correction last named it, each by the rule it was given by
 * (`replayDrillAnswers`). `state` is what to write, or `undefined` when the state as it is stands;
 * `null` when it cannot be worked out — a Resting state written before `openedAt` was kept — and the
 * caller moves it as it would have.
 */
async function workedOut(
  ctx: ServiceContext,
  key: StateKey,
  current: FineCategoryState,
  doc: FineCategoryStateDoc,
  rule: ClosingRule,
): Promise<{ state: FineCategoryState | undefined } | null> {
  // Closed is finished by written work: no answer moves it, and none is taken back from it.
  if (current.status === 'closed') return { state: undefined };
  const openedAt = doc.openedAt ?? (current.status === 'resting' ? undefined : current.since);
  if (!openedAt) return null;
  const c = ctx.store.collections;

  const own = await c.drillItems
    .find(
      {
        learnerId: key.learnerId,
        packId: key.packId,
        'payload.kind': 'fix',
        'payload.fineCategory': key.fineCategory,
      },
      { projection: { _id: 1 } },
    )
    .toArray();
  const ids = own.map((drill) => drill._id);
  const withdrawn = await disputedAmong(ctx, key.learnerId, ids);
  const kept = ids.filter((id) => !withdrawn.has(id));
  const answers =
    kept.length === 0
      ? []
      : await c.attempts
          .find({ learnerId: key.learnerId, drillItemId: { $in: kept } })
          .project<{ correct: boolean; at: Date }>({ correct: 1, at: 1 })
          .toArray();

  const worked = replayDrillAnswers(
    openedAt,
    answers.map((answer) => ({ correct: answer.correct, at: answer.at })),
    rule,
  );
  // Still resting on the answers that remain: its clean pieces are kept as they are.
  if (current.status === 'resting' && worked.status === 'resting') return { state: undefined };
  const same =
    worked.status === current.status &&
    worked.run === current.run &&
    worked.days.join() === current.days.join() &&
    worked.since.getTime() === current.since.getTime();
  return { state: same ? undefined : worked };
}

/**
 * A drill's key was disputed: leave its answers out of its category's state (ADR-0036 §8).
 *
 * The state is worked out again from the answers that remain (`workedOut`). Open and Practising are
 * worked out so; a Resting category is moved only if the answers that remain no longer rest it, and a
 * Closed one is finished and stays. A state written before `openedAt` was kept reads from `since`,
 * and a Resting one then cannot be worked out and is left as it is. The write names the revision it
 * read like every other, so a dispute and an answer at once both stand.
 */
export async function recordDisputedDrill(
  ctx: ServiceContext,
  learnerId: string,
  item: DrillItem,
  now: Date,
): Promise<void> {
  if (item.payload.kind !== 'fix') return;
  const fineCategory = item.payload.fineCategory;
  const pack = await getPack(ctx, item.packId);
  const familyId = familyOfFine(pack, fineCategory);
  if (familyId === undefined) return;
  const rule = closingRuleOf(pack);
  const key = { learnerId, packId: item.packId, fineCategory, familyId };

  await update(ctx, key, now, async (current, doc) => {
    if (!current || !doc) return undefined;
    return (await workedOut(ctx, key, current, doc, rule))?.state;
  });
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

  const key = { learnerId: input.learnerId, packId: input.packId };
  for (const [fineCategory, familyId] of named) {
    await update(ctx, { ...key, fineCategory, familyId }, input.now, (current) =>
      pieceCorrected(current, { names: true, words: input.words, at: input.now }, rule),
    );
  }

  const resting = await c.find({ ...key, status: 'resting' }).toArray();
  for (const doc of resting) {
    if (named.has(doc.fineCategory)) continue;
    // Re-read inside the write: another correction may have moved it since the list above.
    await update(
      ctx,
      { learnerId: doc.learnerId, packId: doc.packId, fineCategory: doc.fineCategory, familyId: doc.familyId },
      input.now,
      (current) => pieceCorrected(current, { names: false, words: input.words, at: input.now }, rule),
    );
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
  /** The family's implied other: where a mistake that fits no declared category is filed (ADR-0036 §3). */
  implied: boolean;
  /** How many times it has been named, and when last: the error log's own entry for it, 0 and null if none. */
  count: number;
  lastSeen: Date | null;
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

  // The error log keeps a count and a last-seen for a fine category beside its family's; the state does not.
  const logged = await ctx.store.collections.errorLog
    .find({ learnerId, fine: { $exists: true }, ...(packId ? { packId } : {}) })
    .toArray();
  const loggedBy = new Map(logged.map((entry) => [`${entry.packId}:${entry.category}`, entry]));

  const packs = new Map<string, Awaited<ReturnType<typeof getPack>> | null>();
  for (const id of new Set(docs.map((doc) => doc.packId))) {
    packs.set(id, await getPack(ctx, id).catch(() => null));
  }

  const readings: FineCategoryReading[] = docs.flatMap((doc) => {
    const pack = packs.get(doc.packId);
    // A pack taken away leaves its states behind with nothing to name them by; they are not read.
    if (!pack) return [];
    const declared = fineCategoriesOf(pack).find((fine) => fine.id === doc.fineCategory);
    const entry = loggedBy.get(`${doc.packId}:${doc.fineCategory}`);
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
        implied: declared?.implied ?? false,
        count: entry?.count ?? 0,
        lastSeen: entry?.lastSeen ?? null,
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
