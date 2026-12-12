/**
 * A sitting of a practice exam: what is drawn for each part, the clock, and the result (US-0036,
 * ADR-0035 §1, §4, ADR-0014).
 *
 * The declaration of an exam is `practice-exam.ts`'s; this is what happens when one is sat. Three rules
 * live here, as pure functions that are passed the time and the randomness they use, so a test fixes both.
 *
 * - **Drawing.** Each part draws its tasks from what is loaded for the learner, whole groups at a time
 *   (the questions on one listening text, or on one article, stay together), and a task drawn for one
 *   part is not drawn again for another. A part that cannot be filled says so, naming the part.
 * - **The clock.** It is the runtime's. A part has a start and a length; it is open for as long as the
 *   time from its start is less than its length, closed after that or when the learner closes it, and
 *   never opened again. Nothing here reads the time: the instant is the caller's.
 * - **The result.** It is worked out from the draw and the answers on every read and is never stored
 *   (the rule `quiz.ts` states for a sitting, which AGENTS.md makes the rule for any assessment output).
 *   A keyed part's result is the share right against the part's pass mark; a written or spoken part has
 *   none, only the corrections that have arrived.
 *
 * A pass mark is the skill author's estimate, because the real exam's pass mark is a scale score whose
 * raw equivalent is not published. A result says how a part went against that estimate and nothing
 * more: no name in here says that a learner would pass the exam.
 */

import { checkMcq, isMultipleResponse, requiredCount, shuffleOptions } from './mcq.js';
import { isKeyed, type PracticeExamKind, type PracticeExamPart } from './practice-exam.js';
import type { McqOption, McqPayload } from './types.js';

// ---------------------------------------------------------------------------
// What a sitting holds
// ---------------------------------------------------------------------------

/** A task of a keyed part: one question with its key, copied at the draw so it is graded as it was asked. */
export interface KeyedTask {
  taskId: string;
  drillItemId: string;
  /** The listening text it is asked on, whose audio plays beside it. Absent on a reading part's. */
  articleId?: string;
  payload: McqPayload;
}

/** A task of a written or spoken part: one of an article's questions, the words copied at the draw. */
export interface PromptTask {
  taskId: string;
  articleId: string;
  questionId: string;
  prompt: string;
  minWords?: number;
}

export type SittingTask = KeyedTask | PromptTask;

/**
 * One answer. A keyed task's holds the option refs chosen — never whether they were right; a written
 * task's holds the id of the submission it entered the queue as, and a spoken task's the recording's.
 */
export interface SittingAnswer {
  taskId: string;
  at: Date;
  chosen?: string[];
  submissionId?: string;
  recordingId?: string;
}

/** One part as drawn and sat. Its declaration is copied, so a republish does not change a sitting under way. */
export interface SittingPart {
  kind: PracticeExamKind;
  minutes: number;
  passMark?: number;
  tasks: SittingTask[];
  /** The part's clock starts here. Absent until the learner asks for the part (the first starts with the sitting). */
  startedAt?: Date;
  /** When the learner closed the part before its time ran out; on a part never started, when they ended the sitting. */
  closedAt?: Date;
  answers: SittingAnswer[];
}

export const isKeyedTask = (task: SittingTask): task is KeyedTask => 'payload' in task;

// ---------------------------------------------------------------------------
// Randomness and the draw
// ---------------------------------------------------------------------------

/** A generator of numbers from 0 up to but not including 1, the same for the same text. */
export function randomFrom(seed: string): () => number {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  let state = hash || 1;
  return () => {
    // xorshift32, as in `mcq.ts` and `word-order.ts`: reproducible, and enough to scramble a handful of groups.
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

/** A whole number from a text, for the order a question's options are shown in. */
export function seedOf(text: string): number {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash || 1;
}

/**
 * Draw `count` tasks from groups that stay together: the groups are put in a random order and read in
 * turn, each in the order it holds, until `count` are taken — the last group may be left part-read.
 * Null when what there is does not reach `count`.
 */
export function drawGrouped<T>(groups: readonly (readonly T[])[], count: number, random: () => number): T[] | null {
  const order = groups.filter((group) => group.length > 0);
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other] as (typeof order)[number], order[index] as (typeof order)[number]];
  }
  const all = order.flat();
  return all.length >= count ? all.slice(0, count) : null;
}

