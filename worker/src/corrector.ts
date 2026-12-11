/**
 * The model call that corrects a written answer or a spoken one: one request per piece, answered in
 * `answerCorrectionSchema` or `spokenCorrectionSchema` (ADR-0035 §1, §4, §6).
 *
 * One corrector for both, told which it has: the same model, the same call, the same cost worked out the
 * same way; only the prompt and the shape of the answer differ. The task's own model, the smallest that
 * does it. No fallback to a larger model: a decline is a failure the loop retries with a wait, and the cost
 * posted is that of the model that answered.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { costOf, type PriceTable } from './prices.js';
import {
  SPOKEN_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  answerCorrectionSchema,
  spokenCorrectionSchema,
  spokenUserMessage,
  userMessage,
  type AnswerCorrection,
  type QueuedRecording,
  type QueuedWrittenAnswer,
  type SpokenCorrection,
  type Usage,
} from './correction.js';

export class CorrectionRefusedError extends Error {}

export interface AnswerCorrector {
  correct(item: QueuedWrittenAnswer): Promise<{ correction: AnswerCorrection; usage: Usage }>;
}

/** The same corrector, for a transcript: `transcript` is what the learner said, as posted. */
export interface SpokenCorrector {
  correctSpoken(item: QueuedRecording, transcript: string): Promise<{ correction: SpokenCorrection; usage: Usage }>;
}

/** The part of the SDK's client the corrector uses, so a test can stand a model in for it. */
export type ModelClient = Pick<Anthropic, 'beta'>;

export class ClaudeAnswerCorrector implements AnswerCorrector, SpokenCorrector {
  private readonly client: ModelClient;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly prices: PriceTable,
    client?: ModelClient,
  ) {
    this.client = client ?? new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }

  correct(item: QueuedWrittenAnswer): Promise<{ correction: AnswerCorrection; usage: Usage }> {
    return this.ask(SYSTEM_PROMPT, userMessage(item), answerCorrectionSchema);
  }

  correctSpoken(item: QueuedRecording, transcript: string): Promise<{ correction: SpokenCorrection; usage: Usage }> {
    return this.ask(SPOKEN_SYSTEM_PROMPT, spokenUserMessage(item, transcript), spokenCorrectionSchema);
  }

  private async ask<T extends z.ZodType>(
    system: string,
    user: string,
    schema: T,
  ): Promise<{ correction: z.infer<T>; usage: Usage }> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 8_000,
      output_config: { format: betaZodOutputFormat(schema) },
      system,
      messages: [{ role: 'user', content: user }],
    });

    if (response.stop_reason === 'refusal') throw new CorrectionRefusedError('the model declined this answer');
    if (!response.parsed_output) {
      throw new Error(`no correction in the response (stop_reason ${response.stop_reason})`);
    }

    const inputTokens =
      response.usage.input_tokens +
      (response.usage.cache_creation_input_tokens ?? 0) +
      (response.usage.cache_read_input_tokens ?? 0);
    const outputTokens = response.usage.output_tokens;
    const model = response.model || this.model;
    return {
      correction: response.parsed_output as z.infer<T>,
      usage: {
        model,
        inputTokens,
        outputTokens,
        audioSeconds: 0,
        costUsd: costOf(this.prices, model, inputTokens, outputTokens),
      },
    };
  }
}
