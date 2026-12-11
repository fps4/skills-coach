/**
 * A drill that fixes one mistake, stored in a block one learner owns (ADR-0036 §4, ADR-0015).
 *
 * Three things have to hold through the whole stack: a key that does not fit its form is refused at
 * publish, another learner cannot reach the drill, and a wrong answer is an attempt and nothing more —
 * the error log is not written by a drill (ADR-0014's rule for a published question does not extend
 * to these; a category's state is moved by the rule of its own story). Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, TEST_BLOCK, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const fine = (id: string) => ({
  id,
  name: `Name of ${id}`,
  rule: `The rule of ${id}.`,
  example: { wrong: 'a wrong sentence', right: 'a right sentence' },
});

const PACK = {
  ...TEST_PACK,
  errorCategories: [
    { id: 'word-order', label: 'Word order', fine: [fine('verb-last')] },
    { id: 'spelling', label: 'Spelling' },
  ],
};

const common = {
  kind: 'fix' as const,
  why: 'The verb goes to the end of a subordinate clause.',
  fineCategory: 'verb-last',
  source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
};

const GAP = { ...common, form: 'gap', prompt: 'Ik weet dat zij thuis ___.', key: 'is', variants: ['zal zijn'] };
const CHOOSE = {
  ...common,
  form: 'choose',
  prompt: 'Which is right?',
  options: ['Ik weet dat zij is thuis', 'Ik weet dat zij thuis is'],
  key: 'Ik weet dat zij thuis is',
};
const ORDER = {
  ...common,
  form: 'order',
  prompt: 'I know that she is at home.',
  parts: ['dat', 'is', 'zij', 'thuis', 'Ik weet'],
  key: ['Ik weet', 'dat', 'zij', 'thuis', 'is'],
};
const REWRITE = { ...common, form: 'rewrite', prompt: 'Ik weet dat zij is thuis.', key: 'Ik weet dat zij thuis is.' };

describeIfMongo('drills that fix a mistake', () => {
  let harness: Harness;
  let mine: string;
  let blockId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });

  const whoAmI = async (token: string): Promise<string> => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(token) });
    return response.json().learner.learnerId as string;
  };

  const publish = async (drills: Record<string, unknown>[], learnerId = mine) =>
    harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/blocks`,
      headers: auth('coach-token'),
      payload: { ...TEST_BLOCK, learnerId, drillItems: drills.map((payload) => ({ payload })) },
    });

  const deck = async (token: string) => {
    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/drills?blockId=${blockId}&kind=fix&limit=50`,
      headers: auth(token),
    });
    return response.json().items as { drillItemId: string; stage: number; prompt: Record<string, unknown> }[];
  };

  const answer = (token: string, drillItemId: string, body: Record<string, unknown>) =>
    harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${drillItemId}/attempts`,
      headers: auth(token),
      payload: { stage: 1, ...body },
    });

  const byForm = async (form: string) => {
    const found = (await deck('learner-token')).find((entry) => entry.prompt.form === form);
    if (!found) throw new Error(`no ${form} drill served`);
    return found;
  };

  beforeEach(async () => {
    await harness.reset();
    await harness.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload: PACK });
    mine = await whoAmI('learner-token');
    const published = await publish([GAP, CHOOSE, ORDER, REWRITE]);
    expect(published.statusCode).toBe(201);
    blockId = published.json().block.blockId;
  });

  it('serves each form as a prompt without its key, and nothing else of the drill', async () => {
    const items = await deck('learner-token');
    expect(items.map((entry) => entry.prompt.form).sort()).toEqual(['choose', 'gap', 'order', 'rewrite']);

    const shown = JSON.stringify(items);
    // A choose drill shows its options, the key's among them; what stays back is which one it is.
    for (const hidden of ['"key"', '"source"', '"variants"', 'zal zijn', common.why]) {
      expect(shown).not.toContain(hidden);
    }
    expect(items.every((entry) => entry.prompt.fineCategory === 'verb-last')).toBe(true);
  });

  it('grades a gap answered with other case, spacing or final punctuation, and a variant', async () => {
    const gap = await byForm('gap');
    for (const given of ['IS', '  is ', 'is.', 'Zal  zijn']) {
      const response = await answer('learner-token', gap.drillItemId, { given });
      expect(response.json().correct, given).toBe(true);
    }
  });

  it('grades a choose drill by its key’s option only', async () => {
    const choose = await byForm('choose');
    expect(
      (await answer('learner-token', choose.drillItemId, { given: 'Ik weet dat zij is thuis' })).json().correct,
    ).toBe(false);
    expect(
      (await answer('learner-token', choose.drillItemId, { given: 'Ik weet dat zij thuis is' })).json().correct,
    ).toBe(true);
  });

  it('grades an order by the key order only, and marks the words', async () => {
    const order = await byForm('order');
    const wrong = await answer('learner-token', order.drillItemId, {
      given: ['Ik weet', 'dat', 'zij', 'is', 'thuis'],
    });
    expect(wrong.json()).toMatchObject({ correct: false, marks: [true, true, true, false, false] });
    const right = await answer('learner-token', order.drillItemId, { given: ['Ik weet', 'dat', 'zij', 'thuis', 'is'] });
    expect(right.json()).toMatchObject({ correct: true, expected: 'Ik weet dat zij thuis is' });
  });

  it('grades a rewrite and reveals the reason and the mistake it came from', async () => {
    const rewrite = await byForm('rewrite');
    const response = await answer('learner-token', rewrite.drillItemId, { given: 'ik weet dat zij thuis is' });
    expect(response.json()).toMatchObject({
      correct: true,
      explanation: common.why,
      fineCategory: 'verb-last',
      source: common.source,
    });
  });

  it('does not let a wrong answer be overridden into a right one', async () => {
    const gap = await byForm('gap');
    const response = await answer('learner-token', gap.drillItemId, { given: 'zijn', override: true });
    expect(response.json()).toMatchObject({ correct: false, overridden: false });
  });

  it('records a wrong answer as an attempt and adds nothing to the error log', async () => {
    const gap = await byForm('gap');
    const response = await answer('learner-token', gap.drillItemId, { given: 'zijn' });
    expect(response.json().correct).toBe(false);

    const attempts = await harness.store.collections.attempts.find({ drillItemId: gap.drillItemId }).toArray();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ given: 'zijn', correct: false });
    expect(await harness.store.collections.errorLog.countDocuments({})).toBe(0);
  });

  it('is a 404 for another learner, who is served none of it', async () => {
    const gap = await byForm('gap');
    expect(await deck('other-token')).toEqual([]);
    expect((await answer('other-token', gap.drillItemId, { given: 'is' })).statusCode).toBe(404);
    const reveal = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${gap.drillItemId}/reveal`,
      headers: auth('other-token'),
      payload: { stage: 1 },
    });
    expect(reveal.statusCode).toBe(404);
    expect(await harness.store.collections.attempts.countDocuments({})).toBe(0);
  });

  describe('refused at publish', () => {
    const refused = async (drill: Record<string, unknown>) => {
      const response = await publish([drill]);
      expect(response.statusCode).toBe(400);
      return JSON.stringify(response.json());
    };

    it('a gap drill with no key', async () => {
      const { key: _key, ...noKey } = GAP;
      expect(await refused(noKey)).toContain('a gap drill needs a key');
    });

    it('an order whose key is not a permutation of its words', async () => {
      expect(await refused({ ...ORDER, key: ['Ik weet', 'dat', 'zij', 'thuis', 'was'] })).toContain(
        'the key of an order drill is a permutation of its words',
      );
    });

    it('a choose drill whose key is not among its options', async () => {
      expect(await refused({ ...CHOOSE, key: 'Ik weet dat zij thuis was' })).toContain(
        'the key of a choose drill is one of its options',
      );
    });

    it('a drill for a fine category the skill does not declare', async () => {
      const response = await publish([{ ...GAP, fineCategory: 'no-such-category' }]);
      expect(response.statusCode).toBe(409);
      expect(response.body).toContain('no-such-category');
    });

    it('but takes a family’s implied other', async () => {
      expect((await publish([{ ...GAP, fineCategory: 'word-order.other' }])).statusCode).toBe(201);
    });
  });
});
