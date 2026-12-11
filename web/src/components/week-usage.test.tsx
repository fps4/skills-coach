/**
 * The week's cost on the learner's page (US-0004).
 *
 * Three states, three promises: usage under a limit shows the cost and the limit; past the limit it
 * says new work waits and when the week turns; with no limit there is no limit line at all.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { WeekUsageCard } from './week-usage';
import { getDictionary } from '@/i18n/dictionaries';
import type { WeekUsage } from '@/lib/types';

const dictionary = getDictionary();

const week = (overrides: Partial<WeekUsage> = {}): WeekUsage => ({
  week: '2026-W50',
  from: '2026-12-07T00:00:00.000Z',
  to: '2026-12-14T00:00:00.000Z',
  costUsd: 0.75,
  inputTokens: 1510,
  outputTokens: 305,
  audioSeconds: 12.5,
  limitUsd: 5,
  overLimit: false,
  ...overrides,
});

const show = (usage: WeekUsage) => render(<WeekUsageCard usage={usage} dictionary={dictionary} />);

describe('WeekUsageCard', () => {
  afterEach(cleanup);

  it('shows the week’s cost at list price and the limit', () => {
    show(week());

    expect(screen.getByText('Cost this week')).toBeTruthy();
    expect(screen.getByText('Weekly limit')).toBeTruthy();
    expect(screen.getByText('$0.75 of $5.00')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says new work waits until the week turns, and when that is, once the limit is passed', () => {
    show(week({ costUsd: 5.5, overLimit: true }));

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('You are past this week’s limit.');
    expect(status.textContent).toContain('New corrections, drills and replies wait until the week turns');
    expect(status.textContent).toContain('Monday 14 December 2026, 00:00 UTC');
  });

  it('shows the cost and no limit line when no limit is configured', () => {
    show(week({ limitUsd: null }));

    expect(screen.getByText('Cost this week')).toBeTruthy();
    expect(screen.getByText('$0.75')).toBeTruthy();
    expect(screen.queryByText('Weekly limit')).toBeNull();
    expect(screen.queryByText(/ of \$/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
