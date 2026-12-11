/**
 * The model calls that write the drills of a request: one to write them, and — only when some break
 * their form's rule — one more to write the missing ones (ADR-0036 §5, ADR-0035 §6).
 *
 * The task's own model, the smallest that does it, with no fallback to a larger one. The cost posted is
 * that of every call made for the request, so a request that took two calls is priced as two.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { Usage } from './correction.js';
import {
  SYSTEM_PROMPT,
  complete,
  emptySet,
  modelDrillsSchema,
  needed,
  repairMessage,
  take,
  userMessage,
  type DrillPost,
  type ModelDrills,
  type QueuedDrillRequest,
} from './drills.js';
import { costOf, type PriceTable } from './prices.js';

export class DrillsRefusedError extends Error {}

/** The model could not be brought to write six drills that fit their forms, after being asked again once. */
export class DrillsInvalidError extends Error {
  constructor(readonly problems: string[]) {
    super(`fewer than six sound drills after asking again: ${problems.slice(0, 3).join('; ')}`);
  }
}

export interface DrillWriter {
  /** `refusal` is the api's message when it refused a post made for this request: the set is written again with it. */
  write(request: QueuedDrillRequest, refusal?: string): Promise<{ drills: DrillPost[]; usage: Usage }>;
}

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** What one call to the model gave back. */
export interface Asked {
  drills: ModelDrills;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** The one place a model is called for drills: a conversation in, drills and their tokens out. */
export interface DrillModel {
  ask(turns: Turn[]): Promise<Asked>;
}

export class ClaudeDrillModel implements DrillModel {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
  ) {
    this.client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }

  async ask(turns: Turn[]): Promise<Asked> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 8_000,
      output_config: { format: betaZodOutputFormat(modelDrillsSchema) },
      system: SYSTEM_PROMPT,
      messages: turns,
    });

    if (response.stop_reason === 'refusal') throw new DrillsRefusedError('the model declined this request');
    if (!response.parsed_output) {
      throw new Error(`no drills in the response (stop_reason ${response.stop_reason})`);
    }
    return {
      drills: response.parsed_output,
      model: response.model || this.model,
      inputTokens:
        response.usage.input_tokens +
        (response.usage.cache_creation_input_tokens ?? 0) +
        (response.usage.cache_read_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
    };
  }
}

/**
 * Writes the drills of a request: asks once, checks every drill against its form's rule, and when
 * six sound ones are not there asks once more — for the missing ones, with the rules they broke. A
 * sound drill beyond the six stands in for a broken one. When six are still not there it throws, and the
 * request waits its turn again.
 */
export class ModelDrillWriter implements DrillWriter {
  constructor(
    private readonly model: DrillModel,
    private readonly prices: PriceTable,
  ) {}

  async write(request: QueuedDrillRequest, refusal?: string): Promise<{ drills: DrillPost[]; usage: Usage }> {
    const turns: Turn[] = [{ role: 'user', content: userMessage(request, refusal) }];
    const calls: Asked[] = [];

    const first = await this.model.ask(turns);
    calls.push(first);
    let set = take(emptySet(), first.drills, request, 'drills');
    let drills = complete(set);

    if (!drills) {
      const lacking = needed(set);
      const second = await this.model.ask([
        ...turns,
        { role: 'assistant', content: JSON.stringify(first.drills) },
        { role: 'user', content: repairMessage(set.problems, lacking.count, lacking.first) },
      ]);
      calls.push(second);
      const before = set.problems;
      set = take(set, second.drills, request, 'new drills');
      drills = complete(set);
      if (!drills) throw new DrillsInvalidError([...before, ...set.problems]);
    }

    return { drills, usage: this.usageOf(calls) };
  }

  private usageOf(calls: Asked[]): Usage {
    const last = calls[calls.length - 1] as Asked;
    const inputTokens = calls.reduce((sum, call) => sum + call.inputTokens, 0);
    const outputTokens = calls.reduce((sum, call) => sum + call.outputTokens, 0);
    return {
      model: last.model,
      inputTokens,
      outputTokens,
      audioSeconds: 0,
      costUsd:
        Math.round(
          calls.reduce((sum, call) => sum + costOf(this.prices, call.model, call.inputTokens, call.outputTokens), 0) *
            1_000_000,
        ) / 1_000_000,
    };
  }
}
