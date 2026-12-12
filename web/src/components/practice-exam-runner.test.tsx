/**
 * A sitting of a practice exam: the runtime's clock, the answers and what a refusal leaves (US-0035).
 *
 * The api client is mocked as a small runtime that answers by method and path: under test is what the learner sees,
 * what is sent and what is asked again, not the transport. The clock tests use fake timers and flush by advancing
 * them inside `act`, never by waiting on a real timer; the others wait for what arrives late. Invented content only
 * (ADR-0006). There is no microphone and no audio: the recorder is the real one on stubbed browser parts.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PracticeExamRunner } from './practice-exam-runner';
import { getDictionary } from '@/i18n/dictionaries';
import { ApiError } from '@/lib/api-client';
import type { ExamSitting } from '@/lib/types';
import { T0, at, closedPart, keyedTask, openPart, promptTask, result, sitting, waitingPart } from '@/test/practice-exam-fixtures';

const clientApi = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
  clientBlob: vi.fn(),
  clientUpload: vi.fn(),
  query: (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`,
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

type Handler = (options?: { method?: string; body?: unknown }) => unknown | Promise<unknown>;
let handlers: Record<string, Handler>;

/** A runtime that answers the calls a sitting makes; a call it was not told of fails the test that made it. */
function runtime(extra: Record<string, Handler> = {}): void {
  handlers = {
    'GET /v1/practice-exams/x1/result': () => ({ result: result([]) }),
    ...extra,
  };
  clientApi.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = handlers[`${options?.method ?? 'GET'} ${path}`];
    if (!handler) throw new Error(`not expected: ${options?.method ?? 'GET'} ${path}`);
    return handler(options);
  });
}

/** The visible notice that a part is closed (the same words are also said in the live region, out of sight). */
const closedNotice = (n: number): HTMLElement => {
  const found = screen.getAllByText(`Part ${n} is closed.`).find((element) => element.getAttribute('tabindex') === '-1');
  if (!found) throw new Error(`no visible notice that part ${n} is closed`);
  return found;
};

const calls = (method: string, path: string) =>
  clientApi.mock.calls.filter(([calledPath, options]) => calledPath === path && (options?.method ?? 'GET') === method);

const show = (initial: ExamSitting) =>
  render(<PracticeExamRunner initial={initial} categories={[]} contentLanguage="nl" dictionary={dictionary} />);

const reading = (): ExamSitting =>
  sitting([
    openPart(1, 'keyed-reading', [keyedTask('p1t1'), keyedTask('p1t2', { multiple: true, choose: 2 })]),
    waitingPart(2, 'keyed-listening'),
  ]);

/** Let what is waiting on a promise run, with the clock held. */
const flush = async (ms = 0): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  clientApi.mockReset();
  window.localStorage.clear();
  runtime();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the sitting as it opens', () => {
  it('lists the parts with their times and says where each stands, and that this is practice advice, not an exam result', async () => {
    show(reading());

    const parts = within(screen.getByRole('navigation', { name: t.partsLabel }));
    expect(parts.getByText('Part 1: Reading')).toBeTruthy();
    expect(parts.getByText('Part 2: Listening')).toBeTruthy();
    expect(parts.getByText(t.status.open)).toBeTruthy();
    expect(parts.getByText(t.status['not-started'])).toBeTruthy();
    expect(screen.getAllByText(t.advice).length).toBeGreaterThan(0);
    // The result region says it too, once there is something to read.
    expect(await screen.findByText(t.resultAdvice)).toBeTruthy();
  });

  it('shows each question with a named group of options, and sends nothing until the learner sends an answer', async () => {
    show(reading());

    expect(screen.getByRole('group', { name: /Question 1 of 2\. Choose one answer\./ })).toBeTruthy();
    expect(screen.getByRole('group', { name: /Question 2 of 2\. Choose 2\./ })).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    // Two questions on one page are two radio groups: choosing in one does not answer for the other.
    expect(new Set(screen.getAllByRole('radio').map((radio) => radio.getAttribute('name'))).size).toBe(1);
    expect(calls('POST', '/v1/practice-exams/x1/parts/1/answers')).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: t.sendAnswer })[0]).toHaveProperty('disabled', true);
    await screen.findByText(t.resultTitle);
  });
});

