/**
 * Grading one drill attempt: what to ask, what counts as right, and what the learner is told.
 *
 * Grading lives on the server on purpose. The browser trainers this replaces had to ship the answer
 * to the page in order to check it; here the surface sends what the learner built and receives a
 * verdict, so the answer is never in the page before the learner has committed to one.
 *
 * Pure: no I/O. Persisting the resulting progress is a service's job.
 */

import { applyAttempt, type DrillProgress, type StageCount } from './drill-progress.js';
import { acceptedForms, matches, type MatchOptions } from './matching.js';
import { checkFix, fixPrompt, type FixPrompt } from './fix-drill.js';
import { checkMcq, isMultipleResponse, optionsText, requiredCount, shuffleOptions } from './mcq.js';
import { checkOrder, leadCueForStage, partsForStage, renderOrder, shuffleParts, stageCount } from './word-order.js';
import type { DrillItem, McqOption, Stage } from './types.js';
import type { TermDetails } from './term-request.js';
import type { SelfGrade } from './flashcards.js';

/**
 * How many stages this item offers. `term` items always drill both directions.
 *
 * An `mcq` has one: there is no reverse direction to a question, and inventing one — showing the
 * answer and asking for the scenario — would drill nothing anyone needs.
 */
export function stagesFor(item: DrillItem): StageCount {
  if (item.payload.kind === 'term') return 2;
  // A drill that fixes a mistake is asked one way; there is no reverse to "fill this gap".
  if (item.payload.kind === 'mcq' || item.payload.kind === 'fix') return 1;
  return stageCount(item.payload);
}

export interface TermPrompt {
  kind: 'term';
  stage: Stage;
  /** Stage 1 asks content → translation; stage 2 the reverse, which is where spelling gets drilled. */
  prompt: string;
  /**
   * The card's cue — its authored `hint`, or failing that its example — with the answer masked
   * wherever it would give the game away.
   */
  hint?: string;
  /** The section of the source the card belongs to. Says where you are, not what the answer is. */
  group?: string;
}

export interface WordOrderPrompt {
  kind: 'word-order';
  stage: Stage;
  /** The meaning, in the learner's language — the trainer prompts from the translation. */
  prompt: string;
  /** The chunk bank, shuffled deterministically from `seed`. */
  bank: string[];
  /** Which chunk must lead, when the item drills two orders. */
  leadCue?: string;
  tip?: string;
}

export interface McqPrompt {
  kind: 'mcq';
  stage: Stage;
  /** The scenario. Rendered as a paragraph, not a headline — these run long. */
  prompt: string;
  /** The options, shuffled deterministically. **Without any marker of which are correct.** */
  options: McqOption[];
  /** How many to pick. The surface renders radios for one and checkboxes for more. */
  choose: number;
  multiple: boolean;
}

export type DrillPrompt = TermPrompt | WordOrderPrompt | McqPrompt | FixPrompt;

/** Mask the answer inside its own example sentence, so the hint hints rather than tells. */
function maskTerm(example: string, term: string): string {
  const trimmed = term.trim();
  if (!trimmed) return example;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return example.replace(new RegExp(escaped, 'gi'), '…');
}

export function promptFor(item: DrillItem, stage: Stage, seed = 1): DrillPrompt {
  if (item.payload.kind === 'term') {
    const { term, translation, example, hint, group } = item.payload;
    const answer = stage === 1 ? translation : term;
    return {
      kind: 'term',
      stage,
      prompt: stage === 1 ? term : translation,
      // An authored cue is masked for whichever side is being asked for (ADR-0027). The example keeps
      // its old rule: as-is in the forward round, where it is in the prompt's language, and masked in
      // the reverse round, where it contains the answer.
      hint: hint ? maskTerm(hint, answer) : example ? (stage === 1 ? example : maskTerm(example, term)) : undefined,
      ...(group ? { group } : {}),
    };
  }

  if (item.payload.kind === 'mcq') {
    const { stem, options } = item.payload;
    return {
      kind: 'mcq',
      stage,
      prompt: stem,
      // `correct` is deliberately absent from everything returned here: the key stays on the server
      // until the learner has committed, which is the guarantee the whole surface rests on.
      options: shuffleOptions(options, seed),
      choose: requiredCount(item.payload),
      multiple: isMultipleResponse(item.payload),
    };
  }

  if (item.payload.kind === 'fix') return fixPrompt(item.payload, stage, seed);

  const parts = partsForStage(item.payload, stage);
  return {
    kind: 'word-order',
    stage,
    prompt: item.payload.translation,
    bank: shuffleParts(parts, seed),
    leadCue: leadCueForStage(item.payload, stage),
    tip: item.payload.tip,
  };
}

export interface GradeInput {
  item: DrillItem;
  stage: Stage;
  /** Free text for a `term` item; the built chunk order for a `word-order` item. */
  given: string | string[];
  /** The learner asserted the grading was wrong. Recorded, and counts as correct. */
  override?: boolean;
  /**
   * The learner turned the card over and graded themselves (ADR-0027). Only for a `term` item, and
   * only on a pack that declares self-grading — `flashcards.ts::checkAnswerMode` is the gate.
   */
  self?: SelfGrade;
  matchOptions?: MatchOptions;
}

