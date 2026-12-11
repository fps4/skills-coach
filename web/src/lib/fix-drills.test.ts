/**
 * Today's drills' keyboard, verdict line and empty states, as rules (ADR-0036 §4, §7).
 */

import { describe, expect, it } from 'vitest';

import {
  canCheck,
  emptyState,
  givenFor,
  keyAction,
  leftAfterThis,
  reasonReady,
  roundCounts,
  optionVerdict,
  splitAtGap,
  verdictLine,
  type FixKeyContext,
  type KeyInput,
} from './fix-drills';

const press = (key: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: document.body,
  ...extra,
});

const answering = (form: FixKeyContext['form'], extra: Partial<FixKeyContext> = {}): FixKeyContext => ({
  form,
  phase: 'answering',
  canCheck: true,
  choices: 4,
  built: 0,
  ...extra,
});

const field = (tag: 'input' | 'textarea' | 'radio', readOnly = false) => {
  const element = document.createElement(tag === 'textarea' ? 'textarea' : 'input');
  if (tag === 'radio') (element as HTMLInputElement).type = 'radio';
  (element as HTMLInputElement).readOnly = readOnly;
  return element;
};

describe('keyAction', () => {
  it('checks on Enter, but only when there is an answer to check', () => {
    expect(keyAction(press('Enter'), answering('choose'))).toEqual({ type: 'check' });
    expect(keyAction(press('Enter'), answering('choose', { canCheck: false }))).toBeNull();
  });

  it('picks the nth word of the bank, or the nth option, on the digits, and nothing past the last', () => {
    expect(keyAction(press('1'), answering('order', { choices: 3 }))).toEqual({ type: 'pick', index: 0 });
    expect(keyAction(press('3'), answering('order', { choices: 3 }))).toEqual({ type: 'pick', index: 2 });
    expect(keyAction(press('4'), answering('order', { choices: 3 }))).toBeNull();
    expect(keyAction(press('2'), answering('choose'))).toEqual({ type: 'pick', index: 1 });
  });

  it('has no digits for a gap or a rewrite, which are typed', () => {
    expect(keyAction(press('1'), answering('gap'))).toBeNull();
    expect(keyAction(press('1'), answering('rewrite'))).toBeNull();
  });

  it('undoes the last word on Backspace or U and clears on C, once a word is in the sentence', () => {
    expect(keyAction(press('Backspace'), answering('order', { built: 2 }))).toEqual({ type: 'undo' });
    expect(keyAction(press('u'), answering('order', { built: 2 }))).toEqual({ type: 'undo' });
    expect(keyAction(press('c'), answering('order', { built: 2 }))).toEqual({ type: 'clear' });
    expect(keyAction(press('Backspace'), answering('order', { built: 0 }))).toBeNull();
    expect(keyAction(press('u'), answering('choose', { built: 0 }))).toBeNull();
  });

  it('moves on with N or Enter once there is a verdict, and answers nothing else then', () => {
    const graded: FixKeyContext = { ...answering('order'), phase: 'graded' };
    expect(keyAction(press('n'), graded)).toEqual({ type: 'next' });
    expect(keyAction(press('N'), graded)).toEqual({ type: 'next' });
    expect(keyAction(press('Enter'), graded)).toEqual({ type: 'next' });
    expect(keyAction(press('1'), graded)).toBeNull();
    expect(keyAction(press('Backspace'), graded)).toBeNull();
  });

  it('opens the dispute on D after a verdict, once, and not before one or while it is open or done', () => {
    const graded: FixKeyContext = { ...answering('gap'), phase: 'graded', canDispute: true };
    expect(keyAction(press('d'), graded)).toEqual({ type: 'dispute' });
    expect(keyAction(press('D'), graded)).toEqual({ type: 'dispute' });
    expect(keyAction(press('d'), { ...graded, canDispute: false })).toBeNull();
    expect(keyAction(press('d'), answering('gap'))).toBeNull();
    expect(keyAction(press('d', { target: field('input') }), graded)).toBeNull();
  });

  it('leaves a text field alone — typing a "c" or a "1" is not a command', () => {
    expect(keyAction(press('c', { target: field('input') }), answering('order', { built: 1 }))).toBeNull();
    expect(keyAction(press('n', { target: field('textarea') }), { ...answering('rewrite'), phase: 'graded' })).toBeNull();
  });

  it('reads a read-only box, which keeps focus after the verdict, as not being typed into', () => {
    expect(keyAction(press('n', { target: field('input', true) }), { ...answering('gap'), phase: 'graded' })).toEqual({
      type: 'next',
    });
  });

  it('does not treat a radio button as a text field, so the option digits work from the list', () => {
    expect(keyAction(press('2', { target: field('radio') }), answering('choose'))).toEqual({ type: 'pick', index: 1 });
  });

  it('leaves Enter to a focused button, which activates itself', () => {
    const button = document.createElement('button');
    expect(keyAction(press('Enter', { target: button }), answering('choose'))).toBeNull();
    expect(keyAction(press('Enter', { target: button }), { ...answering('choose'), phase: 'graded' })).toBeNull();
  });

  it('leaves the browser’s and the system’s chords alone, and what is already handled', () => {
    expect(keyAction(press('n', { ctrlKey: true }), { ...answering('gap'), phase: 'graded' })).toBeNull();
    expect(keyAction(press('n', { metaKey: true }), { ...answering('gap'), phase: 'graded' })).toBeNull();
    expect(keyAction(press('n', { altKey: true }), { ...answering('gap'), phase: 'graded' })).toBeNull();
    expect(keyAction(press('n', { defaultPrevented: true }), { ...answering('gap'), phase: 'graded' })).toBeNull();
  });

  it('does nothing while nothing is on screen', () => {
    expect(keyAction(press('n'), { ...answering('gap'), phase: 'idle' })).toBeNull();
  });
});

