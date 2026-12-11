/**
 * Where a recording stands, and how a length reads (ADR-0035 §11). Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import { formatLength, isAwaitingAnalysis, ownAudioPath, recordingState, replyAudioPath } from './recordings';
import { LATE_AFTER_MS } from './written-answers';
import type { Recording } from './types';

const MADE = '2026-01-05T10:00:00.000Z';
const at = (offsetMs: number) => new Date(MADE).getTime() + offsetMs;

const recording = (overrides: Partial<Recording> = {}): Recording => ({
  recordingId: 'r1',
  prompt: { kind: 'article', articleId: 'a1', questionId: 'q1' },
  status: 'pending',
  mediaType: 'audio/webm',
  bytes: 1000,
  durationSeconds: 42,
  createdAt: MADE,
  analysedAt: null,
  audioKept: true,
  keptUntil: '2026-04-05T10:00:00.000Z',
  audioDeletedAt: null,
  waitsForWeeklyLimit: false,
  transcript: null,
  correction: null,
  reply: null,
  ...overrides,
});

describe('recordingState', () => {
  it('is waiting while it has been pending for less than ten minutes', () => {
    expect(recordingState(recording(), at(LATE_AFTER_MS - 1))).toBe('waiting');
  });

  it('is late once it has been pending for ten minutes', () => {
    expect(recordingState(recording(), at(LATE_AFTER_MS))).toBe('late');
  });

  it('is held for the weekly limit, not late, however long it has waited', () => {
    expect(recordingState(recording({ waitsForWeeklyLimit: true }), at(45 * 60 * 1000))).toBe('weekly-limit');
  });

  it('is analysed once the reply has come, however long ago it was made', () => {
    expect(recordingState(recording({ status: 'analysed' }), at(24 * 60 * 60 * 1000))).toBe('analysed');
  });
});

describe('isAwaitingAnalysis', () => {
  it('is true while pending and false once analysed', () => {
    expect(isAwaitingAnalysis(recording())).toBe(true);
    expect(isAwaitingAnalysis(recording({ status: 'analysed' }))).toBe(false);
  });
});

describe('the audio paths', () => {
  it('name the learner’s own audio and the reply’s under the proxied api', () => {
    expect(ownAudioPath('r 1')).toBe('/v1/recordings/r%201/audio');
    expect(replyAudioPath('r1')).toBe('/v1/recordings/r1/reply/audio');
  });
});

describe('formatLength', () => {
  it('reads minutes and seconds, with the seconds padded', () => {
    expect(formatLength(42)).toBe('0:42');
    expect(formatLength(245)).toBe('4:05');
    expect(formatLength(300)).toBe('5:00');
  });
});
