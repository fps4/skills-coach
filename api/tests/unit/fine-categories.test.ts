/**
 * Fine error categories under a skill's families (ADR-0036 §1–§3).
 *
 * Fixtures are invented (ADR-0006): a made-up skill with made-up rules.
 */

import { describe, expect, it } from 'vitest';
import { packManifestSchema } from '../../src/domain/schemas.js';
import {
  DEFAULT_CLOSING,
  closingRuleOf,
  familyOfFine,
  fineCategoriesOf,
  fineCategoryProblems,
  otherIdOf,
} from '../../src/domain/fine-categories.js';

const fine = (id: string) => ({
  id,
  name: `Name of ${id}`,
  rule: `The rule of ${id}.`,
  example: { wrong: 'wrong sentence', right: 'right sentence' },
});

const base = {
  packId: 'test-pack',
  title: 'Test pack',
  contentLanguage: 'nl',
  translationLanguage: 'en',
  skill: 'conversation',
  framework: { id: 'cefr', levels: ['B1'] },
};

const manifest = (errorCategories: unknown, extra: Record<string, unknown> = {}) =>
  packManifestSchema.parse({ ...base, errorCategories, ...extra });

describe('fine categories in the manifest schema', () => {
  it('accepts a family that declares fine categories with id, name, rule and example', () => {
    const parsed = manifest([{ id: 'word-order', fine: [fine('verb-last')] }]);
    expect(parsed.errorCategories[0]?.fine).toEqual([fine('verb-last')]);
  });

  it('accepts a manifest that declares none, and reads every category as before', () => {
    const parsed = manifest([{ id: 'word-order', label: 'Word order', group: 'Syntax' }, { id: 'spelling' }]);
    expect(parsed.errorCategories).toEqual([
      { id: 'word-order', label: 'Word order', group: 'Syntax' },
      { id: 'spelling' },
    ]);
    expect(parsed.closing).toBeUndefined();
  });

  it('refuses a fine category without a rule or an example', () => {
    expect(() =>
      manifest([{ id: 'f', fine: [{ id: 'x', name: 'X', example: { wrong: 'a', right: 'b' } }] }]),
    ).toThrow();
    expect(() => manifest([{ id: 'f', fine: [{ id: 'x', name: 'X', rule: 'r', example: { wrong: 'a' } }] }])).toThrow();
  });

  it('refuses a name or rule given per language', () => {
    expect(() => manifest([{ id: 'f', fine: [{ ...fine('x'), name: { nl: 'X', en: 'X' } }] }])).toThrow(/one language/);
  });

  it('carries closing numbers through', () => {
    const parsed = manifest([], { closing: { run: 7, days: 4, cleanPieces: 3, minWords: 100 } });
    expect(parsed.closing).toEqual({ run: 7, days: 4, cleanPieces: 3, minWords: 100 });
  });

  it('refuses a closing number that is not a positive whole number', () => {
    expect(() => manifest([], { closing: { run: 0 } })).toThrow();
    expect(() => manifest([], { closing: { days: 2.5 } })).toThrow();
  });
});

