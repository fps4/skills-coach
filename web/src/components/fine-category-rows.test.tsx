/**
 * A family's fine categories on the progress page (US-0011): name, rule, count, last seen, and a state
 * said in words with how far it has come.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import { FineCategoryRows } from './fine-category-rows';
import { getDictionary } from '@/i18n/dictionaries';
import type { FineCategoryReading, Pack } from '@/lib/types';

const dictionary = getDictionary();

const pack = {
  packId: 'demo-pack',
  title: 'Demo',
  contentLanguage: 'nl',
  translationLanguage: 'en',
  framework: {},
  errorCategories: [
    {
      id: 'word-order',
      label: 'Word order',
      fine: [
        { id: 'verb-last', name: 'Verb last', rule: 'The verb goes last in a subordinate clause.' },
        { id: 'inversion', name: 'Inversion', rule: 'The verb comes before the subject after an opener.' },
      ],
    },
  ],
} as unknown as Pack;

const reading = (overrides: Partial<FineCategoryReading> = {}): FineCategoryReading => ({
  packId: 'demo-pack',
  familyId: 'word-order',
  fineCategory: 'verb-last',
  name: 'Verb last',
  status: 'practising',
  run: 3,
  daysRight: 2,
  cleanPieces: 0,
  since: '2026-03-02T10:00:00.000Z',
  implied: false,
  count: 4,
  lastSeen: '2026-03-09T10:00:00.000Z',
  closing: { run: 5, days: 3, cleanPieces: 2, minWords: 80 },
  ...overrides,
});

const show = (readings: FineCategoryReading[]) =>
  render(
    <table>
      <tbody>
        <FineCategoryRows pack={pack} familyId="word-order" readings={readings} dictionary={dictionary} />
      </tbody>
    </table>,
  );

describe('FineCategoryRows', () => {
  afterEach(cleanup);

  it('lists a category with its name, rule, count, last seen and state', () => {
    show([reading()]);

    const row = screen.getByText('Verb last').closest('tr')!;
    expect(row.textContent).toContain('The verb goes last in a subordinate clause.');
    expect(within(row).getByText('4')).toBeTruthy();
    expect(row.textContent).toContain('9 Mar 2026');
    expect(within(row).getByText('Practising')).toBeTruthy();
  });

  it('says how many right in a row and on how many days of the target while Practising', () => {
    show([reading()]);
    expect(screen.getByText('3 of 5 right in a row, on 2 of 3 days')).toBeTruthy();
  });

  it('says how many clean pieces of the target a Resting category has had', () => {
    show([reading({ status: 'resting', run: 0, daysRight: 0, cleanPieces: 1 })]);
    expect(screen.getByText('Resting')).toBeTruthy();
    expect(screen.getByText('1 of 2 clean pieces of 80 words or more')).toBeTruthy();
  });

  it('names Open and Closed in words too', () => {
    show([reading({ status: 'open' }), reading({ fineCategory: 'inversion', name: 'Inversion', status: 'closed' })]);
    expect(screen.getByText('Open')).toBeTruthy();
    expect(screen.getByText('Closed')).toBeTruthy();
  });

  it('reads a family’s other as not yet filed under a fine category, with no state of its own', () => {
    show([reading({ fineCategory: 'word-order.other', implied: true, status: 'open', count: 2 })]);

    const row = screen.getByText('Not yet filed under a fine category').closest('tr')!;
    expect(within(row).getByText('2')).toBeTruthy();
    expect(within(row).queryByText('Open')).toBeNull();
  });
});
