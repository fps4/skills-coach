/**
 * The rules by which a fine category goes Open, Practising, Resting, Closed (ADR-0036 §6, §9).
 *
 * Every test is named as the rule it encodes, and every clock is passed in: nothing here reads time.
 */

import { describe, expect, it } from 'vitest';
import {
  dayOf,
  drillAnswered,
  pieceCorrected,
  replayDrillAnswers,
  wordCount,
  type FineCategoryState,
} from '../../src/domain/fine-category-state.js';
import { closingRuleOf, DEFAULT_CLOSING } from '../../src/domain/fine-categories.js';

const RULE = DEFAULT_CLOSING;
const day = (n: number, hour = 9): Date => new Date(Date.UTC(2026, 0, n, hour));

/** A category named once, on day 1 — the state a first correction leaves it in. */
const named = (): FineCategoryState => pieceCorrected(undefined, { names: true, words: 120, at: day(1) }, RULE)!;

/** Right answers on the given days, applied in order from the state given. */
const rightOn = (state: FineCategoryState, days: number[]): FineCategoryState =>
  days.reduce((current, d) => drillAnswered(current, { correct: true, at: day(d) }, RULE), state);

const resting = (): FineCategoryState => rightOn(named(), [2, 2, 3, 3, 4]);

describe('a category named by a correction is Open', () => {
  it('a mistake named for the first time opens its category', () => {
    const state = named();
    expect(state.status).toBe('open');
    expect(state.run).toBe(0);
    expect(state.cleanPieces).toBe(0);
    expect(state.since).toEqual(day(1));
  });

  it('a piece that names no mistake of a category nobody has met leaves nothing behind', () => {
    expect(pieceCorrected(undefined, { names: false, words: 500, at: day(1) }, RULE)).toBeUndefined();
  });

  it('naming an Open category again leaves it Open', () => {
    const again = pieceCorrected(named(), { names: true, words: 10, at: day(2) }, RULE)!;
    expect(again.status).toBe('open');
    expect(again.since).toEqual(day(1));
  });
});

describe('an Open category is Practising once its first drill is answered', () => {
  it('the first drill answered, right, makes it Practising with a run of one', () => {
    const state = drillAnswered(named(), { correct: true, at: day(2) }, RULE);
    expect(state.status).toBe('practising');
    expect(state.run).toBe(1);
    expect(state.since).toEqual(day(2));
  });

  it('the first drill answered, wrong, makes it Practising with no run', () => {
    const state = drillAnswered(named(), { correct: false, at: day(2) }, RULE);
    expect(state.status).toBe('practising');
    expect(state.run).toBe(0);
  });

  it('a drill answered for a category no correction has named opens it and starts it Practising', () => {
    const state = drillAnswered(undefined, { correct: true, at: day(2) }, RULE);
    expect(state.status).toBe('practising');
    expect(state.run).toBe(1);
  });
});

describe('a Practising category rests after five right in a row on three different days', () => {
  it('four right in a row is still Practising', () => {
    expect(rightOn(named(), [2, 3, 4, 4]).status).toBe('practising');
  });

  it('five right in a row on three different days is Resting', () => {
    const state = rightOn(named(), [2, 2, 3, 3, 4]);
    expect(state.status).toBe('resting');
    expect(state.since).toEqual(day(4));
    expect(state.cleanPieces).toBe(0);
  });

  it('five right in a row on two days stays Practising, and the run goes on growing', () => {
    const state = rightOn(named(), [2, 2, 2, 3, 3]);
    expect(state.status).toBe('practising');
    expect(state.run).toBe(5);
  });

  it('the sixth right answer, on a third day, rests it', () => {
    expect(rightOn(named(), [2, 2, 2, 3, 3, 4]).status).toBe('resting');
  });

  it('two answers on one day, at different hours, are one day', () => {
    const early = drillAnswered(named(), { correct: true, at: day(2, 1) }, RULE);
    const late = drillAnswered(early, { correct: true, at: day(2, 23) }, RULE);
    expect(late.days).toEqual([dayOf(day(2))]);
  });

  it('a wrong answer in the run puts the run back at nothing', () => {
    const state = rightOn(named(), [2, 3, 4, 4]);
    const wrong = drillAnswered(state, { correct: false, at: day(5) }, RULE);
    expect(wrong.status).toBe('practising');
    expect(wrong.run).toBe(0);
    expect(wrong.days).toEqual([]);
  });

  it('days seen right before a wrong answer do not count after it', () => {
    const state = rightOn(named(), [2, 3, 4, 4]);
    const wrong = drillAnswered(state, { correct: false, at: day(5) }, RULE);
    expect(rightOn(wrong, [6, 6, 6, 6, 6]).status).toBe('practising');
    expect(rightOn(wrong, [6, 7, 8, 8, 8]).status).toBe('resting');
  });
});

