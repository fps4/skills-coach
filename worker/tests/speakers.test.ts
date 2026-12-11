import { describe, expect, it } from 'vitest';
import { DeepgramSpeaker } from '../src/adapters/deepgram-speak.js';
import { ElevenLabsSpeaker } from '../src/adapters/elevenlabs-speak.js';
import { buildSpeaker, loadSpeaker } from '../src/adapters/speakers.js';
import { postedSeconds, wavSeconds, type SpeakFailure, type SpeakOutcome } from '../src/speak.js';
import { DEFAULT_SPEAK_PRICES, speakCost, speakPriceOf, speakPriceTable } from '../src/speak-prices.js';

/**
 * A WAV file of silence, generated here: a RIFF header and zeroed samples. The tests call no real service and carry
 * no voice. `dataSize` is what the header says, which a streaming service may leave at 0.
 */
function wav(seconds: number, sampleRate = 16_000, dataSize?: number): Uint8Array {
  const bytes = Math.round(seconds * sampleRate * 2);
  const out = new Uint8Array(44 + bytes);
  const view = new DataView(out.buffer);
  out.set(
    [...'RIFF'].map((c) => c.charCodeAt(0)),
    0,
  );
  view.setUint32(4, 36 + bytes, true);
  out.set(
    [...'WAVEfmt '].map((c) => c.charCodeAt(0)),
    8,
  );
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  out.set(
    [...'data'].map((c) => c.charCodeAt(0)),
    36,
  );
  view.setUint32(40, dataSize ?? bytes, true);
  return out;
}

// Not a key: an invented value, written so the secret scan reads it as the placeholder it is.
const KEY = 'replace-me-not-a-key';
const TEXT = 'Dat klinkt druk. Wat doe je het liefst op de bouwplaats?';

interface Seen {
  url: string;
  init: RequestInit;
}

