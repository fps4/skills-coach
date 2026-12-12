/**
 * Where a skill's practice exam is opened: its parts and times, the start, and a sitting already under way (US-0035).
 *
 * The api client is mocked as a small runtime that answers by method and path. Invented content only (ADR-0006).
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PracticeExamStart } from './practice-exam-start';
import { getDictionary } from '@/i18n/dictionaries';
import { ApiError } from '@/lib/api-client';
import type { ExamSittingSummary, PracticeExamDeclaration } from '@/lib/types';
import { sitting, waitingPart } from '@/test/practice-exam-fixtures';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const clientApi = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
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

const declaration: PracticeExamDeclaration = {
  source: 'the examining body’s own description, read on 2026-12-11',
  parts: [
    { kind: 'keyed-reading', minutes: 100, tasks: 12, passMark: 0.6 },
    { kind: 'keyed-listening', minutes: 90, tasks: 8, passMark: 0.55 },
    { kind: 'written', minutes: 100, tasks: 2 },
    { kind: 'spoken', minutes: 25, tasks: 3 },
  ],
};

const summary = (id: string, finished: boolean): ExamSittingSummary => ({
  practiceExamId: id,
  packId: 'demo-nl',
  createdAt: '2026-12-10T09:00:00.000Z',
  parts: [{ part: 1, kind: 'keyed-reading', status: finished ? 'closed' : 'open' }],
  finished,
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;
let handlers: Record<string, Handler>;

function runtime(extra: Record<string, Handler> = {}): void {
  handlers = extra;
  clientApi.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = handlers[`${options?.method ?? 'GET'} ${path}`];
    if (!handler) throw new Error(`not expected: ${options?.method ?? 'GET'} ${path}`);
    return handler(options);
  });
}

const show = (sittings: ExamSittingSummary[] = []) =>
  render(<PracticeExamStart packId="demo-nl" declaration={declaration} sittings={sittings} dictionary={dictionary} />);

const calls = (method: string, path: string) =>
  clientApi.mock.calls.filter(([calledPath, options]) => calledPath === path && (options?.method ?? 'GET') === method);

beforeEach(() => {
  clientApi.mockReset();
  push.mockReset();
  runtime();
});

afterEach(cleanup);

describe('opening the practice exam', () => {
  it('lists the parts in order with their times and tasks, and says where the parts come from', () => {
    show();

    const parts = screen.getAllByRole('listitem').filter((item) => /^Part \d/.test(item.textContent ?? ''));
    expect(parts).toHaveLength(4);
    expect(parts[0]?.textContent).toContain('Part 1: Reading');
    expect(parts[0]?.textContent).toContain('100 minutes');
    expect(parts[0]?.textContent).toContain('Tasks: 12');
    expect(parts[3]?.textContent).toContain('Part 4: Speaking');
    expect(parts[3]?.textContent).toContain('25 minutes');
    expect(screen.getByText(/The parts and their times follow: the examining body’s own description/)).toBeTruthy();
    expect(screen.getByRole('button', { name: t.start })).toHaveProperty('disabled', false);
  });

  it('shows a keyed part’s pass mark as the author’s estimate and says the exam’s own is not published, and a written or spoken part has none', () => {
    show();

    expect(screen.getByText(/Skill author’s estimate of the mark: 60%/)).toBeTruthy();
    expect(screen.getByText(/Skill author’s estimate of the mark: 55%/)).toBeTruthy();
    expect(screen.getAllByText(new RegExp(t.noMark))).toHaveLength(2);
    expect(screen.getByText(/the number of right answers it equals is not published/)).toBeTruthy();
  });

  it('says the clocks are the runtime’s, that a part starts when asked and that leaving ends nothing', () => {
    show();

    expect(screen.getByText(t.howItWorks)).toBeTruthy();
    expect(screen.getByText(t.advice)).toBeTruthy();
  });

  it('starts a sitting and goes to it, naming the skill', async () => {
    runtime({ 'POST /v1/practice-exams': () => ({ practiceExam: sitting([waitingPart(1, 'keyed-reading')]) }) });
    show();

    fireEvent.click(screen.getByRole('button', { name: t.start }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/practice-exam/x1?packId=demo-nl'));
    expect(calls('POST', '/v1/practice-exams')[0]?.[1]).toMatchObject({ body: { packId: 'demo-nl' } });
  });

  it('says what is missing, in the api’s words, when a part cannot be filled, and offers no end to a sitting that is not there', async () => {
    runtime({
      'POST /v1/practice-exams': () => {
        throw new ApiError(
          409,
          'conflict',
          'part 2 (keyed-listening) cannot be filled: it needs 8 tasks and 5 of listening questions whose audio is ready are there',
        );
      },
      'GET /v1/practice-exams?packId=demo-nl&limit=20': () => ({ practiceExams: [summary('old', true)] }),
    });
    show();

    fireEvent.click(screen.getByRole('button', { name: t.start }));

    expect(await screen.findByText(/part 2 \(keyed-listening\) cannot be filled/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.end })).toBeNull();
    expect(screen.queryByText(t.underWayTitle)).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('a sitting under way', () => {
  it('is shown first, to carry on with or to end, and a start waits until it is ended', () => {
    show([summary('s9', false), summary('s1', true)]);

    expect(screen.getByRole('heading', { name: t.underWayTitle })).toBeTruthy();
    expect(screen.getByRole('link', { name: t.continue }).getAttribute('href')).toBe('/practice-exam/s9?packId=demo-nl');
    expect(screen.getByRole('button', { name: t.start })).toHaveProperty('disabled', true);
  });

  it('offers to end it from the refusal a start gets, and starts again once it is ended', async () => {
    let under = true;
    runtime({
      'POST /v1/practice-exams': () => {
        throw new ApiError(
          409,
          'conflict',
          'practice exam s9 of this skill is still under way: let its parts run out, or end it with POST /api/v1/practice-exams/s9/end, before starting another',
        );
      },
      'GET /v1/practice-exams?packId=demo-nl&limit=20': () => ({
        practiceExams: [summary('s9', !under)],
      }),
      'POST /v1/practice-exams/s9/end': () => {
        under = false;
        return { practiceExam: sitting([]) };
      },
    });
    // The page was opened before the sitting was begun elsewhere, so it does not know of it yet.
    show([]);

    fireEvent.click(screen.getByRole('button', { name: t.start }));
    expect(await screen.findByText(/practice exam s9 of this skill is still under way/)).toBeTruthy();
    const card = (await screen.findByRole('heading', { name: t.underWayTitle })).closest('div') as HTMLElement;
    expect(within(card.parentElement as HTMLElement).getByRole('link', { name: t.continue })).toBeTruthy();

    // Ending is asked and confirmed: nothing is sent by the first press.
    fireEvent.click(screen.getByRole('button', { name: t.end }));
    const question = await screen.findByRole('group', { name: t.endTitle });
    await waitFor(() => expect(document.activeElement).toBe(within(question).getByRole('heading')));
    expect(calls('POST', '/v1/practice-exams/s9/end')).toHaveLength(0);

    fireEvent.click(within(question).getByRole('button', { name: t.endYes }));
    expect(await screen.findByText(t.ended)).toBeTruthy();
    expect(calls('POST', '/v1/practice-exams/s9/end')).toHaveLength(1);
    expect(screen.queryByText(t.underWayTitle)).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: t.start })).toHaveProperty('disabled', false));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t.start })));
  });

  it('puts the learner back where they were when they say no, and sends nothing', async () => {
    show([summary('s9', false)]);

    fireEvent.click(screen.getByRole('button', { name: t.end }));
    fireEvent.click(await screen.findByRole('button', { name: t.endNo }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t.end })));
    expect(calls('POST', '/v1/practice-exams/s9/end')).toHaveLength(0);
  });

  it('says in words when ending is refused and the sitting stays', async () => {
    runtime({
      'POST /v1/practice-exams/s9/end': () => {
        throw new ApiError(404, 'not_found', 'practice exam s9 not found');
      },
    });
    show([summary('s9', false)]);

    fireEvent.click(screen.getByRole('button', { name: t.end }));
    fireEvent.click(await screen.findByRole('button', { name: t.endYes }));

    expect(await screen.findByText(/The sitting could not be ended: practice exam s9 not found/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: t.underWayTitle })).toBeTruthy();
  });
});

describe('earlier sittings', () => {
  it('are listed with where to open each', () => {
    show([summary('s1', true)]);

    expect(screen.getByRole('heading', { name: t.earlierTitle })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open: Sitting of/ }).getAttribute('href')).toBe('/practice-exam/s1?packId=demo-nl');
    expect(screen.getByText(t.sittingFinished)).toBeTruthy();
  });
});
