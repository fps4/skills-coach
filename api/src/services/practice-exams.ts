/**
 * Sitting a practice exam: starting one, answering through it, and reading it and its result back
 * (US-0036, ADR-0035 §1, §4, ADR-0014).
 *
 * Four things this deliberately does and does not do.
 *
 * **The clock is the runtime's.** A part's start is written by the runtime when it starts it; whether a
 * part is open is the stored start against `ctx.now()`, and an answer is taken by a write whose filter
 * says the part is still open and the task not yet answered, so a late answer, a second answer, and two
 * answers at once are each refused by the store itself — not by a read that may have gone stale. Nothing
 * extends a part or starts it again. A part whose time has run out is closed on every call that reads it;
 * no job closes it, because nothing needs to happen when it closes.
 *
 * **Nothing is stored that a read can work out.** The sitting holds the draw, the answers and the clock.
 * What a keyed part came to is graded from the draw and the answers every time (`keyedPartResult`), and
 * a written or spoken part's result is what the existing stores hold of its answers.
 *
 * **A written or spoken answer enters the queues that exist.** A written one is a submission whose
 * source is its article, exactly as a hand-in on the article's own page; a spoken one is a recording of
 * the article's question, through `storeRecording`. Neither queue is told of the sitting, so what the
 * worker is handed is what it is handed for any answer: the work, and nothing that names the learner.
 * The sitting is told of the answer first and the answer is stored after, and taken out of the sitting
 * again if it cannot be stored, so a refused answer is not left counted.
 *
 * **A learner reaches only their own sittings.** Every read and write has `learnerId` in its filter, so
 * another learner's sitting is a 404 and never a hint that it exists.
 */

import type { Filter } from 'mongodb';
import { conflict, invalid, notFound } from '../http/errors.js';
import {
  answerRefusal,
  deadlineOf,
  drawSitting,
  isKeyedTask,
  keyedPartResult,
  keyedPrompt,
  nextPartToStart,
  openAfter,
  partStatus,
  randomFrom,
  REFUSALS,
  secondsLeft,
  sittingOver,
  sumTallies,
  type AnswerRefusal,
  type KeyedPartResult,
  type KeyedSource,
  type KeyedTaskPrompt,
  type PartStatus,
  type Pools,
  type PromptSource,
  type PromptTask,
  type SittingAnswer,
  type SittingPart,
} from '../domain/practice-exam-sitting.js';
import { isKeyed, type PracticeExamKind } from '../domain/practice-exam.js';
import type { Correction, CorrectionItem, McqPayload } from '../domain/types.js';
import type { PracticeExamDoc } from '../db/collections.js';
import { getPack } from './content.js';
import { listeningItemId } from './listening.js';
import { readyArticleIds } from './listening-audio.js';
import { storeRecording, type Recording } from './recordings.js';
import { newEventId, type ServiceContext } from './context.js';
import * as usage from './usage.js';
import { createArticleAnswers } from './written-answers.js';

const isMcq = (payload: { kind: string }): payload is McqPayload => payload.kind === 'mcq';

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

