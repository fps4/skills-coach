/**
 * A sitting of a practice exam: what is drawn, the clock and the result (US-0036, ADR-0035 §1, §4).
 *
 * Pinned here: a part is drawn whole groups at a time from what is loaded, and a part that cannot be
 * filled is named; a task is drawn once in a sitting; a part is open from its start for its minutes and
 * never again after, whoever closes it; the next part starts only when the one before is closed; an
 * unanswered keyed task is wrong; the share right is compared with the pass mark and nothing is worded as
 * the exam being passed; and what the learner is shown of a keyed task has no key. Time and randomness
 * are passed in, so every case is fixed.
 *
 * Every figure and word here is invented (ADR-0006); none of it describes a real exam.
 */

import { describe, expect, it } from 'vitest';
import {
  answerRefusal,
  deadlineOf,
  drawGrouped,
  drawSitting,
  endPart,
  keyedPartResult,
  keyedPrompt,
  nextPartToStart,
  openAfter,
  partStatus,
  randomFrom,
  secondsLeft,
  sittingOver,
  sumTallies,
  type KeyedSource,
  type KeyedTask,
  type Pools,
  type PromptSource,
  type SittingPart,
} from '../../src/domain/practice-exam-sitting.js';
import type { PracticeExamPart } from '../../src/domain/practice-exam.js';
import type { McqPayload } from '../../src/domain/types.js';

const T0 = new Date('2026-03-02T09:00:00Z');
const after = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);

const mcq = (n: number, correct = ['a']): McqPayload => ({
  kind: 'mcq',
  stem: `Vraag ${n}`,
  options: [
    { ref: 'a', text: `A${n}` },
    { ref: 'b', text: `B${n}` },
    { ref: 'c', text: `C${n}` },
  ],
  correct,
  explanation: `Omdat ${n}.`,
  categories: ['spelling'],
});

const keyed = (n: number, articleId?: string): KeyedSource => ({
  drillItemId: `item-${n}`,
  ...(articleId ? { articleId } : {}),
  payload: mcq(n),
});
const prompt = (articleId: string, n: number): PromptSource => ({
  articleId,
  questionId: `q${n}`,
  prompt: `Schrijf over ${articleId} ${n}`,
});

const POOLS: Pools = {
  reading: [1, 2, 3, 4, 5, 6].map((n) => [keyed(n)]),
  listening: [
    [keyed(11, 'text-a'), keyed(12, 'text-a'), keyed(13, 'text-a')],
    [keyed(21, 'text-b'), keyed(22, 'text-b')],
  ],
  prompts: [
    [prompt('art-a', 1), prompt('art-a', 2)],
    [prompt('art-b', 1), prompt('art-b', 2), prompt('art-b', 3)],
  ],
};

const reading: PracticeExamPart = { kind: 'keyed-reading', minutes: 30, tasks: 4, passMark: 0.5 };
const listening: PracticeExamPart = { kind: 'keyed-listening', minutes: 20, tasks: 4, passMark: 0.5 };
const written: PracticeExamPart = { kind: 'written', minutes: 45, tasks: 2 };
const spoken: PracticeExamPart = { kind: 'spoken', minutes: 10, tasks: 3 };

