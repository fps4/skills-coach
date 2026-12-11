/**
 * The rule that picks a learner's drills for today (ADR-0036 §7).
 *
 * Every test is named as the rule it encodes, and the clock is passed in: nothing here reads time.
 * Invented ids only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import {
  DAILY_LIMIT,
  RETURN_AFTER_DAYS,
  daysBetween,
  rightRun,
  sourcedFromChapter,
  selectTodaysDrills,
  type CategoryStanding,
  type DrillHistory,
} from '../../src/domain/todays-drills.js';

const day = (n: number, hour = 9): Date => new Date(Date.UTC(2026, 0, n, hour));

const standing = (status: CategoryStanding['status'], since = day(1), key = 'p:verb-last'): CategoryStanding => ({
  key,
  status,
  since,
});

const drill = (
  drillItemId: string,
  answers: { correct: boolean; at: Date }[] = [],
  categoryKey = 'p:verb-last',
): DrillHistory => ({ drillItemId, categoryKey, answers });

const ids = (picked: { drillItemId: string }[]) => picked.map((entry) => entry.drillItemId);

describe('only the drills of Open and Practising categories are offered', () => {
  const categories = [
    standing('open', day(1), 'p:a'),
    standing('practising', day(1), 'p:b'),
    standing('resting', day(1), 'p:c'),
    standing('closed', day(1), 'p:d'),
  ];
  const drills = ['a', 'b', 'c', 'd'].map((letter) => drill(`d-${letter}`, [], `p:${letter}`));

  it('a Resting and a Closed category offer nothing', () => {
    expect(ids(selectTodaysDrills({ now: day(5), categories, drills }).drills).sort()).toEqual(['d-a', 'd-b']);
  });

  it('a drill whose category has no state offers nothing', () => {
    const picked = selectTodaysDrills({ now: day(5), categories: [], drills: [drill('d-x')] });
    expect(picked.drills).toEqual([]);
    expect(picked.due).toBe(0);
  });
});

describe('a drill answered today is not offered again today', () => {
  it('a drill answered right earlier today is left out', () => {
    const answered = drill('d1', [{ correct: true, at: day(5, 1) }]);
    expect(
      selectTodaysDrills({ now: day(5, 23), categories: [standing('practising')], drills: [answered] }).drills,
    ).toEqual([]);
  });

  it('a drill answered wrong earlier today is left out too', () => {
    const answered = drill('d1', [{ correct: false, at: day(5, 1) }]);
    expect(
      selectTodaysDrills({ now: day(5, 23), categories: [standing('practising')], drills: [answered] }).drills,
    ).toEqual([]);
  });

  it('the day is the UTC day: a minute past midnight is a new day', () => {
    const answered = drill('d1', [{ correct: false, at: new Date('2026-01-05T23:59:00Z') }]);
    const read = (now: Date) => selectTodaysDrills({ now, categories: [standing('practising')], drills: [answered] });
    expect(read(new Date('2026-01-05T23:59:30Z')).drills).toEqual([]);
    expect(ids(read(new Date('2026-01-06T00:01:00Z')).drills)).toEqual(['d1']);
  });
});

describe('a drill answered wrong, or not yet answered, is due', () => {
  it('a drill never answered is due', () => {
    const picked = selectTodaysDrills({ now: day(5), categories: [standing('open')], drills: [drill('d1')] });
    expect(ids(picked.drills)).toEqual(['d1']);
  });

  it('a drill answered wrong yesterday is due today', () => {
    const wrong = drill('d1', [{ correct: false, at: day(4) }]);
    expect(
      ids(selectTodaysDrills({ now: day(5), categories: [standing('practising')], drills: [wrong] }).drills),
    ).toEqual(['d1']);
  });
});

describe('a drill answered right while its category is Practising returns after one day, then three, then seven', () => {
  const readOn = (answers: { correct: boolean; at: Date }[], on: Date) =>
    ids(selectTodaysDrills({ now: on, categories: [standing('practising')], drills: [drill('d1', answers)] }).drills);

  it('the schedule is one, three and seven days', () => {
    expect(RETURN_AFTER_DAYS).toEqual([1, 3, 7]);
  });

  it('after the first right answer it is due after one day', () => {
    const answers = [{ correct: true, at: day(10) }];
    expect(readOn(answers, day(10, 23))).toEqual([]);
    expect(readOn(answers, day(11, 0))).toEqual(['d1']);
  });

  it('after the second right answer in a row it is due after three days, not two', () => {
    const answers = [
      { correct: true, at: day(10) },
      { correct: true, at: day(11) },
    ];
    expect(readOn(answers, day(12))).toEqual([]);
    expect(readOn(answers, day(13))).toEqual([]);
    expect(readOn(answers, day(14))).toEqual(['d1']);
  });

  it('after the third right answer in a row it is due after seven days, and so it stays', () => {
    const answers = [
      { correct: true, at: day(10) },
      { correct: true, at: day(11) },
      { correct: true, at: day(14) },
      { correct: true, at: day(21) },
    ];
    expect(readOn(answers, day(27))).toEqual([]);
    expect(readOn(answers, day(28))).toEqual(['d1']);
  });

  it('a wrong answer sends the drill back to the start: it is due the next day', () => {
    const answers = [
      { correct: true, at: day(10) },
      { correct: true, at: day(11) },
      { correct: false, at: day(14) },
    ];
    expect(readOn(answers, day(14, 20))).toEqual([]);
    expect(readOn(answers, day(15))).toEqual(['d1']);
  });

  it('after a wrong answer the right ones count from the start again', () => {
    const answers = [
      { correct: true, at: day(10) },
      { correct: true, at: day(11) },
      { correct: false, at: day(14) },
      { correct: true, at: day(15) },
    ];
    expect(rightRun(answers)).toBe(1);
    expect(readOn(answers, day(16))).toEqual(['d1']);
  });

  it('answers handed over in any order are read in the order they were given', () => {
    const answers = [
      { correct: true, at: day(11) },
      { correct: false, at: day(10) },
    ];
    expect(rightRun(answers)).toBe(1);
  });

  it('while the category is Open again, a drill answered before today is due whatever its run', () => {
    const answers = [
      { correct: true, at: day(10) },
      { correct: true, at: day(11) },
    ];
    const picked = selectTodaysDrills({
      now: day(12),
      categories: [standing('open', day(12))],
      drills: [drill('d1', answers)],
    });
    expect(ids(picked.drills)).toEqual(['d1']);
  });
});

describe('at most twenty a day, the category most recently wrong first', () => {
  const many = (count: number, categoryKey: string) =>
    Array.from({ length: count }, (_, index) =>
      drill(`${categoryKey}-${String(index).padStart(2, '0')}`, [], categoryKey),
    );

  it('the limit is twenty', () => {
    expect(DAILY_LIMIT).toBe(20);
  });

  it('twenty come back out of thirty, and every one that was due is counted', () => {
    const picked = selectTodaysDrills({
      now: day(9),
      categories: [standing('open', day(2), 'p:a')],
      drills: many(30, 'p:a'),
    });
    expect(picked.drills).toHaveLength(20);
    expect(picked.due).toBe(30);
  });

  it('the category named most recently comes first, so the cut falls on the one wrong longest ago', () => {
    const picked = selectTodaysDrills({
      now: day(9),
      categories: [standing('open', day(2), 'p:old'), standing('open', day(7), 'p:new')],
      drills: [...many(15, 'p:old'), ...many(15, 'p:new')],
    });
    const keys = picked.drills.map((entry) => entry.categoryKey);
    expect(keys.slice(0, 15).every((key) => key === 'p:new')).toBe(true);
    expect(keys.slice(15)).toEqual(Array(5).fill('p:old'));
  });

  it('a wrong drill answer makes its category the most recently wrong', () => {
    const wrong = drill('a-1', [{ correct: false, at: day(8) }], 'p:a');
    const picked = selectTodaysDrills({
      now: day(9),
      categories: [standing('practising', day(3), 'p:a'), standing('open', day(6), 'p:b')],
      drills: [drill('b-1', [], 'p:b'), wrong],
    });
    expect(ids(picked.drills)).toEqual(['a-1', 'b-1']);
  });

  it('a right answer does not make a category more recently wrong', () => {
    const right = drill('a-1', [{ correct: true, at: day(5) }], 'p:a');
    const picked = selectTodaysDrills({
      now: day(9),
      categories: [standing('practising', day(3), 'p:a'), standing('open', day(6), 'p:b')],
      drills: [right, drill('b-1', [], 'p:b')],
    });
    expect(ids(picked.drills)).toEqual(['b-1', 'a-1']);
  });

  it('within a category the drill left longest comes first, then by id; the same input gives the same day', () => {
    const drills = [
      drill('z', [{ correct: false, at: day(6) }]),
      drill('b'),
      drill('a'),
      drill('y', [{ correct: false, at: day(4) }]),
    ];
    const read = () => ids(selectTodaysDrills({ now: day(9), categories: [standing('open')], drills }).drills);
    expect(read()).toEqual(['a', 'b', 'y', 'z']);
    expect(read()).toEqual(read());
  });
});

describe('days between', () => {
  it('counts UTC calendar days, whatever the hour', () => {
    expect(daysBetween(day(1, 23), day(2, 0))).toBe(1);
    expect(daysBetween(day(1, 0), day(1, 23))).toBe(0);
  });
});

describe('drills from the current chapter come first (US-0030)', () => {
  const categories = [standing('practising', day(1), 'p:a'), standing('practising', day(1), 'p:b')];

  it('a drill from the chapter goes ahead of drills of a category more recently wrong', () => {
    const wrongLately = drill('d-a', [{ correct: false, at: day(4) }], 'p:a');
    const fromChapter = { ...drill('d-b', [{ correct: false, at: day(2) }], 'p:b'), fromChapter: true };
    const picked = selectTodaysDrills({ now: day(5), categories, drills: [wrongLately, fromChapter] });
    expect(ids(picked.drills)).toEqual(['d-b', 'd-a']);
  });

  it('among themselves, and among the rest, the order is the rule’s own', () => {
    const drills = [
      drill('d-1', [], 'p:a'),
      { ...drill('d-3', [], 'p:a'), fromChapter: true },
      drill('d-2', [], 'p:a'),
      { ...drill('d-0', [], 'p:a'), fromChapter: true },
    ];
    expect(ids(selectTodaysDrills({ now: day(5), categories, drills }).drills)).toEqual(['d-0', 'd-3', 'd-1', 'd-2']);
  });

  it('they come first within the limit of twenty: the others are cut, not them', () => {
    const others = Array.from({ length: DAILY_LIMIT }, (_, n) => drill(`o-${String(n).padStart(2, '0')}`, [], 'p:a'));
    const chapter = [{ ...drill('z-chapter', [], 'p:b'), fromChapter: true }];
    const picked = selectTodaysDrills({ now: day(5), categories, drills: [...others, ...chapter] });
    expect(picked.drills).toHaveLength(DAILY_LIMIT);
    expect(picked.drills[0]!.drillItemId).toBe('z-chapter');
    expect(picked.due).toBe(DAILY_LIMIT + 1);
  });

  it('being from the chapter does not make a drill due: the rest of the rule holds', () => {
    const answeredToday = { ...drill('d-b', [{ correct: true, at: day(5, 1) }], 'p:b'), fromChapter: true };
    const resting = [standing('resting', day(1), 'p:b')];
    expect(selectTodaysDrills({ now: day(5), categories, drills: [answeredToday] }).drills).toEqual([]);
    expect(
      selectTodaysDrills({
        now: day(5),
        categories: resting,
        drills: [{ ...drill('d-r', [], 'p:b'), fromChapter: true }],
      }).drills,
    ).toEqual([]);
  });

  it('without a chapter the order is what it was', () => {
    const drills = [drill('d-b', [], 'p:b'), drill('d-a', [{ correct: false, at: day(4) }], 'p:a')];
    expect(ids(selectTodaysDrills({ now: day(5), categories, drills }).drills)).toEqual(['d-a', 'd-b']);
  });
});

describe('a drill is from the chapter when its source sentence was corrected in an answer to it', () => {
  it('the same sentence, however it is cased, spaced or punctuated at the edges', () => {
    expect(sourcedFromChapter('Ik weet dat zij is thuis.', ['  ik weet dat zij is thuis'])).toBe(true);
  });

  it('another sentence, a blank one or none is not', () => {
    expect(sourcedFromChapter('Ik weet dat zij is thuis', ['Een andere zin'])).toBe(false);
    expect(sourcedFromChapter('', [''])).toBe(false);
    expect(sourcedFromChapter(undefined, ['x'])).toBe(false);
    expect(sourcedFromChapter('Ik weet', [])).toBe(false);
  });
});
