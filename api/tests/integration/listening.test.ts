/**
 * A listening text and its keyed questions (US-0029, ADR-0035 §1, §8).
 *
 * What is pinned: a coach loads a listening article for one learner and its questions become that
 * learner's own keyed items, answered through the drill route and graded by the key, a wrong answer
 * writing the error log on each category it names; the text is not handed to the learner until they
 * ask to show it; a load that breaks the key or names a category the skill does not declare is refused
 * naming it and stores nothing; another learner reaches none of it; a re-load keeps progress on the
 * questions it still asks; removing the article or the pack removes the questions; and the article
 * travels in the learner's archive with its questions and the progress on them.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createContext } from '../../src/services/context.js';
import { removePackWithHistory } from '../../src/services/pack-removal.js';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const question = (stem: string, categories = ['word-order', 'spelling'], correct = ['a']) => ({
  kind: 'mcq',
  stem,
  options: [
    { ref: 'a', text: 'Eerste' },
    { ref: 'b', text: 'Tweede' },
    { ref: 'c', text: 'Derde' },
  ],
  correct,
  explanation: 'Omdat het zo is.',
  categories,
});

const SECRET_TEXT = 'Het gesprek gaat over een verhuizing naar Utrecht.';

const listening = (slug: string, questions: unknown[] = [question('Waar verhuist ze naartoe?')], extra = {}) => ({
  slug,
  mode: 'listen',
  labels: ['luisteren'],
  bodies: [{ language: 'nl', title: `Luister ${slug}`, body: SECRET_TEXT, summary: 'Een verhuizing.' }],
  listeningQuestions: questions,
  ...extra,
});

interface ListedArticle {
  articleId: string;
  mode: string;
  summary?: string;
}

describeIfMongo('a listening article', () => {
  let harness: Harness;
  let learnerId: string;
  let otherId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, token: string, payload?: unknown) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload: payload as object } : {}) });

  const load = (articles: unknown[], owner = learnerId, token = 'coach-token') =>
    call('POST', `/coach/v1/packs/${TEST_PACK.packId}/reading`, token, { learnerId: owner, articles });

  const loadOne = async (slug = 'verhuizing', questions?: unknown[], extra = {}) => {
    const response = await load([listening(slug, questions, extra)]);
    expect(response.statusCode).toBe(201);
    return response.json().articleIds[0] as string;
  };

  const library = async (token = 'learner-token') =>
    (await call('GET', `/api/v1/packs/${TEST_PACK.packId}/reading?unread=false`, token)).json()
      .articles as ListedArticle[];

  /** A listening text opens once its audio has arrived (US-0028), so what is waiting is given a few bytes first. */
  const giveAudio = async () => {
    const queued = await call('GET', '/coach/v1/listening-audio', 'worker-token');
    for (const request of queued.json().requests as { requestId: string }[]) {
      await harness.app.inject({
        method: 'POST',
        url: `/coach/v1/listening-audio/${request.requestId}`,
        headers: { ...auth('worker-token'), 'content-type': 'audio/mpeg' },
        payload: Buffer.from([1, 2, 3, 4]),
      });
    }
  };

  const view = async (articleId: string, query = '', token = 'learner-token') => {
    await giveAudio();
    return call('GET', `/api/v1/reading/${articleId}${query}`, token);
  };

  const answer = (itemId: string, given: string[], token = 'learner-token') =>
    call('POST', `/api/v1/drills/${itemId}/attempts`, token, { stage: 1, given });

  const errorLog = async (token = 'learner-token') =>
    (await call('GET', `/api/v1/progress?packId=${TEST_PACK.packId}`, token)).json().errorLog.entries as {
      category: string;
      count: number;
    }[];

  const itemsOf = async (articleId: string) =>
    (await view(articleId)).json().article.listening as { blockId: string; itemIds: string[] };

  beforeEach(async () => {
    await harness.reset();
    expect((await call('POST', '/coach/v1/packs', 'coach-token', TEST_PACK)).statusCode).toBe(200);
    learnerId = (await call('GET', '/api/v1/me', 'learner-token')).json().learner.learnerId;
    otherId = (await call('GET', '/api/v1/me', 'other-token')).json().learner.learnerId;
  });

  describe('the skill’s progress', () => {
    it('counts the listening texts among the library, so a surface can tell whether the skill has any', async () => {
      const progress = async () =>
        (await call('GET', `/api/v1/progress?packId=${TEST_PACK.packId}`, 'learner-token')).json().reading;
      expect(await progress()).toEqual({ total: 0, unread: 0, listening: 0 });

      await loadOne('verhuizing');
      expect(await progress()).toEqual({ total: 1, unread: 1, listening: 1 });

      const plain = { slug: 'gewoon', labels: [], bodies: [{ language: 'nl', title: 'Gewoon', body: 'Tekst.' }] };
      expect((await load([plain])).statusCode).toBe(201);
      expect(await progress()).toEqual({ total: 2, unread: 2, listening: 1 });

      // Another learner's library is theirs: nothing of it is counted here.
      const other = (await call('GET', `/api/v1/progress?packId=${TEST_PACK.packId}`, 'other-token')).json().reading;
      expect(other.listening).toBe(0);
    });
  });

  describe('loading it', () => {
    it('stores its questions as keyed items owned by the learner, with no key in what the learner is dealt', async () => {
      const articleId = await loadOne();
      const { blockId, itemIds } = await itemsOf(articleId);
      expect(itemIds).toHaveLength(1);

      const stored = await harness.store.collections.drillItems.findOne({ _id: itemIds[0] });
      expect(stored).toMatchObject({ learnerId, blockId, packId: TEST_PACK.packId, payload: { kind: 'mcq' } });

      const deck = await call('GET', `/api/v1/drills?blockId=${blockId}&limit=50`, 'learner-token');
      expect(deck.statusCode).toBe(200);
      expect(deck.json().items).toHaveLength(1);
      expect(deck.json().items[0].prompt.stem ?? JSON.stringify(deck.json().items[0].prompt)).toContain(
        'Waar verhuist ze naartoe?',
      );
      expect(deck.body).not.toContain('Omdat het zo is.');
      expect(deck.json().items[0].prompt).not.toHaveProperty('correct');
    });

    it('keeps the text back until the learner asks to show it', async () => {
      const articleId = await loadOne();

      const listed = (await library()).find((entry) => entry.articleId === articleId);
      expect(listed).toMatchObject({ mode: 'listen' });
      expect(listed).not.toHaveProperty('summary');

      const kept = await view(articleId);
      expect(kept.statusCode).toBe(200);
      expect(kept.json().article).toMatchObject({ mode: 'listen', textWithheld: true, body: '' });
      expect(kept.json().article).not.toHaveProperty('summary');
      expect(kept.body).not.toContain(SECRET_TEXT);

      const shown = await view(articleId, '?show=true');
      expect(shown.json().article).toMatchObject({
        textWithheld: false,
        body: SECRET_TEXT,
        summary: 'Een verhuizing.',
      });
    });

    it('leaves a reading article as it was: text shown, no listening', async () => {
      const response = await load([
        { slug: 'lezen', bodies: [{ language: 'nl', title: 'Lezen', body: 'Gewone tekst.' }] },
      ]);
      const articleId = response.json().articleIds[0] as string;
      const article = (await view(articleId)).json().article;
      expect(article).toMatchObject({ mode: 'read', textWithheld: false, body: 'Gewone tekst.' });
      expect(article).not.toHaveProperty('listening');
    });

    it('refuses a key that names an option the question does not have, naming it, and stores nothing', async () => {
      const response = await load([listening('stuk', [question('Wat?', ['spelling'], ['z'])])]);
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('correct names options this question does not define: z');
      expect(await library()).toEqual([]);
    });

    it('refuses a category the skill does not declare, naming it and what is declared, and stores nothing', async () => {
      const response = await load([listening('goed'), listening('stuk', [question('Wat?', ['spelling', 'grammer'])])]);
      expect(response.statusCode).toBe(409);
      expect(response.json().error.message).toContain('grammer');
      expect(response.json().error.message).toContain('declared: articles, spelling, word-order');
      expect(await library()).toEqual([]);
      expect(await harness.store.collections.drillItems.countDocuments({ learnerId })).toBe(0);
    });

    it('refuses a listening article that carries no question', async () => {
      const response = await load([listening('leeg', [])]);
      expect(response.statusCode).toBe(400);
    });
  });

  describe('answering it', () => {
    it('grades by the key, and a wrong answer records an occurrence on each category the question names', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];

      const wrong = await answer(itemId, ['b']);
      expect(wrong.statusCode).toBe(200);
      expect(wrong.json()).toMatchObject({ correct: false });

      const entries = await errorLog();
      expect(entries.find((entry) => entry.category === 'word-order')?.count).toBe(1);
      expect(entries.find((entry) => entry.category === 'spelling')?.count).toBe(1);
    });

    it('writes nothing to the error log for a right answer', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];
      const right = await answer(itemId, ['a']);
      expect(right.json()).toMatchObject({ correct: true });
      expect(await errorLog()).toEqual([]);
    });
  });

  describe('whose it is', () => {
    it('is found by no one but the learner it was loaded for', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];

      expect((await library('other-token')).length).toBe(0);
      expect((await view(articleId, '?show=true', 'other-token')).statusCode).toBe(404);
      expect((await answer(itemId, ['a'], 'other-token')).statusCode).toBe(404);
    });

    it('is loaded for the learner named, so a second learner gets their own questions and progress', async () => {
      const mine = await loadOne('verhuizing');
      expect((await load([listening('verhuizing')], otherId)).statusCode).toBe(201);
      const [mineItem] = (await itemsOf(mine)).itemIds as [string];
      await answer(mineItem, ['b']);
      expect((await errorLog('other-token')).length).toBe(0);
      expect((await library('other-token')).length).toBe(1);
    });
  });

  describe('loading it again', () => {
    it('keeps the progress on a question it still asks, takes the ones it drops, and keeps a corrected key', async () => {
      const articleId = await loadOne('verhuizing', [question('Een?'), question('Twee?')]);
      const before = (await itemsOf(articleId)).itemIds;
      expect(before).toHaveLength(2);
      for (const id of before) await answer(id, ['a']);

      // `Een?` is kept with its key corrected, `Twee?` is dropped, `Drie?` is new.
      await load([listening('verhuizing', [question('Een?', ['spelling'], ['b']), question('Drie?')])]);
      const after = (await itemsOf(articleId)).itemIds;
      expect(after).toHaveLength(2);
      expect(after).toContain(before[0]);
      expect(after).not.toContain(before[1]);

      const kept = await harness.store.collections.drillItems.findOne({ _id: before[0] as string });
      expect(kept?.payload).toMatchObject({ correct: ['b'] });
      expect(await harness.store.collections.drillItems.findOne({ _id: before[1] as string })).toBeNull();
      expect(await harness.store.collections.drillState.countDocuments({ drillItemId: before[0] as string })).toBe(1);
      expect(await harness.store.collections.drillState.countDocuments({ drillItemId: before[1] as string })).toBe(0);
    });

    it('leaves the questions when the load says nothing about them, and drops them when it names reading', async () => {
      const articleId = await loadOne();
      const { itemIds } = await itemsOf(articleId);

      await load([{ slug: 'verhuizing', bodies: [{ language: 'nl', title: 'Nieuwe titel', body: SECRET_TEXT }] }]);
      expect((await itemsOf(articleId)).itemIds).toEqual(itemIds);

      await load([{ slug: 'verhuizing', mode: 'read', bodies: [{ language: 'nl', title: 'Lezen', body: 'Tekst.' }] }]);
      expect((await view(articleId)).json().article).toMatchObject({ mode: 'read', body: 'Tekst.' });
      expect(await harness.store.collections.drillItems.countDocuments({ learnerId })).toBe(0);
    });
  });

  describe('taking it away', () => {
    it('removes its questions and the progress on them with the article', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];
      await answer(itemId, ['a']);

      const removed = await call('DELETE', `/coach/v1/reading/${articleId}?learnerId=${learnerId}`, 'coach-token');
      expect(removed.statusCode).toBe(204);
      expect(await harness.store.collections.drillItems.countDocuments({ learnerId })).toBe(0);
      expect(await harness.store.collections.drillState.countDocuments({ learnerId })).toBe(0);
    });

    it('is removed with the pack, questions, progress and all', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];
      await answer(itemId, ['b']);

      await removePackWithHistory(createContext(harness.store, harness.config), TEST_PACK.packId);
      for (const name of ['articles', 'drillItems', 'drillState', 'attempts', 'blocks'] as const) {
        expect(await harness.store.collections[name].countDocuments({}), name).toBe(0);
      }
    });
  });

  describe('the coach', () => {
    it('lists it with its mode, and no text', async () => {
      await loadOne();
      const listed = await call(
        'GET',
        `/coach/v1/packs/${TEST_PACK.packId}/reading?learnerId=${learnerId}`,
        'coach-token',
      );
      expect(listed.json().articles[0]).toMatchObject({ mode: 'listen', slug: 'verhuizing' });
      expect(listed.body).not.toContain(SECRET_TEXT);
    });
  });

  describe('in the learner’s archive', () => {
    it('travels with its questions and the progress on them, and is put back for whoever imports it', async () => {
      const articleId = await loadOne();
      const [itemId] = (await itemsOf(articleId)).itemIds as [string];
      await answer(itemId, ['b']);

      const exported = await call('GET', '/api/v1/archive', 'learner-token');
      expect(exported.statusCode).toBe(200);
      const archive = exported.json();
      expect(archive.articles[0]).toMatchObject({ mode: 'listen', slug: 'verhuizing' });
      expect(archive.articles[0].listeningQuestions).toHaveLength(1);
      expect(archive.drillState).toHaveLength(1);
      expect(archive.attempts).toHaveLength(1);

      const dry = await call('POST', '/api/v1/archive/import?dryRun=true', 'other-token', archive);
      expect(dry.statusCode).toBe(200);
      expect(dry.json().sections.drillState).toMatchObject({ unresolved: 0 });
      expect(await harness.store.collections.drillItems.countDocuments({ learnerId: otherId })).toBe(0);

      const imported = await call('POST', '/api/v1/archive/import', 'other-token', archive);
      expect(imported.statusCode).toBe(200);
      const report = imported.json().sections;
      expect(report.articles.applied).toBe(1);
      expect(report.drillState).toMatchObject({ applied: 1, unresolved: 0 });
      expect(report.attempts).toMatchObject({ unresolved: 0 });

      const theirs = (await library('other-token'))[0] as ListedArticle;
      expect(theirs.mode).toBe('listen');
      const mine = (await view(theirs.articleId, '', 'other-token')).json().article;
      expect(mine).toMatchObject({ textWithheld: true });
      const theirItem = mine.listening.itemIds[0] as string;
      expect((await answer(theirItem, ['a'], 'other-token')).json()).toMatchObject({ correct: true });
    });
  });
});