describe('what is sent', () => {
  const none = { text: '', chosen: null, built: [] as string[] };

  it('sends the typed text trimmed for a gap and a rewrite, the option for a choose, the words in order for an order', () => {
    expect(givenFor('gap', { ...none, text: '  is ' })).toBe('is');
    expect(givenFor('rewrite', { ...none, text: ' Zij is thuis. ' })).toBe('Zij is thuis.');
    expect(givenFor('choose', { ...none, chosen: 'dat' })).toBe('dat');
    expect(givenFor('order', { ...none, built: ['ik', 'ga', 'morgen'] })).toEqual(['ik', 'ga', 'morgen']);
  });

  it('is not ready until the form has something: text, an option, a word', () => {
    expect(canCheck('gap', none)).toBe(false);
    expect(canCheck('rewrite', { ...none, text: '   ' })).toBe(false);
    expect(canCheck('gap', { ...none, text: 'is' })).toBe(true);
    expect(canCheck('choose', none)).toBe(false);
    expect(canCheck('choose', { ...none, chosen: 'dat' })).toBe(true);
    expect(canCheck('order', none)).toBe(false);
    expect(canCheck('order', { ...none, built: ['ik'] })).toBe(true);
  });
});

describe('verdictLine', () => {
  it('says right, or wrong, and for an order says how many words were in place', () => {
    expect(verdictLine({ correct: true })).toEqual({ kind: 'right' });
    expect(verdictLine({ correct: false })).toEqual({ kind: 'wrong' });
    expect(verdictLine({ correct: false, marks: [true, false, true, false] })).toEqual({
      kind: 'wrong-order',
      inPlace: 2,
      total: 4,
    });
    // Right is right, whatever the marks.
    expect(verdictLine({ correct: true, marks: [true, true] })).toEqual({ kind: 'right' });
  });
});

describe('how many are left', () => {
  it('counts the drills after the one on screen', () => {
    expect(leftAfterThis(5, 0)).toBe(4);
    expect(leftAfterThis(5, 4)).toBe(0);
    expect(leftAfterThis(0, 0)).toBe(0);
  });
});

describe('optionVerdict', () => {
  it('marks the key right when picked, missed when not, and a wrong pick wrong', () => {
    expect(optionVerdict('dat', 'dat', 'dat')).toBe('correct');
    expect(optionVerdict('dat', 'dat', 'die')).toBe('missed');
    expect(optionVerdict('die', 'dat', 'die')).toBe('wrong');
    expect(optionVerdict('wat', 'dat', 'die')).toBeUndefined();
  });

  it('finds the key the way the server does: case, spacing and edge punctuation do not matter', () => {
    expect(optionVerdict('Dat  is', 'dat is.', null)).toBe('missed');
  });
});

describe('splitAtGap', () => {
  it('splits a gap drill’s prompt around its blank', () => {
    expect(splitAtGap('Ik weet dat zij thuis ___.')).toEqual({ before: 'Ik weet dat zij thuis ', after: '.' });
    expect(splitAtGap('No blank here')).toBeNull();
  });
});

describe('emptyState', () => {
  it('says drills are on their way while a category still needs work', () => {
    expect(emptyState({ answeredNow: 0, categoriesNeedingWork: 2 })).toBe('on-their-way');
  });

  it('says none are coming when nothing needs work', () => {
    expect(emptyState({ answeredNow: 0, categoriesNeedingWork: 0 })).toBe('none-coming');
  });

  it('says the learner is finished once they have worked the last one', () => {
    expect(emptyState({ answeredNow: 3, categoriesNeedingWork: 0 })).toBe('finished');
    expect(emptyState({ answeredNow: 1, categoriesNeedingWork: 2 })).toBe('finished');
  });
});

describe('the reason for a wrong key', () => {
  it('is ready once it has something in it besides spaces', () => {
    expect(reasonReady('')).toBe(false);
    expect(reasonReady('   ')).toBe(false);
    expect(reasonReady(' The verb is fine. ')).toBe(true);
  });
});

describe('roundCounts', () => {
  it('leaves the numbers alone when nothing is withdrawn', () => {
    expect(roundCounts({ listed: 5, index: 1, withdrawn: 0, shownWithdrawn: false })).toEqual({ position: 2, total: 5, left: 3 });
  });

  it('drops the total when the drill on screen is withdrawn, and keeps its place', () => {
    expect(roundCounts({ listed: 5, index: 1, withdrawn: 1, shownWithdrawn: true })).toEqual({ position: 2, total: 4, left: 3 });
  });

  it('counts the drills after a withdrawn one from where they now stand', () => {
    // The first was withdrawn; the second is shown: it is now the first of four.
    expect(roundCounts({ listed: 5, index: 1, withdrawn: 1, shownWithdrawn: false })).toEqual({ position: 1, total: 4, left: 3 });
  });
});
