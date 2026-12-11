/**
 * Word requests: a learner names a word, a coach fills it in, the learner decides (ADR-0023).
 *
 * The runtime generates nothing (ADR-0001). What it can do is hold the question — "what should the
 * card for *verdwijnen* say?" — until a coach answers it through `/coach/v1`, and then hold the answer
 * until the learner has looked at it. These are the rules for that: which order things may happen in,
 * and how what the learner accepted is assembled from what was suggested.
 *
 * Nothing a coach suggests reaches a deck on its own. Accepting is the learner's act, and what they
 * accept is the suggestion *as they edited it*, minus whatever they left out.
 */

/** One inflected or related form, labelled in whatever terms the language uses — "past", "plural". */
export interface TermForm {
  label: string;
  value: string;
}

/**
 * What a card can carry beyond the pair that gets practised.
 *
 * Language-neutral on purpose: a Dutch verb's past tense and an English noun's plural are both just
 * labelled forms, so nothing here knows which language it is holding (ADR-0004). Shown after an
 * answer and on the word list; never graded — only `term` and `translation` are.
 */
export interface TermDetails {
  partOfSpeech?: string;
  forms?: TermForm[];
  /** The translation of the card's `example`, which lives beside `term` because it predates these. */
  exampleTranslation?: string;
  synonyms?: string[];
  antonyms?: string[];
  note?: string;
  /** "Map onto what you know" — the idea in terms the learner already has (ADR-0027). */
  analogy?: string;
  /** A snippet that shows the idea, rendered monospace and never reflowed. */
  code?: string;
  /** Where in the source the card came from — "the guide's section on joins". */
  source?: string;
}

/** What a coach proposes for a requested word. */
export interface TermSuggestion {
  translation: string;
  example?: string;
  hint?: string;
  /** The topic the word belongs in (ADR-0031) — one the deck already uses, or a new label. */
  group?: string;
  details?: TermDetails;
}

/** A field the learner can leave off the card. The translation is not one: it is what is practised. */
export type OptionalTermField = 'example' | 'hint' | 'group' | keyof TermDetails;

export const OPTIONAL_TERM_FIELDS: readonly OptionalTermField[] = [
  'example',
  'hint',
  'group',
  'exampleTranslation',
  'partOfSpeech',
  'forms',
  'synonyms',
  'antonyms',
  'note',
  'analogy',
  'code',
  'source',
];

export type TermRequestStatus = 'requested' | 'suggested' | 'added' | 'discarded';
export type TermRequestAction = 'suggest' | 'accept' | 'retry' | 'discard';

export class TermRequestTransitionError extends Error {
  constructor(
    readonly from: TermRequestStatus,
    readonly action: TermRequestAction,
  ) {
    super(`cannot ${action} a request that is ${from}`);
  }
}

const TRANSITIONS: Record<TermRequestStatus, Partial<Record<TermRequestAction, TermRequestStatus>>> = {
  requested: { suggest: 'suggested', discard: 'discarded' },
  // A coach may replace a suggestion nobody has acted on — a better one, or a correction.
  suggested: { suggest: 'suggested', accept: 'added', retry: 'requested', discard: 'discarded' },
  // Once in the deck, the word is edited there; the request is history.
  added: {},
  discarded: { retry: 'requested' },
};

export function nextStatus(from: TermRequestStatus, action: TermRequestAction): TermRequestStatus {
  const to = TRANSITIONS[from][action];
  if (!to) throw new TermRequestTransitionError(from, action);
  return to;
}

export const MAX_REQUESTED_TERMS = 50;
export const MAX_TERM_LENGTH = 120;
/** What a card's topic can hold. */
export const MAX_TOPIC_LENGTH = 120;

/** A word as it is compared: spaces collapsed, capitals ignored. */
const termKey = (term: string): string => term.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/**
 * A list of words as a learner typed or pasted it, or a chapter holds it: trimmed, spaces collapsed,
 * blanks dropped, each word once however it was capitalised. No limit — see `requestedTerms`.
 */
function cleanTerms(input: readonly string[]): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of input) {
    const term = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TERM_LENGTH);
    const key = term.toLocaleLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * The words in a request, as a learner typed or pasted them: cleaned (see `cleanTerms`) and no more
 * than the limit — a long paste is cut rather than refused, because refusing it loses the whole list.
 */