/** What is loaded for the learner in a skill, in the groups a part draws whole. Sorted, so the draw is the generator's alone. */
async function loadPools(ctx: ServiceContext, learnerId: string, packId: string): Promise<Pools> {
  const c = ctx.store.collections;
  const mine = [{ learnerId: { $exists: false } }, { learnerId }];

  // Reading: the keyed questions of the skill's published blocks, its own and any written for this learner —
  // not the drafts a learner's listening questions and drills are filed in, and not a drill they have disputed.
  const blockIds = await c.blocks.distinct('_id', { packId, status: 'published', $or: mine });
  const disputed = new Set(
    (
      await c.drillDisputes.find({ learnerId, packId }).project<{ drillItemId: string }>({ drillItemId: 1 }).toArray()
    ).map((dispute) => dispute.drillItemId),
  );
  const items = await c.drillItems
    .find({ blockId: { $in: blockIds }, 'payload.kind': 'mcq', $or: mine })
    .sort({ _id: 1 })
    .toArray();
  const reading: KeyedSource[][] = items
    .filter((item) => isMcq(item.payload) && !disputed.has(item._id))
    .map((item) => [{ drillItemId: item._id, payload: item.payload as McqPayload }]);

  // Listening: a text's questions, once its audio exists — a task that cannot be heard cannot be drawn.
  const ready = await readyArticleIds(ctx, learnerId, packId);
  const listeningArticles = await c.articles.find({ learnerId, packId, mode: 'listen' }).sort({ _id: 1 }).toArray();
  const listening: KeyedSource[][] = listeningArticles
    .filter((article) => ready.has(article._id))
    .map((article) =>
      (article.listeningQuestions ?? []).map((payload) => ({
        drillItemId: listeningItemId(packId, learnerId, payload),
        articleId: article._id,
        payload,
      })),
    );

  // Writing and speaking: the questions of the articles to be read, which a text kept for the ear is not.
  const articles = await c.articles
    .find({ learnerId, packId, mode: { $ne: 'listen' }, 'questions.0': { $exists: true } })
    .sort({ _id: 1 })
    .toArray();
  const prompts: PromptSource[][] = articles.map((article) =>
    (article.questions ?? []).map((question) => ({
      articleId: article._id,
      questionId: question.id,
      prompt: question.prompt,
      ...(question.minWords ? { minWords: question.minWords } : {}),
    })),
  );

  return { reading, listening, prompts };
}

/**
 * Begin a sitting of the skill's practice exam: draw each part from what is loaded and start the first
 * part's clock. A skill that declares no exam has none to sit (`404`); a part that cannot be filled is a
 * `409` naming it and what is missing, and nothing is stored.
 */
export async function startExam(ctx: ServiceContext, learnerId: string, packId: string): Promise<SittingView> {
  const pack = await getPack(ctx, packId);
  if (!pack.practiceExam) throw notFound(`a practice exam of skill ${packId}`);

  const id = newEventId();
  const now = ctx.now();
  const draw = drawSitting(pack.practiceExam.parts, await loadPools(ctx, learnerId, packId), randomFrom(id), now);
  if (!draw.ok) throw conflict(draw.unfilled.message);

  const doc: PracticeExamDoc = {
    _id: id,
    learnerId,
    packId,
    source: pack.practiceExam.source,
    createdAt: now,
    parts: draw.parts,
    underway: true,
  };

  // One sitting of a skill at a time, decided by the store: the unique index on a learner's sitting that
  // may be under way refuses the second of two starts at once. A sitting found over has its place given
  // up, and the start tried again.
  const c = ctx.store.collections.practiceExams;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await c.insertOne(doc);
      return view(doc, now);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const held = await c.findOne({ learnerId, packId, underway: true });
    if (!held) continue;
    if (!sittingOver(held.parts, now)) {
      throw conflict(
        `practice exam ${held._id} of this skill is still under way: let its parts run out, or end it with POST /api/v1/practice-exams/${held._id}/end, before starting another`,
      );
    }
    await c.updateOne({ _id: held._id, underway: true }, { $unset: { underway: '' } });
  }
  throw conflict('another practice exam of this skill is being started; try again');
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The learner's own sitting. Another's, or none, is a 404. */
async function ownDoc(ctx: ServiceContext, learnerId: string, id: string): Promise<PracticeExamDoc> {
  const doc = await ctx.store.collections.practiceExams.findOne({ _id: id, learnerId });
  if (!doc) throw notFound(`practice exam ${id}`);
  return doc;
}

/** A task as the learner is handed it: what is asked, never the key, and whether it has been answered. */
export type TaskView = (KeyedTaskPrompt & { answered: boolean; chosen: string[] | null }) | PromptTaskView;

export interface PromptTaskView {
  taskId: string;
  articleId: string;
  questionId: string;
  prompt: string;
  minWords?: number;
  answered: boolean;
  /** The submission or the recording the answer became, to read its correction. */
  submissionId?: string;
  recordingId?: string;
}