function stub(respond: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const seen = { url: String(url), init: init ?? {} };
    calls.push(seen);
    return respond(seen);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const audioResponse = (audio: Uint8Array, status = 200, headers: Record<string, string> = {}) =>
  new Response(Buffer.from(audio), { status, headers: { 'content-type': 'audio/wav', ...headers } });

const failureOf = (outcome: SpeakOutcome): SpeakFailure => {
  if (outcome.ok) throw new Error('expected a failure');
  return outcome.failure;
};
const speechOf = (outcome: SpeakOutcome) => {
  if (!outcome.ok) throw new Error(`expected speech: ${outcome.failure.message}`);
  return outcome.speech;
};

const elevenlabs = (fetchImpl: typeof fetch, model = 'eleven_multilingual_v2') =>
  new ElevenLabsSpeaker(KEY, model, 'voice-1', { perThousandCharacters: 0.08 }, fetchImpl, 1000);
const deepgram = (fetchImpl: typeof fetch, model = 'aura-2-rhea-nl') =>
  new DeepgramSpeaker(KEY, model, { perThousandCharacters: 0.03 }, fetchImpl, 1000);

describe('the length of a WAV file', () => {
  it('is read from its header', () => {
    expect(wavSeconds(wav(3.5))).toBeCloseTo(3.5, 3);
    expect(wavSeconds(wav(2, 22_050))).toBeCloseTo(2, 3);
  });

  it('is read from the bytes when a streaming service left the data size at zero or at its maximum', () => {
    expect(wavSeconds(wav(2, 16_000, 0))).toBeCloseTo(2, 3);
    expect(wavSeconds(wav(2, 16_000, 0xffffffff))).toBeCloseTo(2, 3);
  });

  it('is undefined for what is not a WAV file or holds no audio', () => {
    expect(wavSeconds(new Uint8Array([1, 2, 3]))).toBeUndefined();
    expect(wavSeconds(new TextEncoder().encode('{"error":"nope"} and more words than a header'))).toBeUndefined();
    expect(wavSeconds(wav(0))).toBeUndefined();
  });

  it('is posted rounded up to a hundredth, never as nothing', () => {
    expect(postedSeconds(0.001)).toBe(0.01);
    expect(postedSeconds(3.5)).toBe(3.5);
  });
});

describe('ElevenLabs’ adapter', () => {
  it('asks for WAV in the voice named, and sends the text and the model and nothing else', async () => {
    const { calls, fetchImpl } = stub(() => audioResponse(wav(4)));
    const speech = speechOf(await elevenlabs(fetchImpl).speak({ text: TEXT, language: 'nl' }));

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice-1?output_format=wav_22050');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers).toMatchObject({ 'xi-api-key': KEY });
    // `eleven_multilingual_v2` takes no language_code: it reads the language from the text.
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ text: TEXT, model_id: 'eleven_multilingual_v2' });
    expect(speech).toMatchObject({
      mediaType: 'audio/wav',
      characters: TEXT.length,
      service: 'elevenlabs',
      model: 'eleven_multilingual_v2',
    });
    expect(speech.durationSeconds).toBeCloseTo(4, 2);
    expect(speech.audio.length).toBe(44 + 4 * 16_000 * 2);
  });

  it('names the language for a model that takes it', async () => {
    const { calls, fetchImpl } = stub(() => audioResponse(wav(1)));
    await elevenlabs(fetchImpl, 'eleven_flash_v2_5').speak({ text: TEXT, language: 'nl' });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      text: TEXT,
      model_id: 'eleven_flash_v2_5',
      language_code: 'nl',
    });
  });

  it('works the cost out of the price per thousand characters', async () => {
    const { fetchImpl } = stub(() => audioResponse(wav(1)));
    const speech = speechOf(await elevenlabs(fetchImpl).speak({ text: 'x'.repeat(500), language: 'nl' }));
    expect(speech.costUsd).toBe(0.04);
  });

  it('turns each refusal into a value that says retry or give-up, and never throws', async () => {
    const answer = (status: number, headers: Record<string, string> = {}) =>
      stub(() => new Response('{"detail":"no"}', { status, headers })).fetchImpl;
    const speak = (status: number, headers?: Record<string, string>) =>
      elevenlabs(answer(status, headers)).speak({ text: TEXT, language: 'nl' });

    expect(failureOf(await speak(429, { 'retry-after': '12' }))).toMatchObject({
      kind: 'retry',
      reason: 'rate-limited',
      retryAfterSeconds: 12,
    });
    expect(failureOf(await speak(503))).toMatchObject({ kind: 'retry', reason: 'server-error' });
    expect(failureOf(await speak(401))).toMatchObject({ kind: 'retry', reason: 'account' });
    expect(failureOf(await speak(402))).toMatchObject({ kind: 'retry', reason: 'account' });
    const rejected = failureOf(await speak(422));
    expect(rejected).toMatchObject({ kind: 'give-up', reason: 'rejected' });
    expect(rejected.message).toContain('this text');
  });

  it('turns a timeout and a network error into retry', async () => {
    const timeout = stub(() => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });
    expect(failureOf(await elevenlabs(timeout.fetchImpl).speak({ text: TEXT, language: 'nl' }))).toMatchObject({
      kind: 'retry',
      reason: 'timeout',
    });
    const down = stub(() => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    expect(failureOf(await elevenlabs(down.fetchImpl).speak({ text: TEXT, language: 'nl' }))).toMatchObject({
      kind: 'retry',
      reason: 'network',
    });
  });

  it('says retry when a 200 is not WAV audio', async () => {
    const { fetchImpl } = stub(() => new Response('<html>maintenance</html>', { status: 200 }));
    expect(failureOf(await elevenlabs(fetchImpl).speak({ text: TEXT, language: 'nl' }))).toMatchObject({
      kind: 'retry',
      reason: 'bad-response',
    });
  });

  it('scrubs the key and the text from what a service echoes back', async () => {
    const { fetchImpl } = stub(
      () => new Response(JSON.stringify({ detail: `bad request for ${KEY}: ${TEXT}` }), { status: 400 }),
    );
    const { message } = failureOf(await elevenlabs(fetchImpl).speak({ text: TEXT, language: 'nl' }));
    expect(message).not.toContain(KEY);
    expect(message).not.toContain('bouwplaats');
    expect(message).toContain('[key]');
    expect(message).toContain('[text]');
  });

  it('scrubs the key from a network error', async () => {
    const { fetchImpl } = stub(() => {
      throw new Error(`could not connect with ${KEY}`);
    });
    const { message } = failureOf(await elevenlabs(fetchImpl).speak({ text: TEXT, language: 'nl' }));
    expect(message).not.toContain(KEY);
  });
});