describe('the clock is the runtime’s', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date(T0) }));

  it('counts down from the deadline the runtime gave, a second at a time', async () => {
    show(reading());
    await flush();
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('25:00');

    await flush(1000);
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('24:59');
    await flush(59_000);
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('24:00');
  });

  it('counts from the runtime’s time even when the page’s own clock is a minute behind', async () => {
    vi.setSystemTime(new Date(at(-60)));
    show(reading());
    await flush();
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('25:00');
  });

  it('says the time left at a few moments, not every second', async () => {
    show(sitting([openPart(1, 'keyed-reading', [keyedTask('p1t1')], { minutes: 30, startedAgo: 1195 })]));
    await flush();
    // 605 seconds left, as the part opens.
    expect(screen.getByText('Part 1, Reading, is open. 10 minutes 5 seconds left.')).toBeTruthy();

    await flush(3000);
    expect(screen.getByText('Part 1, Reading, is open. 10 minutes 5 seconds left.')).toBeTruthy();

    await flush(2000);
    expect(screen.getByText('10 minutes left in this part.')).toBeTruthy();

    await flush(30_000);
    expect(screen.getByText('10 minutes left in this part.')).toBeTruthy();

    await flush(270_000);
    expect(screen.getByText('5 minutes left in this part.')).toBeTruthy();
  });

  it('warns in words, with the clock beside it, before the part runs out, and not before', async () => {
    show(sitting([openPart(1, 'keyed-reading', [keyedTask('p1t1')], { minutes: 30, startedAgo: 1495 })]));
    await flush();
    // 305 seconds left.
    expect(screen.queryByText(t.warning)).toBeNull();

    await flush(5000);
    expect(screen.getByText(t.warning)).toBeTruthy();
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('5:00');
  });

  it('asks the runtime when the count reaches zero, and does not close the part until the runtime says so', async () => {
    const closed = sitting([closedPart(1, 'keyed-reading', [keyedTask('p1t1')])], { now: at(4) });
    let answer: (value: unknown) => void = () => undefined;
    runtime({
      'GET /v1/practice-exams/x1': () => new Promise((resolve) => (answer = resolve)),
    });
    show(sitting([openPart(1, 'keyed-reading', [keyedTask('p1t1')], { minutes: 30, startedAgo: 1797 })]));
    await flush();
    expect(calls('GET', '/v1/practice-exams/x1')).toHaveLength(0);

    await flush(3000);
    expect(calls('GET', '/v1/practice-exams/x1').length).toBeGreaterThan(0);
    // Asked, not answered: the part is still open, its answer box still works, and the page says it is asking.
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('0:00');
    expect(screen.getByText(t.checking)).toBeTruthy();
    expect(screen.queryAllByText('Part 1 is closed.')).toHaveLength(0);
    fireEvent.click(screen.getAllByRole('radio')[0] as HTMLElement);
    expect(screen.getByRole('button', { name: t.sendAnswer })).toHaveProperty('disabled', false);

    await act(async () => answer({ practiceExam: closed }));
    await flush();
    expect(document.activeElement).toBe(closedNotice(1));
    expect(screen.queryByRole('timer', { name: t.timeLeft })).toBeNull();
    // What the learner had chosen is still shown, and nothing more can be sent in it.
    expect(screen.queryByRole('button', { name: t.sendAnswer })).toBeNull();
  });

  it('goes on counting from the runtime’s answer when the runtime says the part is still open', async () => {
    runtime({
      'GET /v1/practice-exams/x1': () => ({
        practiceExam: sitting([openPart(1, 'keyed-reading', [keyedTask('p1t1')], { minutes: 30, startedAgo: 1700 })], {
          now: at(3),
        }),
      }),
    });
    show(sitting([openPart(1, 'keyed-reading', [keyedTask('p1t1')], { minutes: 30, startedAgo: 1797 })]));
    await flush(3000);
    await flush();
    // Started 1700 s before T0, read at T0 + 3: 97 seconds are left, whatever the count said.
    expect(screen.getByRole('timer', { name: t.timeLeft }).textContent).toBe('1:37');
    expect(screen.queryAllByText('Part 1 is closed.')).toHaveLength(0);
  });

  it('reads the sitting again when the learner comes back, and when the connection returns', async () => {
    runtime({ 'GET /v1/practice-exams/x1': () => ({ practiceExam: reading() }) });
    show(reading());
    await flush();
    expect(calls('GET', '/v1/practice-exams/x1')).toHaveLength(0);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(calls('GET', '/v1/practice-exams/x1')).toHaveLength(1);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();
    expect(calls('GET', '/v1/practice-exams/x1')).toHaveLength(2);
  });

  it('says in words that the time may be out of date when the runtime cannot be reached', async () => {
    runtime({
      'GET /v1/practice-exams/x1': () => {
        throw new TypeError('offline');
      },
    });
    show(reading());
    await flush();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(screen.getByText(t.clockStale)).toBeTruthy();
  });
});

