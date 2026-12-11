/**
 * A learner's recorded answer: what may be stored, and how long its audio is kept (ADR-0035 §4, §9).
 *
 * Pure rules, with a clock that is passed in. Invented values only (ADR-0006): no test here holds a
 * voice, only counts of bytes.
 */

import { describe, expect, it } from 'vitest';
import { postReplySchema, postSpokenCorrectionSchema, postTranscriptSchema } from '../../src/domain/schemas.js';
import {
  MAX_RECORDING_BYTES,
  MAX_RECORDING_SECONDS,
  MAX_REPLY_BYTES,
  MAX_REPLY_SECONDS,
  RETENTION_DAYS,
  checkReplyAudio,
  splitSpokenItems,
  checkKeptAudio,
  unanalysedCutoff,
  unanalysedKeepUntil,
  checkRecording,
  isAudioDue,
  keepUntil,
  mediaTypeOf,
  retentionCutoff,
} from '../../src/domain/recordings.js';

const DAY = 24 * 60 * 60 * 1000;

describe('mediaTypeOf', () => {
  it('reads the type without its parameters and in lower case', () => {
    expect(mediaTypeOf('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(mediaTypeOf('Audio/OGG; codecs=opus')).toBe('audio/ogg');
  });

  it('reads nothing from a missing header', () => {
    expect(mediaTypeOf(undefined)).toBeNull();
    expect(mediaTypeOf('')).toBeNull();
  });
});

describe('checkRecording', () => {
  const fine = { mediaType: 'audio/webm', bytes: 4_000, durationSeconds: 12 };

  it('accepts the audio types a browser records in', () => {
    for (const mediaType of ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav']) {
      expect(checkRecording({ ...fine, mediaType }), mediaType).toEqual([]);
    }
  });

  it('refuses another media type', () => {
    for (const mediaType of ['application/json', 'text/plain', 'image/png', 'video/mp4', null]) {
      expect(checkRecording({ ...fine, mediaType }).length, String(mediaType)).toBeGreaterThan(0);
    }
  });

  it('accepts exactly ten megabytes and refuses one byte more', () => {
    expect(MAX_RECORDING_BYTES).toBe(10 * 1024 * 1024);
    expect(checkRecording({ ...fine, bytes: MAX_RECORDING_BYTES })).toEqual([]);
    expect(checkRecording({ ...fine, bytes: MAX_RECORDING_BYTES + 1 })).toHaveLength(1);
  });

  it('refuses no audio at all', () => {
    expect(checkRecording({ ...fine, bytes: 0 })).toHaveLength(1);
  });

  it('accepts exactly five minutes and refuses a moment more', () => {
    expect(MAX_RECORDING_SECONDS).toBe(300);
    expect(checkRecording({ ...fine, durationSeconds: 300 })).toEqual([]);
    expect(checkRecording({ ...fine, durationSeconds: 300.5 })).toHaveLength(1);
  });

  it('refuses a duration that is not a positive number', () => {
    for (const durationSeconds of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(checkRecording({ ...fine, durationSeconds }).length, String(durationSeconds)).toBeGreaterThan(0);
    }
  });

  it('names every rule broken, not only the first', () => {
    expect(checkRecording({ mediaType: 'text/plain', bytes: 0, durationSeconds: 900 })).toHaveLength(3);
  });
});

describe('how long the audio is kept', () => {
  const analysedAt = new Date('2026-03-01T10:00:00Z');

  it('keeps it thirty days after the analysis', () => {
    expect(RETENTION_DAYS).toBe(30);
    expect(keepUntil(analysedAt)).toEqual(new Date(analysedAt.getTime() + 30 * DAY));
  });

  it('is not due the moment before thirty days, and is due at thirty', () => {
    expect(isAudioDue(analysedAt, new Date(analysedAt.getTime() + 30 * DAY - 1))).toBe(false);
    expect(isAudioDue(analysedAt, new Date(analysedAt.getTime() + 30 * DAY))).toBe(true);
  });

  it('is never due for a recording that has not been analysed', () => {
    expect(isAudioDue(undefined, new Date('2030-01-01T00:00:00Z'))).toBe(false);
  });

  it('draws the cut-off thirty days back from now', () => {
    const now = new Date('2026-04-15T00:00:00Z');
    expect(retentionCutoff(now)).toEqual(new Date(now.getTime() - 30 * DAY));
  });
});

describe('the backstop for a recording never analysed', () => {
  it('counts the days from when it was made', () => {
    const madeAt = new Date('2026-03-01T10:00:00Z');
    expect(unanalysedKeepUntil(madeAt, 90)).toEqual(new Date(madeAt.getTime() + 90 * DAY));
    expect(unanalysedCutoff(new Date('2026-06-01T00:00:00Z'), 90)).toEqual(
      new Date(new Date('2026-06-01T00:00:00Z').getTime() - 90 * DAY),
    );
  });
});

describe('how much audio one learner may hold', () => {
  const limit = { maxCount: 3, maxBytes: 1000 };

  it('lets a recording in while both the count and the bytes fit', () => {
    expect(checkKeptAudio({ count: 2, bytes: 600 }, 400, limit)).toBeNull();
  });

  it('refuses at the count, saying why and when it clears', () => {
    const reason = checkKeptAudio({ count: 3, bytes: 10 }, 10, limit);
    expect(reason).toContain('3 recordings');
    expect(reason).toContain('30 days after it is analysed');
  });

  it('refuses at the bytes', () => {
    expect(checkKeptAudio({ count: 1, bytes: 600 }, 401, limit)).toContain('past the most');
  });
});

describe('what a spoken correction is made of', () => {
  const mistake = {
    kind: 'mistake' as const,
    original: 'Ik weet dat zij is thuis',
    corrected: 'Ik weet dat zij thuis is',
    categories: ['verb-last'],
  };
  const slip = { kind: 'slip' as const, original: 'ik ik wil, eh, ik wil graag' };

  it('sets a slip apart from a mistake, so only the mistakes are counted', () => {
    const { mistakes, slips } = splitSpokenItems([mistake, slip, mistake]);
    expect(mistakes).toHaveLength(2);
    expect(slips).toEqual([slip]);
  });

  it('hands a mistake on in the shape a written correction counts, without its kind', () => {
    const { mistakes } = splitSpokenItems([mistake]);
    expect(mistakes[0]).toEqual({
      original: mistake.original,
      corrected: mistake.corrected,
      categories: ['verb-last'],
    });
  });

  it('reads a mistake with a fine category and a slip with none', () => {
    const parsed = postSpokenCorrectionSchema.parse({ items: [mistake, slip], note: 'Goed gesproken.' });
    expect(parsed.items.map((item) => item.kind)).toEqual(['mistake', 'slip']);
  });

  it('refuses a mistake with no category', () => {
    expect(postSpokenCorrectionSchema.safeParse({ items: [{ ...mistake, categories: [] }] }).success).toBe(false);
  });

  it('refuses a slip that names a category, because a slip is counted nowhere', () => {
    expect(postSpokenCorrectionSchema.safeParse({ items: [{ ...slip, categories: ['verb-last'] }] }).success).toBe(
      false,
    );
  });

  it('refuses an item that says neither', () => {
    expect(postSpokenCorrectionSchema.safeParse({ items: [{ original: 'a', corrected: 'b' }] }).success).toBe(false);
  });
});

describe('the transcript of a recording', () => {
  it('is its words, and may carry what its transcription cost', () => {
    const parsed = postTranscriptSchema.parse({
      text: ' Ik ga morgen naar de winkel. ',
      usage: { model: 'model-x', audioSeconds: 12, costUsd: 0.001 },
    });
    expect(parsed.text).toBe('Ik ga morgen naar de winkel.');
    expect(parsed.usage?.audioSeconds).toBe(12);
  });

  it('is refused empty', () => {
    expect(postTranscriptSchema.safeParse({ text: '   ' }).success).toBe(false);
  });
});

describe('the spoken reply to a recording', () => {
  const reply = {
    text: 'Dat klinkt goed. Wat ga je daar kopen?',
    audio: Buffer.from([1, 2, 3, 4]).toString('base64'),
    mediaType: 'audio/mpeg',
    durationSeconds: 6,
  };

  it('is a text and, with it, its audio', () => {
    expect(postReplySchema.parse(reply)).toMatchObject({ mediaType: 'audio/mpeg', durationSeconds: 6 });
  });

  it('lasts at most a minute', () => {
    expect(MAX_REPLY_SECONDS).toBe(60);
    expect(postReplySchema.safeParse({ ...reply, durationSeconds: 60 }).success).toBe(true);
    expect(postReplySchema.safeParse({ ...reply, durationSeconds: 60.5 }).success).toBe(false);
    expect(postReplySchema.safeParse({ ...reply, durationSeconds: 0 }).success).toBe(false);
  });

  it('is refused with no text, with audio that is not base64 and with a type that is not audio', () => {
    expect(postReplySchema.safeParse({ ...reply, text: ' ' }).success).toBe(false);
    expect(postReplySchema.safeParse({ ...reply, audio: 'not base64!' }).success).toBe(false);
    expect(postReplySchema.safeParse({ ...reply, mediaType: 'text/plain' }).success).toBe(false);
  });

  it('may be a text alone: no audio, no type and no length', () => {
    const parsed = postReplySchema.parse({ text: reply.text });
    expect(parsed).toEqual({ text: reply.text });
    expect(postReplySchema.safeParse({ text: reply.text, usage: undefined }).success).toBe(true);
  });

  it('names the audio fields that are missing when only some of them are sent', () => {
    const { audio, mediaType, durationSeconds, ...textOnly } = reply;
    const missing = (body: Record<string, unknown>) => {
      const result = postReplySchema.safeParse(body);
      if (result.success) return null;
      return result.error.issues.map((issue) => issue.path.join('.')).sort();
    };
    expect(missing({ ...textOnly, audio })).toEqual(['durationSeconds', 'mediaType']);
    expect(missing({ ...textOnly, mediaType })).toEqual(['audio', 'durationSeconds']);
    expect(missing({ ...textOnly, durationSeconds })).toEqual(['audio', 'mediaType']);
    expect(missing({ ...textOnly, audio, mediaType })).toEqual(['durationSeconds']);
    const named = postReplySchema.safeParse({ ...textOnly, audio });
    expect(!named.success && named.error.issues[0]?.message).toMatch(/durationSeconds/);
  });

  it('weighs at most what a minute of speech needs', () => {
    expect(checkReplyAudio(1_000)).toEqual([]);
    expect(checkReplyAudio(0)).toHaveLength(1);
    expect(checkReplyAudio(MAX_REPLY_BYTES)).toEqual([]);
    expect(checkReplyAudio(MAX_REPLY_BYTES + 1)).toHaveLength(1);
  });
});
