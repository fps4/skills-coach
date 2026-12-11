/**
 * A listening article: a text for the ear, with keyed questions (US-0029, ADR-0035 §1, §8).
 *
 * Pure: the service files the questions and reads the article, this decides. Three rules live here.
 * The questions are `mcq` payloads and are answered through the runtime's keyed grading as any are,
 * so what a load may carry is the same key check; a question's categories are the skill's declared
 * error categories, which is how a wrong answer reaches the error log; and the text is withheld from
 * the learner until they ask to show it, because it is for the ear.
 */

import type { McqPayload } from './types.js';

export type ArticleMode = 'read' | 'listen';

/**
 * The learner's own block that holds the keyed questions of their listening articles, one per skill.
 * It is a draft, so it is not one of the skill's blocks on the learner's pack page, and its order is
 * far above any a coach numbers a block with, and above the drills' block (`services/drill-requests.ts`).
 */
export const LISTENING_BLOCK = { order: 1001, slug: 'listening-questions', title: 'Listening questions' } as const;

/** The categories the questions name that the skill does not declare, each once, in the order met. */
export function undeclaredCategories(questions: readonly McqPayload[], declared: Iterable<string>): string[] {
  const known = new Set(declared);
  return [...new Set(questions.flatMap((question) => question.categories))].filter((id) => !known.has(id));
}

export interface ListeningState {
  mode: ArticleMode;
  questions: McqPayload[];
}

export type ListeningOnLoad = ({ ok: true } & ListeningState) | { ok: false; message: string };

/**
 * What a load leaves an article with. A load that names a mode or questions replaces them; one that
 * says nothing about either leaves them as they were, the way `questions` are left (ADR-0035 §1).
 * Naming `read` takes the questions away, since a reading article carries none. A listening article
 * has at least one question: without one it is a text nobody can answer.
 */
export function listeningOnLoad(input: {
  mode: ArticleMode | undefined;
  given: McqPayload[] | undefined;
  before: ListeningState | undefined;
}): ListeningOnLoad {
  const mode = input.mode ?? input.before?.mode ?? 'read';
  if (mode === 'read') return { ok: true, mode, questions: [] };

  const questions = input.given ?? input.before?.questions ?? [];
  if (questions.length === 0) {
    return { ok: false, message: 'a listening article carries at least one keyed question' };
  }
  return { ok: true, mode, questions };
}

/** Whether the learner is handed the text: a listening article's only when they asked to show it. */
export function textIsShown(mode: ArticleMode, asked: boolean): boolean {
  return mode === 'read' || asked;
}

/** What is kept from a learner until they ask: the text, and the summary that describes it. */
export function withheldFields(mode: ArticleMode, asked: boolean): { text: boolean; summary: boolean } {
  const withheld = !textIsShown(mode, asked);
  return { text: withheld, summary: withheld };
}