export interface PartView {
  /** From 1, in the order sat. */
  part: number;
  kind: PracticeExamKind;
  minutes: number;
  taskCount: number;
  status: PartStatus;
  startedAt: Date | null;
  /** When its time runs out, from the clock the runtime started it with. */
  deadline: Date | null;
  secondsLeft: number;
  /** Only once the part is started: what is in a part is not shown before the learner asks for it. */
  tasks?: TaskView[];
}

export interface SittingView {
  practiceExamId: string;
  packId: string;
  /** Where the parts were read from. */
  source: string;
  createdAt: Date;
  /** What the runtime's clock said when this was read, so a page need not trust its own. */
  now: Date;
  parts: PartView[];
  /** The part under way, from 1; null when none is. */
  current: number | null;
  /** The part the learner may start now, from 1; null when one is under way or every part has been started. */
  next: number | null;
  /** Every part has been started and is closed. */
  finished: boolean;
}

function taskViews(doc: PracticeExamDoc, part: SittingPart): TaskView[] {
  return part.tasks.map((task) => {
    const given = part.answers.find((answer) => answer.taskId === task.taskId);
    if (isKeyedTask(task)) {
      return { ...keyedPrompt(task, doc._id), answered: given !== undefined, chosen: given?.chosen ?? null };
    }
    return {
      taskId: task.taskId,
      articleId: task.articleId,
      questionId: task.questionId,
      prompt: task.prompt,
      ...(task.minWords ? { minWords: task.minWords } : {}),
      answered: given !== undefined,
      ...(given?.submissionId ? { submissionId: given.submissionId } : {}),
      ...(given?.recordingId ? { recordingId: given.recordingId } : {}),
    };
  });
}

/** The sitting as the learner reads it: the clock as of `now`, and the tasks of the parts that have started. */
export function view(doc: PracticeExamDoc, now: Date): SittingView {
  const parts: PartView[] = doc.parts.map((part, index) => ({
    part: index + 1,
    kind: part.kind,
    minutes: part.minutes,
    taskCount: part.tasks.length,
    status: partStatus(part, now),
    startedAt: part.startedAt ?? null,
    deadline: deadlineOf(part),
    secondsLeft: secondsLeft(part, now),
    ...(part.startedAt ? { tasks: taskViews(doc, part) } : {}),
  }));
  const open = parts.find((part) => part.status === 'open');
  const next = nextPartToStart(doc.parts, now);
  return {
    practiceExamId: doc._id,
    packId: doc.packId,
    source: doc.source,
    createdAt: doc.createdAt,
    now,
    parts,
    current: open?.part ?? null,
    next: next.ok ? next.index + 1 : null,
    finished: sittingOver(doc.parts, now),
  };
}

export async function getExam(ctx: ServiceContext, learnerId: string, id: string): Promise<SittingView> {
  return view(await ownDoc(ctx, learnerId, id), ctx.now());
}

export interface SittingSummary {
  practiceExamId: string;
  packId: string;
  createdAt: Date;
  parts: { part: number; kind: PracticeExamKind; status: PartStatus }[];
  finished: boolean;
}

/** The learner's own sittings, newest first, with where each part stands. */
export async function listExams(
  ctx: ServiceContext,
  learnerId: string,
  scope: { packId?: string; limit?: number } = {},
): Promise<SittingSummary[]> {
  const now = ctx.now();
  const docs = await ctx.store.collections.practiceExams
    .find({ learnerId, ...(scope.packId ? { packId: scope.packId } : {}) })
    .sort({ createdAt: -1 })
    .limit(Math.min(Math.max(scope.limit ?? 20, 1), 100))
    .toArray();
  return docs.map((doc) => {
    const parts = doc.parts.map((part, index) => ({
      part: index + 1,
      kind: part.kind,
      status: partStatus(part, now),
    }));
    return {
      practiceExamId: doc._id,
      packId: doc.packId,
      createdAt: doc.createdAt,
      parts,
      finished: sittingOver(doc.parts, now),
    };
  });
}

