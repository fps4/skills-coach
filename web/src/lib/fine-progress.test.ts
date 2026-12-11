import { describe, expect, it } from 'vitest';

import { fineByFamily, fineStatusDetail, fineStatusLabel, fineStatusTone } from './fine-progress';
import { getDictionary } from '@/i18n/dictionaries';
import type { FineCategoryReading } from './types';

const dictionary = getDictionary();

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

describe('fine categories on the progress page', () => {
  it('says how many right in a row and on how many days of the run’s target while Practising', () => {
    expect(fineStatusDetail(reading(), dictionary)).toBe('3 of 5 right in a row, on 2 of 3 days');
  });

  it('reads the skill’s own numbers, not fixed ones', () => {
    const detail = fineStatusDetail(
      reading({ run: 1, daysRight: 1, closing: { run: 2, days: 2, cleanPieces: 1, minWords: 5 } }),
      dictionary,
    );
    expect(detail).toBe('1 of 2 right in a row, on 1 of 2 days');
  });

  it('says how many clean pieces of the target a Resting category has had', () => {
    const resting = reading({ status: 'resting', run: 0, daysRight: 0, cleanPieces: 1 });
    expect(fineStatusDetail(resting, dictionary)).toBe('1 of 2 clean pieces of 80 words or more');
  });

  it('names every state in words, so none is told by colour alone', () => {
    const labels = (['open', 'practising', 'resting', 'closed'] as const).map((status) => fineStatusLabel(status, dictionary));
    expect(labels).toEqual(['Open', 'Practising', 'Resting', 'Closed']);
    expect(fineStatusTone('open')).not.toBe(fineStatusTone('closed'));
  });

  it('groups by family and puts a family’s implied other after its declared categories', () => {
    const grouped = fineByFamily([
      reading({ fineCategory: 'word-order.other', implied: true }),
      reading({ fineCategory: 'verb-last' }),
      reading({ familyId: 'spelling', fineCategory: 'double-letters' }),
    ]);
    expect([...grouped.keys()]).toEqual(['word-order', 'spelling']);
    expect(grouped.get('word-order')?.map((r) => r.fineCategory)).toEqual(['verb-last', 'word-order.other']);
  });
});
