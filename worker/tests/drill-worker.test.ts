import { describe, expect, it } from 'vitest';
import { CoachApiError } from '../src/coach-api.js';
import type { Usage } from '../src/correction.js';
import {
  DrillsInvalidError,
  ModelDrillWriter,
  type Asked,
  type DrillModel,
  type DrillWriter,
  type Turn,
} from '../src/drill-writer.js';
import type { DrillsPost, ModelDrill, QueuedDrillRequest } from '../src/drills.js';
import { priceTable } from '../src/prices.js';
import { DrillWorker, type Logger } from '../src/worker.js';

type Entry = { level: string; msg: string; fields?: Record<string, unknown> };
const recorded = (): Logger & { lines: Entry[] } => {
  const lines: Entry[] = [];
  const to = (level: string) => (msg: string, fields?: Record<string, unknown>) => lines.push({ level, msg, fields });
  return { lines, info: to('info'), warn: to('warn'), error: to('error') };
};

// Synthetic content (ADR-0006); the model is a stub, no real call is made.
const requestOf = (requestId: string): QueuedDrillRequest => ({
  requestId,
  contentLanguage: 'nl',
  drills: 6,
  fineCategory: {
    id: 'word-order.verb-last',
    familyId: 'word-order',
    name: 'Verb last',
    rule: 'The finite verb goes last after a subordinating word.',
    example: { wrong: 'omdat ik ben moe', right: 'omdat ik moe ben' },
    implied: false,
  },
  mistake: { original: 'Ze fietsen omdat het is goedkoop.', corrected: 'Ze fietsen omdat het goedkoop is.' },
  profile: { domain: 'bicycle logistics' },
});

const gap = (n: number, over: Partial<ModelDrill> = {}): ModelDrill => ({
  form: 'gap',
  prompt: `Zin ${n}: omdat het goedkoop ___.`,
  options: [],
  words: [],
  key: 'is',
  variants: [],
  why: 'Het werkwoord staat achteraan.',
  ...over,
});
const sixDrills = (): ModelDrill[] => [1, 2, 3, 4, 5, 6].map((n) => gap(n));

const asked = (drills: ModelDrill[], tokens = { inputTokens: 1000, outputTokens: 400 }): Asked => ({
  drills: { drills },
  model: 'claude-haiku-5-5',
  ...tokens,
});

/** A model that answers each call from a list, and keeps the conversations it was given. */
const modelOf = (...answers: (Asked | Error)[]): DrillModel & { turns: Turn[][] } => {
  const turns: Turn[][] = [];
  return {
    turns,
    async ask(conversation) {
      turns.push(conversation);
      const next = answers[turns.length - 1];
      if (!next) throw new Error('asked more often than the test expects');
      if (next instanceof Error) throw next;
      return next;
    },
  };
};

const prices = priceTable({});

