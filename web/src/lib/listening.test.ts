/**
 * Which texts the Listening surface lists, which of a text's questions are still dealt, and how many are
 * answered (US-0026). Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import {
  QUESTION_LIMIT,
  answeredQuestions,
  audioPath,
  dueQuestions,
  isPreparing,
  listeningHref,
  listeningTexts,
  questionsLine,
  questionsPath,
  speedLabel,
} from './listening';
import type { ArticleSummary, DueItem } from './types';

const text = (articleId: string, extra: Partial<ArticleSummary> = {}): ArticleSummary => ({
  articleId,
  packId: 'demo',
  slug: articleId,
  labels: [],
  addedAt: '2026-01-05T10:00:00.000Z',
  readAt: null,
  language: 'nl',
  title: `Titel ${articleId}`,
  inRequestedLanguage: true,
  languages: ['nl'],
  ...extra,
});

const dealt = (id: string, attempts = 0): DueItem => ({
  drillItemId: id,
  stage: 1,
  prompt: { kind: 'mcq', stage: 1, prompt: 'Waar?', options: [{ ref: 'a', text: 'Hier' }], choose: 1, multiple: false },
  progress: { stage: 1, streak: 0, stage1Cleared: false, stage2Cleared: false, mastered: false, attempts, correct: 0 },
});

describe('listeningTexts', () => {
  it('keeps the texts for the ear, in the order given, and leaves the others to the reading library', () => {
    const articles = [
      text('a', { mode: 'listen', audio: 'ready' }),
      text('b', { mode: 'read' }),
      text('c'),
      text('d', { mode: 'listen', audio: 'preparing' }),
    ];
    expect(listeningTexts(articles).map((article) => article.articleId)).toEqual(['a', 'd']);
  });
});

describe('isPreparing', () => {
  it('is true until the audio has arrived, and for an api that says nothing of it', () => {
    expect(isPreparing({ audio: 'preparing' })).toBe(true);
    expect(isPreparing({})).toBe(true);
    expect(isPreparing({ audio: 'ready' })).toBe(false);
  });
});

describe('dueQuestions', () => {
  it('gives the text’s own questions in the order the text carries them, and nobody else’s', () => {
    const items = [dealt('q3'), dealt('other'), dealt('q1')];
    expect(dueQuestions(['q1', 'q2', 'q3'], items).map((item) => item.drillItemId)).toEqual(['q1', 'q3']);
  });
});

describe('answeredQuestions', () => {
  it('counts a question still dealt only once it has an attempt', () => {
    expect(answeredQuestions(['q1', 'q2'], [dealt('q1', 1), dealt('q2', 0)])).toEqual(['q1']);
  });

  it('counts a question no longer dealt as cleared, and so answered', () => {
    expect(answeredQuestions(['q1', 'q2'], [dealt('q2', 0)])).toEqual(['q1']);
  });

  it('does not take what is missing from a full page for cleared: it may simply not have fitted', () => {
    const full = Array.from({ length: QUESTION_LIMIT }, (_, index) => dealt(`x${index}`, 0));
    expect(answeredQuestions(['q1', 'x1'], full)).toEqual([]);
    expect(answeredQuestions(['q1', 'x1'], [...full.slice(0, 5), dealt('x1', 2)], false)).toEqual(['q1', 'x1']);
  });
});

describe('words and routes', () => {
  it('says how many questions are answered, in the singular too', () => {
    const template = { many: '{answered} of {total} questions answered', one: '{answered} of 1 question answered' };
    expect(questionsLine(template, 2, 3)).toBe('2 of 3 questions answered');
    expect(questionsLine(template, 0, 1)).toBe('0 of 1 question answered');
  });

  it('names the routes the page reads from, with the ids made safe', () => {
    expect(listeningHref('demo.rab12.x y')).toBe('/listening/demo.rab12.x%20y');
    expect(audioPath('demo.rab12.x')).toBe('/v1/reading/demo.rab12.x/audio');
    expect(questionsPath('demo.b1001')).toBe(`/api/v1/drills?blockId=demo.b1001&kind=mcq&limit=${QUESTION_LIMIT}`);
    expect(speedLabel(0.75)).toBe('0.75×');
  });
});
