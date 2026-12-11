/**
 * The proxy passes a body through as bytes, so a recording's audio arrives at the api as it was
 * recorded (US-0024). A body read as text would have its bytes mangled.
 *
 * The session and the api are stubs; what is under test is the request the api would receive.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/auth', () => ({ ensureToken: async () => 'token-1' }));
vi.mock('@/lib/api', () => ({ API_INTERNAL_URL: 'http://api.test' }));
vi.mock('@/lib/session', () => ({ AUTH_MODE: 'component-auth', DEV_TOKEN: 'dev' }));

import { POST } from './route';

const fetchSpy = vi.fn();

const context = (...path: string[]) => ({ params: Promise.resolve({ path }) });

describe('the proxy', () => {
  beforeEach(() => {
    fetchSpy.mockReset().mockResolvedValue(
      new Response(JSON.stringify({ recording: { recordingId: 'r1' } }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sends the bytes of a recording on unchanged, in its own type, with the query and the learner’s token', async () => {
    // Bytes that are not valid text: read as a string they would not come back the same.
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0xfe, 0x80, 0x00, 0xc3, 0x28]);
    const request = new NextRequest('http://web.test/api/v1/recordings?articleId=a1&questionId=q1&durationSeconds=4', {
      method: 'POST',
      headers: { 'content-type': 'audio/webm;codecs=opus' },
      body: audio,
    });

    const response = await POST(request, context('v1', 'recordings'));

    expect(response.status).toBe(201);
    const [target, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(target).toBe('http://api.test/api/v1/recordings?articleId=a1&questionId=q1&durationSeconds=4');
    expect(new Headers(init.headers).get('content-type')).toBe('audio/webm;codecs=opus');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token-1');
    expect(new Uint8Array(init.body as ArrayBuffer)).toEqual(audio);
  });

  it('still sends a JSON body on as it was', async () => {
    const request = new NextRequest('http://web.test/api/v1/lessons/l1/submissions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ ref: 'a', text: 'Ik ben blij — één!' }] }),
    });

    await POST(request, context('v1', 'lessons', 'l1', 'submissions'));

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(
      JSON.stringify({ answers: [{ ref: 'a', text: 'Ik ben blij — één!' }] }),
    );
  });

  it('does not proxy anything but the learner api', async () => {
    const request = new NextRequest('http://web.test/api/coach/v1/recordings', { method: 'POST', body: 'x' });
    const response = await POST(request, context('coach', 'v1', 'recordings'));
    expect(response.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
