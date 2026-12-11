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