// ---------------------------------------------------------------------------
// The clock: starting a part, and closing one
// ---------------------------------------------------------------------------

type Update = Parameters<ServiceContext['store']['collections']['practiceExams']['updateOne']>[1];

const filterOf = (filter: Record<string, unknown>): Filter<PracticeExamDoc> => filter as Filter<PracticeExamDoc>;
const updateOf = (update: Record<string, unknown>): Update => update as Update;

const partAt = (doc: PracticeExamDoc, number: number): SittingPart => {
  const part = doc.parts[number - 1];
  if (!Number.isInteger(number) || !part) throw notFound(`part ${number} of practice exam ${doc._id}`);
  return part;
};

/**
 * Start the next part's clock, when the learner asks and the part before it is closed. `409` while a
 * part is under way and when every part has been started; two requests at once start it once, and the
 * second is a `409`. A part that was started is never started again, so its time cannot be extended.
 */
export async function startNextPart(ctx: ServiceContext, learnerId: string, id: string): Promise<SittingView> {
  const doc = await ownDoc(ctx, learnerId, id);
  const now = ctx.now();
  const next = nextPartToStart(doc.parts, now);
  if (!next.ok) {
    throw conflict(
      next.reason === 'finished' ? 'every part of this sitting has been started' : 'a part is still under way',
    );
  }

  const path = `parts.${next.index}`;
  const { matchedCount } = await ctx.store.collections.practiceExams.updateOne(
    filterOf({
      _id: id,
      learnerId,
      [`${path}.startedAt`]: { $exists: false },
      [`${path}.closedAt`]: { $exists: false },
    }),
    updateOf({ $set: { [`${path}.startedAt`]: now } }),
  );
  if (matchedCount === 0) throw conflict(`part ${next.index + 1} has already been started`);
  return getExam(ctx, learnerId, id);
}

/**
 * Close a part before its time runs out. Closing a part already closed changes nothing; one not started
 * is a `409`. The write names the part open, so a part that closed by its time while this arrived is not
 * given a later closing.
 */
export async function finishPart(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
): Promise<SittingView> {
  const doc = await ownDoc(ctx, learnerId, id);
  const part = partAt(doc, number);
  const now = ctx.now();
  const status = partStatus(part, now);
  if (status === 'not-started') throw conflict(REFUSALS['not-started']);
  if (status === 'open') {
    const path = `parts.${number - 1}`;
    await ctx.store.collections.practiceExams.updateOne(
      filterOf({
        _id: id,
        learnerId,
        [`${path}.startedAt`]: { $gt: openAfter(part.minutes, now) },
        [`${path}.closedAt`]: { $exists: false },
      }),
      updateOf({ $set: { [`${path}.closedAt`]: now } }),
    );
  }
  return getExam(ctx, learnerId, id);
}

/**
 * End the learner's own sitting: every part not yet closed is closed at the runtime's time, started or
 * not, and the sitting gives up its place in the skill, in one write — so an answer or a start arriving at
 * the same moment is either before it (and counted) or after it (and refused as the part is closed), never
 * between. A part that was started is graded on what was answered, as one that ran out is; a part never
 * started is `not-taken`. Ending it again changes nothing: a part closed keeps its closing, and the place
 * is already given up. This is `endPart` over every part, written as an update the store applies whole.
 */
export async function endExam(ctx: ServiceContext, learnerId: string, id: string): Promise<SittingView> {
  await ownDoc(ctx, learnerId, id);
  const now = ctx.now();
  const closedAlready = { $ne: [{ $type: '$$part.closedAt' }, 'missing'] };
  const startedAlready = { $ne: [{ $type: '$$part.startedAt' }, 'missing'] };
  const timeIsUp = {
    $lte: [{ $add: ['$$part.startedAt', { $multiply: ['$$part.minutes', 60_000] }] }, now],
  };
  await ctx.store.collections.practiceExams.updateOne({ _id: id, learnerId }, [
    {
      $set: {
        parts: {
          $map: {
            input: '$parts',
            as: 'part',
            in: {
              $cond: [
                { $or: [closedAlready, { $and: [startedAlready, timeIsUp] }] },
                '$$part',
                { $mergeObjects: ['$$part', { closedAt: now }] },
              ],
            },
          },
        },
      },
    },
    { $unset: 'underway' },
  ]);
  return getExam(ctx, learnerId, id);
}

