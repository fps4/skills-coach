import { describe, expect, it } from 'vitest';

import { describeCategory } from './fine-categories';

const families = [
  {
    id: 'word-order',
    label: 'Word order',
    fine: [{ id: 'word-order.verb-last', name: 'Verb last after a conjunction', rule: 'After omdat the verb goes last.' }],
  },
  { id: 'spelling', label: 'Spelling' },
  { id: 'articles' },
];

describe('naming a category a correction cites', () => {
  it('gives a declared fine category its name and its rule', () => {
    expect(describeCategory(families, 'word-order.verb-last')).toEqual({
      id: 'word-order.verb-last',
      name: 'Verb last after a conjunction',
      rule: 'After omdat the verb goes last.',
    });
  });

  it('names a family’s implied other from the family, with no rule', () => {
    expect(describeCategory(families, 'word-order.other')).toEqual({ id: 'word-order.other', name: 'Word order — other' });
    expect(describeCategory(families, 'articles.other').name).toBe('articles — other');
  });

  it('names a family by its label, as lessons corrected before fine categories cite one', () => {
    expect(describeCategory(families, 'spelling')).toEqual({ id: 'spelling', name: 'Spelling' });
  });

  it('keeps the id of a category the skill no longer declares', () => {
    expect(describeCategory(families, 'retired.thing')).toEqual({ id: 'retired.thing', name: 'retired.thing' });
  });
});
