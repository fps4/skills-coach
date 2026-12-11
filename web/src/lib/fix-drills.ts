/**
 * Today's drills, as rules (ADR-0036 §4, §7): which key does what, what the verdict says, and what
 * the page tells the learner when there is nothing to do.
 *
 * Kept out of the component, as the flashcards' are (`flashcards.ts`), so the keyboard the buttons
 * advertise and the one the handler obeys cannot drift apart, and so each rule is tested as a rule.
 * Nothing here judges an answer: the verdict comes from the server, which holds the key.
 */

import type { FixAttemptResult, FixForm } from './types';

export type FixAction =
  | { type: 'check' }
  | { type: 'next' }
  /** Open the form that marks the key wrong. */
  | { type: 'dispute' }
  /** Take the nth word of the bank into the sentence, or pick the nth option (0-based). */
  | { type: 'pick'; index: number }
  /** Send the last word of the sentence back to the bank. */
  | { type: 'undo' }
  | { type: 'clear' };

/** Where the learner is with the drill in front of them. */
export type FixPhase = 'answering' | 'graded' | 'idle';

export interface FixKeyContext {
  form: FixForm;
  phase: FixPhase;
  /** There is something to check: text typed, an option picked, or words in the sentence. */
  canCheck: boolean;
  /** Words still in the bank (`order`), or options on offer (`choose`). */
  choices: number;
  /** Words already in the sentence (`order`). */
  built: number;
  /** The key can still be marked wrong: a verdict is in, and the drill is not already withdrawn. */
  canDispute?: boolean;
}

/**
 * The keys of this surface, for the legend and for `aria-keyshortcuts`: one source, so what is shown
 * is what is obeyed.
 */
export const FIX_SHORTCUTS = {
  check: { keys: ['Enter'], badge: '↵' },
  next: { keys: ['n', 'Enter'], badge: 'N' },
  dispute: { keys: ['d'], badge: 'D' },
  pick: { keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'], badge: '1–9' },
  undo: { keys: ['Backspace', 'u'], badge: '⌫' },
  clear: { keys: ['c'], badge: 'C' },
} as const;

/** The parts of a keyboard event the map reads. A real `KeyboardEvent` satisfies it. */
export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
  target: EventTarget | null;
}

/** Text fields take the keys as typing. A radio button or a checkbox is an input too, but nothing is typed into it. */
function typingInto(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const element = target as HTMLElement;
  if (element.isContentEditable) return true;
  const tag = element.tagName;
  if (tag === 'SELECT') return true;
  if (tag === 'TEXTAREA') return !(element as HTMLTextAreaElement).readOnly && !(element as HTMLTextAreaElement).disabled;
  if (tag !== 'INPUT') return false;
  const field = element as HTMLInputElement;
  if (field.readOnly || field.disabled) return false;
  return !['radio', 'checkbox', 'button', 'submit'].includes(field.type);
}

/** Enter and Space on a focused button already activate it; acting on them twice would skip a drill. */
function activatesNatively(target: EventTarget | null, key: string): boolean {
  if (key !== ' ' && key !== 'Enter') return false;
  const tag = (target as HTMLElement | null)?.tagName;
  return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
}

/**
 * Which action a key press stands for, or null to leave it alone.
 *
 * Ignored outright: anything with Ctrl, ⌘ or Alt, anything already handled, and anything typed into
 * a text field (a gap or a rewrite handles its own Enter). A key that means nothing in the current
 * phase is null too, so it falls through to the page.
 */
export function keyAction(event: KeyInput, context: FixKeyContext): FixAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return null;
  if (typingInto(event.target) || activatesNatively(event.target, event.key)) return null;

  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

  if (context.phase === 'graded') {
    if (key === 'd' && context.canDispute) return { type: 'dispute' };
    return key === 'n' || key === 'Enter' ? { type: 'next' } : null;
  }
  if (context.phase !== 'answering') return null;

  if (key === 'Enter') return context.canCheck ? { type: 'check' } : null;

  if (context.form === 'choose' || context.form === 'order') {
    if (/^[1-9]$/.test(key)) {
      const index = Number(key) - 1;
      return index < context.choices ? { type: 'pick', index } : null;
    }
  }
  if (context.form === 'order') {
    if ((key === 'Backspace' || key === 'u') && context.built > 0) return { type: 'undo' };
    if (key === 'c' && context.built > 0) return { type: 'clear' };
  }
  return null;
}

