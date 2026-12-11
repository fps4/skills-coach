/**
 * Requests for drills, and the drills posted for them (ADR-0036 §5).
 *
 * A correction that names a fine category asks for drills for that learner and category — queued here
 * by the runtime, never by whoever corrected — unless six unanswered ones already wait. The worker, or
 * a coach in a session, reads the queue through `/coach/v1`, writes six drills and posts them. The
 * runtime checks each against its own form (`domain/fix-drill.ts`) and files them in the learner's own
 * drill block (ADR-0015); nothing here writes a drill (ADR-0001).
 *
 * **What the queue hands out is the work, never the learner.** An item carries the category (its name,
 * rule and example), the mistake's two sentences, the learner's working world and the skill's content
 * language, and an opaque id that is random, not derived from anything. What a post answers with is
 * the same: that the request is answered and how many drills were stored. It does not return the
 * stored drills' ids, because those carry a tag derived from the learner (`services/context.ts`).
 */

import { randomUUID } from 'node:crypto';
import { conflict, invalid, notFound } from '../http/errors.js';
import {
  DRILLS_PER_REQUEST,
  mistakeFor,
  needsDrillRequest,
  postDrillsSchema,
  requestedDrillProblems,
  type DrillRequestStatus,
  type Mistake,
  type PostDrillsInput,
} from '../domain/drill-request.js';
import { fineCategoriesOf, familyOfFine, type ResolvedFineCategory } from '../domain/fine-categories.js';
import type { FixPayload, LearnerProfile } from '../domain/types.js';
import type { BlockDoc, DrillRequestDoc } from '../db/collections.js';
import { getPack } from './content.js';
import { disputedAmong } from './drill-disputes.js';
import { blockIdFor, drillIdFor, type ServiceContext } from './context.js';
import * as usage from './usage.js';

/**
 * The learner's own block for the drills written from their mistakes, one per skill. It is a draft, so
 * it is not one of the skill's blocks on the learner's pack page and never becomes the block they are
 * "on"; the drills in it are found by learner and category. The order is far above any a coach numbers
 * a block with, because a block's position is (skill, owner, order).
 */
export const DRILL_BLOCK = { order: 1000, slug: 'fix-drills', title: 'Drills for my mistakes' } as const;

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number }).code === 11000;

// ---------------------------------------------------------------------------
// Queueing, from a correction
// ---------------------------------------------------------------------------

export interface QueueDrillRequestsInput {
  learnerId: string;
  packId: string;
  /** The fine categories the correction opened (`recordCorrectedPiece`'s answer). */
  categories: string[];
  /** The correction's items, as filed: where each category's mistake is read from. */
  items: { original: string; corrected: string; categories: string[] }[];
  now: Date;
}

/**
 * Queue a request for each opened category that has fewer than six unanswered drills waiting — a
 * drill is unanswered while its learner has no state on it, and a request still open counts as the
 * six it will bring. Returns how many were queued.
 */
