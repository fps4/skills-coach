/**
 * A drill that fixes one mistake: four forms, the rules a key must satisfy, and how an answer is
 * checked (ADR-0036 §4). The sentences are invented (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import { checkFix, fixDrillProblems, fixPrompt } from '../../src/domain/fix-drill.js';
import { grade, promptFor, stagesFor } from '../../src/domain/grading.js';
import { initialProgress } from '../../src/domain/drill-progress.js';
import { drillItemSchema } from '../../src/domain/schemas.js';
import type { DrillItem, FixPayload } from '../../src/domain/types.js';

const base = {
  kind: 'fix' as const,
  variants: [],
  why: 'The verb goes to the end of a subordinate clause.',
  fineCategory: 'verb-last',
  source: { original: 'I know that she is going home', corrected: 'I know that she home is going' },
};

const gap: FixPayload = {
  ...base,
  form: 'gap',
  prompt: 'Zij zegt dat hij morgen ___.',
  key: 'komt',
  variants: ['zal komen'],
};

const choose: FixPayload = {
  ...base,
  form: 'choose',
  prompt: 'Which sentence is right?',
  options: ['Ik weet dat zij is thuis', 'Ik weet dat zij thuis is', 'Ik weet dat is zij thuis'],
  key: 'Ik weet dat zij thuis is',
};

const order: FixPayload = {
  ...base,
  form: 'order',
  prompt: 'I know that she is at home.',
  parts: ['dat', 'is', 'zij', 'thuis', 'Ik weet'],
  key: ['Ik weet', 'dat', 'zij', 'thuis', 'is'],
};

const rewrite: FixPayload = {
  ...base,
  form: 'rewrite',
  prompt: 'Ik weet dat zij is thuis.',
  key: 'Ik weet dat zij thuis is.',
  variants: ['Ik weet dat ze thuis is.'],
};

const item = (payload: FixPayload): DrillItem => ({
  drillItemId: 'pack.b1.u1.abc123',
  packId: 'pack',
  blockId: 'pack.b1',
  learnerId: 'learner-1',
  payload,
});

describe('a fill-the-gap drill', () => {
  it('is right with the key or a variant, whatever the case, spacing or final punctuation', () => {
    for (const given of ['komt', 'KOMT', '  komt  ', 'komt.', 'Komt!', 'zal komen', 'Zal  komen.']) {
      expect(checkFix(gap, given).correct, given).toBe(true);
    }
  });

  it('is wrong for another word, and for the key inside a longer answer', () => {
    for (const given of ['komen', 'is komt', 'kom', '']) {
      expect(checkFix(gap, given).correct, given).toBe(false);
    }
  });

  it('does not drop a leading article or split at a comma, which a vocabulary entry would', () => {
    const phrase: FixPayload = { ...gap, key: 'de grote, rode' };
    expect(checkFix(phrase, 'grote, rode').correct).toBe(false);
    expect(checkFix(phrase, 'rode').correct).toBe(false);
    expect(checkFix(phrase, 'De grote, rode').correct).toBe(true);
  });

  it('reveals the key and the variants once graded', () => {
    expect(checkFix(gap, 'nee')).toMatchObject({ expected: 'komt', acceptedAlso: ['zal komen'] });
  });
});

describe('a choose drill', () => {
  it('is right only for the key’s option', () => {
    expect(checkFix(choose, 'Ik weet dat zij thuis is').correct).toBe(true);
    expect(checkFix(choose, 'ik weet dat zij thuis is.').correct).toBe(true);
    expect(checkFix(choose, 'Ik weet dat zij is thuis').correct).toBe(false);
    expect(checkFix(choose, 'Ik weet dat is zij thuis').correct).toBe(false);
  });

  it('is not right for text that is not among its options', () => {
    const odd: FixPayload = { ...choose, key: 'Ik weet dat zij thuis is' };
    expect(checkFix(odd, 'Ik weet het').correct).toBe(false);
    expect(checkFix(odd, '').correct).toBe(false);
  });
});

describe('a put-in-order drill', () => {
  it('is right only for the key order, as the sentence builder grades it', () => {
    expect(checkFix(order, ['Ik weet', 'dat', 'zij', 'thuis', 'is']).correct).toBe(true);
    expect(checkFix(order, ['ik weet', 'DAT', 'zij', 'thuis', 'is']).correct).toBe(true);
    expect(checkFix(order, ['Ik weet', 'dat', 'zij', 'is', 'thuis']).correct).toBe(false);
    expect(checkFix(order, ['dat', 'Ik weet', 'zij', 'thuis', 'is']).correct).toBe(false);
  });

  it('accepts the order as one string, the chunks split at a bar', () => {
    expect(checkFix(order, 'Ik weet | dat | zij | thuis | is').correct).toBe(true);
  });

  it('marks each word against the key', () => {
    expect(checkFix(order, ['Ik weet', 'dat', 'zij', 'is', 'thuis']).marks).toEqual([true, true, true, false, false]);
  });
});

describe('a rewrite drill', () => {
  it('is right when the sentence equals the key or a variant, ignoring case, spacing and final punctuation', () => {
    for (const given of [
      'Ik weet dat zij thuis is.',
      'ik weet dat zij thuis is',
      '  Ik weet  dat zij thuis is  ',
      'Ik weet dat ze thuis is!',
    ]) {
      expect(checkFix(rewrite, given).correct, given).toBe(true);
    }
  });

  it('is wrong for the sentence that was to be corrected, and for any other', () => {
    expect(checkFix(rewrite, 'Ik weet dat zij is thuis.').correct).toBe(false);
    expect(checkFix(rewrite, 'Ik weet dat zij thuis is niet').correct).toBe(false);
  });
});

describe('a key that does not fit its form is refused, naming the rule', () => {
  it('accepts the four sound drills', () => {
    for (const payload of [gap, choose, order, rewrite]) {
      expect(fixDrillProblems(payload), payload.form).toEqual([]);
    }
  });

  it('refuses a gap drill with no key', () => {
    expect(fixDrillProblems({ ...gap, key: '' })).toEqual(['a gap drill needs a key: the words that fill the gap']);
    expect(fixDrillProblems({ ...gap, key: '   ' })).toHaveLength(1);
  });

  it('refuses a gap drill whose prompt has no gap', () => {
    expect(fixDrillProblems({ ...gap, prompt: 'Zij zegt dat hij morgen komt.' })).toEqual([
      'a gap drill marks its gap with ___ in the prompt',
    ]);
  });

  it('refuses an order whose key is not a permutation of its words', () => {
    const problems = fixDrillProblems({ ...order, key: ['Ik weet', 'dat', 'zij', 'thuis', 'was'] });
    expect(problems).toEqual([
      'the key of an order drill is a permutation of its words: the same words, in the right order',
    ]);
    expect(fixDrillProblems({ ...order, key: ['Ik weet', 'dat', 'zij', 'thuis'] })).toHaveLength(1);
    expect(fixDrillProblems({ ...order, key: [] })[0]).toMatch(/an order drill needs a key/);
  });

  it('refuses a choose drill whose key is not among its options', () => {
    expect(fixDrillProblems({ ...choose, key: 'Ik weet dat zij thuis was' })).toEqual([
      'the key of a choose drill is one of its options',
    ]);
  });

  it('refuses a choose drill with fewer than two options, or two that read the same', () => {
    expect(fixDrillProblems({ ...choose, options: ['Ik weet dat zij thuis is'] })).toContain(
      'a choose drill offers at least two options',
    );
    expect(fixDrillProblems({ ...choose, options: ['Thuis is', 'thuis is.', 'Is thuis'], key: 'Is thuis' })).toContain(
      'the options of a choose drill differ from each other',
    );
  });

  it('refuses a form’s key in another form’s shape, and fields the form does not use', () => {
    expect(fixDrillProblems({ ...rewrite, key: ['a', 'b'] })[0]).toMatch(/a rewrite drill needs a key/);
    expect(fixDrillProblems({ ...gap, options: ['a', 'b'] })[0]).toMatch(/only a choose drill has options/);
    expect(fixDrillProblems({ ...gap, parts: ['a', 'b'] })[0]).toMatch(/only an order drill has words/);
    expect(fixDrillProblems({ ...choose, variants: ['Ik weet dat zij thuis is.'] })[0]).toMatch(/takes no variants/);
    expect(fixDrillProblems({ ...order, variants: ['x'] })[0]).toMatch(/takes no variants/);
  });

  it('is refused where a drill is published, by the schema, with the rule in the message', () => {
    const parsed = drillItemSchema.safeParse({ payload: { ...gap, key: undefined } });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
      'a gap drill needs a key: the words that fill the gap',
    ]);
    expect(drillItemSchema.safeParse({ payload: gap }).success).toBe(true);
  });

  it('is refused by the schema without a reason, a category or a source', () => {
    for (const field of ['why', 'fineCategory', 'source'] as const) {
      const { [field]: _gone, ...rest } = gap;
      expect(drillItemSchema.safeParse({ payload: rest }).success, field).toBe(false);
    }
  });
});

describe('the prompt a learner is shown', () => {
  // A choose drill's key is, by rule, one of the options it shows; what is hidden is which one.
  const secrets = (payload: FixPayload): string[] => [
    ...(payload.form === 'choose' ? [] : typeof payload.key === 'string' ? [payload.key] : [payload.key.join(' ')]),
    ...payload.variants,
    payload.why,
    payload.source.corrected,
  ];

  it('never holds the key, the variants, the reason or the corrected sentence', () => {
    for (const payload of [gap, choose, order, rewrite]) {
      const shown = JSON.stringify(promptFor(item(payload), 1, 7));
      for (const secret of secrets(payload)) expect(shown, `${payload.form}: ${secret}`).not.toContain(secret);
      expect(Object.keys(promptFor(item(payload), 1, 7))).not.toContain('key');
    }
  });

  it('shuffles the options and the words, the same way each time, and not into the key order', () => {
    const first = fixPrompt(order, 1, 11);
    expect(fixPrompt(order, 1, 11)).toEqual(first);
    expect(first.bank).not.toEqual(order.key);
    expect([...(first.bank ?? [])].sort()).toEqual([...(order.parts ?? [])].sort());
    expect(fixPrompt(choose, 1, 3).options).toHaveLength(3);
  });

  it('names the form and the category, and carries no options or bank it does not use', () => {
    expect(fixPrompt(gap, 1)).toEqual({
      kind: 'fix',
      stage: 1,
      form: 'gap',
      prompt: gap.prompt,
      fineCategory: 'verb-last',
    });
  });
});

describe('grading a drill that fixes a mistake', () => {
  it('has one stage and no override: a wrong answer stays wrong', () => {
    expect(stagesFor(item(gap))).toBe(1);
    const wrong = grade({ item: item(gap), stage: 1, given: 'nee', override: true }, initialProgress());
    expect(wrong.correct).toBe(false);
    expect(wrong.overridden).toBe(false);
  });

  it('reveals the key, the reason, the category and the mistake it came from after the verdict', () => {
    const result = grade({ item: item(rewrite), stage: 1, given: 'Ik weet dat ze thuis is' }, initialProgress());
    expect(result).toMatchObject({
      correct: true,
      expected: 'Ik weet dat zij thuis is.',
      acceptedAlso: ['Ik weet dat ze thuis is.'],
      explanation: rewrite.why,
      fineCategory: 'verb-last',
      source: rewrite.source,
    });
  });

  it('moves the item’s own progress like any other drill', () => {
    const right = grade({ item: item(gap), stage: 1, given: 'komt' }, initialProgress());
    expect(right.progress.streak).toBe(1);
    const wrong = grade({ item: item(gap), stage: 1, given: 'kom' }, right.progress);
    expect(wrong.progress.streak).toBe(0);
  });

  it('renders the key order as a sentence for an order drill', () => {
    const result = grade({ item: item(order), stage: 1, given: ['dat', 'zij'] }, initialProgress());
    expect(result).toMatchObject({ correct: false, expected: 'Ik weet dat zij thuis is' });
  });
});
