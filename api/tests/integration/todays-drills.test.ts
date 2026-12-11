/**
 * The learner's drills for today, end to end (`GET /api/v1/drills/today`, ADR-0036 §7).
 *
 * The selection rules are pinned in `tests/unit/todays-drills.test.ts`; this proves the read: which
 * categories are in it, that a prompt carries no key, that an answer given through the existing
 * attempt route is already in the next read, that a learner sees only their own, and that the
 * schedule follows the clock. Invented content only (ADR-0006).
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

const IDS = ['verb-last', 'inversion', 'article', 'plural'];

const PACK = {
  ...TEST_PACK,
  errorCategories: [
    { id: 'word-order', label: 'Word order', fine: IDS.map(fine) },
    { id: 'spelling', label: 'Spelling' },
  ],
  // Far from closing, so a run of right answers stays Practising.
  closing: { run: 9, days: 9, cleanPieces: 1, minWords: 5 },
};

const gap = (fineCategory: string, n: number) => ({
  kind: 'fix' as const,
  form: 'gap',
  why: 'A reason.',
  fineCategory,
  source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
  prompt: `Sentence ${n} of ${fineCategory} ___.`,
  key: `secret-${n}`,
  variants: [],
});

describeIfMongo('today’s drills', () => {
  let harness: Harness;
  let clock = new Date('2026-03-01T10:00:00Z');
  let mine: string;
  let other: string;

  beforeAll(async () => {
    harness = await createHarness(() => clock);
  });
  afterAll(async () => {
    await harness.close();
  });

  const at = (day: number, hour = 10) => {
    clock = new Date(Date.UTC(2026, 2, day, hour));
  };

  const whoAmI = async (token: string): Promise<string> => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(token) });
    return response.json().learner.learnerId as string;
  };

  const publish = async (learnerId: string, drills: ReturnType<typeof gap>[]) => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/blocks`,
      headers: auth('coach-token'),
      payload: { ...TEST_BLOCK, learnerId, drillItems: drills.map((payload) => ({ payload })) },
    });
    expect(response.statusCode).toBe(201);
  };

  /** Where a category stands, written as the rules would have left it. */
  const stand = async (learnerId: string, fineCategory: string, status: string, since = clock) => {
    await harness.store.collections.fineCategoryState.insertOne({
      _id: `${learnerId}:${PACK.packId}:${fineCategory}`,
      learnerId,
      packId: PACK.packId,
      fineCategory,
      familyId: 'word-order',
      status,
      run: 0,
      days: [],
      cleanPieces: 0,
      since,
      updatedAt: since,
      rev: 0,
    } as never);
  };

  const today = async (token = 'learner-token', query = '') => {
    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/drills/today${query}`,
      headers: auth(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as {
      items: { drillItemId: string; prompt: Record<string, unknown>; category: Record<string, unknown> }[];
      due: number;
    };
  };

  const answer = async (drillItemId: string, given: string) => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${drillItemId}/attempts`,
      headers: auth('learner-token'),
      payload: { stage: 1, given },
    });
    expect(response.statusCode).toBe(200);
    return response.json().correct as boolean;
  };

  beforeEach(async () => {
    await harness.reset();
    at(1);
    await harness.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload: PACK });
    mine = await whoAmI('learner-token');
    other = await whoAmI('other-token');
  });

  it('offers only the drills of Open and Practising categories, as prompts with no key', async () => {
    await publish(
      mine,
      IDS.map((id, index) => gap(id, index + 1)),
    );
    await stand(mine, 'verb-last', 'open');
    await stand(mine, 'inversion', 'practising');
    await stand(mine, 'article', 'resting');
    await stand(mine, 'plural', 'closed');

    const read = await today();
    expect(read.items.map((entry) => entry.category.fineCategory).sort()).toEqual(['inversion', 'verb-last']);
    expect(read.items.map((entry) => entry.category.status).sort()).toEqual(['open', 'practising']);
    expect(read.items[0]!.prompt.kind).toBe('fix');
    expect(JSON.stringify(read)).not.toContain('secret-');
    expect(JSON.stringify(read)).not.toContain('"key"');
  });

  it('offers nothing for a category nobody has named', async () => {
    await publish(mine, [gap('verb-last', 1)]);
    expect((await today()).items).toEqual([]);
  });

  it('offers twenty of those due, the category most recently wrong first, and says how many were due', async () => {
    await publish(mine, [
      ...Array.from({ length: 15 }, (_, n) => gap('verb-last', n)),
      ...Array.from({ length: 15 }, (_, n) => gap('inversion', 100 + n)),
    ]);
    await stand(mine, 'verb-last', 'open', new Date('2026-03-01T08:00:00Z'));
    await stand(mine, 'inversion', 'open', new Date('2026-03-01T09:00:00Z'));

    const read = await today();
    expect(read.items).toHaveLength(20);
    expect(read.due).toBe(30);
    const categories = read.items.map((entry) => entry.category.fineCategory);
    expect(categories.slice(0, 15)).toEqual(Array(15).fill('inversion'));
    expect(categories.slice(15)).toEqual(Array(5).fill('verb-last'));
  });

  it('does not offer a drill again on the day it was answered, right or wrong', async () => {
    await publish(mine, [gap('verb-last', 1), gap('verb-last', 2)]);
    await stand(mine, 'verb-last', 'open');
    const before = await today();
    expect(before.items).toHaveLength(2);

    const second = before.items.find((entry) => String(entry.prompt.prompt).includes('Sentence 2'))!;
    const first = before.items.find((entry) => entry !== second)!;
    expect(await answer(first.drillItemId, 'nope')).toBe(false);
    expect(await answer(second.drillItemId, 'secret-2')).toBe(true);

    at(1, 23);
    expect((await today()).items).toEqual([]);
  });

  it('brings a drill answered right back after one day, then three, then seven', async () => {
    await publish(mine, [gap('verb-last', 1)]);
    await stand(mine, 'verb-last', 'open');
    const drillItemId = (await today()).items[0]!.drillItemId;
    const due = async (day: number) => {
      at(day);
      return (await today()).items.map((entry) => entry.drillItemId);
    };

    expect(await due(1)).toEqual([drillItemId]);
    expect(await answer(drillItemId, 'secret-1')).toBe(true);
    expect(await due(1)).toEqual([]);

    // The first right answer: one day.
    expect(await due(2)).toEqual([drillItemId]);
    expect(await answer(drillItemId, 'secret-1')).toBe(true);

    // The second in a row: three days.
    expect(await due(3)).toEqual([]);
    expect(await due(4)).toEqual([]);
    expect(await due(5)).toEqual([drillItemId]);
    expect(await answer(drillItemId, 'secret-1')).toBe(true);

    // The third: seven.
    expect(await due(11)).toEqual([]);
    expect(await due(12)).toEqual([drillItemId]);
  });

  it('brings a drill answered wrong back the next day', async () => {
    await publish(mine, [gap('verb-last', 1)]);
    await stand(mine, 'verb-last', 'open');
    const drillItemId = (await today()).items[0]!.drillItemId;
    expect(await answer(drillItemId, 'nope')).toBe(false);
    at(2);
    expect((await today()).items.map((entry) => entry.drillItemId)).toEqual([drillItemId]);
  });

  it('shows a learner only their own drills and their own categories', async () => {
    await publish(mine, [gap('verb-last', 1)]);
    await stand(mine, 'verb-last', 'open');
    expect((await today()).items).toHaveLength(1);
    expect(await today('other-token')).toEqual({ items: [], due: 0 });

    // The other learner's own block and state are theirs alone.
    await publish(other, [gap('verb-last', 2)]);
    await stand(other, 'verb-last', 'open');
    const theirs = await today('other-token');
    expect(theirs.items).toHaveLength(1);
    expect((await today()).items).toHaveLength(1);
    expect(theirs.items[0]!.drillItemId).not.toBe((await today()).items[0]!.drillItemId);
  });

  it('narrows to one skill with ?packId', async () => {
    await publish(mine, [gap('verb-last', 1)]);
    await stand(mine, 'verb-last', 'open');
    expect((await today('learner-token', `?packId=${PACK.packId}`)).items).toHaveLength(1);
    expect((await today('learner-token', '?packId=another-skill')).items).toEqual([]);
  });

  it('counts a learner’s drills that fix a mistake in the skill’s progress, so the tab is there only for those who have them', async () => {
    const decksOf = async (token: string) => {
      const response = await harness.app.inject({
        method: 'GET',
        url: `/api/v1/progress?packId=${PACK.packId}`,
        headers: auth(token),
      });
      expect(response.statusCode).toBe(200);
      return response.json().decks as { fix: { total: number } };
    };

    await publish(mine, [gap('verb-last', 1), gap('verb-last', 2)]);
    expect((await decksOf('learner-token')).fix.total).toBe(2);
    expect((await decksOf('other-token')).fix.total).toBe(0);
  });

  it('is for a learner: a coach and a caller with no token are refused', async () => {
    const coach = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/drills/today',
      headers: auth('coach-token'),
    });
    expect(coach.statusCode).toBe(403);
    const nobody = await harness.app.inject({ method: 'GET', url: '/api/v1/drills/today' });
    expect(nobody.statusCode).toBe(401);
  });
});
