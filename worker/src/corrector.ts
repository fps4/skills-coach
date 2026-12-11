/**
 * The model call that corrects a written answer: one request per answer, answered in
 * `answerCorrectionSchema` (ADR-0035 §1, §6).
 *
 * The task's own model, the smallest that does it. No fallback to a larger model: a decline is a
 * failure the loop retries with a wait, and the cost posted is that of the model that answered.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { costOf, type PriceTable } from './prices.js';
import {
  SYSTEM_PROMPT,
  answerCorrectionSchema,
  userMessage,
  type AnswerCorrection,
  type QueuedWrittenAnswer,
  type Usage,
} from './correction.js';

export class CorrectionRefusedError extends Error {}

export interface AnswerCorrector {
  correct(item: QueuedWrittenAnswer): Promise<{ correction: AnswerCorrection; usage: Usage }>;
}

export class ClaudeAnswerCorrector implements AnswerCorrector {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly prices: PriceTable,
  ) {
    this.client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }

  async correct(item: QueuedWrittenAnswer): Promise<{ correction: AnswerCorrection; usage: Usage }> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 8_000,
      output_config: { format: betaZodOutputFormat(answerCorrectionSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMessage(item) }],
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
      correction: response.parsed_output,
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
