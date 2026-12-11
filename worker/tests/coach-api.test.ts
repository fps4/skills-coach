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

describe('the recordings queue through /coach/v1', () => {
  it('reads the pending ones, and the audio of one as bytes, never as JSON', async () => {
    const list = apiWith(json(200, { recordings: [{ recordingId: 'rec/1' }] }));
    expect(await list.api.listRecordings(200)).toEqual([{ recordingId: 'rec/1' }]);
    expect(list.calls[0]?.url).toBe('http://api.test/coach/v1/recordings?status=pending&limit=200');

    const audio = apiWith(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    expect(await audio.api.recordingAudio('rec/1')).toEqual(new Uint8Array([1, 2, 3]));
    expect(audio.calls[0]).toMatchObject({ method: 'GET', url: 'http://api.test/coach/v1/recordings/rec%2F1/audio' });
  });

  it('posts the transcript and then the correction to the recording’s own paths', async () => {
    const transcript = apiWith(json(201, { stored: 'transcript' }));
    await transcript.api.postTranscript('rec/1', { text: 'ik ga' });
    expect(transcript.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://api.test/coach/v1/recordings/rec%2F1/transcript',
      body: JSON.stringify({ text: 'ik ga' }),
    });

    const correction = apiWith(json(201, { stored: 'correction' }));
    await correction.api.postRecordingCorrection('rec/1', { items: [{ kind: 'slip', original: 'eh' }] });
    expect(correction.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://api.test/coach/v1/recordings/rec%2F1/correction',
    });
  });

  it('says a second post is a 409 and a recording or its audio that is gone is a 404', async () => {
    for (const status of [404, 409]) {
      const { api } = apiWith(json(status, { error: { message: 'x' } }));
      expect(await api.postTranscript('r', { text: 'x' }).catch((e: unknown) => e)).toMatchObject({ status });
      expect(await api.recordingAudio('r').catch((e: unknown) => e)).toMatchObject({ status });
    }
  });
});
