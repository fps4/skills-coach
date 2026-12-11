/**
 * A correction naming a fine category queues a request for drills; the coach API takes six for it
 * (ADR-0036 §5).
 *
 * What is pinned: the runtime queues from the correction, once, and none while six wait; the queue
 * hands out the work with no trace of the learner; six drills post, each checked against its form, the
 * whole post refused when one fails; a request answered is a `409`, and two posts at once store once;
 * usage is filed beside the post and a learner past the limit is left out of the queue; the drills
 * land in the learner's own block and in nobody else's; and over MCP the same service answers.
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, seed, TEST_PACK, type Harness } from './helpers.js';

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
};

const MISTAKE = { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' };

const drill = (n: number, patch: Record<string, unknown> = {}) => ({
  kind: 'fix',
  form: 'rewrite',
  prompt: `Ik zie dat hij is weg ${n}.`,
  key: `Ik zie dat hij weg is ${n}.`,
  variants: [],
  why: 'The verb goes to the end of a subordinate clause.',
  fineCategory: 'verb-last',
  source: MISTAKE,
  ...patch,
});
const six = (patch: Record<string, unknown> = {}) => Array.from({ length: 6 }, (_, n) => drill(n, patch));

describeIfMongo('requests for drills', () => {
  let harness: Harness;
  let lessonId: string;
  let learnerId: string;

  beforeAll(async () => {
    harness = await createHarness(undefined, {
      MCP_RESOURCE_URL: 'https://coach-mcp.example.invalid/mcp',
      WEEKLY_MODEL_LIMIT_USD: '1.00',
    });
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: Record<string, unknown>) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

  /** A correction by the coach of one lesson answer by `token`'s learner, naming `categories`. */
  async function correct(categories: string[], token = 'learner-token', lesson = lessonId) {
    const submitted = await call('POST', `/api/v1/lessons/${lesson}/submissions`, token, {
      answers: [{ ref: 'schrijf', text: 'Iets geschreven.' }],
    });
    expect(submitted.statusCode).toBe(201);
    return call('POST', `/coach/v1/submissions/${submitted.json().submission.submissionId}/correction`, 'coach-token', {
      items: [{ ...MISTAKE, categories }],
    });
  }

  const queue = async (token = 'worker-token') => {
    const response = await call('GET', '/coach/v1/drill-requests?status=requested', token);
    expect(response.statusCode).toBe(200);
    return response.json().drillRequests as Record<string, unknown>[];
  };

  const post = (requestId: string, body: Record<string, unknown>, token = 'worker-token') =>
    call('POST', `/coach/v1/drill-requests/${requestId}/drills`, token, body);

  beforeEach(async () => {
    await harness.reset();
    const seeded = await seed(harness);
    lessonId = seeded.lessonIds[0] as string;
    await call('POST', '/coach/v1/packs', 'coach-token', PACK);
    learnerId = (await call('GET', '/api/v1/me', 'learner-token')).json().learner.learnerId as string;
    await call('PUT', `/coach/v1/learners/${learnerId}/profile`, 'coach-token', { domain: 'logistics' });
  });

  describe('queued by a correction', () => {
    it('queues one request for the learner and category a correction names', async () => {
      expect((await correct(['verb-last'])).statusCode).toBe(201);

      const docs = await harness.store.collections.drillRequests.find({}).toArray();
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({
        learnerId,
        packId: PACK.packId,
        fineCategory: 'verb-last',
        familyId: 'word-order',
        status: 'requested',
        mistake: MISTAKE,
      });
    });

    it('queues one for each fine category the correction names, and none for a family with no fine ones', async () => {
      await correct(['verb-last', 'inversion', 'spelling']);
      const docs = await harness.store.collections.drillRequests.find({}).toArray();
      expect(docs.map((doc) => doc.fineCategory).sort()).toEqual(['inversion', 'verb-last']);
    });

    it('asks once while the first request waits: a second correction brings no second request', async () => {
      await correct(['verb-last']);
      await correct(['verb-last']);
      expect(await harness.store.collections.drillRequests.countDocuments({})).toBe(1);
    });

    it('asks again once the request is answered and fewer than six drills wait', async () => {
      await correct(['verb-last']);
      const [request] = await queue();
      expect((await post(request?.requestId as string, { drills: six() })).statusCode).toBe(201);

      // Six unanswered drills wait now: a correction that names it again asks for none.
      await correct(['verb-last']);
      expect(await harness.store.collections.drillRequests.countDocuments({ status: 'requested' })).toBe(0);

      // The learner answers one; fewer than six wait, so it asks again.
      const item = await harness.store.collections.drillItems.findOne({ learnerId, 'payload.kind': 'fix' });
      const stateId = `${learnerId}:${item?._id}`;
      await harness.store.collections.drillState.insertOne({
        _id: stateId,
        learnerId,
        drillItemId: item?._id as string,
        packId: PACK.packId,
        blockId: item?.blockId as string,
        updatedAt: new Date(),
      } as never);
      await correct(['verb-last']);
      expect(await harness.store.collections.drillRequests.countDocuments({ status: 'requested' })).toBe(1);
    });

    it('asks for each learner on their own', async () => {
      await correct(['verb-last']);
      const other = await correct(['verb-last'], 'other-token');
      expect(other.statusCode).toBe(201);
      expect(await harness.store.collections.drillRequests.countDocuments({})).toBe(2);
    });
  });

  describe('what the queue hands out', () => {
    it('is the work: the category, the mistake, the profile and the language — and no learner', async () => {
      await correct(['verb-last']);
      const items = await queue();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        status: 'requested',
        contentLanguage: 'nl',
        drills: 6,
        fineCategory: { id: 'verb-last', familyId: 'word-order', name: 'Name of verb-last', implied: false },
        mistake: MISTAKE,
        profile: { domain: 'logistics' },
      });
      expect(items[0]?.fineCategory).toMatchObject({
        rule: 'The rule of verb-last.',
        example: { wrong: 'a wrong sentence', right: 'a right sentence' },
      });
      const shown = JSON.stringify(items);
      expect(shown).not.toContain(learnerId);
      expect(shown).not.toContain('learner-under-test');
      expect(shown).not.toContain('learner@example.invalid');
      expect(shown).not.toContain('learnerId');
    });

    it('names an implied other by what it is, with no rule', async () => {
      await correct(['word-order']);
      const [item] = await queue();
      expect(item?.fineCategory).toMatchObject({ id: 'word-order.other', implied: true });
    });

    it('is open to the worker and a coach, and to no learner', async () => {
      await correct(['verb-last']);
      expect((await call('GET', '/coach/v1/drill-requests', 'coach-token')).statusCode).toBe(200);
      expect((await call('GET', '/coach/v1/drill-requests', 'learner-token')).statusCode).toBe(403);
      expect((await call('GET', '/coach/v1/drill-requests', 'stranger-token')).statusCode).toBe(403);
      expect((await harness.app.inject({ method: 'GET', url: '/coach/v1/drill-requests' })).statusCode).toBe(401);
    });

    it('lists oldest first, and an answered request only when asked for', async () => {
      await correct(['verb-last', 'inversion']);
      const items = await queue();
      expect(items).toHaveLength(2);
      const [first, second] = items as { requestedAt: string }[];
      expect(new Date(first?.requestedAt as string).getTime()).toBeLessThanOrEqual(
        new Date(second?.requestedAt as string).getTime(),
      );

      await post(items[0]?.requestId as string, { drills: six() });
      expect(await queue()).toHaveLength(1);
      const answered = await call('GET', '/coach/v1/drill-requests?status=answered', 'worker-token');
      expect(answered.json().drillRequests).toHaveLength(1);
    });

    it('leaves out a learner past the weekly limit, and lists them again once under it', async () => {
      await correct(['verb-last']);
      await harness.store.collections.usage.insertOne({
        _id: 'spent',
        learnerId,
        week: (await import('../../src/domain/usage.js')).isoWeekOf(new Date()).key,
        at: new Date(),
        model: 'model-x',
        inputTokens: 0,
        outputTokens: 0,
        audioSeconds: 0,
        costUsd: 5,
        source: { kind: 'correction', id: 'x' },
      });
      expect(await queue()).toHaveLength(0);
      await harness.store.collections.usage.deleteMany({});
      expect(await queue()).toHaveLength(1);
    });
  });

  describe('the drills posted for a request', () => {
    let requestId: string;
    beforeEach(async () => {
      await correct(['verb-last']);
      requestId = (await queue())[0]?.requestId as string;
    });

    it('are stored for that learner, in a block of their own, and the request is answered', async () => {
      const response = await post(requestId, { drills: six() });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ requestId, status: 'answered', stored: 6 });

      const items = await harness.store.collections.drillItems.find({ 'payload.kind': 'fix' }).toArray();
      expect(items).toHaveLength(6);
      for (const item of items) {
        expect(item.learnerId).toBe(learnerId);
        expect(item.packId).toBe(PACK.packId);
        expect(item.payload).toMatchObject({ kind: 'fix', fineCategory: 'verb-last' });
      }
      const blockIds = new Set(items.map((item) => item.blockId));
      expect(blockIds.size).toBe(1);
      const block = await harness.store.collections.blocks.findOne({ _id: [...blockIds][0] as string });
      expect(block).toMatchObject({ learnerId, packId: PACK.packId, status: 'draft', lessonCount: 0 });

      expect(await queue()).toHaveLength(0);
    });

    it('go on being one block when a second request is answered, and out of the learner’s list of blocks', async () => {
      await post(requestId, { drills: six() });
      await correct(['inversion']);
      const second = (await queue())[0]?.requestId as string;
      await post(second, { drills: six({ fineCategory: 'inversion' }) });

      expect(await harness.store.collections.blocks.countDocuments({ learnerId })).toBe(1);
      const blocks = await call('GET', `/api/v1/packs/${PACK.packId}/blocks`, 'learner-token');
      expect(JSON.stringify(blocks.json())).not.toContain('fix-drills');
    });

    it('are reached by their learner and by no other', async () => {
      await post(requestId, { drills: six() });
      const mine = await harness.store.collections.drillItems.findOne({ 'payload.kind': 'fix' });
      const asOther = await call('GET', `/api/v1/drills?blockId=${mine?.blockId}&kind=fix&limit=50`, 'other-token');
      expect(asOther.json().items).toEqual([]);
      const asLearner = await call('GET', `/api/v1/drills?blockId=${mine?.blockId}&kind=fix&limit=50`, 'learner-token');
      expect(asLearner.statusCode).toBe(200);
      expect(asLearner.json().items).toHaveLength(6);
      const answered = await call('POST', `/api/v1/drills/${mine?._id}/attempts`, 'other-token', {
        stage: 1,
        given: 'x',
      });
      expect(answered.statusCode).toBe(404);
    });

    it('answer with the request and a count, and no learner, no drill id and no figure', async () => {
      const usage = { model: 'model-x', inputTokens: 700, outputTokens: 300, costUsd: 0.0371 };
      const response = await post(requestId, { drills: six(), usage });
      const shown = JSON.stringify(response.json());
      expect(Object.keys(response.json()).sort()).toEqual(['at', 'requestId', 'status', 'stored']);
      expect(shown).not.toContain(learnerId);
      expect(shown).not.toContain('0.0371');
      const items = await harness.store.collections.drillItems.find({ 'payload.kind': 'fix' }).toArray();
      for (const item of items) expect(shown).not.toContain(item._id);
    });

    it('file their usage against the learner, only once stored', async () => {
      const usage = { model: 'model-x', inputTokens: 700, outputTokens: 300, costUsd: 0.0371 };
      expect((await post(requestId, { drills: six() })).statusCode).toBe(201);
      expect(await harness.store.collections.usage.countDocuments({})).toBe(0);

      await correct(['inversion']);
      const second = (await queue())[0]?.requestId as string;
      expect((await post(second, { drills: six({ fineCategory: 'inversion' }), usage })).statusCode).toBe(201);
      // A second post to the same request is a conflict and files nothing.
      expect((await post(second, { drills: six({ fineCategory: 'inversion' }), usage })).statusCode).toBe(409);

      const mine = await call('GET', '/api/v1/me/usage', 'learner-token');
      expect(mine.json().usage).toMatchObject({ costUsd: 0.0371, inputTokens: 700, outputTokens: 300 });
      const filed = await harness.store.collections.usage.find({}).toArray();
      expect(filed).toHaveLength(1);
      expect(filed[0]).toMatchObject({ learnerId, source: { kind: 'drills', id: second } });
    });

    it('refuse the whole post naming a malformed one, and store none', async () => {
      const drills = six();
      drills[2] = drill(2, { form: 'gap', prompt: 'no gap marked here', key: 'is' });
      const response = await post(requestId, { drills });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.message).toContain('drills[2]');
      expect(response.json().error.message).toContain('___');

      expect(await harness.store.collections.drillItems.countDocuments({ 'payload.kind': 'fix' })).toBe(0);
      expect(await queue()).toHaveLength(1);
      // The request still waits, so a corrected post is taken.
      expect((await post(requestId, { drills: six() })).statusCode).toBe(201);
    });

    it('refuse a drill of a shape no form has, naming where it sits', async () => {
      const drills = [...six().slice(0, 5), { kind: 'fix', form: 'dance', prompt: 'x', why: 'x' }];
      const response = await post(requestId, { drills });
      expect(response.statusCode).toBe(400);
      expect(JSON.stringify(response.json().error.details)).toContain('drills.5');
    });

    it('refuse fewer or more than six, a drill for another category, and a drill that is not a fix', async () => {
      expect((await post(requestId, { drills: six().slice(0, 5) })).statusCode).toBe(400);
      expect((await post(requestId, { drills: [...six(), drill(9)] })).statusCode).toBe(400);

      const other = six();
      other[0] = drill(0, { fineCategory: 'inversion' });
      const wrongCategory = await post(requestId, { drills: other });
      expect(wrongCategory.statusCode).toBe(400);
      expect(wrongCategory.json().error.message).toContain('drills[0]');

      const notFix = [{ kind: 'term', term: 'huis', translation: 'house' }, ...six().slice(1)];
      expect((await post(requestId, { drills: notFix })).statusCode).toBe(400);

      const twice = six();
      twice[5] = drill(1);
      const repeated = await post(requestId, { drills: twice });
      expect(repeated.statusCode).toBe(400);
      expect(repeated.json().error.message).toContain('drills[5]');

      expect(await harness.store.collections.drillItems.countDocuments({ 'payload.kind': 'fix' })).toBe(0);
    });

    it('are refused with a 409 when the request is already answered, and the first stand', async () => {
      expect((await post(requestId, { drills: six() })).statusCode).toBe(201);
      const again = await post(requestId, {
        drills: six().map((entry, n) => ({ ...entry, prompt: `Else ${n} ___.` })),
      });
      expect(again.statusCode).toBe(409);
      expect(await harness.store.collections.drillItems.countDocuments({ 'payload.kind': 'fix' })).toBe(6);
    });

    it('store once when two posts arrive at once, and the other is a 409', async () => {
      const results = await Promise.all([
        post(requestId, { drills: six() }),
        post(requestId, { drills: six().map((entry, n) => ({ ...entry, prompt: `Else ${n}.` })) }),
      ]);
      expect(results.map((response) => response.statusCode).sort()).toEqual([201, 409]);
      expect(await harness.store.collections.drillItems.countDocuments({ 'payload.kind': 'fix' })).toBe(6);
    });

    it('leave a drill the learner already has as it was', async () => {
      await post(requestId, { drills: six() });
      await correct(['verb-last']);
      // Six unanswered wait, so nothing is queued; make room by clearing one drill's worth: answer all.
      const items = await harness.store.collections.drillItems.find({ 'payload.kind': 'fix' }).toArray();
      await harness.store.collections.drillState.insertMany(
        items.map(
          (item) =>
            ({
              _id: `${learnerId}:${item._id}`,
              learnerId,
              drillItemId: item._id,
              packId: PACK.packId,
              blockId: item.blockId,
              updatedAt: new Date(),
            }) as never,
        ),
      );
      await correct(['verb-last']);
      const second = (await queue())[0]?.requestId as string;
      const reposted = await post(second, {
        drills: [
          drill(0, { key: 'A different key.' }),
          ...six()
            .slice(1)
            .map((e, n) => ({ ...e, prompt: `New ${n}.` })),
        ],
      });
      expect(reposted.statusCode).toBe(201);
      expect(reposted.json().stored).toBe(5);
      const kept = await harness.store.collections.drillItems.findOne({ 'payload.prompt': drill(0).prompt });
      expect(kept?.payload).toMatchObject({ key: drill(0).key });
    });

    it('return 404 for an id that is not a request, and are refused to a learner', async () => {
      expect((await post('nope', { drills: six() })).statusCode).toBe(404);
      expect((await post(requestId, { drills: six() }, 'learner-token')).statusCode).toBe(403);
      expect((await post(requestId, { drills: six() }, 'stranger-token')).statusCode).toBe(403);
    });
  });

  describe('with today’s drills', () => {
    const categories = async () =>
      (await call('GET', '/api/v1/error-log/categories', 'learner-token')).json().categories as {
        fineCategory: string;
        status: string;
      }[];
    const today = async (token: string) =>
      (await call('GET', '/api/v1/drills/today', token)).json() as {
        items: { drillItemId: string; prompt: Record<string, unknown>; category: { fineCategory: string } }[];
        due: number;
      };

    it('reach the learner’s today from a written answer, are answered, and move the category to Practising', async () => {
      // A written answer, corrected by the worker, naming a fine category.
      const otherId = (await call('GET', '/api/v1/me', 'other-token')).json().learner.learnerId as string;
      const loaded = await call('POST', `/coach/v1/packs/${PACK.packId}/reading`, 'coach-token', {
        learnerId,
        articles: [
          {
            slug: 'een-tekst',
            bodies: [{ language: 'nl', title: 'Een tekst', body: 'Tekst over woorden.' }],
            questions: [{ prompt: 'Wat staat er?' }],
          },
        ],
      });
      await call('POST', `/api/v1/reading/${loaded.json().articleIds[0]}/answers`, 'learner-token', {
        answers: [{ questionId: 'q1', text: MISTAKE.original }],
      });
      const waiting = await call('GET', '/coach/v1/written-answers', 'worker-token');
      const corrected = await call(
        'POST',
        `/coach/v1/written-answers/${waiting.json().writtenAnswers[0].answerId}/correction`,
        'worker-token',
        { items: [{ ...MISTAKE, categories: ['verb-last'] }] },
      );
      expect(corrected.statusCode).toBe(201);
      expect((await categories()).map((entry) => [entry.fineCategory, entry.status])).toEqual([['verb-last', 'open']]);

      // Queued, and answered by the worker with six drills.
      const [request] = await queue();
      expect((await post(request?.requestId as string, { drills: six() })).statusCode).toBe(201);

      // They are today's drills of the learner, as prompts without their keys, and of nobody else.
      const mine = await today('learner-token');
      expect(mine.items).toHaveLength(6);
      expect(mine.items.every((item) => item.category.fineCategory === 'verb-last')).toBe(true);
      expect(JSON.stringify(mine)).not.toContain('Ik zie dat hij weg is');
      expect((await today('other-token')).items).toEqual([]);
      expect(otherId).not.toBe(learnerId);

      // The learner answers one right: the category is Practising and that drill is not due again today.
      const first = mine.items[0] as unknown as { drillItemId: string; prompt: { prompt: string } };
      const n = Number(/(\d)\.$/.exec(first.prompt.prompt)?.[1]);
      const answered = await call('POST', `/api/v1/drills/${first.drillItemId}/attempts`, 'learner-token', {
        stage: 1,
        given: drill(n).key,
      });
      expect(answered.statusCode).toBe(200);
      expect(answered.json().correct).toBe(true);
      expect((await categories()).map((entry) => [entry.fineCategory, entry.status])).toEqual([
        ['verb-last', 'practising'],
      ]);
      expect((await today('learner-token')).items.map((item) => item.drillItemId)).not.toContain(first.drillItemId);

      // The drills stay out of the pack page and of the learner's progress.
      const blocks = await call('GET', `/api/v1/packs/${PACK.packId}/blocks`, 'learner-token');
      expect(JSON.stringify(blocks.json())).not.toContain('fix-drills');
      const progress = await call('GET', `/api/v1/progress?packId=${PACK.packId}`, 'learner-token');
      expect(progress.statusCode).toBe(200);
      expect(progress.json().currentBlock.slug).toBe('first-block');
      expect(JSON.stringify(progress.json())).not.toContain('fix-drills');
    });

    it('cannot be answered or revealed by another learner', async () => {
      await correct(['verb-last']);
      const [request] = await queue();
      await post(request?.requestId as string, { drills: six() });
      await correct(['verb-last']); // opens it so today holds them
      const mine = await today('learner-token');
      expect(mine.items).toHaveLength(6);

      for (const item of mine.items) {
        const answered = await call('POST', `/api/v1/drills/${item.drillItemId}/attempts`, 'other-token', {
          stage: 1,
          given: 'x',
        });
        expect(answered.statusCode).toBe(404);
        const revealed = await call('POST', `/api/v1/drills/${item.drillItemId}/reveal`, 'other-token', { stage: 1 });
        expect(revealed.statusCode).toBe(404);
      }
      expect(await harness.store.collections.attempts.countDocuments({})).toBe(0);
      expect(await harness.store.collections.fineCategoryState.countDocuments({ status: 'practising' })).toBe(0);
    });
  });

  describe('over MCP', () => {
    const rpc = (name: string, args: Record<string, unknown>) => ({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const mcp = (token: string, body: Record<string, unknown>) =>
      harness.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...auth(token), accept: 'application/json, text/event-stream' },
        payload: body,
      });
    const resultOf = (response: { json(): { result: { content: { text: string }[]; isError?: boolean } } }) =>
      JSON.parse(response.json().result.content[0]?.text as string);

    it('lists the requests and posts the drills through the same service and checks', async () => {
      await correct(['verb-last']);
      const listed = await mcp('coach-token', rpc('list_drill_requests', {}));
      const [request] = resultOf(listed).drillRequests;
      expect(request).toMatchObject({ fineCategory: { id: 'verb-last' }, mistake: MISTAKE });
      expect(JSON.stringify(request)).not.toContain(learnerId);

      const drills = six();
      drills[1] = drill(1, { form: 'choose', options: ['a'], key: 'a' });
      const refused = await mcp('coach-token', rpc('post_drills', { requestId: request.requestId, drills }));
      expect(refused.json().result.isError).toBe(true);
      expect(refused.json().result.content[0].text).toContain('drills[1]');

      const posted = await mcp('coach-token', rpc('post_drills', { requestId: request.requestId, drills: six() }));
      expect(posted.json().result.isError).toBeUndefined();
      expect(resultOf(posted)).toMatchObject({ status: 'answered', stored: 6 });

      const again = await mcp('coach-token', rpc('post_drills', { requestId: request.requestId, drills: six() }));
      expect(again.json().result.isError).toBe(true);
      expect(again.json().result.content[0].text).toContain('already been answered');
    });
  });
});