/** A question as it is found loaded, before it is a task. */
export interface KeyedSource {
  drillItemId: string;
  articleId?: string;
  payload: McqPayload;
}

/** An article's question as it is found loaded, before it is a task. */
export interface PromptSource {
  articleId: string;
  questionId: string;
  prompt: string;
  minWords?: number;
}

/**
 * What is loaded for the learner, in groups that stay together. Reading questions are a group each;
 * a listening text's questions are one group, and only a text whose audio exists is here; an article's
 * questions are one group, and written and spoken parts draw from the same ones.
 */
export interface Pools {
  reading: KeyedSource[][];
  listening: KeyedSource[][];
  prompts: PromptSource[][];
}

/** What a part needs and what there is, when it cannot be filled. */
export interface UnfilledPart {
  partNumber: number;
  kind: PracticeExamKind;
  needed: number;
  available: number;
  /** What is missing, in the words the learner is told. */
  message: string;
}

const WHAT_IS_LOADED: Record<PracticeExamKind, string> = {
  'keyed-reading': 'reading questions loaded for you',
  'keyed-listening': 'listening questions whose audio is ready',
  written: 'article questions for you to write on',
  spoken: 'article questions for you to speak on (not already in a written part)',
};

export type Draw = { ok: true; parts: SittingPart[] } | { ok: false; unfilled: UnfilledPart };

const remaining = <T>(groups: T[][], used: Set<string>, keyOf: (item: T) => string): T[][] =>
  groups.map((group) => group.filter((item) => !used.has(keyOf(item)))).filter((group) => group.length > 0);

/**
 * Draw a sitting for the declared parts, in order. The first part that cannot be filled ends the draw
 * and is named. A task is drawn once in a sitting: a question asked in one part is not asked in another,
 * and an article's question that is to be written on is not also to be spoken on.
 *
 * The first part is started at `now`: a sitting is begun with its first part under way, and the others
 * start only when the learner asks.
 */
export function drawSitting(
  declared: readonly PracticeExamPart[],
  pools: Pools,
  random: () => number,
  now: Date,
): Draw {
  const usedKeyed = new Set<string>();
  const usedPrompts = new Set<string>();
  const promptKey = (source: PromptSource): string => `${source.articleId}\u0000${source.questionId}`;
  const parts: SittingPart[] = [];

  for (const [index, part] of declared.entries()) {
    const number = index + 1;
    const taskId = (n: number): string => `p${number}t${n + 1}`;
    let tasks: SittingTask[] | null;
    let available: number;

    if (part.kind === 'keyed-reading' || part.kind === 'keyed-listening') {
      const pool = remaining(
        part.kind === 'keyed-reading' ? pools.reading : pools.listening,
        usedKeyed,
        (item) => item.drillItemId,
      );
      available = pool.flat().length;
      const drawn = drawGrouped(pool, part.tasks, random);
      tasks = drawn
        ? drawn.map((source, n) => {
            usedKeyed.add(source.drillItemId);
            return {
              taskId: taskId(n),
              drillItemId: source.drillItemId,
              ...(source.articleId ? { articleId: source.articleId } : {}),
              payload: source.payload,
            };
          })
        : null;
    } else {
      const pool = remaining(pools.prompts, usedPrompts, promptKey);
      available = pool.flat().length;
      const drawn = drawGrouped(pool, part.tasks, random);
      tasks = drawn
        ? drawn.map((source, n) => {
            usedPrompts.add(promptKey(source));
            return {
              taskId: taskId(n),
              articleId: source.articleId,
              questionId: source.questionId,
              prompt: source.prompt,
              ...(source.minWords ? { minWords: source.minWords } : {}),
            };
          })
        : null;
    }

    if (!tasks) {
      return {
        ok: false,
        unfilled: {
          partNumber: number,
          kind: part.kind,
          needed: part.tasks,
          available,
          message: `part ${number} (${part.kind}) cannot be filled: it needs ${part.tasks} tasks and ${available} of ${WHAT_IS_LOADED[part.kind]} ${available === 1 ? 'is' : 'are'} there`,
        },
      };
    }

    parts.push({
      kind: part.kind,
      minutes: part.minutes,
      ...(part.passMark !== undefined ? { passMark: part.passMark } : {}),
      tasks,
      ...(index === 0 ? { startedAt: now } : {}),
      answers: [],
    });
  }
  return { ok: true, parts };
}