describe('writing the drills of a request', () => {
  it('returns six drills, the first from the mistake’s sentence, each in the post’s shape, with the cost of the call', async () => {
    const model = modelOf(asked(sixDrills()));
    const { drills, usage } = await new ModelDrillWriter(model, prices).write(requestOf('r'));

    expect(drills).toHaveLength(6);
    expect(drills[0]?.source).toEqual({
      original: 'Ze fietsen omdat het is goedkoop.',
      corrected: 'Ze fietsen omdat het goedkoop is.',
    });
    for (const drill of drills) {
      expect(drill).toMatchObject({ kind: 'fix', form: 'gap', fineCategory: 'word-order.verb-last' });
      expect(drill.key).toBe('is');
      expect(drill.why).toBeTruthy();
      expect(drill.variants).toEqual([]);
    }
    expect(model.turns).toHaveLength(1);
    expect(usage).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 1000,
      outputTokens: 400,
      audioSeconds: 0,
      costUsd: 0.003, // 1000 in at $1/M and 400 out at $5/M
    });
  });

  it('asks once more for the drill that breaks its form’s rule, with the rule, and posts six when it comes back right', async () => {
    const broken = sixDrills();
    broken[2] = gap(3, { key: '' });
    const model = modelOf(asked(broken), asked([gap(7)], { inputTokens: 1500, outputTokens: 50 }));
    const { drills, usage } = await new ModelDrillWriter(model, prices).write(requestOf('r'));

    expect(model.turns).toHaveLength(2);
    const second = model.turns[1] ?? [];
    expect(second.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user']);
    expect(second[2]?.content).toContain('drills[2]: a gap drill needs a key: the words that fill the gap');
    expect(drills.map((d) => d.prompt)).toEqual([1, 2, 4, 5, 6, 7].map((n) => `Zin ${n}: omdat het goedkoop ___.`));
    // Both calls are paid for and posted as one.
    expect(usage.inputTokens).toBe(2500);
    expect(usage.outputTokens).toBe(450);
    expect(usage.costUsd).toBeCloseTo(0.003 + 0.00175, 6);
  });

  it('posts only the valid ones when they make six: a sound extra stands in, and no second call is made', async () => {
    const seven = [...sixDrills(), gap(7)];
    seven[4] = gap(5, { form: 'choose', options: ['a'], key: 'a' });
    const model = modelOf(asked(seven));
    const { drills } = await new ModelDrillWriter(model, prices).write(requestOf('r'));
    expect(model.turns).toHaveLength(1);
    expect(drills).toHaveLength(6);
    expect(drills.some((d) => d.form === 'choose')).toBe(false);
  });

  it('gives up for now, throwing, when the second try still leaves fewer than six', async () => {
    const broken = sixDrills();
    broken[1] = gap(2, { key: '' });
    const model = modelOf(asked(broken), asked([gap(2, { key: '' })]));
    await expect(new ModelDrillWriter(model, prices).write(requestOf('r'))).rejects.toBeInstanceOf(DrillsInvalidError);
    expect(model.turns).toHaveLength(2);
  });

  it('asks for the first drill again when the first was the broken one', async () => {
    const broken = sixDrills();
    broken[0] = gap(1, { prompt: 'Geen gat.' });
    const model = modelOf(asked(broken), asked([gap(8), gap(9)]));
    const { drills } = await new ModelDrillWriter(model, prices).write(requestOf('r'));
    expect(model.turns[1]?.[2]?.content).toContain('The first of them is built from the mistake');
    expect(drills[0]?.prompt).toBe('Zin 8: omdat het goedkoop ___.');
  });

  it('puts the api’s refusal into the prompt when asked again for a refused post', async () => {
    const model = modelOf(asked(sixDrills()));
    await new ModelDrillWriter(model, prices).write(requestOf('r'), 'drills[1]: a gap drill needs a key');
    expect(model.turns[0]?.[0]?.content).toContain('drills[1]: a gap drill needs a key');
  });

  it('prices each call by the model that answered it', async () => {
    const answer: Asked = {
      ...asked(sixDrills(), { inputTokens: 1_000_000, outputTokens: 0 }),
      model: 'claude-sonnet-5-5',
    };
    const { usage } = await new ModelDrillWriter(modelOf(answer), prices).write(requestOf('r'));
    expect(usage).toMatchObject({ model: 'claude-sonnet-5-5', costUsd: 3 });
  });
});

const usage: Usage = {
  model: 'claude-haiku-5-5',
  inputTokens: 1000,
  outputTokens: 400,
  audioSeconds: 0,
  costUsd: 0.003,
};

class FakeQueue {
  waiting: QueuedDrillRequest[] = [];
  posted = new Map<string, DrillsPost>();
  posts: DrillsPost[] = [];
  /** What the next posts answer with, in order; none left means success. */
  answers: (CoachApiError | undefined)[] = [];
  async listDrillRequests() {
    return this.waiting.filter((r) => !this.posted.has(r.requestId));
  }
  async postDrills(requestId: string, post: DrillsPost) {
    this.posts.push(post);
    const answer = this.answers.shift();
    if (answer) throw answer;
    this.posted.set(requestId, post);
  }
}

const writerOf = (
  result: (request: QueuedDrillRequest, refusal?: string) => Error | undefined,
): DrillWriter & { calls: { id: string; refusal?: string }[] } => {
  const calls: { id: string; refusal?: string }[] = [];
  return {
    calls,
    async write(request, refusal) {
      calls.push({ id: request.requestId, ...(refusal ? { refusal } : {}) });
      const error = result(request, refusal);
      if (error) throw error;
      const drills = (await new ModelDrillWriter(modelOf(asked(sixDrills())), prices).write(request)).drills;
      return { drills, usage };
    },
  };
};

