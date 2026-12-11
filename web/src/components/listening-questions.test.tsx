/**
 * A listening text's questions: one at a time, graded by the key on the server, the verdict in words with
 * the key and why after each, and the count of what is answered (US-0026, AC-3).
 *
 * The api client is mocked: under test is what the learner sees and what is asked for. Invented content
 * only (ADR-0006).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ListeningQuestions } from './listening-questions';
import { getDictionary } from '@/i18n/dictionaries';
import type { DueItem, McqAttemptResult } from '@/lib/types';

const clientApi = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
  isSessionExpired: (cause: unknown) => (cause as { status?: number })?.status === 401,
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
const t = dictionary.listening;

const progress = {
  stage: 1,
  streak: 0,
  stage1Cleared: false,
  stage2Cleared: false,
  mastered: false,
  attempts: 0,
  correct: 0,
} as const;

const question = (id: string, prompt: string, extra: Partial<DueItem['prompt']> = {}): DueItem => ({
  drillItemId: id,
  stage: 1,
  prompt: {
    kind: 'mcq',
    stage: 1,
    prompt,
    options: [
      { ref: 'a', text: 'In Utrecht' },
      { ref: 'b', text: 'In Delft' },
    ],
    choose: 1,
    multiple: false,
    ...extra,
  } as DueItem['prompt'],
  progress,
});

const verdict = (correct: boolean, extra: Partial<McqAttemptResult> = {}): McqAttemptResult => ({
  drillItemId: 'q1',
  correct,
  overridden: false,
  expected: 'a',
  correctRefs: ['a'],
  explanation: 'Ze noemt de stad zelf.',
  distractors: [{ ref: 'b', why: 'Delft komt niet voor.' }],
  progress,
  ...extra,
});

function show(questions: DueItem[], total = questions.length, answeredBefore: string[] = []) {
  return render(
    <ListeningQuestions
      questions={questions}
      total={total}
      answeredBefore={answeredBefore}
      contentLanguage="nl"
      dictionary={dictionary}
    />,
  );
}

describe('ListeningQuestions', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('asks one question at a time and says how many are answered', () => {
    show([question('q1', 'Waar verhuist ze naartoe?'), question('q2', 'Wanneer?')], 3, ['q3']);

    expect(screen.getByText('Waar verhuist ze naartoe?')).toBeTruthy();
    expect(screen.queryByText('Wanneer?')).toBeNull();
    expect(screen.getByText(t.questionOf.replace('{n}', '1').replace('{total}', '2'), { selector: 'h3' })).toBeTruthy();
    expect(screen.getByText('1 of 3 questions answered')).toBeTruthy();
    // Nothing of the key is on the page before the learner commits.
    expect(screen.queryByText(t.theKey)).toBeNull();
  });

  it('keeps the question’s words in the text’s language', () => {
    show([question('q1', 'Waar verhuist ze naartoe?')]);
    expect(screen.getByText('Waar verhuist ze naartoe?').getAttribute('lang')).toBe('nl');
  });

  it('offers nothing to check until an option is chosen, and then posts the choice to the drill', async () => {
    clientApi.mockResolvedValue(verdict(true));
    show([question('q1', 'Waar?')]);

    const check = screen.getByRole('button', { name: t.check }) as HTMLButtonElement;
    expect(check.disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'In Utrecht' }));
    expect(check.disabled).toBe(false);
    fireEvent.click(check);

    await waitFor(() =>
      expect(clientApi).toHaveBeenCalledWith('/v1/drills/q1/attempts', { method: 'POST', body: { stage: 1, given: ['a'] } }),
    );
  });

  it('says right in words with the key and why, and counts the question answered', async () => {
    clientApi.mockResolvedValue(verdict(true));
    show([question('q1', 'Waar?')], 2);

    fireEvent.click(screen.getByRole('radio', { name: 'In Utrecht' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));

    expect(await screen.findByText(t.right)).toBeTruthy();
    expect((screen.getByText(t.theKey + ':').parentElement as HTMLElement).textContent).toContain('In Utrecht');
    expect(screen.getByText('Ze noemt de stad zelf.')).toBeTruthy();
    expect(screen.getByText('Delft komt niet voor.')).toBeTruthy();
    expect(screen.getByText('1 of 2 questions answered')).toBeTruthy();
    // The options can no longer be changed once there is a verdict.
    expect((screen.getByRole('radio', { name: 'In Utrecht' }).closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
  });

  it('says not right in words, and names the key as well as what was chosen', async () => {
    clientApi.mockResolvedValue(verdict(false));
    show([question('q1', 'Waar?')]);

    fireEvent.click(screen.getByRole('radio', { name: 'In Delft' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));

    expect(await screen.findByText(t.wrong)).toBeTruthy();
    const chosen = screen.getByText(t.yourAnswer + ':').parentElement as HTMLElement;
    const key = screen.getByText(t.theKey + ':').parentElement as HTMLElement;
    expect(chosen.textContent).toContain('In Delft');
    expect(key.textContent).toContain('In Utrecht');
  });

  it('goes on to the next question, and at the last says how it went and lets the learner go through again', async () => {
    clientApi.mockResolvedValueOnce(verdict(true)).mockResolvedValueOnce(verdict(false, { drillItemId: 'q2' }));
    show([question('q1', 'Eerste?'), question('q2', 'Tweede?')]);

    fireEvent.click(screen.getByRole('radio', { name: 'In Utrecht' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));
    fireEvent.click(await screen.findByRole('button', { name: t.nextQuestion }));

    expect(await screen.findByText('Tweede?')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'In Delft' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));
    fireEvent.click(await screen.findByRole('button', { name: t.finishQuestions }));

    expect(await screen.findByText(t.doneTitle)).toBeTruthy();
    expect(screen.getByText('1 of 2 right this time.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.again }));
    expect(await screen.findByText('Eerste?')).toBeTruthy();
  });

  it('takes several options for a question that asks for more, and posts them all', async () => {
    clientApi.mockResolvedValue(verdict(true, { correctRefs: ['a', 'b'] }));
    show([question('q1', 'Welke steden?', { choose: 2, multiple: true })]);

    expect(screen.getByRole('group', { name: 'Choose 2.' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'In Utrecht' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'In Delft' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));

    await waitFor(() =>
      expect(clientApi).toHaveBeenCalledWith('/v1/drills/q1/attempts', { method: 'POST', body: { stage: 1, given: ['a', 'b'] } }),
    );
  });

  it('says in words when the answer could not be checked, and keeps the choice', async () => {
    clientApi.mockRejectedValue(Object.assign(new Error('nope'), { status: 500 }));
    show([question('q1', 'Waar?')]);

    fireEvent.click(screen.getByRole('radio', { name: 'In Utrecht' }));
    fireEvent.click(screen.getByRole('button', { name: t.check }));

    expect((await screen.findByRole('alert')).textContent).toBe(dictionary.common.error);
    expect((screen.getByRole('radio', { name: 'In Utrecht' }) as HTMLInputElement).checked).toBe(true);
  });

  it('says every question is answered when none is dealt any more because each was cleared', () => {
    show([], 2, ['q1', 'q2']);
    expect(screen.getByText(t.allCleared)).toBeTruthy();
    expect(screen.getByText('2 of 2 questions answered')).toBeTruthy();
  });

  it('says there is nothing to answer for a text with no questions', () => {
    show([], 0);
    expect(screen.getByText(t.noQuestions)).toBeTruthy();
  });
});