// ---------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------

/** `not-taken` is a part the learner ended the sitting before starting: it has no start and no tasks shown, and is not a result of nothing right. */
export type PartStatus = 'not-started' | 'open' | 'closed' | 'not-taken';

/** The instant a started part's time runs out. */
export function deadlineOf(part: Pick<SittingPart, 'startedAt' | 'minutes'>): Date | null {
  return part.startedAt ? new Date(part.startedAt.getTime() + part.minutes * 60_000) : null;
}

/** Whether a part has not been started, is under way, or is closed — by the learner or by its time running out. */
export function partStatus(part: Pick<SittingPart, 'startedAt' | 'closedAt' | 'minutes'>, now: Date): PartStatus {
  if (!part.startedAt) return part.closedAt ? 'not-taken' : 'not-started';
  if (part.closedAt) return 'closed';
  const deadline = deadlineOf(part) as Date;
  return now.getTime() >= deadline.getTime() ? 'closed' : 'open';
}

/** The whole seconds left of an open part; zero when it is not open. */
export function secondsLeft(part: Pick<SittingPart, 'startedAt' | 'closedAt' | 'minutes'>, now: Date): number {
  if (partStatus(part, now) !== 'open') return 0;
  return Math.max(0, Math.ceil(((deadlineOf(part) as Date).getTime() - now.getTime()) / 1000));
}

/**
 * The earliest start a part's clock may have for it still to be open at `now`: what a write's filter
 * says, so that a late answer is refused by the store at the moment of writing and not only by a read
 * that came before it. A part is open exactly when it started after this.
 */
export function openAfter(minutes: number, now: Date): Date {
  return new Date(now.getTime() - minutes * 60_000);
}

/**
 * Whether a sitting is over: every part has been started and is closed, by its time or by the learner. A
 * sitting not over holds its learner's place in the skill: a second is not started beside it, because the
 * result of one part, read with the key, would answer the questions of another drawn from the same material.
 */
export function sittingOver(
  parts: readonly Pick<SittingPart, 'startedAt' | 'closedAt' | 'minutes'>[],
  now: Date,
): boolean {
  return parts.every((part) => ['closed', 'not-taken'].includes(partStatus(part, now)));
}

/**
 * What ending a sitting does to a part, as the document the store keeps says it: a part not yet closed
 * is closed at `now`, started or not, and one already closed — by the learner, or by its time — is left
 * as it is. The store applies this in one write (`services/practice-exams.ts` says the same in an update
 * pipeline); this is what that write means, for the rule to be read and tested.
 */
export function endPart(part: SittingPart, now: Date): SittingPart {
  const status = partStatus(part, now);
  return status === 'open' || status === 'not-started' ? { ...part, closedAt: now } : part;
}

export type NextPart = { ok: true; index: number } | { ok: false; reason: 'finished' | 'under-way' };

/**
 * Which part the learner may start now. The next part starts only when they ask, and only once the one
 * before it is closed; there is none to start when every part has been started.
 */
export function nextPartToStart(parts: readonly SittingPart[], now: Date): NextPart {
  const index = parts.findIndex((part) => !part.startedAt && !part.closedAt);
  if (index === -1) return { ok: false, reason: 'finished' };
  if (index > 0 && partStatus(parts[index - 1] as SittingPart, now) !== 'closed') {
    return { ok: false, reason: 'under-way' };
  }
  return { ok: true, index };
}

export type AnswerRefusal = 'not-started' | 'closed' | 'unknown-task' | 'answered' | 'wrong-kind';

/** Why an answer to a task cannot be taken now; null when it can. */
export function answerRefusal(
  part: SittingPart,
  taskId: string,
  now: Date,
  kind: 'keyed' | 'written' | 'spoken',
): AnswerRefusal | null {
  const status = partStatus(part, now);
  if (status === 'not-started') return 'not-started';
  if (status === 'not-taken') return 'closed';
  const partKind = isKeyed(part.kind) ? 'keyed' : part.kind;
  if (partKind !== kind) return 'wrong-kind';
  if (!part.tasks.some((task) => task.taskId === taskId)) return 'unknown-task';
  if (status === 'closed') return 'closed';
  if (part.answers.some((answer) => answer.taskId === taskId)) return 'answered';
  return null;
}

