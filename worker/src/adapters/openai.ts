/**
 * OpenAI's transcription: `POST https://api.openai.com/v1/audio/transcriptions`, multipart.
 *
 * Read on 2026-12-11: platform.openai.com/docs/api-reference/audio/createTranscription and
 * platform.openai.com/docs/guides/speech-to-text. `gpt-transcribe` is the model the guide recommends.
 * The endpoint offers no setting that turns tidying off; the one lever is `prompt`, which the guide says
 * can preserve "punctuation, capitalization, and filler words" and which must match the audio's
 * language. So the prompt is Dutch and asks for what was said, mistakes included. Whether that keeps a
 * learner's mistakes is what the check measures; it is not assumed.
 *
 * Sent: `model`, `file`, `language=nl`, `prompt`, `response_format=json`. Nothing else.
 */
import { z } from 'zod';
import {
  baseType,
  fileNameFor,
  wordsOf,
  type TranscribeOutcome,
  type TranscribeRequest,
  type Transcriber,
} from '../transcribe.js';
import { transcribeCost, type TranscribePrice } from '../transcribe-prices.js';
import { DEFAULT_TIMEOUT_MS, secondsOf, send, unpriced, unreadable, type Fetch } from './http.js';

export const OPENAI_URL = 'https://api.openai.com/v1/audio/transcriptions';
export const OPENAI_DEFAULT_MODEL = 'gpt-transcribe';

/** Dutch, as the guide asks for the prompt to match the audio. It describes the task; it is no example of a learner. */
export const OPENAI_VERBATIM_PROMPT =
  'Schrijf letterlijk op wat er gezegd wordt, ook als de grammatica niet klopt. Houd herhalingen, valse starts en tussenwerpsels zoals uh, eh en ehm. Verbeter niets en laat niets weg.';

const answerSchema = z.object({
  text: z.string(),
  usage: z
    .union([
      z.object({
        type: z.literal('tokens'),
        input_tokens: z.number(),
        output_tokens: z.number(),
        input_token_details: z
          .object({ audio_tokens: z.number().optional(), text_tokens: z.number().optional() })
          .optional(),
      }),
      z.object({ type: z.literal('duration'), seconds: z.number() }),
    ])
    .optional(),
});

export class OpenAiTranscriber implements Transcriber {
  readonly service = 'openai';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly price: TranscribePrice,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  async transcribe(request: TranscribeRequest): Promise<TranscribeOutcome> {
    const form = new FormData();
    form.append('model', this.model);
    form.append(
      'file',
      new Blob([request.audio], { type: baseType(request.contentType) }),
      fileNameFor(request.contentType),
    );
    form.append('language', 'nl');
    form.append('prompt', OPENAI_VERBATIM_PROMPT);
    form.append('response_format', 'json');

    const sent = await send(
      this.fetchImpl,
      OPENAI_URL,
      { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body: form },
      this.timeoutMs,
      [this.apiKey],
    );
    if (!sent.ok) return sent.outcome;

    let body: unknown;
    try {
      body = await sent.response.json();
    } catch {
      return unreadable('not JSON');
    }
    const parsed = answerSchema.safeParse(body);
    if (!parsed.success) return unreadable('no `text`');
    const { text, usage } = parsed.data;

    const seconds = usage?.type === 'duration' ? usage.seconds : secondsOf(request.durationSeconds);
    const costUsd =
      usage?.type === 'tokens'
        ? transcribeCost(this.price, {
            seconds,
            audioInputTokens: usage.input_token_details?.audio_tokens ?? usage.input_tokens,
            textInputTokens: usage.input_token_details?.text_tokens ?? 0,
            outputTokens: usage.output_tokens,
          })
        : transcribeCost(this.price, { seconds });
    if (costUsd === undefined) {
      return unpriced(
        this.service,
        this.model,
        `the answer reports ${usage?.type ?? 'no usage'}, which the price does not cover`,
      );
    }
    return {
      ok: true,
      transcript: {
        text: text.trim(),
        words: wordsOf(text),
        seconds,
        costUsd,
        service: this.service,
        model: this.model,
      },
    };
  }
}
