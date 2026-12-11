/**
 * The questions an article carries, and the written answers a learner gives to them (ADR-0035 §1).
 *
 * Pure: the service reads and writes, this decides. Two rules live here. A question keeps its id
 * when its article is loaded again, so an answer given yesterday still names the question it
 * answered; and an id that has been used is never handed to a different question, so an old answer
 * can never silently point at new words.
 */

import type { ArticleQuestion } from './types.js';

export interface QuestionInput {
  /** Written out by the loader to pin a question across a reword. Otherwise assigned here. */
  id?: string;
  prompt: string;
  minWords?: number;
}

const GENERATED_ID = /^q(\d+)$/;

/**
 * Give every question an id.
 *
 * In order of preference: the id the loader wrote out; the id of a previous question with the same
 * prompt (each only once); the next `q<n>` that neither the previous questions nor this load has
 * used. The last is what keeps an id from being reused after a question was taken away.
 *
 * `everUsed` is every id the article has ever carried, which outlives the questions themselves: an
 * article whose questions were all cleared and then loaded anew must not hand out `q1` again to a
 * question an old answer never meant.
 */
export function assignQuestionIds(
  previous: readonly ArticleQuestion[] | undefined,
  incoming: readonly QuestionInput[],
  everUsed: readonly string[] = [],
): ArticleQuestion[] {
  const before = previous ?? [];
  const written = new Set(incoming.flatMap((question) => (question.id ? [question.id] : [])));
  const claimed = new Set<string>(written);
  const taken = new Set<string>([...before.map((question) => question.id), ...everUsed, ...written]);

  let counter = Math.max(0, ...[...taken].map((id) => Number(GENERATED_ID.exec(id)?.[1] ?? 0)));
  const next = (): string => {
    do counter += 1;
    while (taken.has(`q${counter}`));
    taken.add(`q${counter}`);
    return `q${counter}`;
  };

  return incoming.map((question) => {
    let id = question.id;
    if (!id) {
      const same = before.find((old) => old.prompt === question.prompt && !claimed.has(old.id));
      if (same) {
        id = same.id;
        claimed.add(id);
      } else {
        id = next();
      }
    }
    return {
      id,
      prompt: question.prompt,
      ...(question.minWords ? { minWords: question.minWords } : {}),
    };
  });
}

export interface ArticleAnswerInput {
  questionId: string;
  text: string;
}

export interface ArticleAnswerCheck {
  /** No answer holds any text: there is nothing to correct. */
  empty: boolean;
  /** Question ids the article does not carry. */
  unknown: string[];
}

/** What is wrong with a hand-in, before anything is stored. */
export function checkArticleAnswers(
  questions: readonly ArticleQuestion[],
  answers: readonly ArticleAnswerInput[],
): ArticleAnswerCheck {
  const known = new Set(questions.map((question) => question.id));
  return {
    empty: !answers.some((answer) => answer.text.trim().length > 0),
    unknown: [...new Set(answers.map((answer) => answer.questionId).filter((id) => !known.has(id)))],
  };
}
