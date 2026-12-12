/**
 * A practice exam's sitting, as the learner's page reasons about it (US-0035, ADR-0035 §1, §4).
 *
 * Pure, so the rules that decide what the page says are read and tested apart from the page. Nothing here
 * decides whether an answer is in time: the clock is the runtime's. The page keeps the offset between the
 * runtime's clock and its own at the moment it last heard from the runtime, counts down from the deadline
 * the runtime gave, and asks again; whether a part is closed is what the runtime says.
 */

import { LATE_AFTER_MS } from './written-answers';
import type { ExamKeyedTask, ExamPromptTask, ExamSittingSummary, PracticeExamKind } from './types';

export const isKeyedKind = (kind: PracticeExamKind): boolean => kind === 'keyed-reading' || kind === 'keyed-listening';

// --- where things are -------------------------------------------------------

const enc = encodeURIComponent;

export const startHref = (packId: string): string => `/practice-exam?packId=${enc(packId)}`;
/** The sitting's page names its skill, so the skill's tabs are there (`packIdFromUrl`). */
export const sittingHref = (practiceExamId: string, packId: string): string =>
  `/practice-exam/${enc(practiceExamId)}?packId=${enc(packId)}`;

export const examsPath = '/v1/practice-exams';
export const examPath = (id: string): string => `${examsPath}/${enc(id)}`;
export const listPath = (packId: string): string => `${examsPath}?packId=${enc(packId)}&limit=20`;
export const nextPartPath = (id: string): string => `${examPath(id)}/parts/next`;
export const answerPath = (id: string, part: number): string => `${examPath(id)}/parts/${part}/answers`;
export const finishPartPath = (id: string, part: number): string => `${examPath(id)}/parts/${part}/finish`;
export const endPath = (id: string): string => `${examPath(id)}/end`;
export const resultPath = (id: string): string => `${examPath(id)}/result`;
export const submissionPath = (submissionId: string): string => `/v1/submissions/${enc(submissionId)}`;
export const recordingPath = (recordingId: string): string => `/v1/recordings/${enc(recordingId)}`;

/** The key a learner's unsent words are kept under in this browser, so a reload or a refusal loses nothing. */
export const draftKey = (practiceExamId: string, taskId: string): string => `sc.draft.exam.${practiceExamId}.${taskId}`;

// --- the clock --------------------------------------------------------------

/**
 * How far the runtime's clock is ahead of the page's, in milliseconds, at the moment the page heard it.
 * Added to the page's own clock it gives the runtime's time, as of then and counted on from there.
 */
export function offsetOf(runtimeNowIso: string, pageNowMs: number): number {
  return new Date(runtimeNowIso).getTime() - pageNowMs;
}

/** Whole seconds until the deadline the runtime gave, by the runtime's clock as the page counts it; never below zero. */
export function secondsRemaining(deadlineIso: string | null, pageNowMs: number, offsetMs: number): number {
  if (!deadlineIso) return 0;
  return Math.max(0, Math.ceil((new Date(deadlineIso).getTime() - (pageNowMs + offsetMs)) / 1000));
}

/** A length as `m:ss`, or `h:mm:ss` from an hour up. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** The moments the time left is said aloud: not every second, only these. */
export const ANNOUNCE_AT_SECONDS = [600, 300, 120, 60, 30, 10] as const;

/**
 * The moment to announce, when the time left has just passed one of them; null when it has not.
 *
 * A moment counts only if the part was longer than it, so a ten-minute part does not announce ten minutes as
 * it opens. When the page has been away and several have passed, the latest is the one said.
 */
export function announcementMoment(previous: number | null, next: number, total: number): number | null {
  if (previous === null || next >= previous) return null;
  const passed = ANNOUNCE_AT_SECONDS.filter((moment) => moment < total && previous > moment && next <= moment);
  return passed.length > 0 ? Math.min(...passed) : null;
}

/** When the visible warning shows: five minutes before the end, or a quarter of a short part. */
export const warningAt = (totalSeconds: number): number => Math.min(300, Math.floor(totalSeconds / 4));

export const isWarning = (remaining: number, totalSeconds: number): boolean =>
  remaining > 0 && remaining <= warningAt(totalSeconds);

export interface TimeWords {
  minute: string;
  minutes: string;
  second: string;
  seconds: string;
}

const fill = (template: string, n: number): string => template.replace('{n}', String(n));

/** A length as the words a person says it in: `5 minutes`, `1 minute 30 seconds`. */
export function timeInWords(seconds: number, words: TimeWords): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  const parts: string[] = [];
  if (minutes > 0) parts.push(fill(minutes === 1 ? words.minute : words.minutes, minutes));
  if (rest > 0 || parts.length === 0) parts.push(fill(rest === 1 ? words.second : words.seconds, rest));
  return parts.join(' ');
}

// --- the tasks --------------------------------------------------------------

/** A listening part's tasks in the texts they belong to, in the order they come; a task with no text is its own group. */
export function groupByText(tasks: ExamKeyedTask[]): { articleId: string | null; tasks: ExamKeyedTask[] }[] {
  const groups: { articleId: string | null; tasks: ExamKeyedTask[] }[] = [];
  for (const task of tasks) {
    const last = groups[groups.length - 1];
    if (task.articleId && last && last.articleId === task.articleId) last.tasks.push(task);
    else groups.push({ articleId: task.articleId ?? null, tasks: [task] });
  }
  return groups;
}

export const isPromptTask = (task: ExamKeyedTask | ExamPromptTask): task is ExamPromptTask => 'prompt' in task;
export const isKeyedTask = (task: ExamKeyedTask | ExamPromptTask): task is ExamKeyedTask => 'stem' in task;

/** A share as the learner reads it: `58%`. */
export const shareText = (share: number): string => `${Math.round(share * 100)}%`;

/** The sitting of a skill that has a part not yet closed, if there is one: the one a start is refused for. */
export function sittingUnderWay(sittings: ExamSittingSummary[]): ExamSittingSummary | null {
  return sittings.find((sitting) => !sitting.finished) ?? null;
}

export type HandInWait = 'waiting' | 'late' | 'weekly-limit';

/** Where an answer handed in stands while its correction has not come (ADR-0035 §11). */
export function handInWait(createdAtIso: string | null, now: number, waitsForWeeklyLimit: boolean): HandInWait {
  if (waitsForWeeklyLimit) return 'weekly-limit';
  if (!createdAtIso) return 'waiting';
  return now - new Date(createdAtIso).getTime() >= LATE_AFTER_MS ? 'late' : 'waiting';
}
