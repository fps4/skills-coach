/**
 * Two corrections of one submission at once: one wins, the other is the same 409 a second one
 * sequentially gets, one correction is stored, and the error log counts it once.
 *
 * The check for an existing correction and the insert are two steps, so both posts can pass the
 * check; the unique index on `submissionId` is what decides, and its duplicate-key error is mapped.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, seed, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

describeIfMongo('two corrections at once', () => {
  let harness: Harness;
  let lessonId: string;
  let packId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(async () => {
    await harness.reset();
    ({
      packId,
      lessonIds: [lessonId = ''],
    } = await seed(harness));
  });

  const post = (url: string, token: string) =>
    harness.app.inject({
      method: 'POST',
      url,
      headers: auth(token),
      payload: { items: [{ original: 'a', corrected: 'b', categories: ['spelling'] }] },
    });

  async function race(url: string, token: string, submissionId: string) {
    const responses = await Promise.all([post(url, token), post(url, token), post(url, token)]);
    const codes = responses.map((response) => response.statusCode).sort();
    expect(codes.filter((code) => code < 300)).toHaveLength(1);
    expect(codes.filter((code) => code === 409)).toHaveLength(2);
    expect(await harness.store.collections.corrections.countDocuments({ submissionId })).toBe(1);
    const entry = await harness.store.collections.errorLog.findOne({ category: 'spelling' });
    expect(entry?.count).toBe(1);
  }

  it('gives a lesson’s submission one correction and a 409 to the others', async () => {
    const submitted = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/lessons/${lessonId}/submissions`,
      headers: auth('learner-token'),
      payload: { answers: [{ ref: 'schrijf', text: 'Iets geschreven.' }] },
    });
    const submissionId = submitted.json().submission.submissionId as string;
    await race(`/coach/v1/submissions/${submissionId}/correction`, 'coach-token', submissionId);
  });

  it('gives a written answer one correction and a 409 to the others', async () => {
    const learnerId = (
      await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth('learner-token') })
    ).json().learner.learnerId as string;
    const loaded = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${packId}/reading`,
      headers: auth('coach-token'),
      payload: {
        learnerId,
        articles: [
          {
            slug: 'een-tekst',
            bodies: [{ language: 'nl', title: 'Een tekst', body: 'Tekst.' }],
            questions: [{ prompt: 'Wat?' }],
          },
        ],
      },
    });
    const articleId = loaded.json().articleIds[0] as string;
    const handed = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/reading/${articleId}/answers`,
      headers: auth('learner-token'),
      payload: { answers: [{ questionId: 'q1', text: 'Een antwoord.' }] },
    });
    const submissionId = handed.json().submission.submissionId as string;
    await race(`/coach/v1/written-answers/${submissionId}/correction`, 'worker-token', submissionId);
  });
});