describe('answering', () => {
  it('sends a keyed answer, then shows it answered and moves focus to that line', async () => {
    const after = sitting([
      openPart(1, 'keyed-reading', [
        keyedTask('p1t1', { answered: true, chosen: ['b'] }),
        keyedTask('p1t2', { multiple: true, choose: 2 }),
      ]),
      waitingPart(2, 'keyed-listening'),
    ]);
    runtime({ 'POST /v1/practice-exams/x1/parts/1/answers': () => ({ practiceExam: after }) });
    show(reading());

    fireEvent.click(screen.getAllByRole('radio')[1] as HTMLElement);
    fireEvent.click(screen.getAllByRole('button', { name: t.sendAnswer })[0] as HTMLElement);

    const status = await screen.findByText(t.answeredKeyed);
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(calls('POST', '/v1/practice-exams/x1/parts/1/answers')[0]?.[1]).toMatchObject({
      body: { taskId: 'p1t1', chosen: ['b'] },
    });
    // The answer is not shown again to be changed: its options are fixed.
    expect(screen.getByRole('group', { name: /Question 1 of 2/ })).toHaveProperty('disabled', true);
    expect(screen.getByRole('group', { name: /Question 2 of 2/ })).toHaveProperty('disabled', false);
  });

  it('shows the api’s refusal of a late answer in words, keeps what was chosen, and asks the runtime how the part stands', async () => {
    runtime({
      'POST /v1/practice-exams/x1/parts/1/answers': () => {
        throw new ApiError(409, 'conflict', 'this part is closed: its time has run out or it was closed');
      },
      'GET /v1/practice-exams/x1': () => ({
        practiceExam: sitting([closedPart(1, 'keyed-reading', [keyedTask('p1t1')]), waitingPart(2, 'keyed-listening')]),
      }),
    });
    show(reading());

    fireEvent.click(screen.getAllByRole('radio')[2] as HTMLElement);
    fireEvent.click(screen.getAllByRole('button', { name: t.sendAnswer })[0] as HTMLElement);

    expect(await screen.findByText(/this part is closed: its time has run out or it was closed/)).toBeTruthy();
    expect(screen.getByText(t.keptNotAccepted)).toBeTruthy();
    await waitFor(() => expect(calls('GET', '/v1/practice-exams/x1')).toHaveLength(1));
    // The part is now closed by the runtime's word; the choice the learner made is still on screen.
    await waitFor(() => expect(closedNotice(1)).toBeTruthy());
    expect((screen.getAllByRole('radio')[2] as HTMLInputElement).checked).toBe(true);
  });

  it('keeps what was typed when the hand-in is refused, and when the call fails, and in the browser across a reload', async () => {
    const written = (): ExamSitting =>
      sitting([openPart(3, 'written', [promptTask('p3t1', { minWords: 40 })]), waitingPart(4, 'spoken')]);
    let fail: unknown = new ApiError(409, 'conflict', 'this part is closed: its time has run out or it was closed');
    runtime({
      'POST /v1/practice-exams/x1/parts/3/answers': () => {
        throw fail;
      },
      'GET /v1/practice-exams/x1': () => ({ practiceExam: written() }),
    });
    const first = show(written());

    const box = screen.getByLabelText('Schrijf over p3t1') as HTMLTextAreaElement;
    expect(screen.getByText('Aim for at least 40 words.')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Ik heb gisteren een brief geschreven.' } });
    fireEvent.click(screen.getByRole('button', { name: t.handIn }));

    expect(await screen.findByText(/this part is closed/)).toBeTruthy();
    expect(box.value).toBe('Ik heb gisteren een brief geschreven.');

    // A call that fails with no word from the api loses nothing either.
    fail = new TypeError('network down');
    fireEvent.click(screen.getByRole('button', { name: t.handIn }));
    expect(await screen.findByText(new RegExp(dictionary.common.error))).toBeTruthy();
    expect(box.value).toBe('Ik heb gisteren een brief geschreven.');

    await waitFor(() =>
      expect(window.localStorage.getItem('sc.draft.exam.x1.p3t1')).toBe('Ik heb gisteren een brief geschreven.'),
    );
    first.unmount();

    show(written());
    await waitFor(() =>
      expect((screen.getByLabelText('Schrijf over p3t1') as HTMLTextAreaElement).value).toBe(
        'Ik heb gisteren een brief geschreven.',
      ),
    );
  });

  it('hands a written answer in once, clears its draft and says where the correction will be', async () => {
    const after = sitting([
      openPart(3, 'written', [promptTask('p3t1', { answered: true, submissionId: 's1' })]),
      waitingPart(4, 'spoken'),
    ]);
    runtime({ 'POST /v1/practice-exams/x1/parts/3/answers': () => ({ practiceExam: after }) });
    window.localStorage.setItem('sc.draft.exam.x1.p3t1', 'Een eerdere versie.');
    show(sitting([openPart(3, 'written', [promptTask('p3t1')]), waitingPart(4, 'spoken')]));

    const box = (await screen.findByLabelText('Schrijf over p3t1')) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('Een eerdere versie.'));
    fireEvent.click(screen.getByRole('button', { name: t.handIn }));

    const status = await screen.findByText(t.answeredWritten);
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(calls('POST', '/v1/practice-exams/x1/parts/3/answers')[0]?.[1]).toMatchObject({
      body: { taskId: 'p3t1', text: 'Een eerdere versie.' },
    });
    expect(window.localStorage.getItem('sc.draft.exam.x1.p3t1')).toBeNull();
  });
});

