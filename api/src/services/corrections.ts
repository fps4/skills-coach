/**
 * Corrections, and the error-log arithmetic they trigger.
 *
 * This is where the ADR-0001 boundary is at its most concrete. The coach supplies *judgement* —
 * which category each mistake belongs to. Everything downstream is the runtime's: counters,
 * clean-block runs, status transitions, and therefore what gets re-drilled next block. A coach
 * cannot write a counter, only report an occurrence.
 *
 * Categories are validated against the pack's declared vocabulary. An invented category would
 * accumulate its own counters and never join anything — a silent break in the adaptation loop —
 * so it is rejected rather than accepted.
 */

import { conflict, invalid, notFound } from '../http/errors.js';
import { resolveCorrectionCategories, tallyCategories } from '../domain/error-log.js';
import { otherIdOf } from '../domain/fine-categories.js';
import { postCorrectionSchema, type PostCorrectionInput } from '../domain/schemas.js';
import type { Correction, ErrorLogEntry } from '../domain/types.js';
import type { CorrectionDoc, ErrorLogDoc } from '../db/collections.js';
import { getPack } from './content.js';
import { queueDrillRequests } from './drill-requests.js';
import { groupByCategory, recordOccurrences } from './error-log.js';
import { recordCorrectedPiece, wordsOfPiece } from './fine-categories.js';
import { getSubmission, occurrencePlace } from './submissions.js';
import { newEventId, type ServiceContext } from './context.js';
import { recordUsage } from './usage.js';

const toCorrection = (doc: CorrectionDoc): Correction => {
  const { _id, ...rest } = doc;
  return { ...rest, correctionId: _id };
};
const toEntry = (doc: ErrorLogDoc): ErrorLogEntry => {
  const { _id: _ignored, ...rest } = doc;
  return rest;
};

export interface CorrectionResult {
  correction: Correction;
  /** Error-log entries as they stand after the correction — what moved, and to what status. */
  errorLog: ErrorLogEntry[];
}

export async function postCorrection(
  ctx: ServiceContext,
  submissionId: string,
  input: PostCorrectionInput,
): Promise<CorrectionResult> {
  const parsed = postCorrectionSchema.parse(input);
  const submission = await getSubmission(ctx, submissionId);

  const existing = await ctx.store.collections.corrections.findOne({ submissionId });
  if (existing) {
    throw conflict(`submission ${submissionId} has already been corrected`);
  }

  const pack = await getPack(ctx, submission.packId);
  // Nothing is invented at correction time (ADR-0036 §3): an id is a declared fine category, a family's
  // other, or a family — and a family that declares fine categories files under its other.
  const named = [...new Set(parsed.items.flatMap((item) => item.categories))];
  const { unknown, declared } = resolveCorrectionCategories(pack, named);
  if (unknown.length > 0) {
    throw invalid(`pack ${pack.packId} does not declare these error categories: ${unknown.join(', ')}`, {
      unknownCategories: unknown,
      declared,
    });
  }
  const items = parsed.items.map((item) => ({
    ...item,
    categories: resolveCorrectionCategories(pack, item.categories).resolved,
  }));

  const now = ctx.now();
  const doc: CorrectionDoc = {
    _id: newEventId(),
    submissionId,
    learnerId: submission.learnerId,
    items,
    categoryTally: tallyCategories(items),
    ratings: parsed.ratings,
    note: parsed.note,
    correctedBy: 'external-coach',
    model: parsed.model,
    at: now,
  };
  try {
    await ctx.store.collections.corrections.insertOne(doc);
  } catch (error) {
    // Two corrections at once both passed the check above and the unique index let one through. The
    // loser is the same conflict the sequential case gives, before anything is counted.
    if ((error as { code?: number }).code === 11000) {
      throw conflict(`submission ${submissionId} has already been corrected`);
    }
    throw error;
  }

  await ctx.store.collections.submissions.updateOne(
    { _id: submissionId },
    { $set: { status: 'corrected' as const, correctedAt: now } },
  );

  // Where the occurrences are counted: a lesson's block, or — for work outside any block — the one
  // the learner is on (`occurrencePlace`).
  const place = await occurrencePlace(ctx, submission);
  const errorLog = await recordOccurrences(ctx, {
    learnerId: submission.learnerId,
    packId: submission.packId,
    blockOrder: place.blockOrder,
    byCategory: groupByCategory(items, place.ref),
    now,
  });

  // Where each fine category stands moves with the piece: named ones reopen, resting ones may close.
  const opened = await recordCorrectedPiece(ctx, {
    learnerId: submission.learnerId,
    packId: submission.packId,
    categories: items.flatMap((item) => item.categories),
    words: wordsOfPiece(submission.answers),
    now,
  });

  // Each category it named asks for drills, unless six wait already (ADR-0036 §5). The runtime asks,
  // never whoever corrected.
  await queueDrillRequests(ctx, {
    learnerId: submission.learnerId,
    packId: submission.packId,
    categories: opened,
    items,
    now,
  });

  // What the correction cost, filed against the learner whose work it was (ADR-0035 §7). Kept off the
  // correction itself: the learner reads that back, and the cost is not theirs to see per answer.
  if (parsed.usage)
    await recordUsage(ctx, submission.learnerId, parsed.usage, { kind: 'correction', id: submissionId });

  return { correction: toCorrection(doc), errorLog };
}

export async function getCorrection(ctx: ServiceContext, submissionId: string): Promise<Correction> {
  const doc = await ctx.store.collections.corrections.findOne({ submissionId });
  if (!doc) throw notFound(`correction for submission ${submissionId}`);
  return toCorrection(doc);
}

export async function listErrorLog(ctx: ServiceContext, learnerId: string, packId?: string): Promise<ErrorLogEntry[]> {
  // Families only: a fine category's count is already inside its family's, and the progress page and
  // every brief read families (ADR-0036 §2).
  const filter: Record<string, unknown> = { learnerId, fine: { $exists: false } };
  if (packId) filter.packId = packId;
  const docs = await ctx.store.collections.errorLog.find(filter).toArray();
  return docs.map(toEntry).sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

/** One mistake filed under a family's other: what was written, how it was put right, and the family. Never whose. */
export interface UnfiledOccurrence {
  family: string;
  category: string;
  original: string;
  corrected: string;
  at: Date;
}

/**
 * What fell under any family's other in a pack, oldest first (ADR-0036 §3) — what a coach reads to
 * decide whether a new fine category is warranted. Read from the corrections, not the error log: a
 * log entry keeps only its latest few examples and is per learner, and neither is wanted here.
 */
export async function listUnfiled(ctx: ServiceContext, packId: string): Promise<UnfiledOccurrence[]> {
  const pack = await getPack(ctx, packId);
  const familyOfOther = new Map(pack.errorCategories.map((family) => [otherIdOf(family.id), family.id]));

  const submissionIds = await ctx.store.collections.submissions.distinct('_id', { packId });
  const docs = await ctx.store.collections.corrections
    .find({ submissionId: { $in: submissionIds }, 'items.categories': { $in: [...familyOfOther.keys()] } })
    .sort({ at: 1 })
    .toArray();

  return docs.flatMap((doc) =>
    doc.items.flatMap((item) =>
      item.categories.flatMap((category) => {
        const family = familyOfOther.get(category);
        return family === undefined
          ? []
          : [{ family, category, original: item.original, corrected: item.corrected, at: doc.at }];
      }),
    ),
  );
}
