/**
 * Where a learner's fine categories stand, end to end (ADR-0036 §6, §9).
 *
 * The rules are pinned in `tests/unit/fine-category-state.test.ts`; this proves they are applied on
 * each drill answer and each correction, read back for the learner alone, and carried by the archive.
 * The skill's own closing numbers are small so a run of the whole ladder stays short, which is
 * itself one of the rules. Invented content only (ADR-0006).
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
    { id: 'word-order', label: 'Word order', fine: [fine('verb-last'), fine('inversion')] },
    { id: 'spelling', label: 'Spelling' },
  ],
  closing: { run: 2, days: 2, cleanPieces: 1, minWords: 5 },
};

const GAP = {
  kind: 'fix' as const,
  form: 'gap',
  why: 'The verb goes to the end of a subordinate clause.',
  fineCategory: 'verb-last',
  source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
  prompt: 'Ik weet dat zij thuis ___.',
  key: 'is',
};

describeIfMongo('where a learner’s fine categories stand', () => {
  let harness: Harness;
  let clock = new Date('2026-03-01T10:00:00Z');
  let blockId: string;
  let drillItemId: string;

  beforeAll(async () => {
    harness = await createHarness(() => clock);
  });
  afterAll(async () => {
    await harness.close();
  });

  const at = (day: number) => {
    clock = new Date(Date.UTC(2026, 2, day, 10));
  };

  const whoAmI = async (token: string): Promise<string> => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(token) });
    return response.json().learner.learnerId as string;
  };

  /** The learner writes `text`; the coach names `categories` in it. */
  const correct = async (text: string, categories: string[]) => {
    const submitted = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/lessons/${blockId}.l1/submissions`,
      headers: auth('learner-token'),
      payload: { answers: [{ ref: 'schrijf', text }] },
    });
    expect(submitted.statusCode).toBe(201);
    const response = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/submissions/${submitted.json().submission.submissionId}/correction`,
      headers: auth('coach-token'),
      payload: { items: [{ original: text, corrected: `${text}.`, categories }] },
    });
    expect(response.statusCode).toBe(201);
  };

  const answer = async (given: string) => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${drillItemId}/attempts`,
      headers: auth('learner-token'),
      payload: { stage: 1, given },
    });
    expect(response.statusCode).toBe(200);
    return response.json().correct as boolean;
  };

  const read = async (token = 'learner-token', query = '') => {
    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/error-log/categories${query}`,
      headers: auth(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json().categories as Record<string, unknown>[];
  };

  const statusOf = async (id = 'verb-last') => (await read()).find((entry) => entry.fineCategory === id)?.status;

  beforeEach(async () => {
    await harness.reset();
    at(1);
    await harness.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload: PACK });
    const learnerId = await whoAmI('learner-token');
    const published = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/blocks`,
      headers: auth('coach-token'),
      payload: { ...TEST_BLOCK, learnerId, drillItems: [{ payload: GAP }] },
    });
    expect(published.statusCode).toBe(201);
    blockId = published.json().block.blockId;
    const deck = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/drills?blockId=${blockId}&kind=fix`,
      headers: auth('learner-token'),
    });
    drillItemId = deck.json().items[0].drillItemId;
  });

  it('lists nothing until a correction names a category', async () => {
    expect(await read()).toEqual([]);
  });

  it('an Open category is Practising once its first drill is answered, by the skill’s own numbers', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    expect(await statusOf()).toBe('open');

    expect(await answer('is')).toBe(true);
    const [entry] = await read();
    expect(entry).toMatchObject({
      packId: PACK.packId,
      familyId: 'word-order',
      fineCategory: 'verb-last',
      name: 'Name of verb-last',
      status: 'practising',
      run: 1,
      daysRight: 1,
      closing: { run: 2, days: 2, cleanPieces: 1, minWords: 5 },
    });
  });

  it('rests after the run on enough days, closes on a long clean piece, and a recurrence reopens it', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);

    await answer('is');
    await answer('is'); // two right on one day: not yet
    expect(await statusOf()).toBe('practising');
    at(2);
    await answer('is');
    expect(await statusOf()).toBe('resting');

    at(3);
    await correct('Te kort stuk.', ['spelling']); // three words: does not count
    expect(await statusOf()).toBe('resting');
    await correct('Dit stuk is lang genoeg en noemt het niet.', ['spelling']);
    expect(await statusOf()).toBe('closed');

    at(4);
    await correct('Ik denk dat zij is blij.', ['verb-last']);
    expect(await statusOf()).toBe('open');
  });

  it('a wrong answer in the run puts the run back at nothing', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    await answer('is');
    expect(await answer('was')).toBe(false);
    const [entry] = await read();
    expect(entry).toMatchObject({ status: 'practising', run: 0, daysRight: 0 });
  });

  it('a family named on its own reopens the family’s other, not its fine categories', async () => {
    await correct('Ik zei dat hij is thuis.', ['word-order']);
    expect((await read()).map((entry) => [entry.fineCategory, entry.status])).toEqual([['word-order.other', 'open']]);
  });

  it('leaves the families’ own error-log entries and statuses as they were', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    await answer('is');
    const progress = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/progress?packId=${PACK.packId}`,
      headers: auth('learner-token'),
    });
    const entries = progress.json().errorLog.entries as { category: string; count: number }[];
    expect(entries.map((entry) => [entry.category, entry.count])).toEqual([['word-order', 1]]);
  });

  it('carries each fine category with its state, count and last seen on the progress page, under the families', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    await answer('is');
    at(2);
    await correct('Ik denk dat zij is blij.', ['verb-last', 'word-order']);
    at(3);
    await correct('Een ander stuk.', ['word-order']);

    const progress = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/progress?packId=${PACK.packId}`,
      headers: auth('learner-token'),
    });
    const { entries, fine: lines } = progress.json().errorLog as {
      entries: { category: string }[];
      fine: Record<string, unknown>[];
    };
    expect(entries.map((entry) => entry.category)).toEqual(['word-order']);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.fineCategory === 'verb-last')).toMatchObject({
      familyId: 'word-order',
      name: 'Name of verb-last',
      status: 'open',
      implied: false,
      count: 2,
      lastSeen: '2026-03-02T10:00:00.000Z',
      closing: { run: 2, days: 2, cleanPieces: 1, minWords: 5 },
    });
    expect(lines.find((line) => line.fineCategory === 'word-order.other')).toMatchObject({
      familyId: 'word-order',
      implied: true,
      count: 2,
      lastSeen: '2026-03-03T10:00:00.000Z',
    });
  });

  it('shows a learner only their own, and filters by pack', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    expect(await read('other-token')).toEqual([]);
    expect(await read('learner-token', `?packId=${PACK.packId}`)).toHaveLength(1);
    expect(await read('learner-token', '?packId=another-pack')).toEqual([]);
  });

  it('refuses a caller without a token', async () => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/v1/error-log/categories' });
    expect(response.statusCode).toBe(401);
  });

  it('goes with the learner’s archive and comes back from it', async () => {
    await correct('Ik zei dat hij is thuis.', ['verb-last']);
    await answer('is');
    const exported = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/archive',
      headers: auth('learner-token'),
    });
    const archive = exported.json();
    expect(archive.fineCategoryStates).toEqual([
      expect.objectContaining({ pack: PACK.packId, fineCategory: 'verb-last', status: 'practising', run: 1 }),
    ]);

    await harness.store.collections.fineCategoryState.deleteMany({});
    expect(await read()).toEqual([]);

    const imported = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/archive/import',
      headers: auth('learner-token'),
      payload: archive,
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().sections.fineCategoryStates.applied).toBe(1);
    expect(await statusOf()).toBe('practising');

    const again = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/archive/import',
      headers: auth('learner-token'),
      payload: archive,
    });
    expect(again.json().sections.fineCategoryStates).toMatchObject({ applied: 0, unchanged: 1 });
  });

  describe('answers that arrive together', () => {
    const republish = (closing: Record<string, number>) =>
      harness.app.inject({
        method: 'POST',
        url: '/coach/v1/packs',
        headers: auth('coach-token'),
        payload: { ...PACK, closing },
      });

    it('count every right answer in the run', async () => {
      await republish({ run: 50, days: 1, cleanPieces: 1, minWords: 5 });
      await correct('Ik zei dat hij is thuis.', ['verb-last']);

      const verdicts = await Promise.all(Array.from({ length: 8 }, () => answer('is')));
      expect(verdicts.every(Boolean)).toBe(true);

      const [entry] = await read();
      expect(entry).toMatchObject({ status: 'practising', run: 8 });
    });

    it('count every clean piece of a resting category', async () => {
      await republish({ run: 1, days: 1, cleanPieces: 50, minWords: 1 });
      await correct('Ik zei dat hij is thuis.', ['verb-last']);
      await answer('is');
      expect(await statusOf()).toBe('resting');

      await Promise.all(Array.from({ length: 6 }, (_, i) => correct(`Stuk ${i} zonder die fout.`, ['spelling'])));

      const [entry] = await read();
      expect(entry).toMatchObject({ status: 'resting', cleanPieces: 6 });
    });
  });
});