describe('a pass over the drill requests', () => {
  it('posts six drills with their usage for a waiting request', async () => {
    const queue = new FakeQueue();
    queue.waiting = [requestOf('a')];
    const result = await new DrillWorker(queue, recorded()).cycle(writerOf(() => undefined));

    expect(result).toEqual({ answered: 1, failed: 0, deferred: 0 });
    const posted = queue.posted.get('a');
    expect(posted?.drills).toHaveLength(6);
    expect(posted?.usage).toEqual(usage);
    // Once answered it no longer waits.
    expect(await new DrillWorker(queue, recorded()).cycle(writerOf(() => undefined))).toEqual({
      answered: 0,
      failed: 0,
      deferred: 0,
    });
  });

  it('asks the model once more with the api’s message after a 400, posts the second set, and costs both', async () => {
    const queue = new FakeQueue();
    queue.waiting = [requestOf('a')];
    queue.answers = [new CoachApiError(400, 'refused', 'drills[2]: something the api does not like')];
    const writer = writerOf(() => undefined);

    const result = await new DrillWorker(queue, recorded()).cycle(writer);

    expect(result.answered).toBe(1);
    expect(writer.calls).toEqual([{ id: 'a' }, { id: 'a', refusal: 'drills[2]: something the api does not like' }]);
    expect(queue.posts).toHaveLength(2);
    expect(queue.posted.get('a')?.usage).toMatchObject({ inputTokens: 2000, outputTokens: 800, costUsd: 0.006 });
  });

  it('waits, after a second 400, like any failure: not asked a third time, tried again after a minute', async () => {
    let now = 0;
    const queue = new FakeQueue();
    queue.waiting = [requestOf('a')];
    queue.answers = [new CoachApiError(400, 'x', 'drills[0]: no'), new CoachApiError(400, 'x', 'drills[0]: still no')];
    const writer = writerOf(() => undefined);
    const worker = new DrillWorker(queue, recorded(), () => now);

    expect(await worker.cycle(writer)).toEqual({ answered: 0, failed: 1, deferred: 0 });
    expect(writer.calls).toHaveLength(2);
    now = 30_000;
    expect(await worker.cycle(writer)).toEqual({ answered: 0, failed: 0, deferred: 1 });
    now = 61_000;
    expect((await worker.cycle(writer)).answered).toBe(1);
  });

  it('drops a request answered by someone else (409) or gone (404) without retrying', async () => {
    for (const status of [409, 404]) {
      const queue = new FakeQueue();
      queue.waiting = [requestOf('a')];
      queue.answers = [new CoachApiError(status, 'x')];
      const writer = writerOf(() => undefined);
      const log = recorded();
      const worker = new DrillWorker(queue, log, () => 0);

      await worker.cycle(writer);
      expect((await worker.cycle(writer)).answered).toBe(1);
      expect(writer.calls).toHaveLength(2); // asked again at once: no wait was recorded
      expect(log.lines.filter((l) => l.msg === 'drill request no longer waiting')).toHaveLength(1);
      expect(log.lines.filter((l) => l.level === 'warn')).toHaveLength(0);
    }
  });

  it('retries a request the model could not write after a wait that grows, and holds up no other', async () => {
    let now = 0;
    const queue = new FakeQueue();
    queue.waiting = [requestOf('bad'), requestOf('good')];
    const writer = writerOf((r) => (r.requestId === 'bad' ? new DrillsInvalidError(['drills[1]: no']) : undefined));
    const worker = new DrillWorker(queue, recorded(), () => now);

    expect(await worker.cycle(writer)).toEqual({ answered: 1, failed: 1, deferred: 0 });
    now = 30_000;
    expect(await worker.cycle(writer)).toEqual({ answered: 0, failed: 0, deferred: 1 });
    now = 61_000;
    await worker.cycle(writer); // fails again; next try after 2 minutes
    now = 61_000 + 90_000;
    expect((await worker.cycle(writer)).deferred).toBe(1);
    now = 61_000 + 121_000;
    await worker.cycle(writer);
    expect(writer.calls.filter((c) => c.id === 'bad')).toHaveLength(3);
    expect([...queue.posted.keys()]).toEqual(['good']);
  });
});
