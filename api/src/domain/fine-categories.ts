/**
 * Fine error categories under a skill's families (ADR-0036 §1–§3).
 *
 * A manifest keeps its error categories as **families** and may declare **fine categories** under
 * each — the unit a correction names and a drill is written for. Every family also carries an
 * implied fine category, `<family>.other`, where a mistake that fits no declared one is filed; it is
 * never declared by hand, so a manifest cannot give it a rule that disagrees with its meaning.
 *
 * Pure: no I/O. The importer's linter and the runtime read the same rules from here, so a manifest
 * the check passes is one the runtime resolves the same way.
 */

import type { ClosingRule, ErrorCategoryDef, FineCategoryDef } from './types.js';

/** What the manifest says; the structural slice of a `PackManifest` these rules read. */
export interface FineCategorySource {
  errorCategories: ErrorCategoryDef[];
  closing?: Partial<ClosingRule>;
}

/** ADR-0036 §6: five right answers in a row, on three days, then two clean pieces of eighty words. */
export const DEFAULT_CLOSING: Readonly<ClosingRule> = Object.freeze({
  run: 5,
  days: 3,
  cleanPieces: 2,
  minWords: 80,
});

const OTHER_SUFFIX = '.other';

/** The id of a family's implied fine category. */
export function otherIdOf(familyId: string): string {
  return `${familyId}${OTHER_SUFFIX}`;
}

/** A fine category as the runtime reads it: declared, or implied by its family. */
export interface ResolvedFineCategory {
  id: string;
  familyId: string;
  name: string;
  /** Absent on an implied category: it has no rule but "none of the others". */
  rule?: string;
  example?: FineCategoryDef['example'];
  implied: boolean;
}

/** Every fine category of the skill, declared ones first within their family, then the family's implied other. */
export function fineCategoriesOf(manifest: FineCategorySource): ResolvedFineCategory[] {
  return manifest.errorCategories.flatMap((family) => [
    ...(family.fine ?? []).map((fine) => ({
      id: fine.id,
      familyId: family.id,
      name: fine.name,
      rule: fine.rule,
      example: fine.example,
      implied: false,
    })),
    {
      id: otherIdOf(family.id),
      familyId: family.id,
      name: `${family.label ?? family.id} — other`,
      implied: true,
    },
  ]);
}

/** The family a fine id belongs to, or undefined when the skill declares no such fine category. */
export function familyOfFine(manifest: FineCategorySource, fineId: string): string | undefined {
  return fineCategoriesOf(manifest).find((fine) => fine.id === fineId)?.familyId;
}

/** The numbers that close a category: the manifest's own, each falling back to its default. */
export function closingRuleOf(manifest: Pick<FineCategorySource, 'closing'>): ClosingRule {
  return { ...DEFAULT_CLOSING, ...definedOnly(manifest.closing ?? {}) };
}

function definedOnly(rule: Partial<ClosingRule>): Partial<ClosingRule> {
  return Object.fromEntries(Object.entries(rule).filter(([, value]) => value !== undefined));
}

/**
 * What the schema cannot see: a fine id used twice anywhere in the skill, one equal to a family id
 * (a count on it could not be told from its family's), and one that hand-declares an implied other.
 * Each names the id.
 */
export function fineCategoryProblems(manifest: FineCategorySource): string[] {
  const familyIds = new Set(manifest.errorCategories.map((family) => family.id));
  const impliedOthers = new Map(manifest.errorCategories.map((family) => [otherIdOf(family.id), family.id]));
  const declared = manifest.errorCategories.flatMap((family) => (family.fine ?? []).map((fine) => fine.id));

  const problems: string[] = [];
  const seen = new Set<string>();
  const reportedTwice = new Set<string>();

  for (const id of declared) {
    if (seen.has(id) && !reportedTwice.has(id)) {
      reportedTwice.add(id);
      problems.push(`fine category "${id}" is declared more than once`);
    }
    seen.add(id);
  }

  for (const id of seen) {
    if (familyIds.has(id)) problems.push(`fine category "${id}" has the id of a family`);
    const family = impliedOthers.get(id);
    if (family !== undefined) {
      problems.push(`fine category "${id}" is implied for family "${family}" and is never declared by hand`);
    }
  }

  return problems;
}
