/**
 * A request for drills, and what may be posted for it (ADR-0036 §5).
 *
 * When a correction names a fine category, the runtime asks for drills for that learner and category
 * — unless enough already wait. The worker, or a coach, writes six and posts them; the runtime checks
 * each against its own form before any is stored. Nothing here generates anything (ADR-0001): this is
 * the rule for when to ask and the rule for what an answer must be.
 *
 * Pure: no I/O, no clock.
 */

import { z } from 'zod';
import { fixDrillProblems } from './fix-drill.js';
import { contentKey } from './portable.js';
import { drillPayloadSchema, usageSchema } from './schemas.js';
import type { FixPayload } from './types.js';

/** How many drills one request is for, and how many unanswered ones are enough to ask for none. */
export const DRILLS_PER_REQUEST = 6;

export type DrillRequestStatus = 'requested' | 'answered';

export interface WaitingDrills {
  /** Stored drills of this category that the learner has not answered. */
  unansweredDrills: number;
  /** Requests for this category still waiting for their drills. */
  openRequests: number;
}

/**
 * Whether a correction naming a category asks for drills: only while fewer than six unanswered ones
 * wait. A request still open counts as the six it will bring, so two corrections close together ask
 * once.
 */
export function needsDrillRequest({ unansweredDrills, openRequests }: WaitingDrills): boolean {
  return unansweredDrills + openRequests * DRILLS_PER_REQUEST < DRILLS_PER_REQUEST;
}

/** The mistake a request carries: what the learner wrote and how it was put right. */
export interface Mistake {
  original: string;
  corrected: string;
}

/** The first item of a correction that names the category — the sentence the first drill is made from. */
export function mistakeFor(
  items: readonly { original: string; corrected: string; categories: readonly string[] }[],
  fineCategory: string,
): Mistake | undefined {
  const item = items.find((entry) => entry.categories.includes(fineCategory));
  return item ? { original: item.original, corrected: item.corrected } : undefined;
}

/**
 * What a post of drills holds: six, each a drill of the shape the deck takes, and what the calls cost.
 * Whether each fits its form and its request is `requestedDrillProblems`.
 */
export const postDrillsSchema = z.object({
  drills: z.array(drillPayloadSchema).length(DRILLS_PER_REQUEST),
  usage: usageSchema.optional(),
});

export type PostDrillsInput = z.input<typeof postDrillsSchema>;

export interface DrillProblem {
  /** Where it sits in the post, from zero — the `drills[n]` the message names. */
  index: number;
  message: string;
}

/**
 * Every way the drills of a post break the rules, each naming the drill. Empty when all are sound.
 *
 * A drill must be one that fixes a mistake, for the category the request is for, whose key fits its
 * form (`fixDrillProblems`), and no two may be one item: a drill is identified by its form and prompt,
 * so a second with the same would be stored over the first and the learner would get fewer than six.
 */
export function requestedDrillProblems(fineCategory: string, drills: readonly FixPayload[]): DrillProblem[] {
  const problems: DrillProblem[] = [];
  const first = new Map<string, number>();

  drills.forEach((drill, index) => {
    const name = `drills[${index}]`;
    if (drill.kind !== 'fix') {
      problems.push({ index, message: `${name} is a ${drill.kind} item; a request is answered with fix drills` });
      return;
    }
    if (drill.fineCategory !== fineCategory) {
      problems.push({
        index,
        message: `${name} is for ${drill.fineCategory}; this request is for ${fineCategory}`,
      });
    }
    for (const message of fixDrillProblems(drill)) problems.push({ index, message: `${name}: ${message}` });

    const key = contentKey(drill);
    const earlier = first.get(key);
    if (earlier === undefined) first.set(key, index);
    else problems.push({ index, message: `${name} repeats drills[${earlier}]: the same form and prompt` });
  });

  return problems;
}