describe('uniqueness of fine ids', () => {
  it('passes a manifest whose fine ids are all distinct', () => {
    const parsed = manifest([
      { id: 'word-order', fine: [fine('verb-last'), fine('inversion')] },
      { id: 'article', fine: [fine('de-het')] },
    ]);
    expect(fineCategoryProblems(parsed)).toEqual([]);
  });

  it('fails a fine id used twice across the skill, naming it', () => {
    const parsed = manifest([
      { id: 'word-order', fine: [fine('verb-last')] },
      { id: 'article', fine: [fine('verb-last')] },
    ]);
    expect(fineCategoryProblems(parsed)).toEqual(['fine category "verb-last" is declared more than once']);
  });

  it('fails a fine id used twice inside one family, naming it', () => {
    const parsed = manifest([{ id: 'word-order', fine: [fine('verb-last'), fine('verb-last')] }]);
    expect(fineCategoryProblems(parsed)).toEqual(['fine category "verb-last" is declared more than once']);
  });

  it('fails a fine id equal to a family id, naming it', () => {
    const parsed = manifest([{ id: 'word-order', fine: [fine('article')] }, { id: 'article' }]);
    expect(fineCategoryProblems(parsed)).toEqual(['fine category "article" has the id of a family']);
  });

  it('fails a fine id equal to its own family id', () => {
    const parsed = manifest([{ id: 'spelling', fine: [fine('spelling')] }]);
    expect(fineCategoryProblems(parsed)).toEqual(['fine category "spelling" has the id of a family']);
  });

  it('fails a hand-declared <family>.other, because it is implied', () => {
    const parsed = manifest([{ id: 'spelling', fine: [fine('spelling.other')] }]);
    expect(fineCategoryProblems(parsed)).toEqual([
      'fine category "spelling.other" is implied for family "spelling" and is never declared by hand',
    ]);
  });

  it('reads a manifest with no fine categories as clean', () => {
    expect(fineCategoryProblems(manifest([{ id: 'spelling' }]))).toEqual([]);
  });
});

describe('the implied other of a family', () => {
  const parsed = manifest([{ id: 'word-order', label: 'Word order', fine: [fine('verb-last')] }, { id: 'spelling' }]);

  it('is <family>.other', () => {
    expect(otherIdOf('word-order')).toBe('word-order.other');
  });

  it('is carried by every family, declared fine categories or not', () => {
    const ids = fineCategoriesOf(parsed).map((category) => category.id);
    expect(ids).toEqual(['verb-last', 'word-order.other', 'spelling.other']);
  });

  it('is marked implied, and the declared ones are not', () => {
    const [declared, other] = fineCategoriesOf(parsed);
    expect(declared?.implied).toBe(false);
    expect(other).toMatchObject({ id: 'word-order.other', familyId: 'word-order', implied: true });
  });

  it('is carried by a manifest that declares no fine categories at all', () => {
    expect(fineCategoriesOf(manifest([{ id: 'spelling' }])).map((category) => category.id)).toEqual(['spelling.other']);
  });

  it('is carried by no family when the skill has none', () => {
    expect(fineCategoriesOf(manifest([]))).toEqual([]);
  });
});

describe('resolving a fine id to its family', () => {
  const parsed = manifest([{ id: 'word-order', fine: [fine('verb-last')] }, { id: 'spelling' }]);

  it('names the family of a declared fine category', () => {
    expect(familyOfFine(parsed, 'verb-last')).toBe('word-order');
  });

  it('names the family of an implied other', () => {
    expect(familyOfFine(parsed, 'spelling.other')).toBe('spelling');
  });

  it('knows nothing of an id that is not declared, nor of a family id', () => {
    expect(familyOfFine(parsed, 'invented')).toBeUndefined();
    expect(familyOfFine(parsed, 'word-order')).toBeUndefined();
    expect(familyOfFine(parsed, 'article.other')).toBeUndefined();
  });
});

describe('the numbers that close a category', () => {
  it('are five, three, two and eighty when the manifest gives none', () => {
    expect(DEFAULT_CLOSING).toEqual({ run: 5, days: 3, cleanPieces: 2, minWords: 80 });
    expect(closingRuleOf(manifest([]))).toEqual({ run: 5, days: 3, cleanPieces: 2, minWords: 80 });
  });

  it('are the manifest’s when it gives them', () => {
    const parsed = manifest([], { closing: { run: 7, days: 4, cleanPieces: 3, minWords: 100 } });
    expect(closingRuleOf(parsed)).toEqual({ run: 7, days: 4, cleanPieces: 3, minWords: 100 });
  });

  it('fall back one by one when it gives only some', () => {
    expect(closingRuleOf(manifest([], { closing: { minWords: 120 } }))).toEqual({
      run: 5,
      days: 3,
      cleanPieces: 2,
      minWords: 120,
    });
  });
});
