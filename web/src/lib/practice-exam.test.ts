/**
 * What the practice exam's page says of the clock, the tasks and the paths (US-0035).
 * Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import {
  announcementMoment,
  answerPath,
  draftKey,
  formatClock,
  groupByText,
  handInWait,
  isWarning,
  offsetOf,
  secondsRemaining,
  shareText,
  sittingHref,
  sittingUnderWay,
  timeInWords,
  warningAt,
} from './practice-exam';
import type { ExamKeyedTask, ExamSittingSummary } from './types';

const words = { minute: '{n} minute', minutes: '{n} minutes', second: '{n} second', seconds: '{n} seconds' };

describe('the clock a page counts from the runtime’s', () => {
  it('reads the time left from the deadline the runtime gave, by the runtime’s clock and not the page’s', () => {
    // The page's clock is a minute behind the runtime's: it still counts to the runtime's deadline.
    const runtimeNow = '2026-12-12T10:00:00.000Z';
    const pageNow = new Date('2026-12-12T09:59:00.000Z').getTime();
    const offset = offsetOf(runtimeNow, pageNow);
    expect(secondsRemaining('2026-12-12T10:30:00.000Z', pageNow, offset)).toBe(1800);
    expect(secondsRemaining('2026-12-12T10:30:00.000Z', pageNow + 10_000, offset)).toBe(1790);
  });

  it('counts a part part-way through a second as a whole second left, and never goes below zero', () => {
    const now = new Date('2026-12-12T10:00:00.000Z').getTime();
    expect(secondsRemaining('2026-12-12T10:00:00.400Z', now, 0)).toBe(1);
    expect(secondsRemaining('2026-12-12T09:59:00.000Z', now, 0)).toBe(0);
  });

  it('has no time left for a part with no deadline', () => {
    expect(secondsRemaining(null, 0, 0)).toBe(0);
  });

  it('writes a length as minutes and seconds, with hours from an hour up', () => {
    expect(formatClock(5)).toBe('0:05');
    expect(formatClock(754)).toBe('12:34');
    expect(formatClock(6000)).toBe('1:40:00');
    expect(formatClock(-3)).toBe('0:00');
  });

  it('says a length in words', () => {
    expect(timeInWords(300, words)).toBe('5 minutes');
    expect(timeInWords(60, words)).toBe('1 minute');
    expect(timeInWords(90, words)).toBe('1 minute 30 seconds');
    expect(timeInWords(1, words)).toBe('1 second');
    expect(timeInWords(0, words)).toBe('0 seconds');
  });
});

describe('when the time left is said aloud', () => {
  it('announces a moment the time has just passed, and nothing between them', () => {
    expect(announcementMoment(601, 600, 3600)).toBe(600);
    expect(announcementMoment(600, 599, 3600)).toBeNull();
    expect(announcementMoment(500, 400, 3600)).toBeNull();
    expect(announcementMoment(301, 300, 3600)).toBe(300);
    expect(announcementMoment(11, 10, 3600)).toBe(10);
  });

  it('says only the latest moment when the page has been away across several', () => {
    expect(announcementMoment(700, 100, 3600)).toBe(120);
    expect(announcementMoment(700, 5, 3600)).toBe(10);
  });

  it('does not announce a moment a short part never had before it', () => {
    expect(announcementMoment(301, 300, 300)).toBeNull();
    expect(announcementMoment(121, 120, 240)).toBe(120);
  });

  it('says nothing before it has a time to compare, or when the time went up', () => {
    expect(announcementMoment(null, 600, 3600)).toBeNull();
    expect(announcementMoment(100, 200, 3600)).toBeNull();
  });
});

describe('the warning before a part runs out', () => {
  it('shows in the last five minutes of a long part and the last quarter of a short one', () => {
    expect(warningAt(6000)).toBe(300);
    expect(warningAt(240)).toBe(60);
    expect(isWarning(300, 6000)).toBe(true);
    expect(isWarning(301, 6000)).toBe(false);
    expect(isWarning(61, 240)).toBe(false);
  });

  it('is gone when there is no time left, which the runtime then confirms', () => {
    expect(isWarning(0, 6000)).toBe(false);
  });
});

describe('the tasks of a part', () => {
  const task = (taskId: string, articleId?: string): ExamKeyedTask => ({
    taskId,
    ...(articleId ? { articleId } : {}),
    stem: taskId,
    options: [],
    choose: 1,
    multiple: false,
    answered: false,
    chosen: null,
  });

  it('puts a listening part’s tasks with the text they belong to, in order', () => {
    const groups = groupByText([task('a', 't1'), task('b', 't1'), task('c', 't2'), task('d')]);
    expect(groups.map((group) => [group.articleId, group.tasks.map((entry) => entry.taskId)])).toEqual([
      ['t1', ['a', 'b']],
      ['t2', ['c']],
      [null, ['d']],
    ]);
  });
});

describe('a sitting under way', () => {
  const summary = (practiceExamId: string, finished: boolean): ExamSittingSummary => ({
    practiceExamId,
    packId: 'demo',
    createdAt: '2026-12-12T10:00:00.000Z',
    parts: [],
    finished,
  });

  it('is the first that is not finished, the one a start is refused for', () => {
    expect(sittingUnderWay([summary('a', true), summary('b', false), summary('c', false)])?.practiceExamId).toBe('b');
    expect(sittingUnderWay([summary('a', true)])).toBeNull();
  });
});

describe('what an answer handed in waits on', () => {
  const handedIn = '2026-12-12T10:00:00.000Z';
  const at = (minutes: number) => new Date(handedIn).getTime() + minutes * 60_000;

  it('is late after ten minutes, as a hand-in on an article is', () => {
    expect(handInWait(handedIn, at(9), false)).toBe('waiting');
    expect(handInWait(handedIn, at(10), false)).toBe('late');
  });

  it('is the weekly limit when the learner is past it, and waiting when the time handed in is not known', () => {
    expect(handInWait(handedIn, at(60), true)).toBe('weekly-limit');
    expect(handInWait(null, at(60), false)).toBe('waiting');
  });
});

describe('addresses and words', () => {
  it('names the skill in a sitting’s address, so its tabs are there', () => {
    expect(sittingHref('x1', 'demo-nl')).toBe('/practice-exam/x1?packId=demo-nl');
  });

  it('answers a part at its own path', () => {
    expect(answerPath('x1', 2)).toBe('/v1/practice-exams/x1/parts/2/answers');
  });

  it('keeps unsent words under the sitting and the task', () => {
    expect(draftKey('x1', 'p3t1')).toBe('sc.draft.exam.x1.p3t1');
  });

  it('writes a share as a whole percentage', () => {
    expect(shareText(0.5833)).toBe('58%');
    expect(shareText(1)).toBe('100%');
  });
});
