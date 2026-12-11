import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoachApi, CoachApiError } from '../src/coach-api.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const apiWith = (answer: Response) => {
  const calls: { url: string; method: string; body?: string }[] = [];
  vi.stubGlobal('fetch', async (url: URL | string, init?: RequestInit) => {
    const href = String(url);
    if (href.includes('/token')) return json(200, { access_token: 't', expires_in: 300 });
    calls.push({ url: href, method: init?.method ?? 'GET', body: init?.body as string | undefined });
    return answer.clone();
  });
  const api = new CoachApi({
    apiUrl: 'http://api.test',
    tokenUrl: 'http://idp.test/token',
    clientId: 'worker',
    clientSecret: 'invented',
  });
  return { api, calls };
};

afterEach(() => vi.unstubAllGlobals());

describe('the drill-request queue through /coach/v1', () => {
  it('reads the requested ones and posts six drills to the request’s own path', async () => {
    const list = apiWith(json(200, { drillRequests: [{ requestId: 'r/1' }] }));
    expect(await list.api.listDrillRequests(50)).toEqual([{ requestId: 'r/1' }]);
    expect(list.calls[0]?.url).toBe('http://api.test/coach/v1/drill-requests?status=requested&limit=50');

    const post = apiWith(json(201, { status: 'answered' }));
    await post.api.postDrills('r/1', { drills: [] });
    expect(post.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://api.test/coach/v1/drill-requests/r%2F1/drills',
    });
  });

  it('carries the api’s message on a 400, so the model can be told the rule', async () => {
    const { api } = apiWith(
      json(400, { error: { code: 'invalid_request', message: 'drills[2]: a gap drill needs a key' } }),
    );
    const error = await api.postDrills('r', { drills: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CoachApiError);
    expect(error).toMatchObject({ status: 400, detail: 'drills[2]: a gap drill needs a key' });
  });

  it('carries no message for other statuses', async () => {
    const { api } = apiWith(json(409, { error: { message: 'answered' } }));
    const error = await api.postDrills('r', { drills: [] }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 409, detail: undefined });
  });
});
