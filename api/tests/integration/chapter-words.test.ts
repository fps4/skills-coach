/**
 * A chapter's words become word requests (US-0032, ADR-0023, ADR-0033).
 *
 * What is pinned: each word not in the deck and not already requested becomes a request carrying the
 * chapter's topic, and the answer counts what was made and skipped; no more than fifty are asked for in
 * one call and the answer says how many are left; the worker fills them and the learner's accepted word
 * lands under the topic; the topic is the learner's and never reaches the coach queue; another learner's
 * chapter is not found.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const PACK = { ...TEST_PACK, packId: 'chapter-words-pack' };
const DECK = `${PACK.packId}.b1`;
const BOOK = 'invented-book';
const TOPIC = 'Invented topic';

interface Answer {
  requests: { requestId: string; term: string; status: string; topic?: string }[];
  made: number;
  skipped: number;
  remaining: number;
}

describeIfMongo('a chapter’s words', () => {
  let harness: Harness;
  let learnerId: string;
  let otherId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: Record<string, unknown>) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

  const loadChapter = async (words: string[] | undefined, extra: Record<string, unknown> = {}, owner = learnerId) => {
    const loaded = await call('POST', `/coach/v1/packs/${PACK.packId}/reading`, 'coach-token', {
      learnerId: owner,
      articles: [
        {
          slug: 'hoofdstuk-een',
          book: BOOK,
          order: 1,
          topic: TOPIC,
          ...(words ? { words } : {}),
          bodies: [{ language: 'nl', title: 'Hoofdstuk een', body: 'Een verzonnen tekst.' }],
          ...extra,
        },
      ],
    });
    expect(loaded.statusCode).toBe(201);
    return loaded.json().articleIds[0] as string;
  };

  const addWords = (articleId: string, token = 'learner-token', payload?: Record<string, unknown>) =>
    call('POST', `/api/v1/reading/${articleId}/words`, token, payload ?? {});

  const queue = async () =>
    (await call('GET', '/coach/v1/term-requests', 'worker-token')).json().requests as {
      requestId: string;
      term: string;
    }[];

  beforeEach(async () => {
    await harness.reset();
    expect((await call('POST', '/coach/v1/packs', 'coach-token', PACK)).statusCode).toBe(200);
    expect(
      (
        await call('POST', `/coach/v1/packs/${PACK.packId}/blocks`, 'coach-token', {
          order: 1,
          slug: 'word-list',
          title: 'Word list',
        })
      ).statusCode,
    ).toBe(201);
    learnerId = (await call('GET', '/api/v1/me', 'learner-token')).json().learner.learnerId;
    otherId = (await call('GET', '/api/v1/me', 'other-token')).json().learner.learnerId;
  });

  // --- AC-1 -----------------------------------------------------------------

  it('makes a request for each word, under the chapter’s topic, and says how many were made and skipped', async () => {
    const articleId = await loadChapter(['alfa', 'bravo', 'charlie']);

    const answer = await addWords(articleId);
    expect(answer.statusCode).toBe(201);
    const body = answer.json() as Answer;
    expect(body).toMatchObject({ made: 3, skipped: 0, remaining: 0 });
    expect(body.requests.map((request) => request.term)).toEqual(['alfa', 'bravo', 'charlie']);
    expect(body.requests.every((request) => request.status === 'requested' && request.topic === TOPIC)).toBe(true);

    const listed = (await call('GET', `/api/v1/blocks/${DECK}/term-requests`, 'learner-token')).json();
    expect(listed.requests).toHaveLength(3);
  });

  it('skips a word that is in the deck, and one already requested', async () => {
    const articleId = await loadChapter(['alfa', 'bravo', 'charlie', 'delta']);
    await call('POST', `/api/v1/blocks/${DECK}/terms`, 'learner-token', { term: 'Alfa', translation: 'a' });
    await call('POST', `/api/v1/blocks/${DECK}/term-requests`, 'learner-token', { terms: ['bravo'] });

    const body = (await addWords(articleId)).json() as Answer;
    expect(body).toMatchObject({ made: 2, skipped: 2, remaining: 0 });
    expect(body.requests.map((request) => request.term)).toEqual(['charlie', 'delta']);
  });

  it('asks for nothing the second time: every word is now waiting', async () => {
    const articleId = await loadChapter(['alfa', 'bravo']);
    await addWords(articleId);

    const again = (await addWords(articleId)).json() as Answer;
    expect(again).toMatchObject({ made: 0, skipped: 2, remaining: 0, requests: [] });
    expect(await queue()).toHaveLength(2);
  });

  it('asks again for a word the learner threw away', async () => {
    const articleId = await loadChapter(['alfa']);
    const first = (await addWords(articleId)).json() as Answer;
    const discarded = await harness.app.inject({
      method: 'DELETE',
      url: `/api/v1/term-requests/${first.requests[0]!.requestId}`,
      headers: auth('learner-token'),
    });
    expect(discarded.statusCode).toBe(200);

    expect(((await addWords(articleId)).json() as Answer).made).toBe(1);
  });

  it('is a 404 for another learner’s chapter and a 409 for an article that is no chapter', async () => {
    const articleId = await loadChapter(['alfa']);
    expect((await addWords(articleId, 'other-token')).statusCode).toBe(404);
    expect(await queue()).toHaveLength(0);

    const loose = await call('POST', `/coach/v1/packs/${PACK.packId}/reading`, 'coach-token', {
      learnerId,
      articles: [{ slug: 'los', bodies: [{ language: 'nl', title: 'Los', body: 'Tekst.' }] }],
    });
    expect((await addWords(loose.json().articleIds[0])).statusCode).toBe(409);
    expect(otherId).not.toBe(learnerId);
  });

  it('is a 400 for a chapter with no word list', async () => {
    expect((await addWords(await loadChapter(undefined))).statusCode).toBe(400);
  });

  it('wants the deck named when the skill has more than one block, and refuses one that is not visible', async () => {
    const articleId = await loadChapter(['alfa']);
    await call('POST', `/coach/v1/packs/${PACK.packId}/blocks`, 'coach-token', {
      order: 2,
      slug: 'second',
      title: 'Second',
    });
    expect((await addWords(articleId)).statusCode).toBe(400);
    expect((await addWords(articleId, 'learner-token', { blockId: 'no-such.b1' })).statusCode).toBe(404);
    const named = await addWords(articleId, 'learner-token', { blockId: DECK });
    expect(named.statusCode).toBe(201);
    expect((named.json() as Answer).made).toBe(1);
  });

  it('needs the capability to curate a deck', async () => {
    const articleId = await loadChapter(['alfa']);
    expect((await addWords(articleId, 'coach-token')).statusCode).toBe(403);
  });

  // --- AC-2 -----------------------------------------------------------------

  it('lands the accepted word under the chapter’s topic, as an own word', async () => {
    const articleId = await loadChapter(['alfa']);
    const requestId = ((await addWords(articleId)).json() as Answer).requests[0]!.requestId;

    // The coach sees the word and the languages, and nothing of the chapter.
    const queued = await queue();
    expect(queued).toHaveLength(1);
    expect(JSON.stringify(queued)).not.toContain(TOPIC);

    const suggested = await call('PUT', `/coach/v1/term-requests/${requestId}/suggestion`, 'worker-token', {
      translation: 'first',
      group: 'a-declared-topic',
    });
    expect(suggested.statusCode).toBe(200);

    const accepted = await call('POST', `/api/v1/term-requests/${requestId}/accept`, 'learner-token');
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().item.payload).toMatchObject({ term: 'alfa', translation: 'first', group: TOPIC });

    const own = (await call('GET', `/api/v1/blocks/${DECK}/terms`, 'learner-token')).json();
    expect(JSON.stringify(own)).toContain(TOPIC);
    // Nobody else's deck has it.
    expect(JSON.stringify((await call('GET', `/api/v1/blocks/${DECK}/terms`, 'other-token')).json())).not.toContain(
      'alfa',
    );
  });

  it('lets the learner’s own edit of the topic win', async () => {
    const articleId = await loadChapter(['alfa']);
    const requestId = ((await addWords(articleId)).json() as Answer).requests[0]!.requestId;
    await call('PUT', `/coach/v1/term-requests/${requestId}/suggestion`, 'worker-token', { translation: 'first' });

    const accepted = await call('POST', `/api/v1/term-requests/${requestId}/accept`, 'learner-token', {
      group: 'Mine',
    });
    expect(accepted.json().item.payload.group).toBe('Mine');
  });

  it('leaves a word asked for by hand without a topic of the chapter’s', async () => {
    const made = await call('POST', `/api/v1/blocks/${DECK}/term-requests`, 'learner-token', { terms: ['alfa'] });
    const requestId = made.json().requests[0].requestId as string;
    expect(made.json().requests[0]).not.toHaveProperty('topic');
    await call('PUT', `/coach/v1/term-requests/${requestId}/suggestion`, 'worker-token', { translation: 'first' });
    const accepted = await call('POST', `/api/v1/term-requests/${requestId}/accept`, 'learner-token');
    expect(accepted.json().item.payload).not.toHaveProperty('group');
  });

  // --- AC-3 -----------------------------------------------------------------

  it('asks for fifty of more than fifty new words, says the rest can be added next, and the next call takes them', async () => {
    const words = Array.from({ length: 120 }, (_, index) => `woord${index}`);
    const articleId = await loadChapter(words);

    const first = (await addWords(articleId)).json() as Answer;
    expect(first).toMatchObject({ made: 50, skipped: 0, remaining: 70 });
    expect(first.requests[0]!.term).toBe('woord0');

    const second = (await addWords(articleId)).json() as Answer;
    expect(second).toMatchObject({ made: 50, skipped: 50, remaining: 20 });
    expect(second.requests[0]!.term).toBe('woord50');

    const third = (await addWords(articleId)).json() as Answer;
    expect(third).toMatchObject({ made: 20, skipped: 100, remaining: 0 });
  });
});