export function requestedTerms(input: readonly string[]): string[] {
  return cleanTerms(input).slice(0, MAX_REQUESTED_TERMS);
}

/**
 * Which of a chapter's words to ask for (US-0032).
 *
 * A word already in the deck, or already requested and not yet decided, is skipped; of the rest, no
 * more than a request may hold are asked for now, and `remaining` counts the ones left for the next
 * call. A skipped word never counts against the limit, so repeating the call walks down the list.
 */
export function chapterWordPlan(
  words: readonly string[],
  inDeck: readonly string[],
  requested: readonly string[],
): { fresh: string[]; skipped: number; remaining: number } {
  const there = new Set([...inDeck, ...requested].map(termKey));
  const listed = cleanTerms(words);
  const wanted = listed.filter((word) => !there.has(termKey(word)));
  return {
    fresh: wanted.slice(0, MAX_REQUESTED_TERMS),
    skipped: listed.length - wanted.length,
    remaining: Math.max(0, wanted.length - MAX_REQUESTED_TERMS),
  };
}

/** The card a learner accepted, ready to become one of their own words. */
export interface AcceptedTerm {
  term: string;
  translation: string;
  example?: string;
  hint?: string;
  group?: string;
  details?: TermDetails;
}

/**
 * Assemble what the learner accepted: the suggestion, with their edits laid over it field by field,
 * and without the fields they left out.
 *
 * Empty values are dropped rather than stored, so "the coach suggested no antonyms" and "the learner
 * cleared the antonyms" read the same way downstream. The example's translation goes with the
 * example: a translation of a sentence that is not on the card means nothing.
 */
export function acceptedTerm(
  term: string,
  suggestion: TermSuggestion,
  edits: Partial<TermSuggestion> = {},
  omit: readonly OptionalTermField[] = [],
  topic?: string,
): AcceptedTerm {
  const translation = (edits.translation ?? suggestion.translation).trim();
  if (!translation) throw new Error('a word needs a translation — it is the side that gets practised');

  const left = new Set(omit);
  if (left.has('example')) left.add('exampleTranslation');

  const example = left.has('example') ? undefined : clean(edits.example ?? suggestion.example);
  const hint = left.has('hint') ? undefined : clean(edits.hint ?? suggestion.hint);
  // The learner's own edit wins; then the chapter the word was asked for from; then the coach's idea.
  // A blank edit is the learner clearing it, not leaving it to the others.
  const group = left.has('group')
    ? undefined
    : edits.group !== undefined
      ? clean(edits.group)
      : (clean(topic?.slice(0, MAX_TOPIC_LENGTH)) ?? clean(suggestion.group));
  const merged: TermDetails = { ...suggestion.details, ...edits.details };
  const details: TermDetails = {};
  for (const field of OPTIONAL_TERM_FIELDS) {
    if (field === 'example' || field === 'hint' || field === 'group' || left.has(field)) continue;
    // Code keeps its indentation: only the blank lines around it go.
    const value = field === 'code' ? cleanCode(merged.code) : cleanDetail(merged[field]);
    if (value !== undefined) (details as Record<string, unknown>)[field] = value;
  }

  return {
    term,
    translation,
    ...(example ? { example } : {}),
    ...(hint ? { hint } : {}),
    ...(group ? { group } : {}),
    ...(Object.keys(details).length > 0 ? { details } : {}),
  };
}

function cleanCode(value: string | undefined): string | undefined {
  const stripped = value?.replace(/^\s*\n/, '').trimEnd();
  return stripped && stripped.trim() ? stripped : undefined;
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function cleanDetail(value: TermDetails[keyof TermDetails]): TermDetails[keyof TermDetails] {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return clean(value);
  if (value.length === 0) return undefined;
  if (typeof value[0] === 'string') {
    const strings = (value as string[]).map((entry) => entry.trim()).filter(Boolean);
    return strings.length > 0 ? strings : undefined;
  }
  const forms = (value as TermForm[])
    .map((form) => ({ label: form.label.trim(), value: form.value.trim() }))
    .filter((form) => form.value);
  return forms.length > 0 ? forms : undefined;
}