export async function queueDrillRequests(ctx: ServiceContext, input: QueueDrillRequestsInput): Promise<number> {
  if (input.categories.length === 0) return 0;
  const pack = await getPack(ctx, input.packId);
  const c = ctx.store.collections;
  let queued = 0;

  for (const fineCategory of new Set(input.categories)) {
    const familyId = familyOfFine(pack, fineCategory);
    const mistake = mistakeFor(input.items, fineCategory);
    if (familyId === undefined || mistake === undefined) continue;

    const own = await c.drillItems
      .find(
        {
          learnerId: input.learnerId,
          packId: input.packId,
          'payload.kind': 'fix',
          'payload.fineCategory': fineCategory,
        },
        { projection: { _id: 1 } },
      )
      .toArray();
    // A drill whose key the learner disputed is withdrawn: it is not waiting to be answered, and a new
    // one is asked for in its place (ADR-0036 §8).
    const withdrawn = await disputedAmong(
      ctx,
      input.learnerId,
      own.map((doc) => doc._id),
    );
    const live = own.filter((doc) => !withdrawn.has(doc._id));
    const answered =
      live.length === 0
        ? 0
        : await c.drillState.countDocuments({
            learnerId: input.learnerId,
            drillItemId: { $in: live.map((doc) => doc._id) },
          });
    const openRequests = await c.drillRequests.countDocuments({
      learnerId: input.learnerId,
      packId: input.packId,
      fineCategory,
      status: 'requested',
    });
    if (!needsDrillRequest({ unansweredDrills: live.length - answered, openRequests })) continue;

    const doc: DrillRequestDoc = {
      _id: randomUUID(),
      learnerId: input.learnerId,
      packId: input.packId,
      fineCategory,
      familyId,
      status: 'requested',
      mistake,
      requestedAt: input.now,
    };
    try {
      await c.drillRequests.insertOne(doc);
      queued += 1;
    } catch (error) {
      // Two corrections at once both found none waiting; the unique index let one ask.
      if (!isDuplicateKey(error)) throw error;
    }
  }
  return queued;
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/** One request as the worker or a coach reads it: the work, and nothing about who it is for. */
export interface QueuedDrillRequest {
  requestId: string;
  status: DrillRequestStatus;
  requestedAt: Date;
  /** The language the drills are written in. */
  contentLanguage: string;
  /** How many drills to post. */
  drills: number;
  /** The category to drill: its name, rule and example. An implied other has no rule. */
  fineCategory: ResolvedFineCategory;
  /** The mistake: what the learner wrote and how it was put right. The first drill is made from it. */
  mistake: Mistake;
  /** The learner's working world, so the drills are about it. Null when they gave none. */
  profile: LearnerProfile | null;
}

/**
 * Requests in the queue, oldest first so nothing starves. A learner past the weekly model limit has
 * none in it (ADR-0035 §7); they stay queued and are listed again once the week turns.
 */
export async function listQueue(
  ctx: ServiceContext,
  { status = 'requested', limit = 50 }: { status?: DrillRequestStatus; limit?: number } = {},
): Promise<QueuedDrillRequest[]> {
  const c = ctx.store.collections;
  const held = await usage.heldLearners(ctx);
  const docs = await c.drillRequests
    .find({ status, ...(held.length > 0 ? { learnerId: { $nin: held } } : {}) })
    .sort({ requestedAt: 1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .toArray();

  const packs = new Map<string, Awaited<ReturnType<typeof getPack>> | null>();
  const queued: QueuedDrillRequest[] = [];
  for (const doc of docs) {
    if (!packs.has(doc.packId)) packs.set(doc.packId, await getPack(ctx, doc.packId).catch(() => null));
    const pack = packs.get(doc.packId);
    const fineCategory = pack ? fineCategoriesOf(pack).find((fine) => fine.id === doc.fineCategory) : undefined;
    // The skill is gone, or no longer declares the category: nothing to write a drill against.
    if (!pack || !fineCategory) continue;

    const learner = await c.learners.findOne({ _id: doc.learnerId }, { projection: { profile: 1 } });
    queued.push({
      requestId: doc._id,
      status: doc.status,
      requestedAt: doc.requestedAt,
      contentLanguage: pack.contentLanguage,
      drills: DRILLS_PER_REQUEST,
      fineCategory,
      mistake: doc.mistake,
      profile: learner?.profile ?? null,
    });
  }
  return queued;
}

// ---------------------------------------------------------------------------
// The drills
// ---------------------------------------------------------------------------

/** What posting drills answers with: that the request is answered. No learner, no drill id, no figure. */
export interface PostedDrills {
  requestId: string;
  status: 'answered';
  /** How many of the drills were new to the learner; one they already had is left as it was. */
  stored: number;
  at: Date;
}

/** The learner's own drill block in a skill, created when the first drills for it arrive. */
async function ensureDrillBlock(ctx: ServiceContext, learnerId: string, packId: string): Promise<string> {
  const blockId = blockIdFor(packId, DRILL_BLOCK.order, learnerId);
  const doc: Omit<BlockDoc, '_id'> = {
    packId,
    order: DRILL_BLOCK.order,
    slug: DRILL_BLOCK.slug,
    title: DRILL_BLOCK.title,
    status: 'draft',
    version: 1,
    lessonCount: 0,
    learnerId,
  };
  try {
    await ctx.store.collections.blocks.updateOne({ _id: blockId }, { $setOnInsert: doc }, { upsert: true });
  } catch (error) {
    // Another post created it between the read and the write; it is the same block.
    if (!isDuplicateKey(error)) throw error;
  }
  return blockId;
}

/**
 * Answer a request with its six drills.
 *
 * Every drill is checked before anything is stored, and the first to fail refuses the whole post,
 * naming it. The request is then claimed in one write that only a request still waiting can win, so
 * two posts at once store once and the other is a `409`, as is a post to a request already answered.
 * A drill the learner already has (same form and prompt) is left as it was, with its progress.
 * The usage is filed only once the post has succeeded.
 */
export async function postDrills(
  ctx: ServiceContext,
  requestId: string,
  input: PostDrillsInput,
): Promise<PostedDrills> {
  const parsed = postDrillsSchema.parse(input);
  const c = ctx.store.collections;

  const request = await c.drillRequests.findOne({ _id: requestId });
  if (!request) throw notFound(`drill request ${requestId}`);
  if (request.status === 'answered') throw conflict(`drill request ${requestId} has already been answered`);

  const problems = requestedDrillProblems(request.fineCategory, parsed.drills as FixPayload[]);
  if (problems.length > 0) {
    throw invalid(problems.map((problem) => problem.message).join('; '), { problems });
  }
  const drills = parsed.drills as FixPayload[];

  const now = ctx.now();
  const claimed = await c.drillRequests.findOneAndUpdate(
    { _id: requestId, status: 'requested' },
    { $set: { status: 'answered' as const, answeredAt: now } },
  );
  if (!claimed) throw conflict(`drill request ${requestId} has already been answered`);

  let stored = 0;
  try {
    const blockId = await ensureDrillBlock(ctx, request.learnerId, request.packId);
    for (const payload of drills) {
      const written = await c.drillItems
        .updateOne(
          { _id: drillIdFor(blockId, payload, request.learnerId) },
          {
            $setOnInsert: {
              packId: request.packId,
              blockId,
              payload,
              learnerId: request.learnerId,
              origin: 'pack' as const,
            },
          },
          { upsert: true },
        )
        .catch((error: unknown) => {
          if (isDuplicateKey(error)) return { upsertedCount: 0 };
          throw error;
        });
      stored += written.upsertedCount;
    }
  } catch (error) {
    // Nothing is answered if the drills did not land: the request goes back to waiting.
    await c.drillRequests
      .updateOne({ _id: requestId }, { $set: { status: 'requested' as const }, $unset: { answeredAt: '' } })
      .catch(() => undefined);
    throw error;
  }

  if (parsed.usage) await usage.recordUsage(ctx, request.learnerId, parsed.usage, { kind: 'drills', id: requestId });

  return { requestId, status: 'answered', stored, at: now };
}
