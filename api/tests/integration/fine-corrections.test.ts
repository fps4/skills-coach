/**
 * A correction names a declared fine category, and it rolls up to its family (ADR-0036 §2, §3).
 *
 * The pack here is invented: `word-order` declares two fine categories, `spelling` declares none —
 * the shape of a skill from before fine categories, which has to keep working as it did.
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

const FINE_PACK = {
  ...TEST_PACK,
  errorCategories: [
    { id: 'word-order', label: 'Word order', fine: [fine('verb-last'), fine('inversion')] },
    { id: 'spelling', label: 'Spelling' },
    { id: 'articles', label: 'Articles' },
  ],
};

describeIfMongo('corrections with fine categories', () => {
  let harness: Harness;
  let lessonId: string;

  beforeAll(async () => {
    harness = await createHarness(undefined, { MCP_RESOURCE_URL: 'https://coach-mcp.example.invalid/mcp' });
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(async () => {
    await harness.reset();
    const { lessonIds } = await seed(harness);
    lessonId = lessonIds[0] as string;
    const upserted = await harness.app.inject({
      method: 'POST',
      url: '/coach/v1/packs',
      headers: auth('coach-token'),
      payload: FINE_PACK,
    });
    expect(upserted.statusCode).toBe(200);
  });

  /** One submission by the learner, corrected by the coach with `items`; returns the response. */
  async function correct(items: { original: string; corrected: string; categories: string[] }[]) {
    const submitted = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/lessons/${lessonId}/submissions`,
      headers: auth('learner-token'),
      payload: { answers: [{ ref: 'schrijf', text: 'Iets geschreven.' }] },
    });
    const submissionId = submitted.json().submission.submissionId as string;
    return harness.app.inject({
      method: 'POST',
      url: `/coach/v1/submissions/${submissionId}/correction`,
      headers: auth('coach-token'),
      payload: { items },
    });
  }

  const counts = async (): Promise<Record<string, number>> => {
    const docs = await harness.store.collections.errorLog.find({}).toArray();
    return Object.fromEntries(docs.map((doc) => [doc.category, doc.count]));
  };

  it('records one occurrence on a declared fine category and one on its family', async () => {
    const response = await correct([{ original: 'a', corrected: 'b', categories: ['verb-last'] }]);
    expect(response.statusCode).toBe(201);
    expect(await counts()).toEqual({ 'verb-last': 1, 'word-order': 1 });

    const docs = await harness.store.collections.errorLog.find({}).toArray();
    expect(docs.find((doc) => doc.category === 'verb-last')?.fine).toEqual({ familyId: 'word-order' });
    expect(docs.find((doc) => doc.category === 'word-order')).not.toHaveProperty('fine');
  });

  it('refuses an id declared neither as a fine category nor as a family, listing the declared ids, and counts nothing', async () => {
    const response = await correct([
      { original: 'a', corrected: 'b', categories: ['verb-last'] },
      { original: 'c', corrected: 'd', categories: ['made-up'] },
    ]);
    expect(response.statusCode).toBe(400);
    const { details } = response.json().error;
    expect(details.unknownCategories).toEqual(['made-up']);
    expect(details.declared).toEqual(
      expect.arrayContaining(['verb-last', 'inversion', 'word-order', 'word-order.other', 'spelling', 'articles']),
    );
    expect(await counts()).toEqual({});
  });

  it('records a family id as its other when the family declares fine categories', async () => {
    const response = await correct([{ original: 'a', corrected: 'b', categories: ['word-order'] }]);
    expect(response.statusCode).toBe(201);
    expect(await counts()).toEqual({ 'word-order.other': 1, 'word-order': 1 });
    expect(response.json().correction.items[0].categories).toEqual(['word-order.other']);
  });

  it('keeps a correction that names only families working exactly as before', async () => {
    const response = await correct([{ original: 'a', corrected: 'b', categories: ['spelling'] }]);
    expect(response.statusCode).toBe(201);
    expect(await counts()).toEqual({ spelling: 1 });
    expect(response.json().errorLog).toHaveLength(1);
  });

  it('reads family counts as the sum of their fine counts plus what the family had before', async () => {
    // Recorded on the family before it declared any fine category.
    await harness.app.inject({
      method: 'POST',
      url: '/coach/v1/packs',
      headers: auth('coach-token'),
      payload: TEST_PACK,
    });
    await correct([{ original: 'a', corrected: 'b', categories: ['word-order'] }]);
    await harness.app.inject({
      method: 'POST',
      url: '/coach/v1/packs',
      headers: auth('coach-token'),
      payload: FINE_PACK,
    });
    await correct([
      { original: 'c', corrected: 'd', categories: ['verb-last'] },
      { original: 'e', corrected: 'f', categories: ['inversion'] },
    ]);
    await correct([{ original: 'g', corrected: 'h', categories: ['verb-last'] }]);

    const all = await counts();
    expect(all).toMatchObject({ 'verb-last': 2, inversion: 1, 'word-order': 1 + 2 + 1 });

    const progress = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/progress?packId=${TEST_PACK.packId}`,
      headers: auth('learner-token'),
    });
    const categories = progress.json().errorLog.entries.map((entry: { category: string }) => entry.category);
    expect(categories).toEqual(['word-order']);
    expect(progress.json().errorLog.entries[0].count).toBe(4);

    const learnerId = (await harness.store.collections.errorLog.findOne({}))?.learnerId as string;
    const brief = await harness.app.inject({
      method: 'GET',
      url: `/coach/v1/packs/${TEST_PACK.packId}/brief?learnerId=${encodeURIComponent(learnerId)}`,
      headers: auth('coach-token'),
    });
    expect(brief.statusCode).toBe(200);
    expect(brief.json().evidence.errorLog.map((entry: { category: string }) => entry.category)).toEqual(['word-order']);
  });

  describe('the unfiled list', () => {
    it('returns what fell under any family’s other with both sentences and the family, and no learner id', async () => {
      await correct([
        { original: 'o1', corrected: 'c1', categories: ['word-order'] },
        { original: 'o2', corrected: 'c2', categories: ['verb-last'] },
      ]);

      const response = await harness.app.inject({
        method: 'GET',
        url: `/coach/v1/packs/${TEST_PACK.packId}/unfiled`,
        headers: auth('coach-token'),
      });
      expect(response.statusCode).toBe(200);
      const { unfiled } = response.json();
      expect(unfiled).toHaveLength(1);
      expect(unfiled[0]).toMatchObject({
        family: 'word-order',
        category: 'word-order.other',
        original: 'o1',
        corrected: 'c1',
      });
      expect(JSON.stringify(response.json())).not.toMatch(/learner/i);
    });

    it('is a coach read: a learner is refused', async () => {
      const response = await harness.app.inject({
        method: 'GET',
        url: `/coach/v1/packs/${TEST_PACK.packId}/unfiled`,
        headers: auth('learner-token'),
      });
      expect([401, 403]).toContain(response.statusCode);
    });

    it('is the same list over MCP as list_unfiled', async () => {
      await correct([{ original: 'o1', corrected: 'c1', categories: ['word-order.other'] }]);
      const response = await harness.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...auth('coach-token'), accept: 'application/json, text/event-stream' },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_unfiled', arguments: { packId: TEST_PACK.packId } },
        },
      });
      expect(response.statusCode).toBe(200);
      const text = response.json().result.content[0].text as string;
      expect(JSON.parse(text).unfiled).toMatchObject([{ family: 'word-order', original: 'o1', corrected: 'c1' }]);
      expect(text).not.toMatch(/learner/i);
    });
  });
});