// ---------------------------------------------------------------------------
// Answering
// ---------------------------------------------------------------------------

function refuse(reason: AnswerRefusal): never {
  throw reason === 'unknown-task' || reason === 'wrong-kind' ? invalid(REFUSALS[reason]) : conflict(REFUSALS[reason]);
}

/**
 * Put an answer into the sitting, if the part is open and the task unanswered *at the moment of writing*.
 * Returns whether it went in; when it did not, `why` says which of the rules the sitting now breaks.
 */
async function reserve(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
  part: SittingPart,
  answer: SittingAnswer,
  now: Date,
): Promise<boolean> {
  const path = `parts.${number - 1}`;
  const { matchedCount } = await ctx.store.collections.practiceExams.updateOne(
    filterOf({
      _id: id,
      learnerId,
      [`${path}.startedAt`]: { $gt: openAfter(part.minutes, now) },
      [`${path}.closedAt`]: { $exists: false },
      [`${path}.answers.taskId`]: { $ne: answer.taskId },
    }),
    updateOf({ $push: { [`${path}.answers`]: answer } }),
  );
  return matchedCount === 1;
}

/** Take an answer out again, when what it was to become could not be stored. */
async function release(ctx: ServiceContext, id: string, number: number, taskId: string): Promise<void> {
  await ctx.store.collections.practiceExams
    .updateOne(filterOf({ _id: id }), updateOf({ $pull: { [`parts.${number - 1}.answers`]: { taskId } } }))
    .catch(() => undefined);
}

/** Why a write that went in a moment ago from the read's point of view did not: read it again and say. */
async function refusedNow(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
  taskId: string,
  kind: 'keyed' | 'written' | 'spoken',
): Promise<never> {
  const doc = await ownDoc(ctx, learnerId, id);
  return refuse(answerRefusal(partAt(doc, number), taskId, ctx.now(), kind) ?? 'closed');
}

/**
 * Answer a keyed task with the options chosen — none is a deliberate skip, and counts as wrong. The key
 * is not looked at here and not returned: the answer is stored as given and graded when the result is
 * read, once the part is closed.
 */
export async function answerKeyed(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
  input: { taskId: string; chosen: string[] },
): Promise<SittingView> {
  const doc = await ownDoc(ctx, learnerId, id);
  const part = partAt(doc, number);
  const now = ctx.now();
  const refusal = answerRefusal(part, input.taskId, now, 'keyed');
  if (refusal) refuse(refusal);

  const chosen = [...new Set(input.chosen.map((ref) => ref.trim()).filter((ref) => ref.length > 0))];
  if (!(await reserve(ctx, learnerId, id, number, part, { taskId: input.taskId, at: now, chosen }, now))) {
    await refusedNow(ctx, learnerId, id, number, input.taskId, 'keyed');
  }
  return getExam(ctx, learnerId, id);
}

const promptTask = (part: SittingPart, taskId: string): PromptTask =>
  part.tasks.find((task) => task.taskId === taskId) as PromptTask;

/**
 * Hand in a written answer: it enters the written-answer queue as an answer to the article's question,
 * as a hand-in on the article's page does, and the sitting keeps its id. The learner reads its
 * correction when it arrives; the weekly limit holds it in the queue as it holds any.
 */
