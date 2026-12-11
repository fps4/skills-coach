import { describe, expect, it } from 'vitest';
import type { QueuedRecording } from '../src/correction.js';
import { CorrectionRefusedError, type ModelClient } from '../src/corrector.js';
import { DEFAULT_PRICES } from '../src/prices.js';
import { REPLY_SYSTEM_PROMPT } from '../src/reply.js';
import { ClaudeReplyWriter, ReplyInvalidError } from '../src/reply-writer.js';

// Not a key: an invented value, written so the secret scan reads it as the placeholder it is.
const KEY = 'replace-me-not-a-key';

interface Sent {
  model: string;
  system: string;
  max_tokens: number;
  messages: { role: string; content: string }[];
}

/** A model that answers what it is told to, in turn, and keeps what it was sent. No call leaves the test. */
function modelAnswering(answers: (unknown | Record<string, unknown>)[], over: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  let at = 0;
  const client = {
    beta: {
      messages: {
        parse: async (params: Sent) => {
          sent.push({ ...params, messages: params.messages.map((m) => ({ ...m })) });
          const parsed = answers[Math.min(at, answers.length - 1)];
          at += 1;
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
  fineCategories: [],
  profile: { domain: 'bouw' },
  transcript: null,
  corrected: true,
  replied: false,
};

const GOOD = { text: 'Dat klinkt druk. Wat deed je daarna?' };

describe('the model that writes the reply', () => {
  it('asks the reply’s model with the reply prompt, prices the call, and returns the text', async () => {
    const { client, sent } = modelAnswering([GOOD]);
    const writer = new ClaudeReplyWriter(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, client);

    const written = await writer.write(recording, 'ik werkte op de bouwplaats');

    expect(written.text).toBe('Dat klinkt druk. Wat deed je daarna?');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', system: REPLY_SYSTEM_PROMPT });
    expect(sent[0]?.messages).toHaveLength(1);
    expect(sent[0]?.messages[0]?.content).toContain('ik werkte op de bouwplaats');
    expect(written.usage).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 1000,
      outputTokens: 100,
      audioSeconds: 0,
      costUsd: 0.0015,
    });
  });

  it('tells the model what was wrong when its reply breaks a rule, asks once more, and pays for both', async () => {
    const { client, sent } = modelAnswering([{ text: 'Een. Twee. Drie. Wat vier?' }, GOOD]);
    const written = await new ClaudeReplyWriter(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, client).write(recording, 'x');

    expect(written.text).toBe(GOOD.text);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(sent[1]?.messages[2]?.content).toContain('4 sentences');
    expect(written.usage).toMatchObject({ inputTokens: 2000, outputTokens: 200, costUsd: 0.003 });
  });

  it('gives up after a second reply that breaks the rules, naming the rules and not the text', async () => {
    const { client, sent } = modelAnswering([{ text: 'Geen vraag hier.' }]);
    const writer = new ClaudeReplyWriter(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, client);
    const error = await writer.write(recording, 'x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReplyInvalidError);
    expect((error as Error).message).toContain('one question');
    expect((error as Error).message).not.toContain('Geen vraag');
    expect(sent).toHaveLength(2);
  });

  it('treats a decline as a refusal and an empty answer as an error', async () => {
    const declined = modelAnswering([undefined], { stop_reason: 'refusal' });
    await expect(
      new ClaudeReplyWriter(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, declined.client).write(recording, 'x'),
    ).rejects.toBeInstanceOf(CorrectionRefusedError);
    const empty = modelAnswering([undefined]);
    await expect(
      new ClaudeReplyWriter(KEY, 'claude-haiku-5-5', DEFAULT_PRICES, empty.client).write(recording, 'x'),
    ).rejects.toThrow('no reply in the response');
  });

  it('will not price a model it has no price for', async () => {
    const { client } = modelAnswering([GOOD], { model: 'claude-unknown-9' });
    await expect(
      new ClaudeReplyWriter(KEY, 'claude-unknown-9', DEFAULT_PRICES, client).write(recording, 'x'),
    ).rejects.toThrow('no price for model');
  });
});
