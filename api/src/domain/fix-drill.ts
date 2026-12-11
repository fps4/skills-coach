/**
 * A drill that fixes one mistake: its four forms, the rules its key must satisfy, and how an answer
 * is checked against it (ADR-0036 §4).
 *
 * A drill is stored with its key before the learner sees it, in a form the runtime grades by rule —
 * so nothing is judged while a learner practises, and a key that does not fit its form is refused
 * where the drill is published rather than marking every learner wrong forever (the reasoning of
 * `mcq`'s answer key, ADR-0014).
 *
 *   gap      the learner fills the gap; matched ignoring case, spacing and final punctuation
 *   choose   the learner picks one option; only the key's is right
 *   order    the learner puts the words in order; only the key order is right, as the sentence builder
 *   rewrite  the learner rewrites the sentence; matched like a gap
 *
 * Free text is compared with `matching.ts::normalize` and nothing looser: a sentence is not a
 * vocabulary entry, so a leading article is not dropped and a comma does not start a second meaning.
 * A learner's alternative is a variant the author listed, not something the matcher guesses.
 *
 * Pure: no I/O, no clock.
 */

import { normalize } from './matching.js';
import { checkOrder, isPermutation, renderOrder, shuffleParts } from './word-order.js';
import type { FixForm, FixPayload, Stage } from './types.js';

export const FIX_FORMS: readonly FixForm[] = ['gap', 'choose', 'order', 'rewrite'];

/** What marks the gap in a `gap` drill's prompt. */
export const GAP_MARK = '___';

const sameText = (a: string, b: string): boolean => normalize(a) === normalize(b);

const isBlank = (text: string): boolean => normalize(text) === '';

/**
 * Every rule this drill breaks, each a sentence that names the rule. Empty when it is sound.
 *
 * `payload` is read as it comes off the schema, so the fields a form does not use may be present and
 * the key may be missing (an empty string): the rules say what is wrong, not the schema's "Required".
 */
export function fixDrillProblems(payload: FixPayload): string[] {
  const problems: string[] = [];
  const { form, key, options, parts, variants } = payload;
  const textKey = typeof key === 'string';

  if (form !== 'order') {
    if (!textKey || isBlank(key)) {
      problems.push(`a ${form} drill needs a key: ${KEY_MEANS[form]}`);
    }
  }
  if (form !== 'choose' && options !== undefined) {
    problems.push(`only a choose drill has options, and this one is a ${form} drill`);
  }
  if (form !== 'order' && parts !== undefined) {
    problems.push(`only an order drill has words to put in order, and this one is a ${form} drill`);
  }
  if ((form === 'choose' || form === 'order') && variants.length > 0) {
    problems.push(`a ${form} drill has one right answer, so it takes no variants`);
  }

  if (form === 'gap' && !payload.prompt.includes(GAP_MARK)) {
    problems.push(`a gap drill marks its gap with ${GAP_MARK} in the prompt`);
  }

  if (form === 'choose') {
    const list = options ?? [];
    if (list.length < 2) {
      problems.push('a choose drill offers at least two options');
    }
    const normalised = list.map(normalize);
    if (new Set(normalised).size !== normalised.length) {
      problems.push('the options of a choose drill differ from each other');
    }
    if (textKey && !isBlank(key) && !list.some((option) => sameText(option, key))) {
      problems.push('the key of a choose drill is one of its options');
    }
  }

  if (form === 'order') {
    const words = Array.isArray(key) ? key : [];
    const bank = parts ?? [];
    if (words.length < 2) {
      problems.push('an order drill needs a key: the words in the right order, at least two');
    } else if (!isPermutation(words, bank)) {
      problems.push('the key of an order drill is a permutation of its words: the same words, in the right order');
    }
  }

  return problems;
}

const KEY_MEANS: Record<Exclude<FixForm, 'order'>, string> = {
  gap: 'the words that fill the gap',
  choose: 'the text of the right option',
  rewrite: 'the corrected sentence',
};

/** What the learner is shown. The key, the variants, the reason and the source are not in it. */
export interface FixPrompt {
  kind: 'fix';
  stage: Stage;
  form: FixForm;
  prompt: string;
  fineCategory: string;
  /** `choose`: the options, shuffled deterministically from the seed. */
  options?: string[];
  /** `order`: the words, shuffled deterministically from the seed. */
  bank?: string[];
}

export function fixPrompt(payload: FixPayload, stage: Stage, seed = 1): FixPrompt {
  return {
    kind: 'fix',
    stage,
    form: payload.form,
    prompt: payload.prompt,
    fineCategory: payload.fineCategory,
    ...(payload.form === 'choose' ? { options: shuffleParts(payload.options ?? [], seed) } : {}),
    ...(payload.form === 'order' ? { bank: shuffleParts(payload.parts ?? [], seed) } : {}),
  };
}

export interface FixCheck {
  correct: boolean;
  /** The key, as text — revealed once the learner has answered. */
  expected: string;
  /** The other answers that would have been accepted: the variants of a gap or a rewrite. */
  acceptedAlso: string[];
  /** Per-word verdict, for an `order` drill. */
  marks?: boolean[];
}

/**
 * Grade what the learner gave against the key. There is no override and no partial credit: the key
 * and its variants were fixed when the drill was written, and a wrong answer is the learner's own.
 *
 * Nothing the learner gave is ever tolerated beyond the form's rule — a choice that is not one of the
 * options, or an order of other words, is simply not right.
 */
export function checkFix(payload: FixPayload, given: string | string[]): FixCheck {
  if (payload.form === 'order') {
    const words = Array.isArray(payload.key) ? payload.key : [];
    const built = Array.isArray(given) ? given : given.split('|').map((word) => word.trim());
    // The same check the sentence builder makes of a built order, with the key as its one order.
    const check = checkOrder(
      built,
      { kind: 'word-order', sentence: renderOrder(words), parts: words, translation: payload.prompt },
      1,
    );
    return { correct: check.correct, expected: renderOrder(words), acceptedAlso: [], marks: check.marks };
  }

  const key = typeof payload.key === 'string' ? payload.key : '';
  const answer = Array.isArray(given) ? given.join(' ') : given;

  if (payload.form === 'choose') {
    const picked = (payload.options ?? []).some((option) => sameText(option, answer));
    return { correct: picked && sameText(answer, key), expected: key, acceptedAlso: [] };
  }

  const accepted = [key, ...payload.variants];
  return {
    correct: accepted.some((text) => sameText(text, answer)),
    expected: key,
    acceptedAlso: payload.variants,
  };
}