export async function answerWritten(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
  input: { taskId: string; text: string },
): Promise<SittingView> {
  const doc = await ownDoc(ctx, learnerId, id);
  const part = partAt(doc, number);
  const now = ctx.now();
  const refusal = answerRefusal(part, input.taskId, now, 'written');
  if (refusal) refuse(refusal);
  if (input.text.trim().length === 0) throw invalid('a written answer needs some words');

  const task = promptTask(part, input.taskId);
  const submissionId = newEventId();
  if (!(await reserve(ctx, learnerId, id, number, part, { taskId: input.taskId, at: now, submissionId }, now))) {
    await refusedNow(ctx, learnerId, id, number, input.taskId, 'written');
  }
  try {
    await createArticleAnswers(
      ctx,
      learnerId,
      task.articleId,
      { answers: [{ questionId: task.questionId, text: input.text }] },
      { submissionId },
    );
  } catch (error) {
    await release(ctx, id, number, input.taskId);
    throw error;
  }
  return getExam(ctx, learnerId, id);
}

/**
 * Hand in a spoken answer: the audio is stored as a recording of the article's question and queued, as
 * one made on the article's page is, and the sitting keeps its id. Its limits are a recording's own.
 */
export async function answerSpoken(
  ctx: ServiceContext,
  learnerId: string,
  id: string,
  number: number,
  input: { taskId: string; mediaType: string | null; durationSeconds: number; audio: Buffer },
): Promise<{ sitting: SittingView; recording: Recording }> {
  const doc = await ownDoc(ctx, learnerId, id);
  const part = partAt(doc, number);
  const now = ctx.now();
  const refusal = answerRefusal(part, input.taskId, now, 'spoken');
  if (refusal) refuse(refusal);

  const task = promptTask(part, input.taskId);
  const recordingId = newEventId();
  if (!(await reserve(ctx, learnerId, id, number, part, { taskId: input.taskId, at: now, recordingId }, now))) {
    await refusedNow(ctx, learnerId, id, number, input.taskId, 'spoken');
  }
  try {
    const recording = await storeRecording(ctx, learnerId, {
      prompt: { kind: 'article', articleId: task.articleId, questionId: task.questionId },
      mediaType: input.mediaType,
      durationSeconds: input.durationSeconds,
      audio: input.audio,
      recordingId,
    });
    return { sitting: await getExam(ctx, learnerId, id), recording };
  } catch (error) {
    await release(ctx, id, number, input.taskId);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------

/** What the skill's author estimated, said once beside every result: the real exam's own mark is not published. */
export const PASS_MARK_NOTE =
  "A pass mark is the skill author's estimate of a part's mark; the exam's own is a scale score whose raw equivalent is not published. It says how this part went against that estimate, not how the exam would go.";

export interface PromptTaskResult {
  taskId: string;
  articleId: string;
  questionId: string;
  prompt: string;
  /** `waiting` until the worker or a coach has corrected it; there is no pass mark either way. */
  status: 'unanswered' | 'waiting' | 'corrected';
  /** Whether it waits on the weekly model limit, so the page can say why nothing has come. */
  waitsForWeeklyLimit: boolean;
  submissionId?: string;
  recordingId?: string;
  correction: {
    correctionId: string;
    items: CorrectionItem[];
    /** Spoken slips, kept as said and counted nowhere. Spoken answers only. */
    slips?: { original: string; explanation?: string }[];
    categoryTally: Record<string, number>;
    note?: string;
    at: Date;
  } | null;
}

export interface PartResult {
  part: number;
  kind: PracticeExamKind;
  status: PartStatus;
  /** A keyed part's share right against its pass mark, once the part is closed. */
  keyed?: KeyedPartResult;
  /** A written or spoken part's answers with the corrections that have arrived: no pass mark, as none is decided. */
  prompts?: {
    tasks: PromptTaskResult[];
    unanswered: number;
    waiting: number;
    corrected: number;
    /** The mistakes of the corrections that have arrived, by category. */
    mistakesByCategory: Record<string, number>;
  };
}

export interface SittingResult {
  practiceExamId: string;
  packId: string;
  source: string;
  now: Date;
  /** Every part has been started and is closed. */
  finished: boolean;
  passMarkNote: string;
  parts: PartResult[];
}

const toCorrectionView = (correction: Correction & { _id?: string }): NonNullable<PromptTaskResult['correction']> => ({
  correctionId: correction.correctionId,
  items: correction.items,
  ...(correction.slips?.length ? { slips: correction.slips } : {}),
  categoryTally: correction.categoryTally,
  ...(correction.note ? { note: correction.note } : {}),
  at: correction.at,
});

/**
 * The result of a sitting, worked out now from its draw and its answers and from the corrections that
 * have arrived. A keyed part's is shown once it is closed — before that the key stays where it is — and
 * a part not yet closed shows only where it stands. Nothing here is written.
 */
export async function readResult(ctx: ServiceContext, learnerId: string, id: string): Promise<SittingResult> {
  const doc = await ownDoc(ctx, learnerId, id);
  const now = ctx.now();
  const c = ctx.store.collections;

  const answers = doc.parts.flatMap((part) => (isKeyed(part.kind) ? [] : part.answers));
  const submissionIds = answers.flatMap((answer) => (answer.submissionId ? [answer.submissionId] : []));
  const recordingIds = answers.flatMap((answer) => (answer.recordingId ? [answer.recordingId] : []));
  const corrections = new Map(
    (await c.corrections.find({ learnerId, submissionId: { $in: [...submissionIds, ...recordingIds] } }).toArray()).map(
      (correction) => [correction.submissionId, toCorrectionView({ ...correction, correctionId: correction._id })],
    ),
  );
  const held = answers.length > 0 ? await usage.overLimit(ctx, learnerId, now) : false;
  const pending = new Set<string>([
    ...(
      await c.submissions
        .find({ _id: { $in: submissionIds }, status: 'pending' })
        .project({ _id: 1 })
        .toArray()
    ).map((row) => row._id),
    ...(
      await c.recordings
        .find({ _id: { $in: recordingIds }, status: 'pending' })
        .project({ _id: 1 })
        .toArray()
    ).map((row) => row._id),
  ]);

  const parts: PartResult[] = doc.parts.map((part, index) => {
    const status = partStatus(part, now);
    const result: PartResult = { part: index + 1, kind: part.kind, status };

    // A part not started, or never taken, shows only where it stands: its prompts are not shown before it is asked for.
    if (status === 'not-started' || status === 'not-taken') return result;
    if (isKeyed(part.kind)) {
      if (status === 'closed') result.keyed = keyedPartResult(part);
      return result;
    }

    const tasks: PromptTaskResult[] = part.tasks.map((task) => {
      const prompt = task as PromptTask;
      const given = part.answers.find((answer) => answer.taskId === task.taskId);
      const key = given?.submissionId ?? given?.recordingId;
      const correction = key ? (corrections.get(key) ?? null) : null;
      return {
        taskId: prompt.taskId,
        articleId: prompt.articleId,
        questionId: prompt.questionId,
        prompt: prompt.prompt,
        status: !given ? 'unanswered' : correction ? 'corrected' : 'waiting',
        waitsForWeeklyLimit: held && key !== undefined && pending.has(key) && !correction,
        ...(given?.submissionId ? { submissionId: given.submissionId } : {}),
        ...(given?.recordingId ? { recordingId: given.recordingId } : {}),
        correction,
      };
    });
    result.prompts = {
      tasks,
      unanswered: tasks.filter((task) => task.status === 'unanswered').length,
      waiting: tasks.filter((task) => task.status === 'waiting').length,
      corrected: tasks.filter((task) => task.status === 'corrected').length,
      mistakesByCategory: sumTallies(tasks.flatMap((task) => (task.correction ? [task.correction.categoryTally] : []))),
    };
    return result;
  });

  return {
    practiceExamId: doc._id,
    packId: doc.packId,
    source: doc.source,
    now,
    finished: sittingOver(doc.parts, now),
    passMarkNote: PASS_MARK_NOTE,
    parts,
  };
}