describe('listening and speaking parts', () => {
  it('plays each text of a listening part with the words kept out of reach', () => {
    show(
      sitting([
        openPart(2, 'keyed-listening', [
          keyedTask('p2t1', { articleId: 'demo.r2.eerste' }),
          keyedTask('p2t2', { articleId: 'demo.r2.eerste' }),
          keyedTask('p2t3', { articleId: 'demo.r2.tweede' }),
        ]),
      ]),
    );

    expect(screen.getByRole('button', { name: `${dictionary.listening.play}: Listening text 1` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `${dictionary.listening.play}: Listening text 2` })).toBeTruthy();
    expect(screen.queryByRole('button', { name: dictionary.listening.showText })).toBeNull();
    expect(screen.getAllByRole('group', { name: /Question \d of 3/ })).toHaveLength(3);
  });

  it('puts a recorder under each task of a speaking part, closed for the microphone until Record is pressed', () => {
    show(sitting([openPart(4, 'spoken', [promptTask('p4t1'), promptTask('p4t2', { prompt: 'Vertel over je werk' })])]));

    expect(screen.getByRole('group', { name: /Answer by speaking: Schrijf over p4t1/ })).toBeTruthy();
    expect(screen.getByRole('group', { name: /Answer by speaking: Vertel over je werk/ })).toBeTruthy();
    expect(screen.queryByText(t.spokenClosed)).toBeNull();
  });

  it('does not let a closed speaking part be recorded in, and says why', () => {
    show(sitting([closedPart(4, 'spoken', [promptTask('p4t1')])]));

    expect(screen.getByText(t.spokenClosed)).toBeTruthy();
    expect(screen.getByRole('button', { name: dictionary.recorder.record })).toHaveProperty('disabled', true);
  });
});

