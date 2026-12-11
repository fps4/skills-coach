/**
 * How the learner's week of model spend reads on the page (ADR-0035 §7).
 *
 * The api sends the week as it is — a cost, a limit, the instant the week ends. Saying it is the
 * page's job: dollars at list price, and *when* held-back work is let through, which is the one thing
 * a learner past the limit wants to know.
 */

/** Dollars at list price. Cents, except a cost under a cent, which would otherwise read as nothing. */
export function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

/**
 * The moment the week turns, in UTC because that is how the week is cut (an ISO week, UTC). Said with
 * its zone, so a learner elsewhere does not read it as their own midnight.
 */
export function formatWeekTurn(iso: string): string {
  const date = new Date(iso);
  // Three parts joined here rather than one pattern, so the punctuation is ours and not the ICU build's.
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date);
  const weekday = part({ weekday: 'long' });
  const day = part({ day: 'numeric', month: 'long', year: 'numeric' });
  const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${weekday} ${day}, ${time} UTC`;
}
