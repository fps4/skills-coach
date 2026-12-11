/**
 * Model spend (ADR-0035 §7): what the worker posts beside an answer, what a learner reads of their
 * week, and what a weekly limit holds back.
 *
 * What is pinned: a `usage` on a post is filed against the learner the queue item belongs to and the
 * week it was posted in; the learner's figure is the sum of those; past the limit the worker's queues
 * leave the learner's items out and the learner's own read says they wait; with no limit nothing is
 * held; a new week starts from zero; and nothing that goes back to the worker names the learner or
 * carries a figure.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const PACK = { ...TEST_PACK, packId: 'usage-pack' };
const usage = (costUsd: number, extra: Record<string, unknown> = {}) => ({
  model: 'model-x',
  inputTokens: 1000,
  outputTokens: 200,
  audioSeconds: 0,
  costUsd,
  ...extra,
});

/** A clock the tests move. */
let clock = new Date('2026-12-09T10:00:00Z'); // Wednesday, 2026-W50

describeIfMongo('model spend', () => {
  let harness: Harness;
  let learnerId: string;

  beforeAll(async () => {
    harness = await createHarness(() => clock, { WEEKLY_MODEL_LIMIT_USD: '1.00' });
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: Record<string, unknown>) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

  const myUsage = async (token = 'learner-token') => (await call('GET', '/api/v1/me/usage', token)).json().usage;

  /** One written answer by a learner; returns its id as the worker reads it. */
  const writeAnswer = async (token = 'learner-token', owner = learnerId, slug = 'tekst'): Promise<string> => {
    const loaded = await call('POST', `/coach/v1/packs/${PACK.packId}/reading`, 'coach-token', {
      learnerId: owner,
      articles: [
        {
          slug,
          bodies: [{ language: 'nl', title: 'Een tekst', body: 'Tekst over netwerken.' }],
          questions: [{ prompt: 'Wat staat er?' }],
        },
      ],
    });
    const articleId = loaded.json().articleIds[0] as string;
    const made = await call('POST', `/api/v1/reading/${articleId}/answers`, token, {
      answers: [{ questionId: 'q1', text: 'Er staat een tekst.' }],
    });
    return made.json().submission.submissionId as string;
  };

  const queuedAnswers = async () =>
    (await call('GET', '/coach/v1/written-answers', 'worker-token')).json().writtenAnswers as { answerId: string }[];
  const queuedWords = async () =>
    (await call('GET', '/coach/v1/term-requests', 'worker-token')).json().requests as { requestId: string }[];

  const correct = (answerId: string, withUsage?: unknown) =>
    call('POST', `/coach/v1/written-answers/${answerId}/correction`, 'worker-token', {
      items: [],
      note: 'Goed.',
      ...(withUsage ? { usage: withUsage as Record<string, unknown> } : {}),
    });

  const askWord = async (term: string, token = 'learner-token') => {
    const made = await call('POST', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, token, { terms: [term] });
    return made.json().requests[0].requestId as string;
  };
  const suggest = (requestId: string, withUsage?: unknown) =>
    call('PUT', `/coach/v1/term-requests/${requestId}/suggestion`, 'worker-token', {
      translation: 'to disappear',
      ...(withUsage ? { usage: withUsage as Record<string, unknown> } : {}),
    });

  beforeEach(async () => {
    clock = new Date('2026-12-09T10:00:00Z');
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
  });

  // --- AC-1: a post's usage is kept against the learner and the week --------

  it('files the usage of a correction against the learner the answer belongs to and the week it was posted in', async () => {
    const answerId = await writeAnswer();
    const posted = await correct(answerId, usage(0.25, { audioSeconds: 12.5 }));
    expect(posted.statusCode).toBe(201);

    const stored = await harness.store.collections.usage.find({}).toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      learnerId,
      week: '2026-W50',
      model: 'model-x',
      inputTokens: 1000,
      outputTokens: 200,
      audioSeconds: 12.5,
      costUsd: 0.25,
      source: { kind: 'correction', id: answerId },
    });
  });

  it('files the usage of a word suggestion against the learner who asked for the word', async () => {
    const requestId = await askWord('verdwijnen');
    expect((await suggest(requestId, usage(0.02))).statusCode).toBe(200);

    const stored = await harness.store.collections.usage.find({}).toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ learnerId, week: '2026-W50', costUsd: 0.02, source: { id: requestId } });
  });

  it('files the usage of a coach’s correction of a lesson submission too, since it is the same post', async () => {
    const block = (await call('GET', `/coach/v1/blocks/${PACK.packId}.b1`, 'coach-token')).json();
    expect(block.block.blockId).toBe(`${PACK.packId}.b1`);
    await call('POST', `/coach/v1/packs/${PACK.packId}/blocks`, 'coach-token', {
      order: 2,
      slug: 'lessons',
      title: 'Lessons',
      lessons: [{ order: 1, title: 'One', sections: [{ id: 'schrijf', kind: 'write', prompt: 'Schrijf.' }] }],
    });
    const lessonId = `${PACK.packId}.b2.l1`;
    const submitted = await call('POST', `/api/v1/lessons/${lessonId}/submissions`, 'learner-token', {
      answers: [{ ref: 'schrijf', text: 'Een zin.' }],
    });
    expect(submitted.statusCode).toBe(201);
    const posted = await call(
      'POST',
      `/coach/v1/submissions/${submitted.json().submission.submissionId}/correction`,
      'coach-token',
      { items: [], usage: usage(0.1) },
    );
    expect(posted.statusCode).toBe(201);
    expect((await myUsage()).costUsd).toBe(0.1);
  });

  it('keeps usage off the correction and the suggestion the learner reads', async () => {
    const requestId = await askWord('verdwijnen');
    await suggest(requestId, usage(0.02));
    const listed = (await call('GET', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'learner-token')).json();
    expect(JSON.stringify(listed)).not.toContain('model-x');
    expect(listed.requests[0].suggestion).not.toHaveProperty('usage');

    const answerId = await writeAnswer();
    await correct(answerId, usage(0.25));
    const log = (await call('GET', `/api/v1/submissions/${answerId}`, 'learner-token')).json();
    expect(JSON.stringify(log)).not.toContain('model-x');
    expect(log.correction).not.toHaveProperty('usage');
  });

  it('refuses a malformed usage with a 400 and stores neither the correction nor the usage', async () => {
    const answerId = await writeAnswer();
    expect((await correct(answerId, usage(-1))).statusCode).toBe(400);
    expect((await correct(answerId, { model: 'model-x' })).statusCode).toBe(400);
    expect(await harness.store.collections.usage.countDocuments()).toBe(0);
    expect((await queuedAnswers()).map((a) => a.answerId)).toEqual([answerId]);
  });

  it('files nothing for a second, refused correction', async () => {
    const answerId = await writeAnswer();
    expect((await correct(answerId, usage(0.1))).statusCode).toBe(201);
    expect((await correct(answerId, usage(0.1))).statusCode).toBe(409);
    expect(await harness.store.collections.usage.countDocuments()).toBe(1);
  });

  it('accepts a post with no usage, as before', async () => {
    const answerId = await writeAnswer();
    expect((await correct(answerId)).statusCode).toBe(201);
    expect(await harness.store.collections.usage.countDocuments()).toBe(0);
  });

  // --- AC-2: the learner's week ----------------------------------------------

  it('gives the learner the week’s total cost, tokens and audio seconds, the limit and whether it is passed', async () => {
    await correct(await writeAnswer(), usage(0.25, { audioSeconds: 10 }));
    await suggest(await askWord('verdwijnen'), usage(0.5, { inputTokens: 500, outputTokens: 100, audioSeconds: 2.5 }));

    expect(await myUsage()).toEqual({
      week: '2026-W50',
      from: '2026-12-07T00:00:00.000Z',
      to: '2026-12-14T00:00:00.000Z',
      costUsd: 0.75,
      inputTokens: 1500,
      outputTokens: 300,
      audioSeconds: 12.5,
      limitUsd: 1,
      overLimit: false,
    });
  });

  it('is zero for a learner with nothing posted, and only ever the caller’s own', async () => {
    await correct(await writeAnswer(), usage(0.25));
    await call('GET', '/api/v1/me', 'other-token');

    expect((await myUsage('other-token')).costUsd).toBe(0);
    expect((await myUsage('learner-token')).costUsd).toBe(0.25);
  });

  it('is closed to a caller with no learner capability, and to nobody signed in', async () => {
    expect((await call('GET', '/api/v1/me/usage', 'worker-token')).statusCode).toBe(403);
    expect((await call('GET', '/api/v1/me/usage', 'coach-token')).statusCode).toBe(403);
    expect((await harness.app.inject({ method: 'GET', url: '/api/v1/me/usage' })).statusCode).toBe(401);
  });

  it('starts a new ISO week from zero, and the old week is still what it was', async () => {
    await correct(await writeAnswer(), usage(0.25));
    clock = new Date('2026-12-14T00:00:00Z'); // Monday, 2026-W51
    expect(await myUsage()).toMatchObject({ week: '2026-W51', costUsd: 0, overLimit: false });

    clock = new Date('2026-12-13T23:59:00Z'); // still W50
    expect(await myUsage()).toMatchObject({ week: '2026-W50', costUsd: 0.25 });
  });

  // --- AC-3: past the limit, new work waits ----------------------------------

  describe('past the weekly limit', () => {
    it('leaves the learner’s items out of both queues, and the learner’s own reads say they wait', async () => {
      await call('GET', '/api/v1/me', 'other-token');
      const mine = await writeAnswer();
      const myWord = await askWord('verdwijnen');
      const theirs = await writeAnswer(
        'other-token',
        (await call('GET', '/api/v1/me', 'other-token')).json().learner.learnerId,
        'andere',
      );
      const theirWord = await askWord('ondanks', 'other-token');

      // Before the limit everything is in the queues.
      expect((await queuedAnswers()).map((a) => a.answerId).sort()).toEqual([mine, theirs].sort());
      expect((await queuedWords()).map((r) => r.requestId).sort()).toEqual([myWord, theirWord].sort());

      // One correction takes the learner past the limit: 1.20 > 1.00.
      const earlier = await writeAnswer('learner-token', learnerId, 'eerder');
      expect((await correct(earlier, usage(1.2))).statusCode).toBe(201);
      expect((await myUsage()).overLimit).toBe(true);

      expect((await queuedAnswers()).map((a) => a.answerId)).toEqual([theirs]);
      expect((await queuedWords()).map((r) => r.requestId)).toEqual([theirWord]);

      const log = (await call('GET', `/api/v1/submissions/${mine}`, 'learner-token')).json();
      expect(log.waitsForWeeklyLimit).toBe(true);
      const listed = (await call('GET', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'learner-token')).json();
      expect(listed.requests).toHaveLength(1);
      expect(listed.requests[0]).toMatchObject({ requestId: myWord, status: 'requested', waitsForWeeklyLimit: true });

      // The other learner is not held, and says so.
      expect((await call('GET', `/api/v1/submissions/${theirs}`, 'other-token')).json().waitsForWeeklyLimit).toBe(
        false,
      );
      expect(
        (await call('GET', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'other-token')).json().requests[0]
          .waitsForWeeklyLimit,
      ).toBe(false);
    });

    it('says on the article’s own hand-ins which wait for the limit, as the session log does', async () => {
      const mine = await writeAnswer();
      const articleId = (await call('GET', `/api/v1/submissions/${mine}`, 'learner-token')).json().submission.source
        .id as string;
      const handIns = async () =>
        (await call('GET', `/api/v1/reading/${articleId}/answers`, 'learner-token')).json().handIns as {
          submission: { submissionId: string };
          waitsForWeeklyLimit: boolean;
        }[];

      // Under the limit nothing waits on it.
      expect((await handIns()).map((h) => h.waitsForWeeklyLimit)).toEqual([false]);

      expect((await correct(await writeAnswer('learner-token', learnerId, 'eerder'), usage(1.2))).statusCode).toBe(201);
      expect((await myUsage()).overLimit).toBe(true);

      const held = await handIns();
      expect(held).toHaveLength(1);
      expect(held[0]?.waitsForWeeklyLimit).toBe(true);
      expect(held[0]?.waitsForWeeklyLimit).toBe(
        (await call('GET', `/api/v1/submissions/${mine}`, 'learner-token')).json().waitsForWeeklyLimit,
      );

      // A corrected hand-in does not wait on anything.
      await correct(mine, usage(0.1));
      expect((await handIns()).map((h) => h.waitsForWeeklyLimit)).toEqual([false]);
    });

    it('is not past it at exactly the limit, and is past it a cent over', async () => {
      await correct(await writeAnswer(), usage(1));
      expect((await myUsage()).overLimit).toBe(false);
      await suggest(await askWord('verdwijnen'), usage(0.01));
      expect((await myUsage()).overLimit).toBe(true);
    });

    it('does not say a corrected answer waits, nor a word already suggested', async () => {
      const answerId = await writeAnswer();
      const requestId = await askWord('verdwijnen');
      await suggest(requestId, usage(0.1));
      await correct(answerId, usage(1.5));

      expect((await call('GET', `/api/v1/submissions/${answerId}`, 'learner-token')).json().waitsForWeeklyLimit).toBe(
        false,
      );
      const listed = (await call('GET', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'learner-token')).json();
      expect(listed.requests[0]).toMatchObject({ status: 'suggested', waitsForWeeklyLimit: false });
    });

    it('lets the items back into the queue when the week turns', async () => {
      const mine = await writeAnswer();
      await correct(await writeAnswer('learner-token', learnerId, 'eerder'), usage(2));
      expect(await queuedAnswers()).toEqual([]);

      clock = new Date('2026-12-14T00:00:01Z');
      expect((await queuedAnswers()).map((a) => a.answerId)).toEqual([mine]);
      expect((await call('GET', `/api/v1/submissions/${mine}`, 'learner-token')).json().waitsForWeeklyLimit).toBe(
        false,
      );
    });

    it('sends nothing back to the worker that names the learner or carries a figure', async () => {
      const answerId = await writeAnswer();
      const requestId = await askWord('verdwijnen');
      const corrected = await correct(answerId, usage(1.7371));
      const suggested = await suggest(requestId, usage(0.3));
      const listed = await call('GET', '/coach/v1/written-answers?status=corrected', 'worker-token');

      for (const response of [corrected, suggested, listed]) {
        const body = JSON.stringify(response.json());
        expect(body).not.toContain(learnerId);
        expect(body).not.toContain('learner@example.invalid');
        expect(body).not.toContain('1.7371');
        expect(body).not.toContain('costUsd');
      }
    });
  });

  // --- AC-4: no limit configured ---------------------------------------------

  describe('with no limit configured', () => {
    let open: Harness;
    beforeAll(async () => {
      open = await createHarness(() => clock);
    });
    afterAll(async () => {
      await open.close();
    });

    it('holds nothing back however much was spent, and says there is no limit', async () => {
      const callOpen = (
        method: 'GET' | 'POST' | 'PUT',
        url: string,
        token: string,
        payload?: Record<string, unknown>,
      ) => open.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });
      await callOpen('POST', '/coach/v1/packs', 'coach-token', PACK);
      await callOpen('POST', `/coach/v1/packs/${PACK.packId}/blocks`, 'coach-token', {
        order: 1,
        slug: 'word-list',
        title: 'Word list',
      });
      await callOpen('POST', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'learner-token', {
        terms: ['een', 'twee'],
      });
      const first = (await callOpen('GET', '/coach/v1/term-requests', 'worker-token')).json().requests[0].requestId;
      expect(
        (
          await callOpen('PUT', `/coach/v1/term-requests/${first}/suggestion`, 'worker-token', {
            translation: 'one',
            usage: usage(9999),
          })
        ).statusCode,
      ).toBe(200);

      const mine = (await callOpen('GET', '/api/v1/me/usage', 'learner-token')).json().usage;
      expect(mine).toMatchObject({ costUsd: 9999, limitUsd: null, overLimit: false });
      const queue = (await callOpen('GET', '/coach/v1/term-requests', 'worker-token')).json().requests;
      expect(queue).toHaveLength(1);
      const listed = (await callOpen('GET', `/api/v1/blocks/${PACK.packId}.b1/term-requests`, 'learner-token')).json();
      expect(listed.requests.every((r: { waitsForWeeklyLimit: boolean }) => r.waitsForWeeklyLimit === false)).toBe(
        true,
      );
    });
  });
});
