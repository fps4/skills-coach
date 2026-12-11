/**
 * The worker's own role (ADR-0035 §10, ADR-0002).
 *
 * The word worker used to sign in with the whole coach role. It now holds `worker`: the word queue's
 * two calls and nothing else. What is pinned is both edges — the worker still lists and suggests as
 * it did, and every other coach route, and the MCP endpoint, refuses it.
 *
 * Invented content only (ADR-0006).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const WORDS = {
  packId: 'words-skill',
  title: 'Word trainer',
  contentLanguage: 'nl',
  translationLanguage: 'en',
  skill: 'vocabulary',
  framework: { id: 'cefr', levels: ['B1'] },
  presentation: { surfaces: ['drills:terms'] },
};

describeIfMongo('the worker role', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness(undefined, { MCP_RESOURCE_URL: 'https://coach.example.invalid/mcp' });
  });
  afterAll(async () => {
    await harness.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: Record<string, unknown>) =>
    harness.app.inject({ method, url, headers: auth(token), ...(payload ? { payload } : {}) });

  beforeEach(async () => {
    await harness.reset();
    await call('POST', '/coach/v1/packs', 'coach-token', WORDS);
    await call('POST', `/coach/v1/packs/${WORDS.packId}/blocks`, 'coach-token', {
      order: 1,
      slug: 'word-list',
      title: 'Word list',
    });
  });

  it('lists the requested words and posts a suggestion, as the coach role did', async () => {
    await call('POST', '/api/v1/blocks/words-skill.b1/term-requests', 'learner-token', { terms: ['verdwijnen'] });

    const listed = await call('GET', '/coach/v1/term-requests?status=requested', 'worker-token');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().requests).toHaveLength(1);

    const suggested = await call(
      'PUT',
      `/coach/v1/term-requests/${listed.json().requests[0].requestId}/suggestion`,
      'worker-token',
      { translation: 'to disappear', example: 'De kat verdween achter het huis.' },
    );
    expect(suggested.statusCode).toBe(200);
  });

  it('posts the usage of its calls beside a suggestion and a correction, and is told nothing of it', async () => {
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    const usage = { model: 'model-x', inputTokens: 900, outputTokens: 120, audioSeconds: 0, costUsd: 0.0421 };

    await call('POST', '/api/v1/blocks/words-skill.b1/term-requests', 'learner-token', { terms: ['verdwijnen'] });
    const words = await call('GET', '/coach/v1/term-requests', 'worker-token');
    const suggested = await call(
      'PUT',
      `/coach/v1/term-requests/${words.json().requests[0].requestId}/suggestion`,
      'worker-token',
      { translation: 'to disappear', usage },
    );
    expect(suggested.statusCode).toBe(200);

    const loaded = await call('POST', `/coach/v1/packs/${WORDS.packId}/reading`, 'coach-token', {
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
      answers: [{ questionId: 'q1', text: 'Er staat een tekst.' }],
    });
    const queued = await call('GET', '/coach/v1/written-answers', 'worker-token');
    const corrected = await call(
      'POST',
      `/coach/v1/written-answers/${queued.json().writtenAnswers[0].answerId}/correction`,
      'worker-token',
      { items: [], usage },
    );
    expect(corrected.statusCode).toBe(201);

    // The responses to the worker name no learner and carry no figure.
    for (const response of [suggested, corrected]) {
      expect(JSON.stringify(response.json())).not.toContain(learnerId);
      expect(JSON.stringify(response.json())).not.toContain('0.0421');
    }
    // The learner reads their week; the worker reads nobody's.
    const mine = await call('GET', '/api/v1/me/usage', 'learner-token');
    expect(mine.json().usage).toMatchObject({ costUsd: 0.0842, inputTokens: 1800, outputTokens: 240 });
    expect((await call('GET', '/api/v1/me/usage', 'worker-token')).statusCode).toBe(403);
  });

  it('lists the written answers and posts a correction of one, and only that', async () => {
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    const loaded = await call('POST', `/coach/v1/packs/${WORDS.packId}/reading`, 'coach-token', {
      learnerId,
      articles: [
        {
          slug: 'een-tekst',
          bodies: [{ language: 'nl', title: 'Een tekst', body: 'Tekst over woorden.' }],
          questions: [{ prompt: 'Wat staat er?' }],
        },
      ],
    });
    const articleId = loaded.json().articleIds[0] as string;
    await call('POST', `/api/v1/reading/${articleId}/answers`, 'learner-token', {
      answers: [{ questionId: 'q1', text: 'Er staat een tekst.' }],
    });

    const listed = await call('GET', '/coach/v1/written-answers', 'worker-token');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().writtenAnswers).toHaveLength(1);
    expect(JSON.stringify(listed.json())).not.toContain(learnerId);

    // WORDS declares no error categories, so a correction with none is what it can post.
    const corrected = await call(
      'POST',
      `/coach/v1/written-answers/${listed.json().writtenAnswers[0].answerId}/correction`,
      'worker-token',
      { items: [], note: 'Goed.' },
    );
    expect(corrected.statusCode).toBe(201);
    expect(JSON.stringify(corrected.json())).not.toContain(learnerId);

    // The lesson routes of the same job stay shut to it: it corrects only what is in its queue.
    expect((await call('POST', '/coach/v1/submissions/any/correction', 'worker-token', { items: [] })).statusCode).toBe(
      403,
    );
    expect((await call('GET', `/coach/v1/packs/${WORDS.packId}/unfiled`, 'worker-token')).statusCode).toBe(403);
    expect((await call('GET', `/coach/v1/packs/${WORDS.packId}/disputed-drills`, 'worker-token')).statusCode).toBe(403);
    expect(
      (await call('GET', `/coach/v1/packs/${WORDS.packId}/reading?learnerId=${learnerId}`, 'worker-token')).statusCode,
    ).toBe(403);
  });

  it('lists the recordings and fetches the audio of one, and only that', async () => {
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    await call('POST', `/coach/v1/packs/${WORDS.packId}/blocks`, 'coach-token', {
      order: 2,
      slug: 'speaking',
      title: 'Speaking',
      lessons: [
        { order: 1, title: 'Talk', sections: [{ id: 'spreek', kind: 'speak', prompt: 'Vertel over je dag.' }] },
      ],
    });
    const audio = Buffer.from([3, 1, 4, 1, 5, 9, 2, 6]);
    const stored = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/recordings?lessonId=words-skill.b2.l1&sectionId=spreek&durationSeconds=5',
      headers: { ...auth('learner-token'), 'content-type': 'audio/ogg' },
      payload: audio,
    });
    expect(stored.statusCode).toBe(201);

    const listed = await call('GET', '/coach/v1/recordings', 'worker-token');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().recordings).toHaveLength(1);
    expect(JSON.stringify(listed.json())).not.toContain(learnerId);

    const fetched = await harness.app.inject({
      method: 'GET',
      url: `/coach/v1/recordings/${listed.json().recordings[0].recordingId}/audio`,
      headers: auth('worker-token'),
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.rawPayload.equals(audio)).toBe(true);

    // It listens to nobody's recording through the learner's routes, and cannot make one.
    const id = stored.json().recording.recordingId as string;
    expect((await call('GET', `/api/v1/recordings/${id}`, 'worker-token')).statusCode).toBe(403);
    expect((await call('GET', `/api/v1/recordings/${id}/audio`, 'worker-token')).statusCode).toBe(403);
  });

  it('lists the listening texts waiting for audio and posts the audio of one, and only that', async () => {
    await call('POST', '/coach/v1/packs', 'coach-token', {
      ...WORDS,
      errorCategories: [
        {
          id: 'detail',
          label: 'Detail',
          fine: [{ id: 'topic', name: 'Topic', rule: 'Hear what it is about.', example: { wrong: 'a', right: 'b' } }],
        },
      ],
    });
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    const loaded = await call('POST', `/coach/v1/packs/${WORDS.packId}/reading`, 'coach-token', {
      learnerId,
      articles: [
        {
          slug: 'een-gesprek',
          mode: 'listen',
          bodies: [{ language: 'nl', title: 'Een gesprek', body: 'Twee mensen praten over het weer.' }],
          listeningQuestions: [
            {
              kind: 'mcq',
              stem: 'Waarover praten ze?',
              options: [
                { ref: 'a', text: 'Het weer' },
                { ref: 'b', text: 'Fietsen' },
              ],
              correct: ['a'],
              explanation: 'Zo staat het in de tekst.',
              categories: ['detail'],
            },
          ],
        },
      ],
    });
    expect(loaded.statusCode).toBe(201);
    const articleId = loaded.json().articleIds[0] as string;

    const listed = await call('GET', '/coach/v1/listening-audio', 'worker-token');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().requests).toHaveLength(1);
    expect(listed.json().requests[0]).toMatchObject({
      text: 'Twee mensen praten over het weer.',
      contentLanguage: 'nl',
    });
    expect(JSON.stringify(listed.json())).not.toContain(learnerId);
    expect(JSON.stringify(listed.json())).not.toContain(articleId);

    const requestId = listed.json().requests[0].requestId as string;
    const audio = Buffer.from([2, 7, 1, 8, 2, 8]);
    const posted = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/listening-audio/${requestId}?model=voice-x&costUsd=0.01`,
      headers: { ...auth('worker-token'), 'content-type': 'audio/mpeg' },
      payload: audio,
    });
    expect(posted.statusCode).toBe(201);
    expect(JSON.stringify(posted.json())).not.toContain(learnerId);
    const again = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/listening-audio/${requestId}`,
      headers: { ...auth('worker-token'), 'content-type': 'audio/mpeg' },
      payload: audio,
    });
    expect(again.statusCode).toBe(409);

    // It hears nobody's audio through the learner's route, and the learner cannot post or list.
    expect((await call('GET', `/api/v1/reading/${articleId}/audio`, 'worker-token')).statusCode).toBe(403);
    expect((await call('GET', '/coach/v1/listening-audio', 'learner-token')).statusCode).toBe(403);
    expect(
      (
        await harness.app.inject({
          method: 'POST',
          url: `/coach/v1/listening-audio/${requestId}`,
          headers: { ...auth('learner-token'), 'content-type': 'audio/mpeg' },
          payload: audio,
        })
      ).statusCode,
    ).toBe(403);
    const heard = await call('GET', `/api/v1/reading/${articleId}/audio`, 'learner-token');
    expect(heard.rawPayload.equals(audio)).toBe(true);
  });

  it('posts the transcript, the correction and the reply of a recording, and only those', async () => {
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    await call('POST', `/coach/v1/packs/${WORDS.packId}/blocks`, 'coach-token', {
      order: 2,
      slug: 'speaking',
      title: 'Speaking',
      lessons: [
        { order: 1, title: 'Talk', sections: [{ id: 'spreek', kind: 'speak', prompt: 'Vertel over je dag.' }] },
      ],
    });
    const stored = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/recordings?lessonId=words-skill.b2.l1&sectionId=spreek&durationSeconds=5',
      headers: { ...auth('learner-token'), 'content-type': 'audio/ogg' },
      payload: Buffer.from([3, 1, 4, 1, 5, 9, 2, 6]),
    });
    const id = stored.json().recording.recordingId as string;
    const usage = { model: 'model-x', audioSeconds: 5, costUsd: 0.0377 };

    const transcript = await call('POST', `/coach/v1/recordings/${id}/transcript`, 'worker-token', {
      text: 'Ik ben vandaag naar de winkel gegaan.',
      usage,
    });
    expect(transcript.statusCode).toBe(201);

    // WORDS declares no error categories, so what it can post is a slip, which names none.
    const corrected = await call('POST', `/coach/v1/recordings/${id}/correction`, 'worker-token', {
      items: [{ kind: 'slip', original: 'ik ik ben' }],
      usage,
    });
    expect(corrected.statusCode).toBe(201);

    const replied = await call('POST', `/coach/v1/recordings/${id}/reply`, 'worker-token', {
      text: 'Wat heb je daar gekocht?',
      audio: Buffer.from([2, 7, 1, 8]).toString('base64'),
      mediaType: 'audio/mpeg',
      durationSeconds: 3,
      usage,
    });
    expect(replied.statusCode).toBe(201);

    // The responses name no learner and no cost, and do not repeat what was said.
    for (const response of [transcript, corrected, replied]) {
      const body = JSON.stringify(response.json());
      expect(body).not.toContain(learnerId);
      expect(body).not.toContain('0.0377');
      expect(body).not.toContain('winkel');
    }
    // The learner reads their own week, with the three posts' cost in it.
    const mine = await call('GET', '/api/v1/me/usage', 'learner-token');
    expect(mine.json().usage).toMatchObject({ costUsd: 0.1131, audioSeconds: 15 });

    // A second of each is a conflict, and the learner's routes stay shut to the worker.
    expect(
      (await call('POST', `/coach/v1/recordings/${id}/transcript`, 'worker-token', { text: 'Nog.' })).statusCode,
    ).toBe(409);
    expect(
      (await call('POST', `/coach/v1/recordings/${id}/correction`, 'worker-token', { items: [] })).statusCode,
    ).toBe(409);
    expect(
      (
        await call('POST', `/coach/v1/recordings/${id}/reply`, 'worker-token', {
          text: 'Nog.',
          audio: 'AQID',
          mediaType: 'audio/mpeg',
          durationSeconds: 1,
        })
      ).statusCode,
    ).toBe(409);
    expect((await call('GET', `/api/v1/recordings/${id}/reply/audio`, 'worker-token')).statusCode).toBe(403);

    // The learner cannot post any of them.
    for (const [route, payload] of [
      ['transcript', { text: 'x' }],
      ['correction', { items: [] }],
      ['reply', { text: 'x', audio: 'AQID', mediaType: 'audio/mpeg', durationSeconds: 1 }],
    ] as const) {
      expect((await call('POST', `/coach/v1/recordings/${id}/${route}`, 'learner-token', payload)).statusCode).toBe(
        403,
      );
    }
  });

  it('lists the drill requests a correction of its own queued and posts six drills for one, and only that', async () => {
    const fine = {
      id: 'verb-last',
      name: 'Verb last',
      rule: 'The verb goes last.',
      example: { wrong: 'a', right: 'b' },
    };
    await call('POST', '/coach/v1/packs', 'coach-token', {
      ...WORDS,
      errorCategories: [{ id: 'word-order', label: 'Word order', fine: [fine] }],
    });
    const me = await call('GET', '/api/v1/me', 'learner-token');
    const learnerId = me.json().learner.learnerId as string;
    const loaded = await call('POST', `/coach/v1/packs/${WORDS.packId}/reading`, 'coach-token', {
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
      answers: [{ questionId: 'q1', text: 'Ik weet dat zij is thuis.' }],
    });
    const queued = await call('GET', '/coach/v1/written-answers', 'worker-token');
    await call(
      'POST',
      `/coach/v1/written-answers/${queued.json().writtenAnswers[0].answerId}/correction`,
      'worker-token',
      {
        items: [
          { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is', categories: ['verb-last'] },
        ],
      },
    );

    const listed = await call('GET', '/coach/v1/drill-requests?status=requested', 'worker-token');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().drillRequests).toHaveLength(1);
    expect(listed.json().drillRequests[0].fineCategory).toMatchObject({ id: 'verb-last' });
    expect(JSON.stringify(listed.json())).not.toContain(learnerId);

    const drills = Array.from({ length: 6 }, (_, n) => ({
      kind: 'fix',
      form: 'rewrite',
      prompt: `Ik zie dat hij is weg ${n}.`,
      key: `Ik zie dat hij weg is ${n}.`,
      why: 'The verb goes last.',
      fineCategory: 'verb-last',
      source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
    }));
    const usage = { model: 'model-x', inputTokens: 900, outputTokens: 400, costUsd: 0.0123 };
    const posted = await call(
      'POST',
      `/coach/v1/drill-requests/${listed.json().drillRequests[0].requestId}/drills`,
      'worker-token',
      { drills, usage },
    );
    expect(posted.statusCode).toBe(201);
    expect(JSON.stringify(posted.json())).not.toContain(learnerId);
    expect(JSON.stringify(posted.json())).not.toContain('0.0123');

    // The learner reads their week; the drills' cost is in it.
    const mine = await call('GET', '/api/v1/me/usage', 'learner-token');
    expect(mine.json().usage).toMatchObject({ costUsd: 0.0123 });
    // MCP stays shut to the worker: it reaches these routes over HTTP only.
    expect((await call('GET', '/coach/v1/drill-requests', 'learner-token')).statusCode).toBe(403);
  });

  it('is refused on every coach route its capabilities do not name', async () => {
    const refused: Array<['GET' | 'POST', string, Record<string, unknown>?]> = [
      ['GET', '/coach/v1/packs'],
      ['POST', '/coach/v1/packs', WORDS],
      ['POST', `/coach/v1/packs/${WORDS.packId}/blocks`, { order: 2, slug: 'more', title: 'More' }],
      ['POST', '/coach/v1/blocks/words-skill.b1/archive'],
      ['GET', '/coach/v1/blocks/words-skill.b1'],
      ['GET', '/coach/v1/blocks/words-skill.b1/brief'],
      ['GET', '/coach/v1/blocks/words-skill.b1/review'],
      ['POST', '/coach/v1/blocks/words-skill.b1/review', { summary: 'x' }],
      ['GET', '/coach/v1/submissions'],
      ['GET', '/coach/v1/learners'],
      ['GET', `/coach/v1/packs/${WORDS.packId}/disputed-drills`],
    ];
    for (const [method, url, payload] of refused) {
      const response = await call(method, url, 'worker-token', payload);
      expect(response.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it('is refused at /mcp as holding no coach capability', async () => {
    const response = await harness.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { ...auth('worker-token'), accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.message).toContain('coach');
  });

  it('keeps the learner surface closed to it', async () => {
    expect((await call('GET', '/api/v1/me', 'worker-token')).statusCode).toBe(403);
  });
});
