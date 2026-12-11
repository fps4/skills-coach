/**
 * What a correction's category id stands for, read from the skill that declared it (ADR-0036 §1).
 *
 * A correction names a **fine** category (`word-order.verb-last`), the family's implied `.other`, or —
 * on a lesson corrected before fine categories — a family id. The learner is shown the name and the
 * rule, not the id. The names and rules are the skill's own authored words and are shown as written;
 * only the implied `.other` is made here, by the same wording the api gives it
 * (`api/src/domain/fine-categories.ts`).
 */

import type { Pack } from './types';

export interface CategoryView {
  id: string;
  name: string;
  /** Absent on a family and on an implied `.other`: neither has a rule but "none of the others". */
  rule?: string;
}

export function describeCategory(families: Pack['errorCategories'], id: string): CategoryView {
  for (const family of families) {
    const fine = family.fine?.find((candidate) => candidate.id === id);
    if (fine) return { id, name: fine.name, rule: fine.rule };
    if (id === `${family.id}.other`) return { id, name: `${family.label ?? family.id} — other` };
    if (id === family.id) return { id, name: family.label ?? family.id };
  }
  // A category the skill no longer declares: the id is the most that is known, and it is still true.
  return { id, name: id };
}
