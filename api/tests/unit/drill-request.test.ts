/**
 * A request for drills: when a correction asks for one, and what the drills posted for it must be
 * (ADR-0036 §5). The sentences are invented (ADR-0006).
 */

import { describe, expect, it } from 'vitest';

import {
  DRILLS_PER_REQUEST,
  mistakeFor,
  needsDrillRequest,
  postDrillsSchema,
  requestedDrillProblems,
} from '../../src/domain/drill-request.js';
import type { FixPayload } from '../../src/domain/types.js';

const fix = (n: number, patch: Partial<FixPayload> = {}): FixPayload => ({
  kind: 'fix',
  form: 'rewrite',
  prompt: `Ik weet dat zij is thuis ${n}.`,
  key: `Ik weet dat zij thuis is ${n}.`,
  variants: [],
  why: 'The verb goes to the end of a subordinate clause.',
  fineCategory: 'verb-last',
  source: { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' },
  ...patch,
});

const six = (): FixPayload[] => Array.from({ length: DRILLS_PER_REQUEST }, (_, index) => fix(index));

describe('when a correction asks for drills', () => {
  it('asks for six drills at a time', () => {
    expect(DRILLS_PER_REQUEST).toBe(6);
  });

  it('asks when fewer than six unanswered drills wait', () => {
    expect(needsDrillRequest({ unansweredDrills: 0, openRequests: 0 })).toBe(true);
    expect(needsDrillRequest({ unansweredDrills: 5, openRequests: 0 })).toBe(true);
  });

  it('does not ask when six unanswered drills already wait, or more', () => {
    expect(needsDrillRequest({ unansweredDrills: 6, openRequests: 0 })).toBe(false);
    expect(needsDrillRequest({ unansweredDrills: 9, openRequests: 0 })).toBe(false);
  });

  it('counts a request still open as the six drills it will bring', () => {
    expect(needsDrillRequest({ unansweredDrills: 0, openRequests: 1 })).toBe(false);
    expect(needsDrillRequest({ unansweredDrills: 2, openRequests: 1 })).toBe(false);
  });

  it('takes the mistake from the first item that names the category', () => {
    const items = [
      { original: 'one', corrected: 'uno', categories: ['spelling'] },
      { original: 'two', corrected: 'dos', categories: ['spelling', 'verb-last'] },
      { original: 'three', corrected: 'tres', categories: ['verb-last'] },
    ];
    expect(mistakeFor(items, 'verb-last')).toEqual({ original: 'two', corrected: 'dos' });
    expect(mistakeFor(items, 'other')).toBeUndefined();
  });
});

describe('the drills posted for a request', () => {
  it('are exactly six, each a drill that fixes a mistake, with the usage beside them', () => {
    const body = { drills: six(), usage: { model: 'model-x', costUsd: 0.01 } };
    expect(postDrillsSchema.safeParse(body).success).toBe(true);
    expect(postDrillsSchema.safeParse({ drills: six().slice(0, 5) }).success).toBe(false);
    expect(postDrillsSchema.safeParse({ drills: [...six(), fix(7)] }).success).toBe(false);
  });

  it('are refused by the schema when one has a shape of no form', () => {
    const drills = [...six().slice(0, 5), { kind: 'fix', form: 'dance', prompt: 'x' }];
    const result = postDrillsSchema.safeParse({ drills });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some((issue) => issue.path[1] === 5)).toBe(true);
  });

  it('have no problem when each fits its form and its category', () => {
    expect(requestedDrillProblems('verb-last', six())).toEqual([]);
  });

  it('name the drill that breaks its form, and the rule it breaks', () => {
    const drills = six();
    drills[3] = fix(3, { form: 'gap', prompt: 'no gap marked here', key: 'is' });
    const problems = requestedDrillProblems('verb-last', drills);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ index: 3 });
    expect(problems[0]?.message).toContain('___');
  });

  it('name the drill written for another category', () => {
    const drills = six();
    drills[1] = fix(1, { fineCategory: 'spelling' });
    const problems = requestedDrillProblems('verb-last', drills);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ index: 1 });
    expect(problems[0]?.message).toContain('verb-last');
  });

  it('name a drill of another kind', () => {
    const drills = six() as unknown[];
    drills[0] = { kind: 'term', term: 'huis', translation: 'house' };
    const problems = requestedDrillProblems('verb-last', drills as FixPayload[]);
    expect(problems[0]).toMatchObject({ index: 0 });
    expect(problems[0]?.message).toContain('fix');
  });

  it('name a drill that repeats an earlier one, since the two would be one item', () => {
    const drills = six();
    drills[4] = fix(2);
    const problems = requestedDrillProblems('verb-last', drills);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ index: 4 });
    expect(problems[0]?.message).toContain('drills[2]');
  });
});
