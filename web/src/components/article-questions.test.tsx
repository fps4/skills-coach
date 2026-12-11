/**
 * The questions under an article and what the page says of the answers (ADR-0035 §1, §11).
 *
 * The api client is mocked: under test is what the learner sees and what is sent, not the transport.
 * Invented content only (ADR-0006).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { ArticleQuestions } from './article-questions';
import { getDictionary } from '@/i18n/dictionaries';
import type { ArticleQuestion, Correction, HandIn, Pack } from '@/lib/types';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));

const clientApi = vi.hoisted(() => vi.fn());
const getUserMedia = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
  clientUpload: vi.fn(),
  isSessionExpired: () => false,
  ApiError: class ApiError extends Error {},
}));

const dictionary = getDictionary();
const HANDED_IN = '2026-01-05T10:00:00.000Z';
const MINUTE = 60 * 1000;
const at = (minutes: number) => new Date(HANDED_IN).getTime() + minutes * MINUTE;

const questions: ArticleQuestion[] = [
  { id: 'q1', prompt: 'Waarom faalt het?' },
  { id: 'q2', prompt: 'Wat doe je dan?', minWords: 40 },
];

const categories: Pack['errorCategories'] = [
  {
    id: 'word-order',
    label: 'Word order',
    fine: [{ id: 'word-order.verb-last', name: 'Verb last after a conjunction', rule: 'After omdat the verb goes last.' }],
  },
];

const waitingHandIn = (overrides: Partial<HandIn['submission']> = {}, waitsForWeeklyLimit = false): HandIn => ({
  submission: {
    submissionId: 's1',
    packId: 'p1',
    source: { kind: 'article', id: 'a1' },
    answers: [{ ref: 'q1', text: 'Omdat het is koud.' }],
    status: 'pending',
    createdAt: HANDED_IN,
    ...overrides,
  },
  correction: null,
  waitsForWeeklyLimit,
});

const corrected = (items: Correction['items']): HandIn => ({
  ...waitingHandIn({ status: 'corrected' }),
  correction: { correctionId: 'c1', submissionId: 's1', items, categoryTally: {}, at: HANDED_IN },
});

function renderQuestions(handIns: HandIn[] = [], renderedAt = at(0)) {
  return render(
    <ArticleQuestions
      articleId="a1"
      questions={questions}
      handIns={handIns}
      categories={categories}
      contentLanguage="nl"
      renderedAt={renderedAt}
      dictionary={dictionary}
    />,
  );
}

describe('ArticleQuestions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    clientApi.mockResolvedValue({});
  });
  afterEach(cleanup);

  it('shows every question with a labelled answer box', () => {
    renderQuestions();
    expect(screen.getByLabelText('Waarom faalt het?')).toBeInstanceOf(HTMLTextAreaElement);
    expect(screen.getByLabelText('Wat doe je dan?')).toBeInstanceOf(HTMLTextAreaElement);
    expect(screen.getByText('Aim for at least 40 words.')).toBeTruthy();
  });

  it('puts a recorder under each question, closed, and asks for no microphone until the learner presses Record (US-0024)', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    vi.stubGlobal('MediaRecorder', class {});
    renderQuestions();

    const entries = screen.getAllByRole('button', { name: dictionary.recorder.entry });
    expect(entries).toHaveLength(2);
    expect(entries[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('group')).toBeNull();

    fireEvent.click(entries[1] as HTMLElement);
    const group = await screen.findByRole('group', { name: /Answer by speaking: Wat doe je dan\?/ });
    expect(entries[1]?.getAttribute('aria-expanded')).toBe('true');
    expect(within(group).getByText(/kept for 30 days after it has been analysed/)).toBeTruthy();
    expect(within(group).getByRole('button', { name: dictionary.recorder.record })).toBeTruthy();
    expect(screen.getAllByRole('group')).toHaveLength(1);
    expect(getUserMedia).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('keeps a draft in the browser and restores it after a reload', async () => {
    const first = renderQuestions();
    fireEvent.change(screen.getByLabelText('Waarom faalt het?'), { target: { value: 'Omdat het is koud.' } });
    await waitFor(() => expect(window.localStorage.getItem('sc.draft.article.a1')).toContain('Omdat het is koud.'));
    first.unmount();

    renderQuestions();
    await waitFor(() =>
      expect((screen.getByLabelText('Waarom faalt het?') as HTMLTextAreaElement).value).toBe('Omdat het is koud.'),
    );
  });

  it('hands in only the questions that have an answer, then drops the draft and looks again', async () => {
    renderQuestions();
    fireEvent.change(screen.getByLabelText('Wat doe je dan?'), { target: { value: '  Ik schakel over.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand in answers' }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(clientApi).toHaveBeenCalledWith('/v1/reading/a1/answers', {
      method: 'POST',
      body: { answers: [{ questionId: 'q2', text: 'Ik schakel over.' }] },
    });
    expect(window.localStorage.getItem('sc.draft.article.a1')).toBeNull();
    // The box is emptied in the same step as the refresh, but it is drawn a moment after it: wait for it.
    await waitFor(() => expect((screen.getByLabelText('Wat doe je dan?') as HTMLTextAreaElement).value).toBe(''));
  });

  it('refuses an empty hand-in without calling the api, and says so', () => {
    renderQuestions();
    fireEvent.click(screen.getByRole('button', { name: 'Hand in answers' }));
    expect(clientApi).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(dictionary.reading.nothingToHandIn);
  });

  it('says answers handed in wait for correction, with the answer and its question', () => {
    renderQuestions([waitingHandIn()], at(2));
    expect(within(screen.getByRole('status')).getByText('Waiting for correction.')).toBeTruthy();
    expect(screen.getByText('Omdat het is koud.')).toBeTruthy();
    expect(screen.queryByText('The correction is late.')).toBeNull();
  });

  it('says the correction is late after ten minutes, and that the answers stay queued', () => {
    renderQuestions([waitingHandIn()], at(10));
    const status = screen.getByRole('status');
    expect(within(status).getByText('The correction is late.')).toBeTruthy();
    expect(within(status).getByText(/stay queued/)).toBeTruthy();
  });

  it('says answers held back wait for the weekly limit, not that they are late', () => {
    renderQuestions([waitingHandIn({}, true)], at(45));
    const status = screen.getByRole('status');
    expect(within(status).getByText('Waiting for the weekly limit.')).toBeTruthy();
    expect(screen.queryByText('The correction is late.')).toBeNull();
  });

  it('shows each mistake with original, corrected, its category’s name and rule, and why', () => {
    renderQuestions(
      [
        corrected([
          {
            original: 'Omdat het is koud.',
            corrected: 'Omdat het koud is.',
            categories: ['word-order.verb-last'],
            explanation: 'The verb goes to the end.',
          },
        ]),
      ],
      at(30),
    );
    expect(screen.getByText('Omdat het koud is.')).toBeTruthy();
    expect(screen.getAllByText('Omdat het is koud.').length).toBeGreaterThan(0);
    expect(screen.getByText('Verb last after a conjunction')).toBeTruthy();
    expect(screen.getByText('After omdat the verb goes last.')).toBeTruthy();
    expect(screen.getByText('The verb goes to the end.')).toBeTruthy();
    expect(screen.queryByText('word-order.verb-last')).toBeNull();
  });

  it('says a correction with no mistakes was corrected with nothing to change', () => {
    renderQuestions([corrected([])], at(30));
    expect(within(screen.getByRole('status')).getByText('Corrected, with nothing to change.')).toBeTruthy();
    expect(screen.queryByText('Waiting for correction.')).toBeNull();
  });
});