describe('the sitting’s own controls', () => {
  it('starts the next part only when asked, and moves focus to it', async () => {
    const before = sitting([closedPart(1, 'keyed-reading', [keyedTask('p1t1')]), waitingPart(2, 'keyed-listening')]);
    const started = sitting([
      closedPart(1, 'keyed-reading'),
      openPart(2, 'keyed-listening', [keyedTask('p2t1', { articleId: 'demo.r2.eerste' })]),
    ]);
    runtime({ 'POST /v1/practice-exams/x1/parts/next': () => ({ practiceExam: started }) });
    show(before);

    expect(calls('POST', '/v1/practice-exams/x1/parts/next')).toHaveLength(0);
    expect(screen.getByText(t.startPartHint)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start part 2: Listening' }));

    const heading = await screen.findByRole('heading', { name: 'Part 2: Listening' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('timer', { name: t.timeLeft })).toBeTruthy();
  });

  it('finishes a part early only after it is confirmed, and “no” gives the learner back their place', async () => {
    const after = sitting([closedPart(1, 'keyed-reading', [keyedTask('p1t1')]), waitingPart(2, 'keyed-listening')]);
    runtime({ 'POST /v1/practice-exams/x1/parts/1/finish': () => ({ practiceExam: after }) });
    show(reading());

    const opener = screen.getByRole('button', { name: t.finishPart });
    fireEvent.click(opener);
    const question = await screen.findByRole('group', { name: 'Finish part 1 now?' });
    await waitFor(() => expect(document.activeElement).toBe(within(question).getByRole('heading')));
    expect(calls('POST', '/v1/practice-exams/x1/parts/1/finish')).toHaveLength(0);

    fireEvent.click(within(question).getByRole('button', { name: t.finishNo }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t.finishPart })));
    expect(calls('POST', '/v1/practice-exams/x1/parts/1/finish')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: t.finishPart }));
    fireEvent.click(await screen.findByRole('button', { name: t.finishYes }));
    await waitFor(() => expect(closedNotice(1)).toBeTruthy());
    expect(calls('POST', '/v1/practice-exams/x1/parts/1/finish')).toHaveLength(1);
  });

  it('ends the sitting only after it is confirmed, and the page offers it throughout', async () => {
    const ended = sitting([
      closedPart(1, 'keyed-reading', [keyedTask('p1t1')]),
      { ...waitingPart(2, 'keyed-listening'), status: 'not-taken' },
    ]);
    runtime({ 'POST /v1/practice-exams/x1/end': () => ({ practiceExam: ended }) });
    show(reading());

    fireEvent.click(screen.getByRole('button', { name: t.end }));
    const question = await screen.findByRole('group', { name: t.endTitle });
    expect(calls('POST', '/v1/practice-exams/x1/end')).toHaveLength(0);
    expect(within(question).getByText(/not taken/)).toBeTruthy();

    fireEvent.click(within(question).getByRole('button', { name: t.endYes }));
    await waitFor(() => expect(calls('POST', '/v1/practice-exams/x1/end')).toHaveLength(1));
    expect(await screen.findByText(t.allClosed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.end })).toBeNull();
    expect(within(screen.getByRole('navigation', { name: t.partsLabel })).getByText(t.status['not-taken'])).toBeTruthy();
  });

  it('says in words when ending is refused, and the sitting stays as it was', async () => {
    runtime({
      'POST /v1/practice-exams/x1/end': () => {
        throw new ApiError(404, 'not_found', 'practice exam x1 not found');
      },
    });
    show(reading());

    fireEvent.click(screen.getByRole('button', { name: t.end }));
    fireEvent.click(await screen.findByRole('button', { name: t.endYes }));

    expect(await screen.findByText(/practice exam x1 not found/)).toBeTruthy();
    expect(screen.getByRole('button', { name: t.endYes })).toBeTruthy();
  });

  it('offers no result before any part has been started', () => {
    show(sitting([waitingPart(1, 'keyed-reading')]));

    expect(screen.queryByText(t.resultTitle)).toBeNull();
    expect(calls('GET', '/v1/practice-exams/x1/result')).toHaveLength(0);
  });
});
