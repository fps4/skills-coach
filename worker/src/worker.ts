/**
 * One pass over a queue: every waiting item gets its result, or a later retry (ADR-0034, ADR-0035 §1).
 *
 * Items are worked one at a time, oldest first. An item that fails waits before it is tried again,
 * longer each time, so one item the model cannot answer never turns into a request every few seconds
 * — and never holds up the items behind it. There are three queues, words, written answers and
 * requests for drills; each has its own pass and its own table of waits, in the one process.
 */
import Anthropic from '@anthropic-ai/sdk';
import { toSuggestion, type QueuedTermRequest, type TermSuggestion } from './card.js';
import { CoachApiError } from './coach-api.js';
import { toCorrection, type CorrectionPost, type QueuedWrittenAnswer } from './correction.js';
import { CorrectionRefusedError, type AnswerCorrector } from './corrector.js';
import type { Usage } from './correction.js';
import { DrillsInvalidError, DrillsRefusedError, type DrillWriter } from './drill-writer.js';
import type { DrillsPost, QueuedDrillRequest } from './drills.js';
import { CardRefusedError, type CardWriter } from './writer.js';

/**
 * What an item that failed waits for: one minute, doubling each time, to one hour. One table for every
 * queue's pass, each pass holding its own instance, so an item's failures never delay another queue's.
 */
class Waits {
  private readonly failures = new Map<string, { count: number; retryAt: number }>();

  constructor(private readonly now: () => number) {}

  /** True while the item is still waiting out its last failure. */
  waiting(id: string): boolean {
    const failure = this.failures.get(id);
    return failure !== undefined && failure.retryAt > this.now();
  }

  clear(id: string): void {
    this.failures.delete(id);
  }

  /** An item that left the queue (filled elsewhere, discarded) needs no retry bookkeeping. */
  keepOnly(ids: Iterable<string>): void {
    const waiting = new Set(ids);
    for (const id of this.failures.keys()) if (!waiting.has(id)) this.failures.delete(id);
  }

  /** Record a failure and say how many there have been and how long the item now waits. */
  fail(id: string): { count: number; wait: number } {
    const count = (this.failures.get(id)?.count ?? 0) + 1;
    const wait = Math.min(FIRST_RETRY_MS * 2 ** (count - 1), LAST_RETRY_MS);
    this.failures.set(id, { count, retryAt: this.now() + wait });
    return { count, wait };
  }
}

export interface Queue {
  listRequested(limit: number): Promise<QueuedTermRequest[]>;
  suggest(requestId: string, suggestion: TermSuggestion): Promise<void>;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export interface CycleResult {
  suggested: number;
  failed: number;
  deferred: number;
}

const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 60 * 60_000;
const BATCH = 50;

export class WordWorker {
  private readonly waits: Waits;
  private readonly now: () => number;

  constructor(
    private readonly queue: Queue,
    private readonly log: Logger,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.waits = new Waits(now);
  }

  async cycle(writer: CardWriter): Promise<CycleResult> {
    const result: CycleResult = { suggested: 0, failed: 0, deferred: 0 };
    const requests = await this.queue.listRequested(BATCH);
    this.waits.keepOnly(requests.map((r) => r.requestId));

    for (const request of requests) {
      if (this.waits.waiting(request.requestId)) {
        result.deferred += 1;
        continue;
      }
      if (await this.fill(writer, request)) result.suggested += 1;
      else result.failed += 1;
    }
    return result;
  }

  private async fill(writer: CardWriter, request: QueuedTermRequest): Promise<boolean> {
    const started = this.now();
    try {
      const suggestion = toSuggestion(await writer.write(request), request);
      if (!suggestion) throw new Error('the card had no translation');
      await this.queue.suggest(request.requestId, suggestion);
      this.waits.clear(request.requestId);
      this.log.info('word filled in', { requestId: request.requestId, ms: this.now() - started });
      return true;
    } catch (error) {
      // The learner discarded or retried the word while it was being written: nothing to do.
      if (error instanceof CoachApiError && (error.status === 404 || error.status === 409)) {
        this.waits.clear(request.requestId);
        this.log.info('word no longer waiting', { requestId: request.requestId, status: error.status });
        return false;
      }
      const { count, wait } = this.waits.fail(request.requestId);
      this.log.warn('word not filled in; will retry', {
        requestId: request.requestId,
        attempt: count,
        retryInSeconds: Math.round(wait / 1000),
        reason: error instanceof CardRefusedError ? 'refused' : String(error instanceof Error ? error.message : error),
      });
      // A bad key or an exhausted account fails every word alike; say so once, loudly.
      if (isAccountProblem(error)) throw error;
      return false;
    }
  }
}

function isAccountProblem(error: unknown): boolean {
  return error instanceof Anthropic.APIError && (error.status === 401 || error.status === 402 || error.status === 403);
}

export interface AnswerQueue {
  listWrittenAnswers(limit: number): Promise<QueuedWrittenAnswer[]>;
  postCorrection(answerId: string, correction: CorrectionPost): Promise<void>;
}

export interface AnswerCycleResult {
  corrected: number;
  failed: number;
  deferred: number;
}

/** The second pass: written answers waiting for a correction, with their own waits. */
export class AnswerWorker {
  private readonly waits: Waits;
  private readonly now: () => number;

  constructor(
    private readonly queue: AnswerQueue,
    private readonly log: Logger,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.waits = new Waits(now);
  }

