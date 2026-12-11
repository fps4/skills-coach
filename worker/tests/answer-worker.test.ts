import { describe, expect, it } from 'vitest';
import type { CorrectionPost, QueuedWrittenAnswer, Usage } from '../src/correction.js';
import { CoachApiError } from '../src/coach-api.js';
import type { AnswerCorrector } from '../src/corrector.js';
import { AnswerWorker, type Logger } from '../src/worker.js';

type Entry = { level: string; msg: string; fields?: Record<string, unknown> };
const recorded = (): Logger & { lines: Entry[] } => {
  const lines: Entry[] = [];
  const to = (level: string) => (msg: string, fields?: Record<string, unknown>) => lines.push({ level, msg, fields });
  return { lines, info: to('info'), warn: to('warn'), error: to('error') };
};

// Synthetic content (ADR-0006).
const answerOf = (answerId: string): QueuedWrittenAnswer => ({
  answerId,
  contentLanguage: 'nl',
  article: { title: 'De fiets', language: 'nl', text: 'Veel mensen fietsen.' },
  questions: [{ id: 'q1', prompt: 'Wat doen mensen?' }],
  answers: [{ questionId: 'q1', text: 'Ze fietsen omdat het is goedkoop.' }],
  fineCategories: [
    { id: 'word-order.verb-last', familyId: 'word-order', name: 'Verb last', rule: 'Verb last.', implied: false },
    { id: 'word-order.other', familyId: 'word-order', name: 'Word order — other', implied: true },
  ],
  profile: null,
});

const usage: Usage = {
  model: 'claude-haiku-5-5',
  inputTokens: 500,
  outputTokens: 80,
  audioSeconds: 0,
  costUsd: 0.0009,
};

class FakeQueue {
  waiting: QueuedWrittenAnswer[] = [];
  posted = new Map<string, CorrectionPost>();
  rejectWith?: number;
  async listWrittenAnswers() {
    return this.waiting.filter((a) => !this.posted.has(a.answerId));
  }
  async postCorrection(answerId: string, correction: CorrectionPost) {
    if (this.rejectWith) throw new CoachApiError(this.rejectWith, 'rejected');
    this.posted.set(answerId, correction);
  }
}

const correctorOf = (
  result: (item: QueuedWrittenAnswer) => ReturnType<AnswerCorrector['correct']> | Error,
): AnswerCorrector & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async correct(item) {
      calls.push(item.answerId);
      const r = result(item);
      if (r instanceof Error) throw r;
      return r;
    },
  };
};

const goodCorrection = (category: string) => ({
  correction: {
    mistakes: [{ original: 'omdat het is goedkoop', corrected: 'omdat het goedkoop is', category, why: 'Verb last.' }],
  },
  usage,
});

describe('a pass over the written answers', () => {
  it('posts a correction under a declared category, with its usage, for a waiting answer', async () => {
    const queue = new FakeQueue();
    queue.waiting = [answerOf('a')];
    const corrector = correctorOf(() => Promise.resolve(goodCorrection('word-order.verb-last')));

    const result = await new AnswerWorker(queue, recorded()).cycle(corrector);

    expect(result).toEqual({ corrected: 1, failed: 0, deferred: 0 });
    const posted = queue.posted.get('a');
    expect(posted?.items.map((i) => i.categories)).toEqual([['word-order.verb-last']]);
    expect(posted?.usage).toEqual(usage);
    // Once posted the answer is no longer pending: the next pass leaves it.
    expect(await new AnswerWorker(queue, recorded()).cycle(corrector)).toEqual({
      corrected: 0,
      failed: 0,
      deferred: 0,
    });
  });

  it('files a category the model invented under its family’s other, never under the invented id', async () => {
    const queue = new FakeQueue();
    queue.waiting = [answerOf('a')];
    await new AnswerWorker(queue, recorded()).cycle(
      correctorOf(() => Promise.resolve(goodCorrection('word-order.invented'))),
    );
    expect(queue.posted.get('a')?.items[0]?.categories).toEqual(['word-order.other']);
  });

  it('drops an answer someone corrected first on a 409, without retrying, and logs it once', async () => {
    const queue = new FakeQueue();
    queue.waiting = [answerOf('a')];
    queue.rejectWith = 409;
    let now = 0;
    const log = recorded();
    const worker = new AnswerWorker(queue, log, () => now);
    const corrector = correctorOf(() => Promise.resolve(goodCorrection('word-order.verb-last')));

    expect(await worker.cycle(corrector)).toEqual({ corrected: 0, failed: 1, deferred: 0 });
    queue.rejectWith = undefined;
    now = 1_000;
    // No wait was recorded, so were it to come back it is corrected at once; and the 409 is logged one time.
    expect((await worker.cycle(corrector)).corrected).toBe(1);
    expect(log.lines.filter((l) => l.msg === 'answer no longer waiting')).toHaveLength(1);
    expect(log.lines.filter((l) => l.level === 'warn')).toHaveLength(0);
  });

  it('retries a failed model call after a wait that grows', async () => {
    let now = 0;
    const queue = new FakeQueue();
    queue.waiting = [answerOf('a')];
    const corrector = correctorOf(() => new Error('model unavailable'));
    const worker = new AnswerWorker(queue, recorded(), () => now);

    await worker.cycle(corrector); // fails; next try after 1 minute
    now = 30_000;
    expect(await worker.cycle(corrector)).toEqual({ corrected: 0, failed: 0, deferred: 1 });
    now = 61_000;
    await worker.cycle(corrector); // fails again; next try after 2 minutes
    now = 61_000 + 90_000;
    expect((await worker.cycle(corrector)).deferred).toBe(1);
    now = 61_000 + 121_000;
    await worker.cycle(corrector);
    expect(corrector.calls).toEqual(['a', 'a', 'a']);
    expect(queue.posted.size).toBe(0);
  });

  it('does not let one failing answer hold up the answers behind it', async () => {
    const queue = new FakeQueue();
    queue.waiting = [answerOf('bad'), answerOf('good')];
    const corrector = correctorOf((i) =>
      i.answerId === 'bad' ? new Error('no') : Promise.resolve(goodCorrection('word-order.verb-last')),
    );
    expect(await new AnswerWorker(queue, recorded()).cycle(corrector)).toEqual({
      corrected: 1,
      failed: 1,
      deferred: 0,
    });
    expect([...queue.posted.keys()]).toEqual(['good']);
  });

  it('keeps its waits apart from the word queue’s: an answer id and a request id never share a table', async () => {
    const queue = new FakeQueue();
    queue.waiting = [answerOf('same-id')];
    const worker = new AnswerWorker(queue, recorded(), () => 0);
    await worker.cycle(correctorOf(() => new Error('x')));
    expect(await worker.cycle(correctorOf(() => new Error('x')))).toMatchObject({ deferred: 1 });
  });
});