describe('Deepgram’s adapter', () => {
  it('asks for WAV from a Dutch voice, and sends the text and the key in the header', async () => {
    const { calls, fetchImpl } = stub(() => audioResponse(wav(5)));
    const speech = speechOf(await deepgram(fetchImpl).speak({ text: TEXT, language: 'nl' }));

    const url = new URL(calls[0]?.url ?? '');
    expect(url.origin + url.pathname).toBe('https://api.deepgram.com/v1/speak');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model: 'aura-2-rhea-nl',
      encoding: 'linear16',
      container: 'wav',
      sample_rate: '16000',
    });
    expect(calls[0]?.init.headers).toMatchObject({ authorization: `Token ${KEY}` });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ text: TEXT });
    expect(speech.durationSeconds).toBeCloseTo(5, 2);
    expect(speech).toMatchObject({ mediaType: 'audio/wav', service: 'deepgram', model: 'aura-2-rhea-nl' });
    expect(speech.costUsd).toBeCloseTo((TEXT.length * 0.03) / 1000, 6);
  });

  it('will not speak a language its voice is not in, and does not send anything', async () => {
    const { calls, fetchImpl } = stub(() => audioResponse(wav(1)));
    const failure = failureOf(await deepgram(fetchImpl, 'aura-2-thalia-en').speak({ text: TEXT, language: 'nl' }));
    expect(failure).toMatchObject({ kind: 'give-up', reason: 'rejected' });
    expect(calls).toHaveLength(0);
  });

  it('will not send a text past the service’s limit', async () => {
    const { calls, fetchImpl } = stub(() => audioResponse(wav(1)));
    const failure = failureOf(await deepgram(fetchImpl).speak({ text: 'x'.repeat(2001), language: 'nl' }));
    expect(failure.kind).toBe('give-up');
    expect(calls).toHaveLength(0);
  });

  it('turns a refusal into a value, and the key is not in it', async () => {
    const { fetchImpl } = stub(() => new Response(`Token ${KEY} is not valid`, { status: 401 }));
    const failure = failureOf(await deepgram(fetchImpl).speak({ text: TEXT, language: 'nl' }));
    expect(failure).toMatchObject({ kind: 'retry', reason: 'account' });
    expect(failure.message).not.toContain(KEY);
  });
});

