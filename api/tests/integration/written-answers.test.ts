/**
 * Written answers to an article's questions (ADR-0035 §1, §3).
 *
 * What is pinned: the questions come with the article and keep their ids when it is loaded again;
 * a hand-in is stored pending, and empty or foreign ones are refused; the queue serves the work
 * oldest first with no learner in it, to the worker and to a coach and to no learner; and a
 * correction goes through the lesson path — counted on the error log, a second one a conflict.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { enrollmentIdFor } from '../../src/services/context.js';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const PACK = {
  ...TEST_PACK,
  errorCategories: [
    {
      id: 'word-order',
      label: 'Word order',
      fine: [
        {
          id: 'word-order.verb-last',
          name: 'Verb last after a conjunction',
          rule: 'After omdat the finite verb goes last.',
          example: { wrong: 'Omdat het is koud.', right: 'Omdat het koud is.' },
        },
      ],
    },
    { id: 'spelling', label: 'Spelling' },
  ],
};

const article = (slug: string, questions?: unknown[]) => ({
  slug,
  bodies: [
    { language: 'nl', title: `NL ${slug}`, body: 'Een tekst over netwerken in de cloud.' },
    { language: 'en', title: `EN ${slug}`, body: 'A text about cloud networking.' },
  ],
  ...(questions ? { questions } : {}),
});

describeIfMongo('written answers to an article', () => {
  let harness: Harness;
  let learnerId: string;
  let otherId: string;
  let articleId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: Record<string, unknown>) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

  const load = async (articles: unknown[], owner = learnerId) =>
    call('POST', `/coach/v1/packs/${PACK.packId}/reading`, 'coach-token', { learnerId: owner, articles });

  const read = async (id = articleId, token = 'learner-token') => call('GET', `/api/v1/reading/${id}`, token);
  const answer = async (answers: unknown[], id = articleId, token = 'learner-token') =>
    call('POST', `/api/v1/reading/${id}/answers`, token, { answers });

  beforeEach(async () => {
    await harness.reset();
    expect((await call('POST', '/coach/v1/packs', 'coach-token', PACK)).statusCode).toBe(200);
    learnerId = (await call('GET', '/api/v1/me', 'learner-token')).json().learner.learnerId;
    otherId = (await call('GET', '/api/v1/me', 'other-token')).json().learner.learnerId;
    await call('PUT', `/coach/v1/learners/${learnerId}/profile`, 'coach-token', {
      domain: 'cloud networking',
      targetRole: 'platform engineer',
    });
    const loaded = await load([
      article('failover', [{ prompt: 'Waarom faalt het?' }, { prompt: 'Wat doe je?', minWords: 40 }]),
    ]);
    expect(loaded.statusCode).toBe(201);
    articleId = loaded.json().articleIds[0];
  });

  // --- the questions come with the article ---------------------------------

  it('serves the questions with the article, each with an id', async () => {
    const { article: served } = (await read()).json();
    expect(served.questions).toEqual([
      { id: 'q1', prompt: 'Waarom faalt het?' },
      { id: 'q2', prompt: 'Wat doe je?', minWords: 40 },
    ]);
  });

  it('serves an article without questions with an empty list', async () => {
    const plain = (await load([article('plain')])).json().articleIds[0];
    expect((await read(plain)).json().article.questions).toEqual([]);
  });

  it('refuses more than twenty questions', async () => {
    const many = Array.from({ length: 21 }, (_, index) => ({ prompt: `Vraag ${index}?` }));
    expect((await load([article('many', many)])).statusCode).toBe(400);
  });

  it('keeps a question’s id, and the answers given to it, when the article is loaded again', async () => {
    expect((await answer([{ questionId: 'q2', text: 'Ik schakel over.' }])).statusCode).toBe(201);

    await load([article('failover', [{ prompt: 'Een nieuwe vraag?' }, { prompt: 'Wat doe je?', minWords: 40 }])]);

    const { article: served } = (await read()).json();
    expect(served.questions.map((question: { id: string }) => question.id)).toEqual(['q3', 'q2']);
    const stored = await harness.store.collections.submissions.find({ learnerId }).toArray();
    expect(stored[0]?.answers[0]?.ref).toBe('q2');
  });

  it('does not give a cleared question’s id to a new one, so an old answer never names new words', async () => {
    expect((await answer([{ questionId: 'q1', text: 'Een oud antwoord.' }])).statusCode).toBe(201);

    await load([article('failover', [])]);
    expect((await read()).json().article.questions).toEqual([]);
    await load([article('failover', [{ prompt: 'Een geheel nieuwe vraag?' }, { prompt: 'Nog een?' }])]);

    const ids = (await read()).json().article.questions.map((question: { id: string }) => question.id);
    expect(ids).toEqual(['q3', 'q4']);
    // The answer given before still says q1, and no question now carries that id.
    expect((await harness.store.collections.submissions.findOne({ learnerId }))?.answers[0]?.ref).toBe('q1');
  });

  it('leaves the questions alone when a load says nothing about them', async () => {
    await load([article('failover')]);
    expect((await read()).json().article.questions).toHaveLength(2);
    await load([article('failover', [])]);
    expect((await read()).json().article.questions).toEqual([]);
  });

  // --- handing in -----------------------------------------------------------

  it('stores written answers as pending and says 201', async () => {
    const response = await answer([
      { questionId: 'q1', text: 'Omdat de regio uitvalt.' },
      { questionId: 'q2', text: '   ' },
    ]);
    expect(response.statusCode).toBe(201);
    const { submission } = response.json();
    expect(submission).toMatchObject({ status: 'pending', source: { kind: 'article', id: articleId } });
    // The empty answer is not kept, and there is no block to hang the hand-in on.
    expect(submission.answers).toEqual([{ ref: 'q1', text: 'Omdat de regio uitvalt.' }]);
    expect(submission.blockId).toBeUndefined();
  });

  it('refuses answers that are all empty, and stores nothing', async () => {
    const response = await answer([
      { questionId: 'q1', text: '' },
      { questionId: 'q2', text: '  ' },
    ]);
    expect(response.statusCode).toBe(400);
    expect(await harness.store.collections.submissions.countDocuments()).toBe(0);
  });

  it('refuses an answer to a question the article does not carry', async () => {
    expect((await answer([{ questionId: 'q9', text: 'x' }])).statusCode).toBe(400);
    expect(await harness.store.collections.submissions.countDocuments()).toBe(0);
  });

  it('refuses answers to an article with no questions', async () => {
    const plain = (await load([article('plain')])).json().articleIds[0];
    expect((await answer([{ questionId: 'q1', text: 'x' }], plain)).statusCode).toBe(400);
  });

  it('is a 404 on another learner’s article, and stores nothing', async () => {
    expect((await answer([{ questionId: 'q1', text: 'x' }], articleId, 'other-token')).statusCode).toBe(404);
    expect(await harness.store.collections.submissions.countDocuments()).toBe(0);
    expect(otherId).not.toBe(learnerId);
  });

  it('keeps an article’s answers out of the lesson queue and the learner’s lesson list', async () => {
    await answer([{ questionId: 'q1', text: 'Omdat de regio uitvalt.' }]);
    expect((await call('GET', '/coach/v1/submissions?status=pending', 'coach-token')).json().submissions).toEqual([]);
    expect((await call('GET', '/api/v1/submissions', 'learner-token')).json().submissions).toEqual([]);
  });

  // --- the queue ------------------------------------------------------------

  it('hands the worker pending answers oldest first, with the work and no learner', async () => {
    const second = (await load([article('second', [{ prompt: 'Eén vraag?' }])])).json().articleIds[0];
    await answer([{ questionId: 'q1', text: 'Eerste antwoord.' }]);
    await answer([{ questionId: 'q1', text: 'Tweede antwoord.' }], second);

    const response = await call('GET', '/coach/v1/written-answers?status=pending', 'worker-token');
    expect(response.statusCode).toBe(200);
    const { writtenAnswers } = response.json();
    expect(writtenAnswers.map((item: { answers: { text: string }[] }) => item.answers[0]?.text)).toEqual([
      'Eerste antwoord.',
      'Tweede antwoord.',
    ]);

    const [first] = writtenAnswers;
    expect(first).toMatchObject({
      status: 'pending',
      contentLanguage: 'nl',
      article: { title: 'NL failover', language: 'nl', text: 'Een tekst over netwerken in de cloud.' },
      questions: [
        { id: 'q1', prompt: 'Waarom faalt het?' },
        { id: 'q2', prompt: 'Wat doe je?', minWords: 40 },
      ],
      answers: [{ questionId: 'q1', text: 'Eerste antwoord.' }],
      profile: { domain: 'cloud networking', targetRole: 'platform engineer' },
    });
    expect(first.fineCategories.map((fine: { id: string }) => fine.id)).toEqual([
      'word-order.verb-last',
      'word-order.other',
      'spelling.other',
    ]);

    // Nothing that names the learner, anywhere in what is handed over.
    const text = JSON.stringify(writtenAnswers);
    for (const secret of [learnerId, 'learner@example.invalid', 'learner-under-test', 'learnerId', 'displayName']) {
      expect(text).not.toContain(secret);
    }
  });

  it('serves a coach the same queue, and a learner not at all', async () => {
    await answer([{ questionId: 'q1', text: 'Een antwoord.' }]);
    expect((await call('GET', '/coach/v1/written-answers', 'coach-token')).json().writtenAnswers).toHaveLength(1);
    expect((await call('GET', '/coach/v1/written-answers', 'learner-token')).statusCode).toBe(403);
  });

  it('answers with the article’s text in the skill’s content language', async () => {
    await answer([{ questionId: 'q1', text: 'Een antwoord.' }]);
    const [item] = (await call('GET', '/coach/v1/written-answers', 'worker-token')).json().writtenAnswers;
    expect(item.article.language).toBe('nl');
  });

  // --- the correction -------------------------------------------------------

  const correct = (id: string, items: unknown[], token = 'worker-token') =>
    call('POST', `/coach/v1/written-answers/${id}/correction`, token, { items });

  const waiting = async (): Promise<string> => {
    await answer([{ questionId: 'q1', text: 'Omdat het is koud.' }]);
    const [item] = (await call('GET', '/coach/v1/written-answers', 'worker-token')).json().writtenAnswers;
    return item.answerId as string;
  };

  it('stores a correction, counts it on the error log, and takes the answer out of the pending queue', async () => {
    const id = await waiting();
    const response = await correct(id, [
      { original: 'Omdat het is koud.', corrected: 'Omdat het koud is.', categories: ['word-order'] },
    ]);

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({ answerId: id, status: 'corrected', categoryTally: { 'word-order.other': 1 } });
    expect(JSON.stringify(body)).not.toContain(learnerId);

    const entries = await harness.store.collections.errorLog.find({ learnerId }).toArray();
    // A family that declares fine categories files a bare family id under its other, and the family counts it too.
    expect(entries.map((entry) => [entry.category, entry.count]).sort()).toEqual([
      ['word-order', 1],
      ['word-order.other', 1],
    ]);
    expect(entries.every((entry) => entry.status === 'new' && entry.cleanBlocks === 0)).toBe(true);

    expect(
      (await call('GET', '/coach/v1/written-answers?status=pending', 'worker-token')).json().writtenAnswers,
    ).toEqual([]);
    expect(
      (await call('GET', '/coach/v1/written-answers?status=corrected', 'worker-token')).json().writtenAnswers,
    ).toHaveLength(1);
  });

  it('returns the worker only that it was stored: no error log, no example, no reference to the learner', async () => {
    // An earlier piece of this learner's, already on the error log with its sentence as an example.
    const earlier = await waiting();
    await correct(earlier, [{ original: 'EERDERE-ZIN van de leerling', corrected: 'b', categories: ['spelling'] }]);
    await answer([{ questionId: 'q2', text: 'Nog een antwoord.' }]);
    const [next] = (await call('GET', '/coach/v1/written-answers', 'worker-token')).json().writtenAnswers;

    const response = await correct(next.answerId, [{ original: 'c', corrected: 'd', categories: ['spelling'] }]);
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(Object.keys(body).sort()).toEqual(['answerId', 'at', 'categoryTally', 'correctionId', 'status']);
    expect(body.categoryTally).toEqual({ spelling: 1 });

    const text = JSON.stringify(body);
    const ownerTag = articleId.split('.').find((part) => part.startsWith('r')) ?? 'r-none';
    for (const leak of ['lessonRef', 'examples', 'EERDERE-ZIN', 'article:', articleId, ownerTag, learnerId]) {
      expect(text, `leaked ${leak}`).not.toContain(leak);
    }
    // The leak was in the response only: the log itself still counts both, for the learner's own surfaces.
    expect(await harness.store.collections.errorLog.findOne({ category: 'spelling' })).toMatchObject({ count: 2 });
  });

  it('counts a fine category on itself and on its family, as a lesson’s correction does', async () => {
    const id = await waiting();
    const response = await correct(id, [
      { original: 'a', corrected: 'b', categories: ['word-order.verb-last'] },
      { original: 'c', corrected: 'd', categories: ['spelling'] },
    ]);
    expect(response.statusCode).toBe(201);
    const entries = await harness.store.collections.errorLog.find({ learnerId }).toArray();
    expect(Object.fromEntries(entries.map((entry) => [entry.category, entry.count]))).toEqual({
      'word-order.verb-last': 1,
      'word-order': 1,
      spelling: 1,
    });
    expect(entries.find((entry) => entry.category === 'word-order.verb-last')?.fine).toEqual({
      familyId: 'word-order',
    });
    expect(entries.find((entry) => entry.category === 'word-order')).not.toHaveProperty('fine');
  });

  it('shows what fell under a family’s other, from written answers too, without the learner', async () => {
    const id = await waiting();
    await correct(id, [{ original: 'a', corrected: 'b', categories: ['word-order'] }]);
    const unfiled = await call('GET', `/coach/v1/packs/${PACK.packId}/unfiled`, 'coach-token');
    expect(unfiled.statusCode).toBe(200);
    expect(JSON.stringify(unfiled.json())).toContain('word-order.other');
    expect(JSON.stringify(unfiled.json())).not.toContain(learnerId);
  });

  it('counts the occurrence in the block the learner is on, so the clean-block run starts from it', async () => {
    const block = await call('POST', `/coach/v1/packs/${PACK.packId}/blocks`, 'coach-token', {
      order: 3,
      slug: 'third',
      title: 'Third',
    });
    expect(block.statusCode).toBe(201);
    await harness.store.collections.enrollments.insertOne({
      _id: enrollmentIdFor(learnerId, PACK.packId),
      learnerId,
      packId: PACK.packId,
      currentBlockId: block.json().block.blockId,
      currentLessonOrder: 0,
      startedAt: new Date(),
    });

    const id = await waiting();
    await correct(id, [{ original: 'a', corrected: 'b', categories: ['spelling'] }]);
    const entry = await harness.store.collections.errorLog.findOne({ learnerId, category: 'spelling' });
    expect(entry?.lastBlockOrder).toBe(3);
  });

  it('refuses a second correction with a conflict and leaves the first standing', async () => {
    const id = await waiting();
    await correct(id, [{ original: 'a', corrected: 'b', categories: ['spelling'] }]);
    const again = await correct(id, [{ original: 'c', corrected: 'd', categories: ['word-order'] }]);

    expect(again.statusCode).toBe(409);
    const stored = await harness.store.collections.corrections.find({ submissionId: id }).toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.categoryTally).toEqual({ spelling: 1 });
  });

  it('refuses a category the skill does not declare', async () => {
    const id = await waiting();
    const response = await correct(id, [{ original: 'a', corrected: 'b', categories: ['invented'] }]);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details.unknownCategories).toEqual(['invented']);
    expect(await harness.store.collections.corrections.countDocuments()).toBe(0);
    expect(await harness.store.collections.errorLog.countDocuments()).toBe(0);
    // Still waiting: a refused correction leaves the answer in the queue.
    expect((await call('GET', '/coach/v1/written-answers', 'worker-token')).json().writtenAnswers).toHaveLength(1);
  });

  it('lets a coach correct too, and is a 404 for a submission that is a lesson’s or unknown', async () => {
    const id = await waiting();
    expect(
      (await correct(id, [{ original: 'a', corrected: 'b', categories: ['spelling'] }], 'coach-token')).statusCode,
    ).toBe(201);
    expect((await correct('no-such-answer', [])).statusCode).toBe(404);
  });

  it('refuses a learner the correction route', async () => {
    const id = await waiting();
    expect((await correct(id, [], 'learner-token')).statusCode).toBe(403);
  });

  // --- the learner reads their hand-ins back --------------------------------

  const handIns = (id = articleId, token = 'learner-token') => call('GET', `/api/v1/reading/${id}/answers`, token);

  it('lists the learner’s own hand-ins to an article, newest first, each with its correction or null', async () => {
    expect((await handIns()).json()).toEqual({ handIns: [] });

    const first = await waiting();
    await correct(first, [
      {
        original: 'Omdat het is koud.',
        corrected: 'Omdat het koud is.',
        categories: ['word-order.verb-last'],
        explanation: 'Verb last.',
      },
    ]);
    expect((await answer([{ questionId: 'q2', text: 'Ik schakel over.' }])).statusCode).toBe(201);

    const response = await handIns();
    expect(response.statusCode).toBe(200);
    const listed = response.json().handIns;
    expect(listed).toHaveLength(2);
    expect(listed[0].submission.answers).toEqual([{ ref: 'q2', text: 'Ik schakel over.' }]);
    expect(listed[0].submission.status).toBe('pending');
    expect(listed[0].correction).toBeNull();
    // No weekly limit is configured here, so nothing waits on it.
    expect(listed.map((h: { waitsForWeeklyLimit: boolean }) => h.waitsForWeeklyLimit)).toEqual([false, false]);
    expect(listed[1].submission.submissionId).toBe(first);
    expect(listed[1].submission.status).toBe('corrected');
    expect(listed[1].correction.items[0].categories).toEqual(['word-order.verb-last']);
  });

  it('leaves out another article’s hand-ins and a lesson’s submissions', async () => {
    const other = (await load([article('other', [{ prompt: 'Een andere vraag?' }])])).json().articleIds[0];
    expect((await answer([{ questionId: 'q1', text: 'Voor de andere tekst.' }], other)).statusCode).toBe(201);

    expect((await handIns()).json().handIns).toEqual([]);
    expect((await handIns(other)).json().handIns).toHaveLength(1);
  });

  it('is a 404 for another learner’s article, and never shows a hand-in to anyone else', async () => {
    await answer([{ questionId: 'q1', text: 'Omdat het is koud.' }]);
    expect((await handIns(articleId, 'other-token')).statusCode).toBe(404);
    expect((await handIns('no-such-article')).statusCode).toBe(404);
  });
});
