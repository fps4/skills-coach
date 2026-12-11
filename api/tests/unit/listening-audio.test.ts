/**
 * The audio of a listening text: asked for once, kept, asked for again only when the wording changes
 * (US-0028, ADR-0035 §1, §4). Pure rules; the service stores and the routes serve. Invented content only
 * (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import {
  LISTENING_AUDIO_MAX_BYTES,
  audioStatusOf,
  checkListeningAudio,
  decideOnLoad,
  spokenTextOf,
  wordingDigest,
} from '../../src/domain/listening-audio.js';

const bodies = [
  { language: 'en', title: 'A text', body: 'This is a text to listen to.' },
  { language: 'nl', title: 'Een tekst', body: 'Dit is een tekst om naar te luisteren.' },
];

describe('the text that is spoken', () => {
  it("is the body in the skill's content language, with that language named", () => {
    expect(spokenTextOf(bodies, 'nl')).toEqual({ language: 'nl', text: 'Dit is een tekst om naar te luisteren.' });
  });

  it("falls back to the first variant when the skill's language has none", () => {
    expect(spokenTextOf(bodies, 'de')).toEqual({ language: 'en', text: 'This is a text to listen to.' });
  });

  it('is nothing when the article has no variant', () => {
    expect(spokenTextOf([], 'nl')).toBeNull();
  });
});

describe('the digest of the wording', () => {
  it('is the same for the same language and words, and differs when either changes', () => {
    const base = wordingDigest({ language: 'nl', text: 'Een tekst.' });
    expect(wordingDigest({ language: 'nl', text: 'Een tekst.' })).toBe(base);
    expect(wordingDigest({ language: 'nl', text: 'Een andere tekst.' })).not.toBe(base);
    expect(wordingDigest({ language: 'en', text: 'Een tekst.' })).not.toBe(base);
  });

  it('is a sha-256 of the wording alone, so it names no learner', () => {
    expect(wordingDigest({ language: 'nl', text: 'x' })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('what a load does about the audio', () => {
  const state = (ready: string | null, pending: string | null) => ({ ready, pending });

  it('queues one request for a listening text that has none', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'a', ...state(null, null) })).toEqual({
      queue: true,
      dropPending: false,
      clear: false,
    });
  });

  it('queues nothing when the same wording is already waiting', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'a', ...state(null, 'a') })).toMatchObject({ queue: false });
  });

  it('queues nothing when the same wording already has its audio', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'a', ...state('a', null) })).toMatchObject({ queue: false });
  });

  it('queues one for changed wording, keeping the old audio until the new arrives', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'b', ...state('a', null) })).toEqual({
      queue: true,
      dropPending: false,
      clear: false,
    });
  });

  it('replaces a waiting request whose wording changed again', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'c', ...state('a', 'b') })).toEqual({
      queue: true,
      dropPending: true,
      clear: false,
    });
  });

  it('drops the waiting request when the wording goes back to what already has audio', () => {
    expect(decideOnLoad({ mode: 'listen', digest: 'a', ...state('a', 'b') })).toEqual({
      queue: false,
      dropPending: true,
      clear: false,
    });
  });

  it('clears everything when the text is no longer a listening text', () => {
    expect(decideOnLoad({ mode: 'read', digest: null, ...state('a', 'b') })).toEqual({
      queue: false,
      dropPending: false,
      clear: true,
    });
  });
});

describe('what a learner is told of the audio', () => {
  it('is nothing for a reading text', () => {
    expect(audioStatusOf('read', { ready: false })).toBeUndefined();
  });

  it('is "preparing" for a listening text whose audio has not arrived, and "ready" once it has', () => {
    expect(audioStatusOf('listen', { ready: false })).toBe('preparing');
    expect(audioStatusOf('listen', { ready: true })).toBe('ready');
  });
});

describe('the audio that is posted', () => {
  it('accepts the types and the size a recording may be', () => {
    expect(checkListeningAudio({ mediaType: 'audio/mpeg', bytes: 1000 })).toEqual([]);
    expect(checkListeningAudio({ mediaType: 'audio/ogg', bytes: LISTENING_AUDIO_MAX_BYTES })).toEqual([]);
  });

  it('refuses another type, no audio and too much audio, each by name', () => {
    expect(checkListeningAudio({ mediaType: 'text/plain', bytes: 10 })).toHaveLength(1);
    expect(checkListeningAudio({ mediaType: null, bytes: 10 })).toHaveLength(1);
    expect(checkListeningAudio({ mediaType: 'audio/mpeg', bytes: 0 })).toHaveLength(1);
    expect(checkListeningAudio({ mediaType: 'audio/mpeg', bytes: LISTENING_AUDIO_MAX_BYTES + 1 })).toHaveLength(1);
  });
});