/** What the answer is, in the shape the attempt route takes: the text, the option, or the words in order. */
export function givenFor(form: FixForm, input: { text: string; chosen: string | null; built: string[] }): string | string[] {
  if (form === 'order') return input.built;
  if (form === 'choose') return input.chosen ?? '';
  return input.text.trim();
}

/** Is there anything to check yet? An empty gap or an empty sentence is not an answer. */
export function canCheck(form: FixForm, input: { text: string; chosen: string | null; built: string[] }): boolean {
  if (form === 'order') return input.built.length > 0;
  if (form === 'choose') return input.chosen !== null;
  return input.text.trim() !== '';
}

/** What the verdict line says. The component turns it into words from the dictionary. */
export type VerdictLine =
  | { kind: 'right' }
  | { kind: 'wrong' }
  /** An order with some words in the right place: how many, of how many. */
  | { kind: 'wrong-order'; inPlace: number; total: number };

export function verdictLine(result: Pick<FixAttemptResult, 'correct' | 'marks'>): VerdictLine {
  if (result.correct) return { kind: 'right' };
  const marks = result.marks;
  if (marks && marks.length > 0) return { kind: 'wrong-order', inPlace: marks.filter(Boolean).length, total: marks.length };
  return { kind: 'wrong' };
}

/**
 * How many drills are still to come once the one in front of the learner is done.
 * `index` is the position of the drill shown, from 0.
 */
export function leftAfterThis(total: number, index: number): number {
  return Math.max(0, total - index - 1);
}

/**
 * What a `choose` option turned out to be, once there is a verdict. The comparison is the server's
 * own (case, spacing and final punctuation do not matter), so the right option is marked whichever
 * way it is written back.
 */
export function optionVerdict(
  option: string,
  expected: string,
  chosen: string | null,
): 'correct' | 'missed' | 'wrong' | undefined {
  const same = (a: string, b: string): boolean => canonical(a) === canonical(b);
  const isKey = same(option, expected);
  const isChosen = chosen !== null && same(option, chosen);
  if (isKey) return isChosen ? 'correct' : 'missed';
  return isChosen ? 'wrong' : undefined;
}

/** `api/src/domain/matching.ts::normalize`, read the same way: edge punctuation, case and spacing are noise. */
const EDGE_PUNCTUATION = /^[\s"'“”‘’]+|[\s"'“”‘’.,;:!?]+$/g;

function canonical(text: string): string {
  return text.normalize('NFC').replace(EDGE_PUNCTUATION, '').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

/** The mark of the gap in a `gap` drill's prompt (`domain/fix-drill.ts::GAP_MARK`). */
export const GAP_MARK = '___';

/** A gap drill's prompt, split around the first gap; null when it has none to show. */
export function splitAtGap(prompt: string): { before: string; after: string } | null {
  const at = prompt.indexOf(GAP_MARK);
  if (at < 0) return null;
  return { before: prompt.slice(0, at), after: prompt.slice(at + GAP_MARK.length) };
}

/** What the page says when no drill is waiting. */
export type EmptyState =
  /** The learner has just worked their last one. */
  | 'finished'
  /** Some category still needs work, so drills will come: as they fall due, or as a coach writes them. */
  | 'on-their-way'
  /** Nothing needs work, so there is nothing to wait for. */
  | 'none-coming';

export function emptyState(input: { answeredNow: number; categoriesNeedingWork: number }): EmptyState {
  if (input.answeredNow > 0) return 'finished';
  return input.categoriesNeedingWork > 0 ? 'on-their-way' : 'none-coming';
}

/** The reason a learner gives for a wrong key is one line of this many characters at most (`DISPUTE_REASON_MAX`). */
export const DISPUTE_REASON_MAX = 300;

/** A reason can be sent once it has something in it. The api trims it, and so does this. */
export function reasonReady(reason: string): boolean {
  return reason.trim() !== '';
}

/**
 * Where the numbers on a drill stand when some have been withdrawn: a withdrawn drill leaves the round,
 * so the total drops with it and the drills after it keep their count.
 * `index` is the place of the drill shown in the list the api gave; `shownWithdrawn` is whether it is itself withdrawn.
 */
export function roundCounts(input: { listed: number; index: number; withdrawn: number; shownWithdrawn: boolean }): {
  position: number;
  total: number;
  left: number;
} {
  const before = input.withdrawn - (input.shownWithdrawn ? 1 : 0);
  return {
    position: input.index + 1 - before,
    total: input.listed - input.withdrawn,
    left: leftAfterThis(input.listed, input.index),
  };
}