describe('randomness that is passed in', () => {
  it('gives the same numbers for the same seed, and others for another', () => {
    const first = randomFrom('sitting-1');
    const again = randomFrom('sitting-1');
    const other = randomFrom('sitting-2');
    const take = (random: () => number): number[] => [random(), random(), random()];
    expect(take(first)).toEqual(take(again));
    expect(take(randomFrom('sitting-1'))).not.toEqual(take(other));
  });

  it('stays from 0 up to but not including 1', () => {
    const random = randomFrom('bounds');
    for (let i = 0; i < 500; i += 1) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('drawing a part from groups', () => {
  it('keeps a group together and in its own order, and takes as many as are asked for', () => {
    const groups = [
      ['a1', 'a2', 'a3'],
      ['b1', 'b2'],
      ['c1', 'c2', 'c3'],
    ];
    for (const seed of ['one', 'two', 'three', 'four']) {
      const drawn = drawGrouped(groups, 5, randomFrom(seed)) as string[];
      expect(drawn).toHaveLength(5);
      // Each letter's items, in the order drawn, are a prefix of its own group, in its order.
      for (const group of groups) {
        const letter = group[0]?.[0];
        const mine = drawn.filter((item) => item.startsWith(letter as string));
        expect(mine).toEqual(group.slice(0, mine.length));
      }
    }
  });

  it('draws the same for the same randomness, and does not change what it was given', () => {
    const groups = [['a1'], ['b1'], ['c1'], ['d1']];
    const copy = JSON.stringify(groups);
    expect(drawGrouped(groups, 3, randomFrom('x'))).toEqual(drawGrouped(groups, 3, randomFrom('x')));
    expect(JSON.stringify(groups)).toBe(copy);
  });

  it('is nothing when what is loaded does not reach the number asked for', () => {
    expect(drawGrouped([['a1'], ['b1', 'b2']], 4, randomFrom('x'))).toBeNull();
    expect(drawGrouped([], 1, randomFrom('x'))).toBeNull();
  });
});

describe('drawing a sitting', () => {
  const draw = (parts: PracticeExamPart[], pools: Pools = POOLS, seed = 'seed') =>
    drawSitting(parts, pools, randomFrom(seed), T0);

  it('draws every declared part in order, each with its own number of tasks, and starts only the first', () => {
    const drawn = draw([reading, listening, written, spoken]);
    expect(drawn.ok).toBe(true);
    if (!drawn.ok) return;
    expect(drawn.parts.map((part) => part.kind)).toEqual(['keyed-reading', 'keyed-listening', 'written', 'spoken']);
    expect(drawn.parts.map((part) => part.tasks.length)).toEqual([4, 4, 2, 3]);
    expect(drawn.parts.map((part) => part.startedAt)).toEqual([T0, undefined, undefined, undefined]);
    expect(drawn.parts.every((part) => part.answers.length === 0)).toBe(true);
  });

  it('copies each part’s minutes and pass mark, and gives a written or spoken part none', () => {
    const drawn = draw([reading, written]);
    if (!drawn.ok) throw new Error('should be filled');
    expect(drawn.parts[0]).toMatchObject({ minutes: 30, passMark: 0.5 });
    expect(drawn.parts[1]).toMatchObject({ minutes: 45 });
    expect(drawn.parts[1]).not.toHaveProperty('passMark');
  });

  it('gives each task an id that is its part and its place', () => {
    const drawn = draw([reading, written]);
    if (!drawn.ok) throw new Error('should be filled');
    expect(drawn.parts[0]?.tasks.map((task) => task.taskId)).toEqual(['p1t1', 'p1t2', 'p1t3', 'p1t4']);
    expect(drawn.parts[1]?.tasks.map((task) => task.taskId)).toEqual(['p2t1', 'p2t2']);
  });

  it('keeps the questions on one listening text together, and says which text each is on', () => {
    const drawn = draw([{ ...listening, tasks: 3 }]);
    if (!drawn.ok) throw new Error('should be filled');
    const tasks = drawn.parts[0]?.tasks as KeyedTask[];
    expect(new Set(tasks.map((task) => task.articleId)).size).toBeLessThanOrEqual(2);
    expect(tasks.every((task) => task.articleId === 'text-a' || task.articleId === 'text-b')).toBe(true);
  });

  it('draws a task once in a sitting: two keyed parts share no question, and a written and a spoken part no prompt', () => {
    for (const seed of ['s1', 's2', 's3', 's4', 's5']) {
      const drawn = draw([reading, { ...reading, tasks: 2 }, written, spoken], POOLS, seed);
      if (!drawn.ok) throw new Error('should be filled');
      const items = drawn.parts
        .slice(0, 2)
        .flatMap((part) => (part.tasks as KeyedTask[]).map((task) => task.drillItemId));
      expect(new Set(items).size).toBe(items.length);
      const prompts = drawn.parts
        .slice(2)
        .flatMap((part) =>
          part.tasks.map((task) =>
            JSON.stringify([(task as { articleId: string }).articleId, (task as { questionId: string }).questionId]),
          ),
        );
      expect(new Set(prompts).size).toBe(prompts.length);
    }
  });

  it('is the same sitting for the same randomness', () => {
    expect(draw([reading, listening, written, spoken], POOLS, 'same')).toEqual(
      draw([reading, listening, written, spoken], POOLS, 'same'),
    );
  });

  it('names the first part that cannot be filled, its kind, what it needs and what there is', () => {
    const drawn = draw([reading, { ...listening, tasks: 6 }, written]);
    expect(drawn.ok).toBe(false);
    if (drawn.ok) return;
    expect(drawn.unfilled).toMatchObject({ partNumber: 2, kind: 'keyed-listening', needed: 6, available: 5 });
    expect(drawn.unfilled.message).toContain('part 2 (keyed-listening)');
    expect(drawn.unfilled.message).toContain('6 tasks');
    expect(drawn.unfilled.message).toContain('audio is ready');
  });

  it('counts what an earlier part used when it says what is left for a later one', () => {
    // Five prompts in all; the written part takes two, so a spoken part asking for four finds three.
    const drawn = draw([written, { ...spoken, tasks: 4 }]);
    expect(drawn.ok).toBe(false);
    if (drawn.ok) return;
    expect(drawn.unfilled).toMatchObject({ partNumber: 2, kind: 'spoken', needed: 4, available: 3 });
  });

  it('cannot fill a listening part when no text has audio, because none is offered to it', () => {
    const drawn = draw([listening], { ...POOLS, listening: [] });
    expect(drawn.ok).toBe(false);
    if (drawn.ok) return;
    expect(drawn.unfilled.available).toBe(0);
  });
});

describe('the clock of a part', () => {
  const part = (over: Partial<SittingPart> = {}): SittingPart => ({
    kind: 'keyed-reading',
    minutes: 10,
    passMark: 0.5,
    tasks: [],
    answers: [],
    ...over,
  });

  it('is not started until it has a start', () => {
    expect(partStatus(part(), T0)).toBe('not-started');
    expect(deadlineOf(part())).toBeNull();
    expect(secondsLeft(part(), T0)).toBe(0);
  });

  it('is open for its minutes from the start and closed from the moment they are up', () => {
    const started = part({ startedAt: T0 });
    expect(partStatus(started, T0)).toBe('open');
    expect(partStatus(started, after(599))).toBe('open');
    expect(partStatus(started, after(600))).toBe('closed');
    expect(partStatus(started, after(60_000))).toBe('closed');
    expect(deadlineOf(started)).toEqual(after(600));
  });

  it('counts the whole seconds left, never below zero', () => {
    const started = part({ startedAt: T0 });
    expect(secondsLeft(started, T0)).toBe(600);
    expect(secondsLeft(started, new Date(T0.getTime() + 1_500))).toBe(599);
    expect(secondsLeft(started, after(600))).toBe(0);
    expect(secondsLeft(started, after(9_999))).toBe(0);
  });

  it('is closed once the learner closes it, and stays closed', () => {
    const closed = part({ startedAt: T0, closedAt: after(60) });
    expect(partStatus(closed, after(61))).toBe('closed');
    expect(secondsLeft(closed, after(61))).toBe(0);
  });

  it('is open exactly when it started after the instant a write’s filter names', () => {
    const cutoff = openAfter(10, after(599));
    expect(T0.getTime() > cutoff.getTime()).toBe(true);
    const atTheEnd = openAfter(10, after(600));
    expect(T0.getTime() > atTheEnd.getTime()).toBe(false);
  });
});

describe('which part may be started', () => {
  const part = (over: Partial<SittingPart> = {}): SittingPart => ({
    kind: 'written',
    minutes: 10,
    tasks: [],
    answers: [],
    ...over,
  });

  it('is the first part that has not been started, once the one before it is closed', () => {
    const parts = [part({ startedAt: T0 }), part(), part()];
    expect(nextPartToStart(parts, after(600))).toEqual({ ok: true, index: 1 });
    expect(nextPartToStart([part({ startedAt: T0, closedAt: after(5) }), part()], after(6))).toEqual({
      ok: true,
      index: 1,
    });
  });

  it('is none while the part before it is under way', () => {
    expect(nextPartToStart([part({ startedAt: T0 }), part()], after(599))).toEqual({
      ok: false,
      reason: 'under-way',
    });
  });

  it('is none once every part has been started', () => {
    expect(nextPartToStart([part({ startedAt: T0 }), part({ startedAt: after(600) })], after(1_200))).toEqual({
      ok: false,
      reason: 'finished',
    });
  });
});

describe('whether an answer can be taken', () => {
  const task = (id: string): KeyedTask => ({ taskId: id, drillItemId: id, payload: mcq(1) });
  const open: SittingPart = {
    kind: 'keyed-reading',
    minutes: 10,
    passMark: 0.5,
    startedAt: T0,
    tasks: [task('p1t1'), task('p1t2')],
    answers: [{ taskId: 'p1t1', at: after(5), chosen: ['a'] }],
  };

  it('can for an unanswered task of a part that is open', () => {
    expect(answerRefusal(open, 'p1t2', after(10), 'keyed')).toBeNull();
  });

  it('cannot once the part’s time is up: a late answer is judged against the stored start', () => {
    expect(answerRefusal(open, 'p1t2', after(600), 'keyed')).toBe('closed');
    expect(answerRefusal(open, 'p1t2', after(601), 'keyed')).toBe('closed');
  });

  it('cannot for a task answered, so a replay is refused', () => {
    expect(answerRefusal(open, 'p1t1', after(10), 'keyed')).toBe('answered');
  });

  it('cannot before the part is started, for a task the part does not have, or in the other kind', () => {
    expect(answerRefusal({ ...open, startedAt: undefined }, 'p1t2', after(10), 'keyed')).toBe('not-started');
    expect(answerRefusal(open, 'p9t9', after(10), 'keyed')).toBe('unknown-task');
    expect(answerRefusal(open, 'p1t2', after(10), 'written')).toBe('wrong-kind');
  });

  it('cannot once the learner has closed the part', () => {
    expect(answerRefusal({ ...open, closedAt: after(20) }, 'p1t2', after(30), 'keyed')).toBe('closed');
  });
});

describe('the result of a keyed part', () => {
  const tasks: KeyedTask[] = [1, 2, 3, 4].map((n) => ({
    taskId: `p1t${n}`,
    drillItemId: `item-${n}`,
    payload: n === 4 ? mcq(n, ['a', 'b']) : mcq(n),
  }));
  const part = (answers: SittingPart['answers'], passMark = 0.5): SittingPart => ({
    kind: 'keyed-reading',
    minutes: 10,
    passMark,
    startedAt: T0,
    tasks,
    answers,
  });
  const given = (n: number, chosen: string[]) => ({ taskId: `p1t${n}`, at: after(n), chosen });

  it('is the share right of the tasks asked, grading each by its key', () => {
    const result = keyedPartResult(part([given(1, ['a']), given(2, ['b']), given(3, ['a']), given(4, ['a', 'b'])]));
    expect(result).toMatchObject({ asked: 4, answered: 4, correct: 3, share: 0.75 });
    expect(result.tasks.map((task) => task.correct)).toEqual([true, false, true, true]);
  });

  it('counts a task not answered as wrong, so the share is of all the tasks', () => {
    const result = keyedPartResult(part([given(1, ['a'])]));
    expect(result).toMatchObject({ asked: 4, answered: 1, correct: 1, share: 0.25 });
    expect(result.tasks[1]).toMatchObject({ answered: false, correct: false, chosen: [] });
  });

  it('counts a deliberate skip as wrong', () => {
    expect(keyedPartResult(part([given(1, [])])).correct).toBe(0);
  });

  it('wants every correct option and no other, as any keyed answer does', () => {
    expect(keyedPartResult(part([given(4, ['a'])])).correct).toBe(0);
    expect(keyedPartResult(part([given(4, ['a', 'b', 'c'])])).correct).toBe(0);
  });

  it('says whether the share reaches the pass mark, a share equal to it reaching it', () => {
    const half = [given(1, ['a']), given(3, ['a'])];
    expect(keyedPartResult(part(half, 0.5))).toMatchObject({ share: 0.5, passMark: 0.5, reachesPassMark: true });
    expect(keyedPartResult(part(half, 0.51)).reachesPassMark).toBe(false);
    expect(keyedPartResult(part([], 0)).reachesPassMark).toBe(true);
  });

  it('shows each task’s key and why only in the result of a part, with what was chosen', () => {
    const [first] = keyedPartResult(part([given(1, ['b'])])).tasks;
    expect(first).toMatchObject({ chosen: ['b'], correctRefs: ['a'], explanation: 'Omdat 1.', correct: false });
  });

  it('is worded as how a part went against an estimate and never as the exam being passed', () => {
    const result = keyedPartResult(part([given(1, ['a'])]));
    const words = Object.keys(result).join(' ');
    expect(words).toMatch(/passMark/);
    expect(words).not.toMatch(/would|exam|certif/i);
  });
});

describe('what a learner is shown of a keyed task', () => {
  const task: KeyedTask = { taskId: 'p1t1', drillItemId: 'item-1', payload: mcq(1, ['a', 'b']) };

  it('is the question and its options, never the key, the explanation or the categories', () => {
    const shown = keyedPrompt(task, 'sitting-1');
    expect(JSON.stringify(shown)).not.toMatch(/correct|explanation|distractors|categories|Omdat/);
    expect(shown).toMatchObject({ taskId: 'p1t1', stem: 'Vraag 1', choose: 2, multiple: true });
    expect(shown.options.map((option) => option.ref).sort()).toEqual(['a', 'b', 'c']);
  });

  it('shows the options in the same order on every read of a sitting', () => {
    expect(keyedPrompt(task, 'sitting-1')).toEqual(keyedPrompt(task, 'sitting-1'));
  });
});

describe('the mistakes of several corrections', () => {
  it('are added up by category, the most first and ties by name', () => {
    expect(sumTallies([{ spelling: 1, articles: 2 }, { spelling: 2 }, { 'word-order': 3 }, {}])).toEqual({
      articles: 2,
      'word-order': 3,
      spelling: 3,
    });
    expect(Object.keys(sumTallies([{ b: 2, a: 2, c: 5 }]))).toEqual(['c', 'a', 'b']);
  });

  it('are none when no correction has arrived', () => {
    expect(sumTallies([])).toEqual({});
  });
});

describe('whether a sitting is over', () => {
  const part = (over: Partial<SittingPart> = {}): Pick<SittingPart, 'startedAt' | 'closedAt' | 'minutes'> => ({
    minutes: 10,
    ...over,
  });

  it('is not while a part is open or one has not been started', () => {
    expect(sittingOver([part({ startedAt: T0 })], after(599))).toBe(false);
    expect(sittingOver([part({ startedAt: T0, closedAt: after(5) }), part()], after(9_999))).toBe(false);
  });

  it('is once every part has been started and has closed, by its time or by the learner', () => {
    const second = part({ startedAt: after(600) });
    expect(sittingOver([part({ startedAt: T0 }), second], after(1_199))).toBe(false);
    expect(sittingOver([part({ startedAt: T0 }), second], after(1_200))).toBe(true);
    expect(sittingOver([part({ startedAt: T0 }), { ...second, closedAt: after(700) }], after(700))).toBe(true);
  });
});

describe('ending a part', () => {
  const part = (over: Partial<SittingPart> = {}): SittingPart => ({
    kind: 'written',
    minutes: 10,
    tasks: [],
    answers: [],
    ...over,
  });

  it('closes a part under way at the instant given, and its status reads closed', () => {
    const ended = endPart(part({ startedAt: T0 }), after(60));
    expect(ended.closedAt).toEqual(after(60));
    expect(partStatus(ended, after(61))).toBe('closed');
  });

  it('closes a part never started without starting it: it reads not taken, and no answer can be taken in it', () => {
    const ended = endPart(part(), after(60));
    expect(ended.startedAt).toBeUndefined();
    expect(partStatus(ended, after(61))).toBe('not-taken');
    expect(
      answerRefusal(
        { ...ended, tasks: [{ taskId: 'p1t1', articleId: 'a', questionId: 'q', prompt: 'p' }] },
        'p1t1',
        after(61),
        'written',
      ),
    ).toBe('closed');
  });

  it('leaves a part already closed as it was, by the learner or by its time', () => {
    const byLearner = part({ startedAt: T0, closedAt: after(5) });
    expect(endPart(byLearner, after(60))).toBe(byLearner);
    const byTime = part({ startedAt: T0 });
    expect(endPart(byTime, after(700))).toBe(byTime);
  });

  it('leaves no part to start, and a sitting over', () => {
    const ended = [part({ startedAt: T0 }), part(), part()].map((each) => endPart(each, after(30)));
    expect(nextPartToStart(ended, after(31))).toEqual({ ok: false, reason: 'finished' });
    expect(sittingOver(ended, after(31))).toBe(true);
  });
});
