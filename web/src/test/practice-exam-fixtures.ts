/**
 * Invented sittings and results for the practice exam's tests (US-0035). No real content (ADR-0006).
 */

import type {
  ExamKeyedTask,
  ExamPart,
  ExamPartResult,
  ExamPromptTask,
  ExamResult,
  ExamSitting,
  PracticeExamKind,
} from '@/lib/types';

export const T0 = '2026-12-12T10:00:00.000Z';
export const at = (seconds: number): string => new Date(new Date(T0).getTime() + seconds * 1000).toISOString();

export const keyedTask = (taskId: string, overrides: Partial<ExamKeyedTask> = {}): ExamKeyedTask => ({
  taskId,
  stem: `Vraag ${taskId}`,
  options: [
    { ref: 'a', text: `Antwoord A van ${taskId}` },
    { ref: 'b', text: `Antwoord B van ${taskId}` },
    { ref: 'c', text: `Antwoord C van ${taskId}` },
  ],
  choose: 1,
  multiple: false,
  answered: false,
  chosen: null,
  ...overrides,
});

export const promptTask = (taskId: string, overrides: Partial<ExamPromptTask> = {}): ExamPromptTask => ({
  taskId,
  articleId: 'demo.r1.tekst',
  questionId: `q-${taskId}`,
  prompt: `Schrijf over ${taskId}`,
  answered: false,
  ...overrides,
});

/** An open part that started `startedAgo` seconds before `T0` and has `minutes` in all. */
export function openPart(
  part: number,
  kind: PracticeExamKind,
  tasks: (ExamKeyedTask | ExamPromptTask)[],
  { minutes = 30, startedAgo = 300 }: { minutes?: number; startedAgo?: number } = {},
): ExamPart {
  const deadline = at(-startedAgo + minutes * 60);
  return {
    part,
    kind,
    minutes,
    taskCount: tasks.length,
    status: 'open',
    startedAt: at(-startedAgo),
    deadline,
    secondsLeft: minutes * 60 - startedAgo,
    tasks,
  };
}

export const closedPart = (part: number, kind: PracticeExamKind, tasks: (ExamKeyedTask | ExamPromptTask)[] = []): ExamPart => ({
  part,
  kind,
  minutes: 30,
  taskCount: tasks.length,
  status: 'closed',
  startedAt: at(-4000),
  deadline: at(-2200),
  secondsLeft: 0,
  tasks,
});

export const waitingPart = (part: number, kind: PracticeExamKind, minutes = 30): ExamPart => ({
  part,
  kind,
  minutes,
  taskCount: 2,
  status: 'not-started',
  startedAt: null,
  deadline: null,
  secondsLeft: 0,
});

export function sitting(parts: ExamPart[], overrides: Partial<ExamSitting> = {}): ExamSitting {
  const open = parts.find((part) => part.status === 'open');
  const next = open ? undefined : parts.find((part) => part.status === 'not-started');
  return {
    practiceExamId: 'x1',
    packId: 'demo-nl',
    source: 'the examining body’s own description',
    createdAt: T0,
    now: T0,
    parts,
    current: open?.part ?? null,
    next: next?.part ?? null,
    finished: parts.every((part) => part.status === 'closed' || part.status === 'not-taken'),
    ...overrides,
  };
}

export function result(parts: ExamPartResult[], overrides: Partial<ExamResult> = {}): ExamResult {
  return {
    practiceExamId: 'x1',
    packId: 'demo-nl',
    source: 'the examining body’s own description',
    now: T0,
    finished: false,
    passMarkNote:
      'A pass mark is the skill author’s estimate of a part’s mark; the exam’s own is a scale score whose raw equivalent is not published.',
    parts,
    ...overrides,
  };
}