export interface GradeResult {
  correct: boolean;
  /** True when `correct` is only true because the learner overrode a rejection. */
  overridden: boolean;
  /** The verdict is the learner's own, given after turning the card over (ADR-0027). A `term` item only. */
  selfGraded?: boolean;
  /** The canonical right answer, revealed after grading. */
  expected: string;
  /** Every form that would have been accepted — a `term` item only. */
  acceptedAlso?: string[];
  /** The card's example sentence and its details, revealed once answered — a `term` item only. */
  example?: string;
  details?: TermDetails;
  /** The fine category a `fix` drill is for, and the mistake it came from — a `fix` item only. */
  fineCategory?: string;
  source?: { original: string; corrected: string };
  /** Per-chunk verdict — a `word-order` or an `order` drill. */
  marks?: boolean[];
  /** The learner produced the other valid order: correct Dutch, wrong round. */
  otherValidOrder?: boolean;
  /** The order not being practised, so feedback can show the pair. */
  alternative?: string;
  tip?: string;
  /** Why the right answer is right — an `mcq` item only. */
  explanation?: string;
  /** The answer key as option refs — an `mcq` item only. */
  correctRefs?: string[];
  /** Correct options not picked, and incorrect options picked. An `mcq` item only. */
  missed?: string[];
  spurious?: string[];
  /** Why each wrong option is wrong. An `mcq` item only. */
  distractors?: { ref: string; why: string }[];
  /** Where the key comes from, so a disputed answer is checkable. An `mcq` item only. */
  sourceRefs?: string[];
  progress: DrillProgress;
}

export function grade(input: GradeInput, progress: DrillProgress): GradeResult {
  const { item, stage, given, override = false } = input;

  if (item.payload.kind === 'mcq') {
    const chosen = Array.isArray(given) ? given : given.split('|').map((ref) => ref.trim());
    const check = checkMcq(item.payload, chosen);
    // No override: `override` exists because tolerant matching cannot enumerate free text, and
    // picking from a list needs no tolerance. A rejection here is never the grader's fault.
    return {
      correct: check.correct,
      overridden: false,
      expected: optionsText(item.payload, check.expected),
      explanation: item.payload.explanation,
      correctRefs: check.expected,
      missed: check.missed,
      spurious: check.spurious,
      distractors: item.payload.distractors,
      sourceRefs: item.payload.sourceRefs,
      progress: applyAttempt(progress, check.correct, stagesFor(item)),
    };
  }

  if (item.payload.kind === 'fix') {
    // Graded by the key it was stored with (ADR-0036 §4), and never overridden: the learner's
    // alternative is a variant the author listed. Whether this moves a category is another rule's.
    const check = checkFix(item.payload, given);
    return {
      correct: check.correct,
      overridden: false,
      expected: check.expected,
      ...(check.acceptedAlso.length > 0 ? { acceptedAlso: check.acceptedAlso } : {}),
      ...(check.marks ? { marks: check.marks } : {}),
      explanation: item.payload.why,
      fineCategory: item.payload.fineCategory,
      source: item.payload.source,
      progress: applyAttempt(progress, check.correct, stagesFor(item)),
    };
  }

  if (item.payload.kind === 'term' && input.self !== undefined) {
    // Nothing to match: the learner saw the back and said whether they had it. The verdict moves the
    // same machine a typed answer does — one streak, one gate, one definition of mastered.
    const correct = input.self === 'got';
    return {
      correct,
      overridden: false,
      selfGraded: true,
      expected: stage === 1 ? item.payload.translation : item.payload.term,
      ...(item.payload.example ? { example: item.payload.example } : {}),
      ...(item.payload.details ? { details: item.payload.details } : {}),
      progress: applyAttempt(progress, correct, stagesFor(item)),
    };
  }

  if (item.payload.kind === 'term') {
    const expected = stage === 1 ? item.payload.translation : item.payload.term;
    const answer = typeof given === 'string' ? given : given.join(' ');
    const matched = matches(answer, expected, input.matchOptions);
    const correct = matched || override;
    return {
      correct,
      overridden: !matched && override,
      selfGraded: false,
      expected,
      acceptedAlso: [...acceptedForms(expected, input.matchOptions)].sort(),
      // After the verdict the whole card is fair game — the example is no longer a hint (ADR-0023).
      ...(item.payload.example ? { example: item.payload.example } : {}),
      ...(item.payload.details ? { details: item.payload.details } : {}),
      progress: applyAttempt(progress, correct, stagesFor(item)),
    };
  }

  const built = Array.isArray(given) ? given : given.split('|').map((chunk) => chunk.trim());
  const check = checkOrder(built, item.payload, stage);
  const correct = check.correct || override;
  const other = stage === 2 ? item.payload.parts : check.alternative;

  return {
    correct,
    overridden: !check.correct && override,
    // The authored sentence is the truth for stage 1; stage 2 is rendered from its own chunks.
    expected: stage === 1 ? item.payload.sentence : renderOrder(check.expected),
    marks: check.marks,
    otherValidOrder: check.otherValidOrder,
    alternative: other ? renderOrder(other) : undefined,
    tip: item.payload.tip,
    progress: applyAttempt(progress, correct, stagesFor(item)),
  };
}
