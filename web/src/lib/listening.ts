/**
 * Listening: which texts the Listening surface lists, what is asked of the learner on one, and how many
 * of its questions they have answered (US-0026, ADR-0017, ADR-0035 §1).
 *
 * Pure, so the rules that decide what the page says are read and tested apart from the page. A listening
 * text's questions are the learner's own `mcq` drills: what is dealt is what is still due, so a question
 * that is no longer dealt has been cleared (two right in a row), and counts as answered.
 */

import type { ArticleSummary, DueItem } from './types';

/** How many due questions the page asks the drills for at once — the api's own ceiling. */
export const QUESTION_LIMIT = 100;

/** The listening texts of a library, in the order the api gave them (newest first). */
export function listeningTexts(articles: ArticleSummary[]): ArticleSummary[] {
  return articles.filter((article) => article.mode === 'listen');
}

/** A text can be opened only once its audio has arrived; until then it is listed as being prepared. */
export const isPreparing = (article: Pick<ArticleSummary, 'audio'>): boolean => article.audio !== 'ready';

/** Where a listening text opens. */
export const listeningHref = (articleId: string): string => `/listening/${encodeURIComponent(articleId)}`;

/** Where the audio of a text is read from — the same-origin proxy, never a stored copy. */
export const audioPath = (articleId: string): string => `/v1/reading/${encodeURIComponent(articleId)}/audio`;

/** Where the drills deal the questions of a text's block. */
export const questionsPath = (blockId: string): string =>
  `/api/v1/drills?blockId=${encodeURIComponent(blockId)}&kind=mcq&limit=${QUESTION_LIMIT}`;

/** The questions of a text that are still dealt, in the order the text carries them. Anything else is not this text's. */
export function dueQuestions(itemIds: string[], dealt: DueItem[]): DueItem[] {
  const byId = new Map(dealt.map((item) => [item.drillItemId, item]));
  return itemIds.flatMap((id) => {
    const item = byId.get(id);
    return item && item.prompt.kind === 'mcq' ? [item] : [];
  });
}

/**
 * The questions of a text the learner has answered.
 *
 * One still dealt is answered when it has an attempt. One not dealt has been cleared — answered — unless the
 * api's page was full, when what is missing may simply not have fitted, and only what was seen counts.
 */
export function answeredQuestions(itemIds: string[], dealt: DueItem[], pageWasFull = dealt.length >= QUESTION_LIMIT): string[] {
  const byId = new Map(dealt.map((item) => [item.drillItemId, item]));
  return itemIds.filter((id) => {
    const item = byId.get(id);
    return item ? item.progress.attempts > 0 : !pageWasFull;
  });
}

/** How a count of questions reads in a list: `2 of 3 questions answered`. */
export function questionsLine(
  template: { many: string; one: string },
  answered: number,
  total: number,
): string {
  return (total === 1 ? template.one : template.many).replace('{answered}', String(answered)).replace('{total}', String(total));
}

/** Playback speeds on offer: slowed, and the speed it is spoken at. */
export const SPEEDS = [0.5, 0.75, 1] as const;
export type Speed = (typeof SPEEDS)[number];

/** A speed as the learner reads it: `0.75×`. */
export const speedLabel = (speed: number): string => `${speed}×`;
