/**
 * Model spend as a weekly figure (ADR-0035 §7).
 *
 * The worker posts what each answer cost; the runtime keeps those posts as evidence and derives the
 * week's figure when it is read. Nothing here knows a price list: the cost arrives already worked
 * out, at list price, from the one who made the calls.
 *
 * Pure — the clock is passed in, and storage is a service's business.
 */

/** What one post, or one week of them, comes to. */
export interface UsageFigures {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  audioSeconds: number;
}

export interface IsoWeek {
  /** `2026-W50` — what usage entries are filed under. */
  key: string;
  /** Monday 00:00 UTC. */
  start: Date;
  /** The next Monday 00:00 UTC; the week is `start <= t < end`. */
  end: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The ISO 8601 week an instant falls in, counted in UTC so that a week ends at the same moment for
 * everyone and a learner's figure does not depend on where the server sits.
 */
export function isoWeekOf(at: Date): IsoWeek {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const weekday = day.getUTCDay() || 7; // Monday is 1, Sunday 7
  const start = new Date(day.getTime() - (weekday - 1) * DAY_MS);
  // The week belongs to the year its Thursday is in.
  const thursday = new Date(start.getTime() + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1;
  return {
    key: `${year}-W${String(week).padStart(2, '0')}`,
    start,
    end: new Date(start.getTime() + 7 * DAY_MS),
  };
}

/** Cost is kept to a millionth of a dollar, so that adding many small posts shows no float dust. */
const roundCost = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

/** The sum of what was posted. Derived whenever it is read, never kept as a counter. */
export function sumUsage(entries: readonly UsageFigures[]): UsageFigures {
  const total = entries.reduce(
    (sum, entry) => ({
      costUsd: sum.costUsd + entry.costUsd,
      inputTokens: sum.inputTokens + entry.inputTokens,
      outputTokens: sum.outputTokens + entry.outputTokens,
      audioSeconds: sum.audioSeconds + entry.audioSeconds,
    }),
    { costUsd: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0 },
  );
  return { ...total, costUsd: roundCost(total.costUsd), audioSeconds: Math.round(total.audioSeconds * 1000) / 1000 };
}

/**
 * Whether a week's spend is past the limit. Spending up to the limit is within it; one cent over is
 * past it. With no limit configured nothing is ever past it.
 */
export function isOverLimit(costUsd: number, limitUsd: number | undefined): boolean {
  return limitUsd !== undefined && roundCost(costUsd) > limitUsd;
}
