import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSCRIBE_PRICES,
  transcribeCost,
  transcribePriceOf,
  transcribePriceTable,
} from '../src/transcribe-prices.js';

describe('what a transcription costs', () => {
  it('works a per-minute price out from the seconds of audio', () => {
    const price = DEFAULT_TRANSCRIBE_PRICES['deepgram/nova-3']!;
    expect(transcribeCost(price, { seconds: 60 })).toBe(0.0043);
    expect(transcribeCost(price, { seconds: 30 })).toBeCloseTo(0.00215, 6);
    expect(transcribeCost(DEFAULT_TRANSCRIBE_PRICES['elevenlabs/scribe_v2']!, { seconds: 3600 })).toBe(0.2);
  });

  it('works a per-token price out from the tokens, the text rate falling back to the audio rate', () => {
    const price = { audioInputPerMTok: 2, outputPerMTok: 10 };
    expect(transcribeCost(price, { seconds: 5, audioInputTokens: 1_000_000, outputTokens: 0 })).toBe(2);
    expect(
      transcribeCost(price, { seconds: 5, audioInputTokens: 0, textInputTokens: 500_000, outputTokens: 100_000 }),
    ).toBe(2);
    expect(
      transcribeCost(
        { ...price, textInputPerMTok: 1 },
        { seconds: 5, audioInputTokens: 0, textInputTokens: 500_000, outputTokens: 0 },
      ),
    ).toBe(0.5);
  });

  it('cannot price a call whose usage the price does not cover, rather than call it free', () => {
    expect(transcribeCost({ audioInputPerMTok: 2, outputPerMTok: 10 }, { seconds: 12 })).toBeUndefined();
  });

  it('holds a default only for a price read from the service’s own list', () => {
    expect(Object.keys(DEFAULT_TRANSCRIBE_PRICES).sort()).toEqual([
      'deepgram/nova-3',
      'elevenlabs/scribe_v2',
      'elevenlabs/scribe_v3',
    ]);
    expect(transcribePriceOf(transcribePriceTable({}), 'openai', 'gpt-transcribe')).toBeUndefined();
  });

  it('lets WORKER_TRANSCRIBE_PRICES replace a price or add a model, without a release', () => {
    const table = transcribePriceTable({
      WORKER_TRANSCRIBE_PRICES:
        '{"deepgram/nova-3":{"perMinute":0.01},"openai/gpt-transcribe":{"audioInputPerMTok":3,"outputPerMTok":12}}',
    });
    expect(transcribePriceOf(table, 'deepgram', 'nova-3')).toEqual({ perMinute: 0.01 });
    expect(transcribePriceOf(table, 'openai', 'gpt-transcribe')).toEqual({ audioInputPerMTok: 3, outputPerMTok: 12 });
    expect(transcribePriceOf(table, 'elevenlabs', 'scribe_v2')).toEqual(
      DEFAULT_TRANSCRIBE_PRICES['elevenlabs/scribe_v2'],
    );
  });

  it('prices a dated release of a model like the model', () => {
    expect(transcribePriceOf(transcribePriceTable({}), 'deepgram', 'nova-3-2026-01-01')).toEqual({ perMinute: 0.0043 });
  });

  it('refuses a price it cannot read', () => {
    expect(() => transcribePriceTable({ WORKER_TRANSCRIBE_PRICES: 'nope' })).toThrow(/not JSON/);
    expect(() => transcribePriceTable({ WORKER_TRANSCRIBE_PRICES: '[]' })).toThrow(/not an object/);
    expect(() => transcribePriceTable({ WORKER_TRANSCRIBE_PRICES: '{"x/y":{"perMinute":-1}}' })).toThrow(
      /non-negative/,
    );
    expect(() => transcribePriceTable({ WORKER_TRANSCRIBE_PRICES: '{"x/y":{"audioInputPerMTok":1}}' })).toThrow(/x\/y/);
  });
});
