/**
 * The result of a sitting, part by part: what it says of a keyed part, a part not taken, and written and spoken
 * answers waiting for and given their corrections (US-0035).
 *
 * The api client is mocked as a small runtime. Fake timers are used only where the page looks again on its own, and
 * are flushed by advancing them; elsewhere the test waits for what arrives late. Invented content only (ADR-0006).
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PracticeExamResult } from './practice-exam-result';
import { getDictionary } from '@/i18n/dictionaries';
import type { ExamPartResult, ExamPromptTaskResult, Pack, Recording } from '@/lib/types';
import { T0, result } from '@/test/practice-exam-fixtures';

const clientApi = vi.hoisted(() => vi.fn());
const clientBlob = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
  clientBlob,
  isSessionExpired: (error: unknown) => (error as { status?: number })?.status === 401,
  ApiError: class ApiError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

const dictionary = getDictionary();
const t = dictionary.practiceExam;

const categories: Pack['errorCategories'] = [
  {
    id: 'word-order',
    label: 'Word order',
    fine: [{ id: 'word-order.verb-last', name: 'Verb last after a conjunction', rule: 'After omdat the verb goes last.' }],
  },
];

type Reply = unknown | ((path: string) => unknown);
let replies: Record<string, Reply>;

function runtime(extra: Record<string, Reply>): void {
  replies = extra;
  clientApi.mockImplementation(async (path: string) => {
    if (!(path in replies)) throw new Error(`not expected: ${path}`);
    const reply = replies[path];
    const value = typeof reply === 'function' ? (reply as (path: string) => unknown)(path) : reply;
    if (value instanceof Error) throw value;
    return value;
  });
}

const RESULT = '/v1/practice-exams/x1/result';

const keyedPart = (overrides: Partial<ExamPartResult> = {}): ExamPartResult => ({
  part: 1,
  kind: 'keyed-reading',
  status: 'closed',
  keyed: {
    asked: 12,
    answered: 9,
    correct: 7,
    share: 0.5833,
    passMark: 0.6,
    reachesPassMark: false,
    tasks: [
      {
        taskId: 'p1t1',
        stem: 'Wat is de hoofdstad?',
        options: [
          { ref: 'a', text: 'Amsterdam' },
          { ref: 'b', text: 'Utrecht' },
        ],
        chosen: ['b'],
        answered: true,
        correct: false,
        correctRefs: ['a'],
        explanation: 'Amsterdam is de hoofdstad.',
        categories: [],
      },
      {
        taskId: 'p1t2',
        stem: 'Welke kleur heeft gras?',
        options: [{ ref: 'a', text: 'Groen' }],
        chosen: [],
        answered: false,
        correct: false,
        correctRefs: ['a'],
        explanation: '',
        categories: [],
      },
    ],
  },
  ...overrides,
});

const writtenTask = (overrides: Partial<ExamPromptTaskResult> = {}): ExamPromptTaskResult => ({
  taskId: 'p3t1',
  articleId: 'demo.r1.tekst',
  questionId: 'q1',
  prompt: 'Schrijf over je weekend',
  status: 'waiting',
  waitsForWeeklyLimit: false,
  submissionId: 's1',
  correction: null,
  ...overrides,
});

const writtenPart = (
  tasks: ExamPromptTaskResult[],
  overrides: Partial<NonNullable<ExamPartResult['prompts']>> = {},
): ExamPartResult => ({
  part: 3,
  kind: 'written',
  status: 'closed',
  prompts: {
    tasks,
    unanswered: tasks.filter((task) => task.status === 'unanswered').length,
    waiting: tasks.filter((task) => task.status === 'waiting').length,
    corrected: tasks.filter((task) => task.status === 'corrected').length,
    mistakesByCategory: {},
    ...overrides,
  },
});

const submission = (createdAt = T0) => ({
  submission: { submissionId: 's1', answers: [{ ref: 'q1', text: 'Ik ben naar huis gegaan omdat ik moe is.' }], createdAt },
});

const show = (token = 'a') =>
  render(
    <PracticeExamResult
      practiceExamId="x1"
      refreshToken={token}
      categories={categories}
      contentLanguage="nl"
      dictionary={dictionary}
    />,
  );

beforeEach(() => {
  clientApi.mockReset();
  clientBlob.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a keyed part', () => {
  it('shows the share right beside the skill’s pass mark as the author’s estimate, and where the estimate comes from', async () => {
    runtime({ [RESULT]: { result: result([keyedPart()]) } });
    show();

    expect(await screen.findByText('Right: 7 of 12 (58%)')).toBeTruthy();
    expect(screen.getByText('The skill author’s estimate of the mark for this part: 60%.')).toBeTruthy();
    expect(screen.getByText(t.below)).toBeTruthy();
    expect(screen.getByText(t.againstEstimate)).toBeTruthy();
    expect(screen.getByText(/the pass marks are the skill author’s own, set in the skill’s practice exam/)).toBeTruthy();
    expect(screen.getByText(/the examining body’s own description/)).toBeTruthy();
    expect(screen.getByText(/whose raw equivalent is not published/)).toBeTruthy();
  });

  it('says whether the part reaches the pass mark, and never that the learner would pass or fail the exam', async () => {
    const reaching = keyedPart();
    if (reaching.keyed) Object.assign(reaching.keyed, { correct: 8, share: 0.6667, reachesPassMark: true });
    runtime({ [RESULT]: { result: result([reaching]) } });
    const { container } = show();

    expect(await screen.findByText(t.reaches)).toBeTruthy();
    const text = container.textContent ?? '';
    expect(text).not.toMatch(
      /you (would|will|did|have) (pass|fail)|you (passed|failed)|(would|will) (pass|fail) the|congratulations/i,
    );
    expect(text).toContain('does not forecast how the real exam would go');
  });

  it('says it is practice advice, not an exam result, at the top of the result', async () => {
    runtime({ [RESULT]: { result: result([keyedPart()]) } });
    show();

    expect(await screen.findByText(t.resultAdvice)).toBeTruthy();
  });

  it('lets the learner review each question with their answer, the key and why; a question left alone says so', async () => {
    runtime({ [RESULT]: { result: result([keyedPart()]) } });
    show();

    const summary = await screen.findByText(t.review);
    fireEvent.click(summary);
    const review = within(summary.closest('details') as HTMLElement);
    expect(review.getByText('Wat is de hoofdstad?')).toBeTruthy();
    expect(review.getAllByText(/Utrecht/).length).toBeGreaterThan(0);
    expect(review.getByText('Amsterdam is de hoofdstad.')).toBeTruthy();
    expect(review.getByText(t.notAnswered)).toBeTruthy();
  });

  it('does not show a result for a keyed part still under way, and says when it will', async () => {
    runtime({ [RESULT]: { result: result([{ part: 1, kind: 'keyed-reading', status: 'open' }]) } });
    show();

    expect(await screen.findByText(t.resultUnderWay)).toBeTruthy();
    expect(screen.queryByText(/^Right:/)).toBeNull();
  });
});

describe('a part not taken or not started', () => {
  it('says not taken, and that it is not a zero, with no share and no mark', async () => {
    runtime({
      [RESULT]: {
        result: result([
          keyedPart(),
          { part: 2, kind: 'keyed-listening', status: 'not-taken' },
          { part: 3, kind: 'written', status: 'not-started' },
        ]),
      },
    });
    show();

    expect(await screen.findByText(t.resultNotTaken)).toBeTruthy();
    expect(screen.getByText(t.resultNotStarted)).toBeTruthy();
    const taken = screen.getByRole('heading', { name: 'Part 2: Listening' }).closest('div[class*="space-y-3"]') as HTMLElement;
    expect(taken.textContent).not.toMatch(/0%|0 of|Right:/);
  });
});

describe('written and spoken parts', () => {
  // The lateness of a correction is worked out against the clock, so the clock is held at the fixtures' time: with the real
  // one, "waiting" turned into "late" ten minutes after `T0` had passed and this group failed from then on. Only `Date` is
  // held; timers run as usual.
  beforeEach(() => vi.useFakeTimers({ now: new Date(T0), toFake: ['Date'] }));

  it('shows what was handed in and says in words that its correction waits, and that no pass or fail is given', async () => {
    runtime({
      [RESULT]: { result: result([writtenPart([writtenTask()])]) },
      '/v1/submissions/s1': submission(),
    });
    show();

    expect(await screen.findByText('Ik ben naar huis gegaan omdat ik moe is.')).toBeTruthy();
    expect(screen.getByText(dictionary.reading.waiting)).toBeTruthy();
    expect(screen.getByText(dictionary.reading.waitingHint)).toBeTruthy();
    expect(screen.getByText(t.notJudged)).toBeTruthy();
    expect(screen.getByText('1 of 1 handed in · 0 corrected · 1 waiting for a correction')).toBeTruthy();
  });

  it('shows the correction with its mistakes by category when it has arrived', async () => {
    const corrected = writtenTask({
      status: 'corrected',
      correction: {
        correctionId: 'c1',
        items: [
          {
            original: 'omdat ik moe is',
            corrected: 'omdat ik moe was',
            categories: ['word-order.verb-last'],
            explanation: 'Keep the tense.',
          },
        ],
        categoryTally: { 'word-order.verb-last': 1 },
        note: 'Good effort.',
        at: T0,
      },
    });
    runtime({
      [RESULT]: {
        result: result([writtenPart([corrected], { mistakesByCategory: { 'word-order.verb-last': 1 } })]),
      },
      '/v1/submissions/s1': submission(),
    });
    show();

    expect(await screen.findByText('omdat ik moe was')).toBeTruthy();
    expect(screen.getAllByText('Verb last after a conjunction').length).toBeGreaterThan(1);
    expect(screen.getByText('Mistakes by category')).toBeTruthy();
    expect(screen.getByText('Good effort.')).toBeTruthy();
    expect(screen.queryByText(dictionary.reading.waiting)).toBeNull();
  });

  it('says a task not answered was not answered, and a correction with nothing to change says so', async () => {
    const clean = writtenTask({
      taskId: 'p3t2',
      submissionId: 's2',
      status: 'corrected',
      correction: { correctionId: 'c2', items: [], categoryTally: {}, at: T0 },
    });
    runtime({
      [RESULT]: { result: result([writtenPart([writtenTask({ status: 'unanswered', submissionId: undefined }), clean])]) },
      '/v1/submissions/s2': submission(),
    });
    show();

    expect(await screen.findByText(t.noMistakes)).toBeTruthy();
    expect(screen.getAllByText(t.notAnswered).length).toBeGreaterThan(0);
  });

  it('says when a hand-in has been waiting long, and when it waits on the weekly limit', async () => {
    const lateAgo = new Date(Date.now() - 11 * 60_000).toISOString();
    runtime({
      [RESULT]: {
        result: result([
          writtenPart([
            writtenTask({ submissionId: 's1' }),
            writtenTask({ taskId: 'p3t2', submissionId: 's2', waitsForWeeklyLimit: true }),
          ]),
        ]),
      },
      '/v1/submissions/s1': submission(lateAgo),
      '/v1/submissions/s2': submission(),
    });
    show();

    expect(await screen.findByText(dictionary.reading.late)).toBeTruthy();
    expect(screen.getByText(dictionary.reading.weeklyLimit)).toBeTruthy();
  });

  it('shows a spoken answer as a recording to play, with its transcript, its slips set apart and no pronunciation judgement', async () => {
    const recording = {
      recordingId: 'r1',
      mediaType: 'audio/webm',
      status: 'analysed',
      audioKept: true,
      createdAt: T0,
      transcript: { text: 'Ik eh werk bij een bedrijf.', at: T0 },
    } as unknown as Recording;
    const spoken: ExamPartResult = {
      part: 4,
      kind: 'spoken',
      status: 'closed',
      prompts: {
        tasks: [
          {
            taskId: 'p4t1',
            articleId: 'demo.r1.tekst',
            questionId: 'q1',
            prompt: 'Vertel over je werk',
            status: 'corrected',
            waitsForWeeklyLimit: false,
            recordingId: 'r1',
            correction: {
              correctionId: 'c3',
              items: [],
              slips: [{ original: 'eh', explanation: 'A filler.' }],
              categoryTally: {},
              at: T0,
            },
          },
        ],
        unanswered: 0,
        waiting: 0,
        corrected: 1,
        mistakesByCategory: {},
      },
    };
    runtime({ [RESULT]: { result: result([spoken]) }, '/v1/recordings/r1': { recording } });
    show();

    expect(await screen.findByText('Ik eh werk bij een bedrijf.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Your recording: Task 1 of 1/ })).toBeTruthy();
    expect(screen.getByText(dictionary.correction.slipNotCounted)).toBeTruthy();
    expect(screen.getByText(dictionary.recorder.pronunciation)).toBeTruthy();
  });

  it('keeps showing the correction when what was handed in cannot be loaded, and says so in words', async () => {
    runtime({
      [RESULT]: { result: result([writtenPart([writtenTask()])]) },
      '/v1/submissions/s1': new Error('gone'),
    });
    show();

    expect(await screen.findByText(t.detailFailed)).toBeTruthy();
    expect(screen.getByText(dictionary.reading.waiting)).toBeTruthy();
  });
});

describe('as corrections arrive', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date(T0) }));

  const flush = async (ms = 0): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it('looks again every half minute while a correction may arrive, and says when one has', async () => {
    const waiting = result([writtenPart([writtenTask()])]);
    const arrived = result([
      writtenPart([
        writtenTask({
          status: 'corrected',
          correction: { correctionId: 'c1', items: [], categoryTally: {}, at: T0 },
        }),
      ]),
    ]);
    let current = waiting;
    runtime({ [RESULT]: () => ({ result: current }), '/v1/submissions/s1': submission() });
    show();
    await flush();
    expect(screen.getByText(dictionary.reading.waiting)).toBeTruthy();
    const reads = () => clientApi.mock.calls.filter(([path]) => path === RESULT).length;
    expect(reads()).toBe(1);

    await flush(29_000);
    expect(reads()).toBe(1);

    current = arrived;
    await flush(1000);
    expect(reads()).toBe(2);
    expect(screen.getByText(t.noMistakes)).toBeTruthy();
    expect(screen.getByText('A correction has arrived for part 3.')).toBeTruthy();
    expect(screen.queryByText(dictionary.reading.waiting)).toBeNull();

    // Nothing waits now: it does not keep asking.
    await flush(60_000);
    expect(reads()).toBe(2);
  });

  it('reads again when the sitting moves on, when the learner comes back, and when the connection returns', async () => {
    runtime({ [RESULT]: { result: result([keyedPart()]) } });
    const view = show('a');
    await flush();
    const reads = () => clientApi.mock.calls.filter(([path]) => path === RESULT).length;
    expect(reads()).toBe(1);

    view.rerender(
      <PracticeExamResult
        practiceExamId="x1"
        refreshToken="b"
        categories={categories}
        contentLanguage="nl"
        dictionary={dictionary}
      />,
    );
    await flush();
    expect(reads()).toBe(2);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(reads()).toBe(3);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();
    expect(reads()).toBe(4);
  });
});

describe('when the result cannot be read', () => {
  it('says so in words, offers to read it again, and shows it when it comes', async () => {
    let fail = true;
    runtime({
      [RESULT]: () => (fail ? new Error('server error') : { result: result([keyedPart()]) }),
    });
    show();

    expect(await screen.findByText(/The result could not be read: Something went wrong/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: t.reload }));
    expect(await screen.findByText('Right: 7 of 12 (58%)')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/could not be read/)).toBeNull());
  });
});