describe('the price table for speech', () => {
  it('has defaults for the services’ models and prices an Aura-2 voice by the family’s key', () => {
    expect(speakPriceOf(DEFAULT_SPEAK_PRICES, 'elevenlabs', 'eleven_multilingual_v2')?.perThousandCharacters).toBe(
      0.08,
    );
    expect(speakPriceOf(DEFAULT_SPEAK_PRICES, 'deepgram', 'aura-2-rhea-nl')?.perThousandCharacters).toBe(0.03);
    expect(speakPriceOf(DEFAULT_SPEAK_PRICES, 'elevenlabs', 'eleven_v3')).toBeUndefined();
  });

  it('is laid over by WORKER_SPEECH_PRICES, and refuses what is not a price', () => {
    const table = speakPriceTable({
      WORKER_SPEECH_PRICES: '{"elevenlabs/eleven_v3":{"perThousandCharacters":0.1}}',
    });
    expect(speakPriceOf(table, 'elevenlabs', 'eleven_v3')?.perThousandCharacters).toBe(0.1);
    expect(() => speakPriceTable({ WORKER_SPEECH_PRICES: 'nope' })).toThrow('is not JSON');
    expect(() => speakPriceTable({ WORKER_SPEECH_PRICES: '[]' })).toThrow('is not an object');
    expect(() => speakPriceTable({ WORKER_SPEECH_PRICES: '{"a/b":{"perMinute":1}}' })).toThrow('perThousandCharacters');
    expect(() => speakPriceTable({ WORKER_SPEECH_PRICES: '{"a/b":{"perThousandCharacters":-1}}' })).toThrow(
      'non-negative',
    );
  });

  it('rounds a cost to the millionth', () => {
    expect(speakCost({ perThousandCharacters: 0.03 }, 123)).toBe(0.00369);
  });
});

describe('choosing the speech adapter by configuration', () => {
  it('is none when WORKER_SPEECH is not set, or blank', () => {
    expect(loadSpeaker({})).toEqual({ kind: 'none' });
    expect(loadSpeaker({ WORKER_SPEECH: '  ' })).toEqual({ kind: 'none' });
  });

  it('builds the adapter named, with the key it holds by name', () => {
    const deepgramLoaded = loadSpeaker({ WORKER_SPEECH: 'Deepgram', DEEPGRAM_API_KEY: KEY });
    expect(deepgramLoaded).toMatchObject({ kind: 'ready', speaker: { service: 'deepgram', model: 'aura-2-rhea-nl' } });
    const elevenlabsLoaded = loadSpeaker({
      WORKER_SPEECH: 'elevenlabs',
      ELEVENLABS_API_KEY: KEY,
      WORKER_SPEECH_VOICE: 'voice-1',
      WORKER_SPEECH_MODEL: 'eleven_flash_v2_5',
    });
    expect(elevenlabsLoaded).toMatchObject({
      kind: 'ready',
      speaker: { service: 'elevenlabs', model: 'eleven_flash_v2_5' },
    });
  });

  it('says the one thing that is missing, and never a key', () => {
    expect(loadSpeaker({ WORKER_SPEECH: 'nope' })).toMatchObject({ kind: 'misconfigured' });
    expect(buildSpeaker('deepgram', {})).toEqual({ problem: 'DEEPGRAM_API_KEY is not set' });
    expect(buildSpeaker('elevenlabs', { ELEVENLABS_API_KEY: KEY })).toMatchObject({
      problem: expect.stringContaining('WORKER_SPEECH_VOICE') as string,
    });
    expect(
      buildSpeaker('elevenlabs', {
        ELEVENLABS_API_KEY: KEY,
        WORKER_SPEECH_VOICE: 'v',
        WORKER_SPEECH_MODEL: 'unpriced-1',
      }),
    ).toEqual({ problem: 'no price for elevenlabs/unpriced-1; add it to WORKER_SPEECH_PRICES' });
    expect(buildSpeaker('deepgram', { DEEPGRAM_API_KEY: KEY, WORKER_SPEECH_TIMEOUT_SECONDS: '0' })).toEqual({
      problem: 'WORKER_SPEECH_TIMEOUT_SECONDS is not a positive number',
    });
    expect(
      JSON.stringify(buildSpeaker('deepgram', { DEEPGRAM_API_KEY: KEY, WORKER_SPEECH_PRICES: '{' })),
    ).not.toContain(KEY);
  });

  it('reads only the key of the service named', () => {
    expect(loadSpeaker({ WORKER_SPEECH: 'deepgram', ELEVENLABS_API_KEY: KEY })).toMatchObject({
      kind: 'misconfigured',
      problem: 'DEEPGRAM_API_KEY is not set',
    });
  });
});
