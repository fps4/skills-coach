/**
 * Disputed drills: which of a learner's are withdrawn, and what a coach reads of them (ADR-0036 §8).
 *
 * A dispute is filed by the learner through `services/drills.ts`, which also moves the category's
 * state. What lives here is the reading of it: the learner's own withdrawn drills, which today's
 * drills and the deck leave out, and the coach's list of a skill's disputed drills with the share.
 *
 * **What a coach reads is the drill and the reason, never the learner.** A dispute is read by its own
 * random id, not the drill's, because a drill's id carries a tag derived from its owner
 * (`services/context.ts`). No learner id, name or email is on it.
 */

import { disputeShare, type DisputeShare } from '../domain/drill-dispute.js';
import { fineCategoriesOf } from '../domain/fine-categories.js';
import type { FixPayload } from '../domain/types.js';
import { getPack } from './content.js';
import type { ServiceContext } from './context.js';

/** Which of these drills the learner has disputed: withdrawn, and never offered or counted again. */
export async function disputedAmong(
  ctx: ServiceContext,
  learnerId: string,
  drillItemIds: readonly string[],
): Promise<Set<string>> {
  if (drillItemIds.length === 0) return new Set();
  const found = await ctx.store.collections.drillDisputes
    .find({ learnerId, drillItemId: { $in: [...drillItemIds] } }, { projection: { drillItemId: 1 } })
    .toArray();
  return new Set(found.map((doc) => doc.drillItemId));
}

/** One disputed drill as a coach reads it. */
export interface DisputedDrill {
  /** Random: names the dispute, not the drill and not the learner. */
  disputeId: string;
  at: Date;
  /** The learner's line of why. */
  reason: string;
  form: FixPayload['form'];
  prompt: string;
  options?: string[];
  parts?: string[];
  key: string | string[];
  variants: string[];
  why: string;
  category: { fineCategory: string; familyId: string | null; name: string };
}

export interface DisputedDrillsReading extends DisputeShare {
  packId: string;
  drills: DisputedDrill[];
}

/**
 * A skill's disputed drills, newest first, with the share of its drills that were disputed out of
 * those answered. The share is counted over all of them, not over the page `limit` cuts.
 */
export async function listDisputedDrills(
  ctx: ServiceContext,
  packId: string,
  { limit = 50 }: { limit?: number } = {},
): Promise<DisputedDrillsReading> {
  const pack = await getPack(ctx, packId);
  const c = ctx.store.collections;

  const [disputedIds, fixIds] = await Promise.all([
    c.drillDisputes.distinct('drillItemId', { packId }),
    c.drillItems.distinct('_id', { packId, 'payload.kind': 'fix' }),
  ]);
  const answeredIds =
    fixIds.length === 0 ? [] : await c.attempts.distinct('drillItemId', { drillItemId: { $in: fixIds } });

  const docs = await c.drillDisputes
    .find({ packId })
    .sort({ at: -1, _id: 1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .toArray();
  const declared = new Map(fineCategoriesOf(pack).map((fine) => [fine.id, fine.name]));

  return {
    packId,
    ...disputeShare(answeredIds, disputedIds),
    drills: docs.map((doc) => ({
      disputeId: doc._id,
      at: doc.at,
      reason: doc.reason,
      form: doc.drill.form,
      prompt: doc.drill.prompt,
      ...(doc.drill.options ? { options: doc.drill.options } : {}),
      ...(doc.drill.parts ? { parts: doc.drill.parts } : {}),
      key: doc.drill.key,
      variants: doc.drill.variants,
      why: doc.drill.why,
      category: {
        fineCategory: doc.fineCategory,
        familyId: doc.familyId ?? null,
        name: declared.get(doc.fineCategory) ?? doc.fineCategory,
      },
    })),
  };
}