describe('a Resting category closes after two later corrected pieces of eighty words without it', () => {
  it('one clean piece of eighty words leaves it Resting', () => {
    const state = pieceCorrected(resting(), { names: false, words: 80, at: day(5) }, RULE)!;
    expect(state.status).toBe('resting');
    expect(state.cleanPieces).toBe(1);
  });

  it('two clean pieces of eighty words close it', () => {
    const one = pieceCorrected(resting(), { names: false, words: 80, at: day(5) }, RULE)!;
    const two = pieceCorrected(one, { names: false, words: 200, at: day(6) }, RULE)!;
    expect(two.status).toBe('closed');
    expect(two.since).toEqual(day(6));
  });

  it('a piece of seventy-nine words does not count', () => {
    const state = pieceCorrected(resting(), { names: false, words: 79, at: day(5) }, RULE)!;
    expect(state.status).toBe('resting');
    expect(state.cleanPieces).toBe(0);
  });

  it('a short piece between two long ones neither counts nor undoes the first', () => {
    const one = pieceCorrected(resting(), { names: false, words: 90, at: day(5) }, RULE)!;
    const short = pieceCorrected(one, { names: false, words: 20, at: day(6) }, RULE)!;
    expect(short.cleanPieces).toBe(1);
    expect(pieceCorrected(short, { names: false, words: 90, at: day(7) }, RULE)!.status).toBe('closed');
  });

  it('a piece corrected while the category is still Practising counts for nothing', () => {
    const practising = rightOn(named(), [2, 3]);
    const state = pieceCorrected(practising, { names: false, words: 300, at: day(4) }, RULE)!;
    expect(state.status).toBe('practising');
    expect(state.cleanPieces).toBe(0);
  });

  it('a drill answered while Resting changes nothing', () => {
    const wrong = drillAnswered(resting(), { correct: false, at: day(5) }, RULE);
    expect(wrong.status).toBe('resting');
  });

  it('a Closed category stays Closed through clean pieces and drills', () => {
    const closed = [90, 90].reduce(
      (current, words, i) => pieceCorrected(current, { names: false, words, at: day(5 + i) }, RULE)!,
      resting(),
    );
    expect(closed.status).toBe('closed');
    expect(pieceCorrected(closed, { names: false, words: 90, at: day(8) }, RULE)!.status).toBe('closed');
    expect(drillAnswered(closed, { correct: false, at: day(8) }, RULE).status).toBe('closed');
  });
});

describe('a later correction naming a category returns it to Open, whatever its state', () => {
  const recurrence = (state: FineCategoryState) =>
    pieceCorrected(state, { names: true, words: 40, at: day(20) }, RULE)!;

  it('a Practising category returns to Open with its run gone', () => {
    const state = recurrence(rightOn(named(), [2, 3]));
    expect(state.status).toBe('open');
    expect(state.run).toBe(0);
    expect(state.days).toEqual([]);
    expect(state.since).toEqual(day(20));
  });

  it('a Resting category returns to Open with its clean pieces gone', () => {
    const clean = pieceCorrected(resting(), { names: false, words: 90, at: day(5) }, RULE)!;
    const state = recurrence(clean);
    expect(state.status).toBe('open');
    expect(state.cleanPieces).toBe(0);
  });

  it('a Closed category returns to Open', () => {
    const closed = [90, 90].reduce(
      (current, words, i) => pieceCorrected(current, { names: false, words, at: day(5 + i) }, RULE)!,
      resting(),
    );
    expect(recurrence(closed).status).toBe('open');
  });

  it('a recurrence of a short piece still reopens it: only a clean piece must be long', () => {
    const state = pieceCorrected(resting(), { names: true, words: 3, at: day(9) }, RULE)!;
    expect(state.status).toBe('open');
  });

  it('a reopened category goes through the same rules again', () => {
    const reopened = recurrence(resting());
    expect(rightOn(reopened, [21, 22, 23, 23, 23]).status).toBe('resting');
  });
});

