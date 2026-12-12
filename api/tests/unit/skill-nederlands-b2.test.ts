/**
 * The Dutch skill that ships, `skills/nederlands-b2` (US-0037, ADR-0008).
 *
 * `npm run validate:manifests` proves every committed manifest parses and agrees with itself; this
 * holds the one thing it cannot: that the skill's practice exam is the one `docs/guides/b2-state-exam.md`
 * records and names it as its source, that its list of mistakes stays workable and without overlap,
 * and that the skill holds a method and no content (ADR-0006). The figures are those of the guide, read
 * off the guide itself, so a change to one without the other fails here.
 *
 * Nothing here is the exam's own text or a learner's: the fixtures are the skill's, and the skill
 * holds only invented one-line examples.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { fineCategoriesOf, fineCategoryProblems } from '../../src/domain/fine-categories.js';
import { isKeyed, practiceExamProblems } from '../../src/domain/practice-exam.js';
import { packManifestSchema } from '../../src/domain/schemas.js';
import { loadManifest } from '../../src/importer/pack-source.js';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SKILL = join(REPOSITORY, 'skills', 'nederlands-b2');
const GUIDE = readFileSync(join(REPOSITORY, 'docs', 'guides', 'b2-state-exam.md'), 'utf8');

const manifest = await loadManifest(join(SKILL, 'skill.yaml'));

describe('skills/nederlands-b2', () => {
  it('parses against the manifest schema and is for Dutch material read in English', () => {
    expect(manifest.packId).toBe('nederlands-b2');
    expect(manifest.contentLanguage).toBe('nl');
    expect(manifest.translationLanguage).toBe('en');
    expect(packManifestSchema.safeParse(parseYaml(readFileSync(join(SKILL, 'skill.yaml'), 'utf8'))).success).toBe(true);
  });

  it('puts every step of its ramp on a level of its framework, with no gap and no overlap', () => {
    const ramp = [...(manifest.framework.ramp ?? [])].sort((a, b) => a.fromBlock - b.fromBlock);
    expect(ramp.length).toBeGreaterThan(0);
    for (const [index, step] of ramp.entries()) {
      expect(manifest.framework.levels, `ramp step ${step.fromBlock}–${step.toBlock}`).toContain(step.level);
      const previous = ramp[index - 1];
      if (previous) expect(step.fromBlock, `after ${previous.toBlock}`).toBe(previous.toBlock + 1);
    }
  });

  it('holds a method and no content: a manifest, and nothing beside it that is not a guide', () => {
    const entries = readdirSync(SKILL);
    expect(entries.filter((entry) => entry !== 'skill.yaml' && entry !== 'guides')).toEqual([]);
    expect(manifest.method?.principles?.length).toBeGreaterThan(0);
    expect(manifest.method?.lessonArc?.length).toBeGreaterThan(0);
    // A topic is subject matter: the deck's topics come from the learner's own cards and textbook.
    expect(manifest.flashcards?.topics).toBeUndefined();
  });

  it('ignores the same leading articles as the other Dutch skills', () => {
    expect(manifest.matchArticles?.nl).toEqual(expect.arrayContaining(['de', 'het', 'een']));
  });
});

describe('its practice exam', () => {
  const exam = manifest.practiceExam;

  it('breaks no rule of a practice exam', () => {
    expect(practiceExamProblems(exam)).toEqual([]);
  });

  it('names docs/guides/b2-state-exam.md as its source', () => {
    expect(exam?.source).toContain('docs/guides/b2-state-exam.md');
    expect(existsSync(join(REPOSITORY, 'docs', 'guides', 'b2-state-exam.md'))).toBe(true);
  });

  it('is the exam of the guide: four parts, in the order they are listed there, with its times and its numbers of tasks', () => {
    expect(exam?.parts.map(({ kind, minutes, tasks }) => ({ kind, minutes, tasks }))).toEqual([
      { kind: 'keyed-reading', minutes: 100, tasks: 36 },
      { kind: 'keyed-listening', minutes: 90, tasks: 40 },
      { kind: 'written', minutes: 100, tasks: 10 },
      { kind: 'spoken', minutes: 25, tasks: 13 },
    ]);
  });

  it('reads each of those figures off the guide', () => {
    // The guide's own wording, so the declaration and the guide cannot drift apart unseen.
    expect(GUIDE).toContain('voor Programma II 100 minuten'); // reading
    expect(GUIDE).toContain('6 texts, 36 questions'); // reading
    expect(GUIDE).toContain('"maximaal 90 minuten"'); // listening
    expect(GUIDE).toContain('"ongeveer 40 opdrachten bij 5 of meer luisterteksten"'); // listening
    expect(GUIDE).toContain('"Zinstaak (7-8 opdrachten)"'); // writing: 10 is within 9 to 12
    expect(GUIDE).toContain('"Korte schrijftaak (1-2 opdrachten)"');
    expect(GUIDE).toContain('"Middellange schrijftaak (1-2 opdrachten)"');
    expect(GUIDE).toContain('"duurt 25 minuten"'); // speaking, 2027
    expect(GUIDE).toContain('4 short, 8 medium and 1 long speaking task'); // speaking: 13
  });

  it('gives a pass mark to a keyed part only, and says it is an estimate', () => {
    for (const part of exam?.parts ?? []) {
      if (isKeyed(part.kind)) expect(part.passMark, part.kind).toBeGreaterThan(0);
      else expect(part.passMark, part.kind).toBeUndefined();
    }
    // The guide is plain that no raw pass mark is published; the declaration must not read as one.
    expect(GUIDE).toContain('No raw-score cut-off');
    expect(exam?.source).toMatch(/estimate/i);
  });
});

describe('its mistakes', () => {
  const families = manifest.errorCategories;
  const fine = families.flatMap((family) => (family.fine ?? []).map((entry) => ({ family: family.id, ...entry })));

  it('are declared as families, each with fine categories to name and to drill', () => {
    expect(families.length).toBeGreaterThanOrEqual(8);
    for (const family of families) {
      expect(family.label, family.id).toBeTruthy();
      expect(family.fine?.length ?? 0, family.id).toBeGreaterThan(0);
    }
  });

  it('stay workable: about forty at most', () => {
    expect(fine.length).toBeGreaterThan(0);
    expect(fine.length).toBeLessThanOrEqual(40);
  });

  it('give no id twice, none of a family, and none of an implied other', () => {
    expect(fineCategoryProblems(manifest)).toEqual([]);
    expect(new Set(fine.map((entry) => entry.id)).size).toBe(fine.length);
  });

  it('resolve every fine id to its family, with the implied other beside them', () => {
    const resolved = fineCategoriesOf(manifest);
    expect(resolved.filter((entry) => !entry.implied)).toHaveLength(fine.length);
    expect(resolved.filter((entry) => entry.implied)).toHaveLength(families.length);
  });

  it('give each a stable id, a short name, a rule in one line and one invented wrong-and-right pair', () => {
    for (const entry of fine) {
      expect(entry.id, entry.id).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/);
      expect(entry.name.length, `${entry.id} name`).toBeLessThanOrEqual(60);
      expect(entry.rule, `${entry.id} rule`).not.toMatch(/\n/);
      expect(entry.rule.length, `${entry.id} rule`).toBeLessThanOrEqual(260);
      expect(entry.example.wrong, entry.id).not.toBe(entry.example.right);
    }
  });

  it('give no two the same example, so no two can claim one mistake', () => {
    const wrong = fine.map((entry) => entry.example.wrong.toLocaleLowerCase());
    expect(new Set(wrong).size).toBe(wrong.length);
    const right = fine.map((entry) => entry.example.right.toLocaleLowerCase());
    expect(new Set(right).size).toBe(right.length);
  });
});
