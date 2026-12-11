/**
 * Model spend, kept as evidence and added up when it is read (ADR-0035 §7).
 *
 * The worker posts what an answer cost beside the answer. The runtime files that against the learner
 * the queue item belongs to and the ISO week it was posted in, and nothing more: no counter is kept,
 * so a week's figure is always the sum of what was posted and cannot drift from it. The runtime holds
 * no price list and calls no model — the cost arrives worked out.
 *
 * **Who sees what.** The learner reads their own week's sum (`usageOf`). The worker reads nothing
 * from here: the one effect on it is that a learner past the weekly limit has their items left out of
 * the queue (`heldLearners`), and what it posts and gets back carries no figure and no learner.
 */

import type { UsageInput } from '../domain/schemas.js';
import { isOverLimit, isoWeekOf, sumUsage, type UsageFigures } from '../domain/usage.js';
import type { UsageDoc } from '../db/collections.js';
import { newEventId, type ServiceContext } from './context.js';

/** A learner's week as they read it. */
export interface LearnerUsage extends UsageFigures {
  /** The ISO week, `2026-W50`, and the instants it runs between. */
  week: string;
  from: Date;
  to: Date;
  /** The weekly limit in USD, or null when none is configured. */
  limitUsd: number | null;
  /** Whether the week's cost is past the limit. Always false with no limit. */
  overLimit: boolean;
}

/** File what one post cost, against the learner its queue item belongs to. */
export async function recordUsage(
  ctx: ServiceContext,
  learnerId: string,
  usage: UsageInput,
  source: UsageDoc['source'],
): Promise<void> {
  const at = ctx.now();
  const doc: UsageDoc = {
    _id: newEventId(),
    learnerId,
    week: isoWeekOf(at).key,
    at,
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    audioSeconds: usage.audioSeconds,
    costUsd: usage.costUsd,
    source,
  };
  await ctx.store.collections.usage.insertOne(doc);
}

/** This learner's week so far: the sum of what was posted for them, and where it stands against the limit. */
export async function usageOf(ctx: ServiceContext, learnerId: string, now: Date = ctx.now()): Promise<LearnerUsage> {
  const week = isoWeekOf(now);
  const entries = await ctx.store.collections.usage.find({ learnerId, week: week.key }).toArray();
  const total = sumUsage(entries);
  const limitUsd = ctx.config.usage.weeklyLimitUsd;
  return {
    week: week.key,
    from: week.start,
    to: week.end,
    ...total,
    limitUsd: limitUsd ?? null,
    overLimit: isOverLimit(total.costUsd, limitUsd),
  };
}

/** Whether this learner is past the weekly limit now. */
export async function overLimit(ctx: ServiceContext, learnerId: string, now: Date = ctx.now()): Promise<boolean> {
  if (ctx.config.usage.weeklyLimitUsd === undefined) return false;
  return (await usageOf(ctx, learnerId, now)).overLimit;
}

/**
 * The learners past the weekly limit this week — whose new queue items wait. Empty with no limit
 * configured, so nothing is held back and nothing is read.
 */
export async function heldLearners(ctx: ServiceContext, now: Date = ctx.now()): Promise<string[]> {
  const limitUsd = ctx.config.usage.weeklyLimitUsd;
  if (limitUsd === undefined) return [];
  const rows = await ctx.store.collections.usage
    .aggregate<{ _id: string; costUsd: number }>([
      { $match: { week: isoWeekOf(now).key } },
      { $group: { _id: '$learnerId', costUsd: { $sum: '$costUsd' } } },
    ])
    .toArray();
  return rows.filter((row) => isOverLimit(row.costUsd, limitUsd)).map((row) => row._id);
}