describe('a skill that sets other closing numbers is held to them', () => {
  const own = closingRuleOf({ closing: { run: 2, days: 2, cleanPieces: 1, minWords: 30 } });

  it('two right answers on two days rest it', () => {
    const first = drillAnswered(named(), { correct: true, at: day(2) }, own);
    expect(first.status).toBe('practising');
    expect(drillAnswered(first, { correct: true, at: day(3) }, own).status).toBe('resting');
  });

  it('one clean piece of thirty words closes it', () => {
    const rested = [2, 3].reduce((s, d) => drillAnswered(s, { correct: true, at: day(d) }, own), named());
    expect(pieceCorrected(rested, { names: false, words: 29, at: day(4) }, own)!.status).toBe('resting');
    expect(pieceCorrected(rested, { names: false, words: 30, at: day(4) }, own)!.status).toBe('closed');
  });

  it('numbers the manifest leaves out stay the defaults', () => {
    expect(closingRuleOf({ closing: { run: 2 } })).toEqual({ ...DEFAULT_CLOSING, run: 2 });
  });
});

describe('the words of a piece', () => {
  it('counts the words, not the characters, across lines', () => {
    expect(wordCount('Een twee  drie\nvier')).toBe(4);
  });

  it('counts nothing for an empty or blank text', () => {
    expect(wordCount('')).toBe(0);
    expect(wordCount('  \n ')).toBe(0);
  });

  it('does not count a lone punctuation mark as a word', () => {
    expect(wordCount('Ja - dat is goed !')).toBe(4);
  });
});

describe('an answer to a disputed drill is left out of the run when the state is worked out', () => {
  const answer = (correct: boolean, d: number, hour = 9) => ({ correct, at: day(d, hour) });

  it('replaying every answer from the day it opened gives the state the rules gave one at a time', () => {
    const answers = [answer(true, 2), answer(true, 2, 10), answer(false, 3), answer(true, 3, 10)];
    const stepwise = answers.reduce((current, a) => drillAnswered(current, a, RULE), named());
    expect(replayDrillAnswers(day(1), answers, RULE)).toEqual(stepwise);
  });

  it('with no answers left it is Open again, since the day it opened', () => {
    expect(replayDrillAnswers(day(1), [], RULE)).toEqual({
      status: 'open',
      run: 0,
      days: [],
      cleanPieces: 0,
      since: day(1),
    });
  });

  it('a right answer left out takes one from the run and its day from the days', () => {
    const kept = [answer(true, 2), answer(true, 3)];
    const state = replayDrillAnswers(day(1), kept, RULE);
    expect(state.status).toBe('practising');
    expect(state.run).toBe(2);
    expect(state.days).toEqual(['2026-01-02', '2026-01-03']);
  });

  it('a wrong answer left out lets the run it broke carry on', () => {
    const kept = [answer(true, 2), answer(true, 2, 10), answer(true, 3), answer(true, 3, 10), answer(true, 4)];
    expect(replayDrillAnswers(day(1), kept, RULE).status).toBe('resting');
  });

  it('answers given before the category opened belong to an earlier time and are not counted', () => {
    const state = replayDrillAnswers(day(5), [answer(true, 2), answer(true, 3), answer(true, 6)], RULE);
    expect(state.run).toBe(1);
  });

  it('answers are taken in the order they were given, whatever order they arrive in', () => {
    const state = replayDrillAnswers(day(1), [answer(true, 3), answer(false, 2)], RULE);
    expect(state.run).toBe(1);
  });
});
