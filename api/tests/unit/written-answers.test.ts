/**
 * An article's questions and the written answers given to them (ADR-0035 §1).
 *
 * The rules that matter: a question keeps its id when the article is loaded again, an id of a
 * question that was removed is never given to another, and an answer must name a question the
 * article carries. Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import { assignQuestionIds, checkArticleAnswers } from '../../src/domain/written-answers.js';

describe('assignQuestionIds', () => {
  it('numbers the questions of an article loaded for the first time, in order', () => {
    const assigned = assignQuestionIds(undefined, [{ prompt: 'Eerste?' }, { prompt: 'Tweede?', minWords: 40 }]);
    expect(assigned).toEqual([
      { id: 'q1', prompt: 'Eerste?' },
      { id: 'q2', prompt: 'Tweede?', minWords: 40 },
    ]);
  });

  it('keeps the id of a question whose prompt is unchanged when the article is loaded again', () => {
    const before = assignQuestionIds(undefined, [{ prompt: 'Eerste?' }, { prompt: 'Tweede?' }]);
    const after = assignQuestionIds(before, [{ prompt: 'Tweede?' }, { prompt: 'Eerste?' }]);
    expect(after.map((question) => [question.id, question.prompt])).toEqual([
      ['q2', 'Tweede?'],
      ['q1', 'Eerste?'],
    ]);
  });

  it('keeps an id that is written out, even when the prompt is reworded', () => {
    const before = assignQuestionIds(undefined, [{ prompt: 'Eerste?' }]);
    const after = assignQuestionIds(before, [{ id: 'q1', prompt: 'Eerste, anders gevraagd?' }]);
    expect(after).toEqual([{ id: 'q1', prompt: 'Eerste, anders gevraagd?' }]);
  });

  it('never gives a new question the id of one that was taken away', () => {
    const before = assignQuestionIds(undefined, [{ prompt: 'Eerste?' }, { prompt: 'Tweede?' }]);
    const after = assignQuestionIds(before, [{ prompt: 'Nieuw?' }]);
    expect(after.map((question) => question.id)).toEqual(['q3']);
  });

  it('never gives an id again that the article has carried, even after every question was cleared', () => {
    const assigned = assignQuestionIds([], [{ prompt: 'Nieuw?' }, { prompt: 'Ook nieuw?' }], ['q1', 'q2']);
    expect(assigned.map((question) => question.id)).toEqual(['q3', 'q4']);
  });

  it('gives two questions with the same prompt an id each', () => {
    const assigned = assignQuestionIds(undefined, [{ prompt: 'Zelfde?' }, { prompt: 'Zelfde?' }]);
    expect(new Set(assigned.map((question) => question.id)).size).toBe(2);
  });

  it('skips an id that another question writes out', () => {
    const assigned = assignQuestionIds(undefined, [{ prompt: 'Zonder?' }, { id: 'q1', prompt: 'Met?' }]);
    expect(assigned.map((question) => [question.id, question.prompt])).toEqual([
      ['q2', 'Zonder?'],
      ['q1', 'Met?'],
    ]);
  });
});

describe('checkArticleAnswers', () => {
  const questions = [
    { id: 'q1', prompt: 'Eerste?' },
    { id: 'q2', prompt: 'Tweede?' },
  ];

  it('accepts answers that name questions the article carries', () => {
    expect(checkArticleAnswers(questions, [{ questionId: 'q2', text: 'Een antwoord.' }])).toEqual({
      empty: false,
      unknown: [],
    });
  });

  it('calls answers empty when none has any text, whitespace included', () => {
    expect(checkArticleAnswers(questions, [{ questionId: 'q1', text: '   ' }]).empty).toBe(true);
  });

  it('names the questions an answer points at that the article does not carry', () => {
    expect(
      checkArticleAnswers(questions, [
        { questionId: 'q9', text: 'x' },
        { questionId: 'q1', text: 'y' },
      ]).unknown,
    ).toEqual(['q9']);
  });
});