/** What a learner is told for a refusal. */
export const REFUSALS: Record<AnswerRefusal, string> = {
  'not-started': 'this part has not been started',
  closed: 'this part is closed: its time has run out or it was closed',
  'unknown-task': 'that task is not in this part',
  answered: 'that task has already been answered',
  'wrong-kind': 'that kind of answer does not belong to this part',
};

// ---------------------------------------------------------------------------
// The result, derived on read
// ---------------------------------------------------------------------------

export interface KeyedTaskResult {
  taskId: string;
  articleId?: string;
  stem: string;
  options: McqOption[];
  chosen: string[];
  answered: boolean;
  correct: boolean;
  correctRefs: string[];
  explanation: string;
  distractors?: { ref: string; why: string }[];
  categories: string[];
}

export interface KeyedPartResult {
  asked: number;
  answered: number;
  correct: number;
  /** Correct as a share of the tasks asked: a task not answered counts as wrong. */
  share: number;
  /** The skill author's estimate of what reaches the exam's own mark; not the exam's. */
  passMark: number;
  reachesPassMark: boolean;
  tasks: KeyedTaskResult[];
}

/**
 * The result of a closed keyed part: each task graded by its key, the share right, and whether that
 * reaches the part's pass mark. A task left unanswered is wrong; a chosen option the question does not
 * have is ignored, as in any keyed answer (`mcq.ts`).
 */
export function keyedPartResult(part: SittingPart): KeyedPartResult {
  const tasks: KeyedTaskResult[] = [];
  for (const task of part.tasks) {
    if (!isKeyedTask(task)) continue;
    const given = part.answers.find((answer) => answer.taskId === task.taskId);
    const chosen = given?.chosen ?? [];
    tasks.push({
      taskId: task.taskId,
      ...(task.articleId ? { articleId: task.articleId } : {}),
      stem: task.payload.stem,
      options: task.payload.options,
      chosen,
      answered: given !== undefined,
      correct: given !== undefined && checkMcq(task.payload, chosen).correct,
      correctRefs: task.payload.correct,
      explanation: task.payload.explanation,
      ...(task.payload.distractors ? { distractors: task.payload.distractors } : {}),
      categories: task.payload.categories,
    });
  }
  const correct = tasks.filter((task) => task.correct).length;
  const share = tasks.length === 0 ? 0 : correct / tasks.length;
  const passMark = part.passMark ?? 0;
  return {
    asked: tasks.length,
    answered: tasks.filter((task) => task.answered).length,
    correct,
    share,
    passMark,
    reachesPassMark: share >= passMark,
    tasks,
  };
}

/** The mistakes of several corrections added up by category, most first. */
export function sumTallies(tallies: readonly Record<string, number>[]): Record<string, number> {
  const total = new Map<string, number>();
  for (const tally of tallies) {
    for (const [category, count] of Object.entries(tally)) total.set(category, (total.get(category) ?? 0) + count);
  }
  return Object.fromEntries([...total.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

// ---------------------------------------------------------------------------
// What the learner is shown of a task
// ---------------------------------------------------------------------------

/** A keyed task as it is asked: the question and its options, and never its key. */
export interface KeyedTaskPrompt {
  taskId: string;
  articleId?: string;
  stem: string;
  options: McqOption[];
  choose: number;
  multiple: boolean;
}

/**
 * The question as the learner meets it. The options are in an order seeded from the sitting and the
 * task, so a reload shows the same order; `correct` is not in what is returned.
 */
export function keyedPrompt(task: KeyedTask, sittingId: string): KeyedTaskPrompt {
  return {
    taskId: task.taskId,
    ...(task.articleId ? { articleId: task.articleId } : {}),
    stem: task.payload.stem,
    options: shuffleOptions(task.payload.options, seedOf(`${sittingId}:${task.taskId}`)),
    choose: requiredCount(task.payload),
    multiple: isMultipleResponse(task.payload),
  };
}
