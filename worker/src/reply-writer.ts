/**
 * The model call that writes the spoken reply: one request per recording, answered in `replySchema` (ADR-0035 §4
 * step 4, §6).
 *
 * Its own model (`WORKER_MODEL_REPLY`), the smallest current one until the task is shown to need more, and no
 * fallback to a larger one: a decline is a failure the loop retries with a wait. An answer that breaks the rules of a
 * reply (more than three sentences, no question or two) is told what was wrong and asked once more, as drills are;
 * the second is the last, and both calls are paid for and posted as the reply's cost.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { QueuedRecording, Usage } from './correction.js';
import { CorrectionRefusedError, type ModelClient } from './corrector.js';
import { costOf, type PriceTable } from './prices.js';
import { REPLY_SYSTEM_PROMPT, checkReply, reAsk, replySchema, replyUserMessage } from './reply.js';

/** The model's answer broke the rules of a reply twice. It names the rules, never the text. */
export class ReplyInvalidError extends Error {}

export interface WrittenReply {
  /** The text to speak, checked: at most three sentences, ending in one question. */
  text: string;
  usage: Usage;
}

export interface ReplyWriter {
  write(item: QueuedRecording, transcript: string): Promise<WrittenReply>;
}

type Turn = { role: 'user' | 'assistant'; content: string };

export class ClaudeReplyWriter implements ReplyWriter {
  private readonly client: ModelClient;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly prices: PriceTable,
    client?: ModelClient,
  ) {
    this.client = client ?? new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }

  async write(item: QueuedRecording, transcript: string): Promise<WrittenReply> {
    const messages: Turn[] = [{ role: 'user', content: replyUserMessage(item, transcript) }];
    let spent: Usage | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const answered = await this.ask(messages);
      spent = spent ? sum(spent, answered.usage) : answered.usage;
      const checked = checkReply(answered.text);
      if (checked.problems.length === 0) return { text: checked.text, usage: spent };
      if (attempt === 1) throw new ReplyInvalidError(`the reply broke its rules twice: ${checked.problems.join('; ')}`);
      messages.push(
        { role: 'assistant', content: JSON.stringify({ text: answered.text }) },
        { role: 'user', content: reAsk(checked.problems) },
      );
    }
    throw new ReplyInvalidError('no reply');
  }

  private async ask(messages: Turn[]): Promise<{ text: string; usage: Usage }> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 1_000,
      output_config: { format: betaZodOutputFormat(replySchema) },
      system: REPLY_SYSTEM_PROMPT,
      messages,
    });

    if (response.stop_reason === 'refusal') throw new CorrectionRefusedError('the model declined this reply');
    if (!response.parsed_output) throw new Error(`no reply in the response (stop_reason ${response.stop_reason})`);

    const inputTokens =
      response.usage.input_tokens +
      (response.usage.cache_creation_input_tokens ?? 0) +
      (response.usage.cache_read_input_tokens ?? 0);
    const outputTokens = response.usage.output_tokens;
    const model = response.model || this.model;
    return {
      text: response.parsed_output.text,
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

function sum(a: Usage, b: Usage): Usage {
  return {
    model: b.model,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    audioSeconds: 0,
    costUsd: Math.round((a.costUsd + b.costUsd) * 1_000_000) / 1_000_000,
  };
}
