/**
 * A learner disputes a drill's key, end to end (`POST /api/v1/drills/:id/dispute`, ADR-0036 §8).
 *
 * The drill is withdrawn at once and never offered or answered again; its answers are left out of its
 * category's state; a coach reads it with its key, the reason and its category and nothing of who
 * disputed it; and the share of drills disputed out of those answered is counted per skill. Invented
 * content only (ADR-0006).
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
    { id: 'word-order', label: 'Word order', fine: ['verb-last', 'inversion'].map(fine) },
    { id: 'spelling', label: 'Spelling' },
  ],
  // Far from closing, so a run of right answers stays Practising.
  closing: { run: 9, days: 9, cleanPieces: 1, minWords: 5 },
};

const gap = (fineCategory: string, n: number) => ({
  kind: 'fix' as const,
  form: 'gap',
  why: `Why ${n}.`,
  fineCategory,
  source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
  prompt: `Sentence ${n} of ${fineCategory} ___.`,
  key: `secret-${n}`,
  variants: [],
});

describeIfMongo('disputing a drill’s key', () => {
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

  /** Publish drills for a learner and return their ids, by the number in their key. */
  const publish = async (learnerId: string, drills: ReturnType<typeof gap>[]): Promise<Record<number, string>> => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/blocks`,
      headers: auth('coach-token'),
      payload: { ...TEST_BLOCK, learnerId, drillItems: drills.map((payload) => ({ payload })) },
    });
    expect(response.statusCode).toBe(201);
    const docs = await harness.store.collections.drillItems.find({ learnerId }).toArray();
    return Object.fromEntries(
      docs.map((doc) => [Number(String((doc.payload as { key: string }).key).replace('secret-', '')), doc._id]),
    );
  };

  /** A category a correction named at the clock's moment. */
  const named = async (learnerId: string, fineCategory: string) => {
    await harness.store.collections.fineCategoryState.insertOne({
      _id: `${learnerId}:${PACK.packId}:${fineCategory}`,
      learnerId,
      packId: PACK.packId,
      fineCategory,
      familyId: 'word-order',
      status: 'open',
      run: 0,
      days: [],
      cleanPieces: 0,
      since: clock,
      openedAt: clock,
      updatedAt: clock,
      rev: 0,
    } as never);
  };

  const answer = (drillItemId: string, given: string, token = 'learner-token') =>
    harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${drillItemId}/attempts`,
      headers: auth(token),
      payload: { stage: 1, given },
    });

  const dispute = (
    drillItemId: string,
    body: unknown = { reason: 'The key is the wrong word.' },
    token = 'learner-token',
  ) =>
    harness.app.inject({
      method: 'POST',
      url: `/api/v1/drills/${drillItemId}/dispute`,
      headers: auth(token),
      payload: body as object,
    });

  const standing = async (fineCategory = 'verb-last') => {
    const response = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/error-log/categories',
      headers: auth('learner-token'),
    });
    return (
      response.json().categories as {
        fineCategory: string;
        status: string;
        run: number;
        daysRight: number;
        since: string;
      }[]
    ).find((category) => category.fineCategory === fineCategory)!;
  };

  const todays = async () => {
    const response = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/drills/today',
      headers: auth('learner-token'),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as { items: { drillItemId: string }[]; due: number };
  };

  const disputed = async (token = 'coach-token') =>
    harness.app.inject({
      method: 'GET',
      url: `/coach/v1/packs/${PACK.packId}/disputed-drills`,
      headers: auth(token),
    });

  beforeEach(async () => {
    await harness.reset();
    at(1);
    await harness.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload: PACK });
    mine = await whoAmI('learner-token');
    other = await whoAmI('other-token');
  });

  describe('withdrawing the drill', () => {
    it('files the dispute and withdraws the drill: it is not offered today and takes no more answers', async () => {
      const ids = await publish(mine, [gap('verb-last', 1), gap('verb-last', 2)]);
      await named(mine, 'verb-last');
      expect((await todays()).items).toHaveLength(2);

      const response = await dispute(ids[1]!);
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({
        drillItemId: ids[1],
        withdrawn: true,
        reason: 'The key is the wrong word.',
        at: clock.toISOString(),
      });

      expect((await todays()).items.map((item) => item.drillItemId)).toEqual([ids[2]]);
      const deck = await harness.app.inject({
        method: 'GET',
        url: `/api/v1/drills?packId=${PACK.packId}&kind=fix`,
        headers: auth('learner-token'),
      });
      expect(deck.json().items.map((item: { drillItemId: string }) => item.drillItemId)).toEqual([ids[2]]);

      const refused = await answer(ids[1]!, 'secret-1');
      expect(refused.statusCode).toBe(409);
      expect(await harness.store.collections.attempts.countDocuments({ drillItemId: ids[1] })).toBe(0);
    });

    it('is never offered again, however many days pass', async () => {
      const ids = await publish(mine, [gap('verb-last', 1)]);
      await named(mine, 'verb-last');
      await dispute(ids[1]!);
      for (const day of [2, 9, 40]) {
        at(day);
        expect((await todays()).items).toEqual([]);
      }
    });

    it('disputing it again is the same dispute: the first reason stands and one is kept', async () => {
      const ids = await publish(mine, [gap('verb-last', 1)]);
      await named(mine, 'verb-last');
      await dispute(ids[1]!, { reason: 'First reason.' });
      at(2);
      const again = await dispute(ids[1]!, { reason: 'Second reason.' });

      expect(again.statusCode).toBe(200);
      expect(again.json().reason).toBe('First reason.');
      expect(await harness.store.collections.drillDisputes.countDocuments({})).toBe(1);
    });

    it('two disputes of one drill at once file one', async () => {
      const ids = await publish(mine, [gap('verb-last', 1)]);
      await named(mine, 'verb-last');
      const both = await Promise.all([dispute(ids[1]!), dispute(ids[1]!)]);

      expect(both.map((response) => response.statusCode).sort()).toEqual([200, 201]);
      expect(await harness.store.collections.drillDisputes.countDocuments({})).toBe(1);
    });

    it('asks for new drills in its place: a withdrawn drill is not one of the six waiting', async () => {
      const ids = await publish(
        mine,
        Array.from({ length: 6 }, (_, n) => gap('verb-last', n + 1)),
      );
      await named(mine, 'verb-last');
      await dispute(ids[1]!);

      const { queueDrillRequests } = await import('../../src/services/drill-requests.js');
      const queued = await queueDrillRequests(
        { store: harness.store, config: harness.config, now: () => clock },
        {
          learnerId: mine,
          packId: PACK.packId,
          categories: ['verb-last'],
          items: [
            { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is', categories: ['verb-last'] },
          ],
          now: clock,
        },
      );
      expect(queued).toBe(1);
    });
  });

  describe('who may dispute what', () => {
    it('another learner’s drill is a 404 and files nothing', async () => {
      const theirs = await publish(other, [gap('verb-last', 1)]);
      const response = await dispute(theirs[1]!);

      expect(response.statusCode).toBe(404);
      expect(await harness.store.collections.drillDisputes.countDocuments({})).toBe(0);
    });

    it('a drill that is not there is a 404', async () => {
      expect((await dispute('no-such-drill')).statusCode).toBe(404);
    });

    it('a drill that is not one that fixes a mistake has no key to dispute: 400', async () => {
      await harness.app.inject({
        method: 'POST',
        url: `/coach/v1/packs/${PACK.packId}/blocks`,
        headers: auth('coach-token'),
        payload: TEST_BLOCK,
      });
      const card = await harness.store.collections.drillItems.findOne({ 'payload.kind': { $ne: 'fix' } });
      expect(card).not.toBeNull();
      expect((await dispute(card!._id)).statusCode).toBe(400);
      expect(await harness.store.collections.drillDisputes.countDocuments({})).toBe(0);
    });

    it('a dispute without a reason is refused', async () => {
      const ids = await publish(mine, [gap('verb-last', 1)]);
      expect((await dispute(ids[1]!, {})).statusCode).toBe(400);
      expect((await dispute(ids[1]!, { reason: '  ' })).statusCode).toBe(400);
      expect(await harness.store.collections.drillDisputes.countDocuments({})).toBe(0);
    });

    it('a caller without a token, or a coach, cannot dispute', async () => {
      const ids = await publish(mine, [gap('verb-last', 1)]);
      const anonymous = await harness.app.inject({
        method: 'POST',
        url: `/api/v1/drills/${ids[1]}/dispute`,
        payload: { reason: 'x' },
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await dispute(ids[1]!, { reason: 'x' }, 'coach-token')).statusCode).toBe(403);
    });
  });

  describe('leaving its answers out of the category’s state', () => {
    /** Four drills answered on four days: right, right, wrong, right. */
    const answered = async () => {
      const ids = await publish(
        mine,
        [1, 2, 3, 4, 5].map((n) => gap('verb-last', n)),
      );
      await named(mine, 'verb-last');
      const given: [number, number, boolean][] = [
        [1, 2, true],
        [2, 3, true],
        [3, 4, false],
        [4, 5, true],
      ];
      for (const [n, day, right] of given) {
        at(day);
        await answer(ids[n]!, right ? `secret-${n}` : 'nope');
      }
      at(6);
      return ids;
    };

    it('a wrong answer left out lets the run it broke carry on', async () => {
      const ids = await answered();
      expect(await standing()).toMatchObject({ status: 'practising', run: 1, daysRight: 1 });

      await dispute(ids[3]!);
      expect(await standing()).toMatchObject({ status: 'practising', run: 3, daysRight: 3 });
    });

    it('a right answer left out takes one from the run and its day from the days', async () => {
      const ids = await answered();
      await dispute(ids[1]!);
      // Right on day 3, wrong on day 4, right on day 5: the run is the one after the wrong answer.
      expect(await standing()).toMatchObject({ status: 'practising', run: 1, daysRight: 1 });

      await dispute(ids[4]!);
      expect(await standing()).toMatchObject({ status: 'practising', run: 0, daysRight: 0 });
    });

    it('with every answer left out the category is Open again, as the correction left it', async () => {
      const ids = await answered();
      for (const n of [1, 2, 3, 4]) await dispute(ids[n]!);

      const state = await standing();
      expect(state).toMatchObject({ status: 'open', run: 0, daysRight: 0 });
      expect(new Date(state.since as never)).toEqual(new Date('2026-03-01T10:00:00Z'));
    });

    it('a disputed drill answered later is not counted: answers after it go on from what remains', async () => {
      const ids = await answered();
      await dispute(ids[3]!);
      at(7);
      await answer(ids[5]!, 'secret-5');
      expect(await standing()).toMatchObject({ status: 'practising', run: 4, daysRight: 4 });
    });

    it('a category the correction named again is counted from that correction, not from before it', async () => {
      const ids = await answered();
      // A later correction names it again: Open at day 8, and what came before belongs to the earlier run.
      at(8);
      await harness.store.collections.fineCategoryState.updateOne(
        { learnerId: mine, fineCategory: 'verb-last' },
        { $set: { status: 'open', run: 0, days: [], since: clock, openedAt: clock } },
      );
      at(9);
      await dispute(ids[3]!);
      expect(await standing()).toMatchObject({ status: 'open', run: 0 });
    });

    it('two disputes at once both stand: no answer comes back in', async () => {
      const ids = await answered();
      const both = await Promise.all([dispute(ids[1]!), dispute(ids[2]!)]);
      expect(both.map((response) => response.statusCode)).toEqual([201, 201]);

      // Right on day 4 was wrong, day 5 right: only the wrong answer and the last right one remain.
      expect(await standing()).toMatchObject({ status: 'practising', run: 1, daysRight: 1 });
    });

    it('a dispute and an answer at once: the answer to another drill still counts', async () => {
      const ids = await answered();
      const [disputeResponse, answerResponse] = await Promise.all([dispute(ids[3]!), answer(ids[5]!, 'secret-5')]);
      expect(disputeResponse.statusCode).toBe(201);
      expect(answerResponse.statusCode).toBe(200);

      // Right on 1, 2, 4 and 5 and the wrong one out, whichever came first: none lost, none counted twice.
      expect(await standing()).toMatchObject({ status: 'practising', run: 4, daysRight: 4 });
    });
  });

  describe('what a coach reads', () => {
    it('lists each disputed drill with its form, key, the reason and its category, and no learner', async () => {
      const ids = await publish(mine, [gap('verb-last', 1), gap('inversion', 2)]);
      const theirs = await publish(other, [gap('verb-last', 3)]);
      await named(mine, 'verb-last');
      await dispute(ids[1]!, { reason: 'The key is the wrong word.' });
      at(2);
      await dispute(theirs[3]!, { reason: 'Mine too.' }, 'other-token');

      const response = await disputed();
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.packId).toBe(PACK.packId);
      expect(body.drills).toHaveLength(2);
      expect(body.drills[0]).toMatchObject({
        reason: 'Mine too.',
        form: 'gap',
        key: 'secret-3',
        variants: [],
        why: 'Why 3.',
        category: { fineCategory: 'verb-last', familyId: 'word-order', name: 'Name of verb-last' },
      });
      expect(body.drills[1]).toMatchObject({ reason: 'The key is the wrong word.', key: 'secret-1' });

      const text = JSON.stringify(body);
      for (const forbidden of [
        mine,
        other,
        'learner@example.invalid',
        'other@example.invalid',
        'learner-under-test',
        ids[1]!,
        theirs[3]!,
      ]) {
        expect(text).not.toContain(forbidden);
      }
      expect(Object.keys(body.drills[0]).sort()).toEqual(
        ['at', 'category', 'disputeId', 'form', 'key', 'prompt', 'reason', 'variants', 'why'].sort(),
      );
    });

    it('carries the share of the skill’s drills disputed out of those answered', async () => {
      const ids = await publish(
        mine,
        [1, 2, 3, 4].map((n) => gap('verb-last', n)),
      );
      await named(mine, 'verb-last');
      for (const n of [1, 2, 3, 4]) {
        at(n + 1);
        await answer(ids[n]!, `secret-${n}`);
      }
      await dispute(ids[2]!);

      expect((await disputed()).json()).toMatchObject({ disputed: 1, answered: 4, share: 0.25 });
    });

    it('has no share while nothing has been answered', async () => {
      await publish(mine, [gap('verb-last', 1)]);
      expect((await disputed()).json()).toMatchObject({ disputed: 0, answered: 0, share: null, drills: [] });
    });

    it('is open to a coach, and shut to the worker and a learner; an unknown skill is a 404', async () => {
      expect((await disputed('coach-token')).statusCode).toBe(200);
      expect((await disputed('worker-token')).statusCode).toBe(403);
      expect((await disputed('learner-token')).statusCode).toBe(403);
      const missing = await harness.app.inject({
        method: 'GET',
        url: '/coach/v1/packs/no-such-pack/disputed-drills',
        headers: auth('coach-token'),
      });
      expect(missing.statusCode).toBe(404);
    });

    it('is a tool over MCP too, with the same answer', async () => {
      const mcp = await createHarness(() => clock, { MCP_RESOURCE_URL: 'https://coach-mcp.example.invalid/mcp' });
      try {
        await mcp.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload: PACK });
        const response = await mcp.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { ...auth('coach-token'), accept: 'application/json, text/event-stream' },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'list_disputed_drills', arguments: { packId: PACK.packId } },
          },
        });
        expect(response.statusCode).toBe(200);
        const text = (response.json() as { result: { content: { text: string }[] } }).result.content[0]!.text;
        expect(JSON.parse(text)).toMatchObject({
          packId: PACK.packId,
          disputed: 0,
          answered: 0,
          share: null,
          drills: [],
        });
      } finally {
        await mcp.close();
      }
    });
  });
});