  async cycle(corrector: AnswerCorrector): Promise<AnswerCycleResult> {
    const result: AnswerCycleResult = { corrected: 0, failed: 0, deferred: 0 };
    const items = await this.queue.listWrittenAnswers(BATCH);
    this.waits.keepOnly(items.map((item) => item.answerId));

    for (const item of items) {
      if (this.waits.waiting(item.answerId)) {
        result.deferred += 1;
        continue;
      }
      if (await this.correct(corrector, item)) result.corrected += 1;
      else result.failed += 1;
    }
    return result;
  }

  private async correct(corrector: AnswerCorrector, item: QueuedWrittenAnswer): Promise<boolean> {
    const started = this.now();
    try {
      const { correction, usage } = await corrector.correct(item);
      const built = toCorrection(correction, item, usage);
      await this.queue.postCorrection(item.answerId, built.post);
      this.waits.clear(item.answerId);
      this.log.info('answer corrected', {
        answerId: item.answerId,
        mistakes: built.post.items.length,
        refiledAsOther: built.refiled,
        dropped: built.dropped,
        model: usage.model,
        costUsd: usage.costUsd,
        ms: this.now() - started,
      });
      return true;
    } catch (error) {
      // Someone else corrected it first (409), or it is gone (404): the first stands, nothing to retry.
      if (error instanceof CoachApiError && (error.status === 404 || error.status === 409)) {
        this.waits.clear(item.answerId);
        this.log.info('answer no longer waiting', { answerId: item.answerId, status: error.status });
        return false;
      }
      const { count, wait } = this.waits.fail(item.answerId);
      this.log.warn('answer not corrected; will retry', {
        answerId: item.answerId,
        attempt: count,
        retryInSeconds: Math.round(wait / 1000),
        reason:
          error instanceof CorrectionRefusedError ? 'refused' : String(error instanceof Error ? error.message : error),
      });
      if (isAccountProblem(error)) throw error;
      return false;
    }
  }
}

export interface DrillQueue {
  listDrillRequests(limit: number): Promise<QueuedDrillRequest[]>;
  postDrills(requestId: string, post: DrillsPost): Promise<void>;
}

export interface DrillCycleResult {
  answered: number;
  failed: number;
  deferred: number;
}

/** The third pass: requests for drills of a fine category, with their own waits. */
export class DrillWorker {
  private readonly waits: Waits;
  private readonly now: () => number;

  constructor(
    private readonly queue: DrillQueue,
    private readonly log: Logger,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.waits = new Waits(now);
  }

  async cycle(writer: DrillWriter): Promise<DrillCycleResult> {
    const result: DrillCycleResult = { answered: 0, failed: 0, deferred: 0 };
    const items = await this.queue.listDrillRequests(BATCH);
    this.waits.keepOnly(items.map((item) => item.requestId));

    for (const item of items) {
      if (this.waits.waiting(item.requestId)) {
        result.deferred += 1;
        continue;
      }
      if (await this.answer(writer, item)) result.answered += 1;
      else result.failed += 1;
    }
    return result;
  }

  private async answer(writer: DrillWriter, item: QueuedDrillRequest): Promise<boolean> {
    const started = this.now();
    try {
      const written = await writer.write(item);
      let usage = written.usage;
      try {
        await this.queue.postDrills(item.requestId, { drills: written.drills, usage });
        this.log.info('drills written', this.fields(item, usage, started));
      } catch (error) {
        // The api refused the set, naming the rule: the model is asked once more with its message, and
        // both rounds are paid for. A second refusal waits like any other failure.
        if (!(error instanceof CoachApiError) || error.status !== 400 || !error.detail) throw error;
        this.log.warn('drills refused; asking again once', { requestId: item.requestId, refusal: error.detail });
        const again = await writer.write(item, error.detail);
        usage = sum(usage, again.usage);
        await this.queue.postDrills(item.requestId, { drills: again.drills, usage });
        this.log.info('drills written', { ...this.fields(item, usage, started), asked: 'again' });
      }
      this.waits.clear(item.requestId);
      return true;
    } catch (error) {
      // Someone answered it first (409), or it is gone (404): the first stands, nothing to retry.
      if (error instanceof CoachApiError && (error.status === 404 || error.status === 409)) {
        this.waits.clear(item.requestId);
        this.log.info('drill request no longer waiting', { requestId: item.requestId, status: error.status });
        return false;
      }
      const { count, wait } = this.waits.fail(item.requestId);
      this.log.warn('drills not written; will retry', {
        requestId: item.requestId,
        attempt: count,
        retryInSeconds: Math.round(wait / 1000),
        reason:
          error instanceof DrillsRefusedError
            ? 'refused'
            : error instanceof DrillsInvalidError
              ? error.message
              : String(error instanceof Error ? error.message : error),
      });
      if (isAccountProblem(error)) throw error;
      return false;
    }
  }

  private fields(item: QueuedDrillRequest, usage: Usage, started: number): Record<string, unknown> {
    return {
      requestId: item.requestId,
      category: item.fineCategory.id,
      model: usage.model,
      costUsd: usage.costUsd,
      ms: this.now() - started,
    };
  }
}

/** The cost of two rounds for one request, posted as one usage. */
function sum(a: Usage, b: Usage): Usage {
  return {
    model: b.model,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    audioSeconds: a.audioSeconds + b.audioSeconds,
    costUsd: Math.round((a.costUsd + b.costUsd) * 1_000_000) / 1_000_000,
  };
}
