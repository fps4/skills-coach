import { describe, expect, it } from 'vitest';
import {
  SPOKEN_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  type QueuedRecording,
  type QueuedWrittenAnswer,
} from '../src/correction.js';
import { ClaudeAnswerCorrector, CorrectionRefusedError, type ModelClient } from '../src/corrector.js';
import { DEFAULT_PRICES } from '../src/prices.js';

// Not a key: an invented value, written so the secret scan reads it as the placeholder it is.
const KEY = 'replace-me-not-a-key';

interface Sent {
  model: string;
  system: string;
  messages: { role: string; content: string }[];
}

/** A model that answers what it is told to, and keeps what it was sent. No call leaves the test. */
function modelAnswering(parsed: unknown, over: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const client = {
    beta: {
      messages: {
        parse: async (params: Sent) => {
          sent.push(params);
          return {
            stop_reason: 'end_turn',
            model: 'claude-haiku-5-5',
            parsed_output: parsed,
            usage: {
              input_tokens: 1000,
              output_tokens: 100,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
            ...over,
          };
        },
      },
    },
  } as unknown as ModelClient;
  return { client, sent };
}

const recording: QueuedRecording = {
  recordingId: 'rec-1',
  status: 'pending',
  createdAt: '2026-12-11T09:00:00.000Z',
  mediaType: 'audio/webm',
  bytes: 10,
  durationSeconds: 5,
  contentLanguage: 'nl',
  prompt: { text: 'Vertel wat je deed.', requirements: [] },
  article: null,
  fineCategories: [{ id: 'word-order.other', familyId: 'word-order', name: 'Other', implied: true }],
  profile: null,
  transcript: null,
  corrected: false,
  replied: false,
};

const written: QueuedWrittenAnswer = {
  answerId: 'a1',
  contentLanguage: 'nl',
  article: { title: 'De fiets', language: 'nl', text: 'Veel mensen fietsen.' },
  questions: [{ id: 'q1', prompt: 'Wat doen mensen?' }],
  answers: [{ questionId: 'q1', text: 'Ze fietsen.' }],
  fineCategories: recording.fineCategories,
  profile: null,
};

describe('the one corrector, for writing and for speech', () => {
  it('corrects a transcript with the spoken prompt, on the correction model, and prices the call', async () => {
    const { client, sent } = modelAnswering({
      items: [{ kind: 'slip', original: 'eh', corrected: '', category: '', why: '' }],
    });
    const corrector = new ClaudeAnswerCorrector(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, client);

    const { correction, usage } = await corrector.correctSpoken(recording, 'eh ik ga');

    expect(correction.items).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', system: SPOKEN_SYSTEM_PROMPT });
    expect(sent[0]?.messages[0]?.content).toContain('eh ik ga');
    expect(usage).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 1000,
      outputTokens: 100,
      audioSeconds: 0,
      costUsd: 0.0015,
    });
  });

  it('still corrects writing with the written prompt', async () => {
    const { client, sent } = modelAnswering({ mistakes: [] });
    await new ClaudeAnswerCorrector(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, client).correct(written);
    expect(sent[0]?.system).toBe(SYSTEM_PROMPT);
  });

  it('fails, to be retried, when the model declines a transcript or answers nothing usable', async () => {
    const declined = modelAnswering(null, { stop_reason: 'refusal' });
    await expect(
      new ClaudeAnswerCorrector(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, declined.client).correctSpoken(recording, 'x'),
    ).rejects.toBeInstanceOf(CorrectionRefusedError);
    const empty = modelAnswering(null);
    await expect(
      new ClaudeAnswerCorrector(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, empty.client).correctSpoken(recording, 'x'),
    ).rejects.toThrow('no correction in the response');
  });
});
