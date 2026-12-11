/**
 * One pass over a queue: every waiting item gets its result, or a later retry (ADR-0034, ADR-0035 §1).
 *
 * Items are worked one at a time, oldest first. An item that fails waits before it is tried again,
 * longer each time, so one item the model cannot answer never turns into a request every few seconds
 * — and never holds up the items behind it. There are two queues, words and written answers; each
 * has its own pass and its own table of waits, in the one process.
 */
import Anthropic from '@anthropic-ai/sdk';
import { toSuggestion, type QueuedTermRequest, type TermSuggestion } from './card.js';
import { CoachApiError } from './coach-api.js';
import { toCorrection, type CorrectionPost, type QueuedWrittenAnswer } from './correction.js';
import { CorrectionRefusedError, type AnswerCorrector } from './corrector.js';
import { CardRefusedError, type CardWriter } from './writer.js';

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
  private readonly failures = new Map<string, { count: number; retryAt: number }>();

  constructor(
    private readonly queue: Queue,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async cycle(writer: CardWriter): Promise<CycleResult> {
    const result: CycleResult = { suggested: 0, failed: 0, deferred: 0 };
    const requests = await this.queue.listRequested(BATCH);
    this.forgetLeft(requests);

    for (const request of requests) {
      const failure = this.failures.get(request.requestId);
      if (failure && failure.retryAt > this.now()) {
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
      this.failures.delete(request.requestId);
      this.log.info('word filled in', { requestId: request.requestId, ms: this.now() - started });
      return true;
    } catch (error) {
      // The learner discarded or retried the word while it was being written: nothing to do.
      if (error instanceof CoachApiError && (error.status === 404 || error.status === 409)) {
        this.failures.delete(request.requestId);
        this.log.info('word no longer waiting', { requestId: request.requestId, status: error.status });
        return false;
      }
      const count = (this.failures.get(request.requestId)?.count ?? 0) + 1;
      const wait = Math.min(FIRST_RETRY_MS * 2 ** (count - 1), LAST_RETRY_MS);
      this.failures.set(request.requestId, { count, retryAt: this.now() + wait });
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

  /** A request that left the queue (filled elsewhere, discarded) needs no retry bookkeeping. */
  private forgetLeft(requests: QueuedTermRequest[]): void {
    const waiting = new Set(requests.map((r) => r.requestId));
    for (const id of this.failures.keys()) if (!waiting.has(id)) this.failures.delete(id);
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
  private readonly failures = new Map<string, { count: number; retryAt: number }>();

  constructor(
    private readonly queue: AnswerQueue,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async cycle(corrector: AnswerCorrector): Promise<AnswerCycleResult> {
    const result: AnswerCycleResult = { corrected: 0, failed: 0, deferred: 0 };
    const items = await this.queue.listWrittenAnswers(BATCH);
    const waiting = new Set(items.map((item) => item.answerId));
    for (const id of this.failures.keys()) if (!waiting.has(id)) this.failures.delete(id);

    for (const item of items) {
      const failure = this.failures.get(item.answerId);
      if (failure && failure.retryAt > this.now()) {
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
      this.failures.delete(item.answerId);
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
        this.failures.delete(item.answerId);
        this.log.info('answer no longer waiting', { answerId: item.answerId, status: error.status });
        return false;
      }
      const count = (this.failures.get(item.answerId)?.count ?? 0) + 1;
      const wait = Math.min(FIRST_RETRY_MS * 2 ** (count - 1), LAST_RETRY_MS);
      this.failures.set(item.answerId, { count, retryAt: this.now() + wait });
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
