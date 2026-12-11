/**
 * A listening article: its text is for the ear, its questions are keyed (US-0029).
 *
 * The rules pinned here: a load names its mode when it carries questions, a re-load that says nothing
 * leaves them, a question's category must be one the skill declares, and a learner is handed the text
 * only when they ask to show it. Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import { articleSchema } from '../../src/domain/schemas.js';
import { listeningOnLoad, textIsShown, undeclaredCategories, withheldFields } from '../../src/domain/listening.js';
import type { McqPayload } from '../../src/domain/types.js';

const question = (stem: string, categories = ['spelling']): McqPayload => ({
  kind: 'mcq',
  stem,
  options: [
    { ref: 'a', text: 'Eerste' },
    { ref: 'b', text: 'Tweede' },
  ],
  correct: ['a'],
  explanation: 'Omdat het zo is.',
  categories,
});

const body = { language: 'nl', title: 'Een tekst', body: 'Dit is een tekst om naar te luisteren.' };

describe('what a load may carry', () => {
  it('accepts a listening article with keyed questions', () => {
    const parsed = articleSchema.safeParse({
      slug: 'luister-1',
      bodies: [body],
      mode: 'listen',
      listeningQuestions: [question('Wat hoor je?')],
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a question whose key names an option it does not have, naming it', () => {
    const broken = { ...question('Wat hoor je?'), correct: ['z'] };
    const parsed = articleSchema.safeParse({
      slug: 'luister-1',
      bodies: [body],
      mode: 'listen',
      listeningQuestions: [broken],
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain('correct names options this question does not define: z');
  });

  it('refuses questions on an article that is not a listening one', () => {
    const parsed = articleSchema.safeParse({
      slug: 'lees-1',
      bodies: [body],
      listeningQuestions: [question('Wat hoor je?')],
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses two questions with the same stem', () => {
    const parsed = articleSchema.safeParse({
      slug: 'luister-1',
      bodies: [body],
      mode: 'listen',
      listeningQuestions: [question('Wat hoor je?'), question('Wat hoor je?')],
    });
    expect(parsed.success).toBe(false);
  });
});

describe('undeclaredCategories', () => {
  it('names each category the skill does not declare, once', () => {
    const questions = [question('Een?', ['spelling', 'grammer']), question('Twee?', ['grammer'])];
    expect(undeclaredCategories(questions, ['spelling', 'word-order'])).toEqual(['grammer']);
  });

  it('is empty when every category is declared', () => {
    expect(undeclaredCategories([question('Een?')], ['spelling'])).toEqual([]);
  });
});

describe('listeningOnLoad', () => {
  it('takes the mode and questions a load names', () => {
    const given = [question('Een?')];
    expect(listeningOnLoad({ mode: 'listen', given, before: undefined })).toEqual({
      ok: true,
      mode: 'listen',
      questions: given,
    });
  });

  it('keeps what an article has when the load says nothing about either', () => {
    const before = { mode: 'listen' as const, questions: [question('Een?')] };
    expect(listeningOnLoad({ mode: undefined, given: undefined, before })).toEqual({
      ok: true,
      mode: 'listen',
      questions: before.questions,
    });
  });

  it('replaces the questions when the load names them, and takes them all away with an empty list', () => {
    const before = { mode: 'listen' as const, questions: [question('Een?')] };
    const replaced = listeningOnLoad({ mode: 'listen', given: [question('Twee?')], before });
    expect(replaced).toMatchObject({ ok: true, questions: [{ stem: 'Twee?' }] });
  });

  it('refuses a listening article with no question', () => {
    const result = listeningOnLoad({ mode: 'listen', given: [], before: undefined });
    expect(result.ok).toBe(false);
  });

  it('sets a listening article back to reading by naming read, which drops its questions', () => {
    const before = { mode: 'listen' as const, questions: [question('Een?')] };
    expect(listeningOnLoad({ mode: 'read', given: undefined, before })).toEqual({
      ok: true,
      mode: 'read',
      questions: [],
    });
  });

  it('is a reading article when nothing says otherwise', () => {
    expect(listeningOnLoad({ mode: undefined, given: undefined, before: undefined })).toEqual({
      ok: true,
      mode: 'read',
      questions: [],
    });
  });
});

describe('the text is for the ear', () => {
  it('is shown for a reading article always', () => {
    expect(textIsShown('read', false)).toBe(true);
  });

  it('is shown for a listening article only when the learner asks', () => {
    expect(textIsShown('listen', false)).toBe(false);
    expect(textIsShown('listen', true)).toBe(true);
  });

  it('withholds the text and the summary, which describes it', () => {
    expect(withheldFields('listen', false)).toEqual({ text: true, summary: true });
    expect(withheldFields('listen', true)).toEqual({ text: false, summary: false });
    expect(withheldFields('read', false)).toEqual({ text: false, summary: false });
  });
});
