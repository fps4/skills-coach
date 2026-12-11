/**
 * A fine category on the learner's progress page (ADR-0036 §6): which family it sits under, what state
 * it is in, and how far that state has come.
 *
 * A state is always said in words beside its colour — the colour only helps the eye. The numbers are
 * the skill's own `closing`, so "3 of 5" is whatever this skill asks, not a constant of ours.
 */

import type { Dictionary } from '@/i18n/dictionaries';
import type { FineCategoryReading, FineCategoryStatus } from './types';

/** The learner's fine categories by the family they sit under, each family's in the order given. */
export function fineByFamily(readings: readonly FineCategoryReading[]): Map<string, FineCategoryReading[]> {
  const byFamily = new Map<string, FineCategoryReading[]>();
  for (const reading of readings) {
    const list = byFamily.get(reading.familyId) ?? [];
    list.push(reading);
    byFamily.set(reading.familyId, list);
  }
  // Declared categories first, the family's implied other last: it is where the leftovers go.
  for (const list of byFamily.values()) list.sort((a, b) => Number(a.implied) - Number(b.implied));
  return byFamily;
}

export function fineStatusLabel(status: FineCategoryStatus, dictionary: Dictionary): string {
  const t = dictionary.progress;
  switch (status) {
    case 'open':
      return t.fineStatusOpen;
    case 'practising':
      return t.fineStatusPractising;
    case 'resting':
      return t.fineStatusResting;
    case 'closed':
      return t.fineStatusClosed;
  }
}

export function fineStatusTone(status: FineCategoryStatus): 'muted' | 'primary' | 'success' | 'destructive' {
  switch (status) {
    case 'open':
      return 'destructive';
    case 'practising':
      return 'primary';
    case 'resting':
      return 'muted';
    case 'closed':
      return 'success';
  }
}

/** How far the state has come: the run and its days while Practising, clean pieces while Resting. */
export function fineStatusDetail(reading: FineCategoryReading, dictionary: Dictionary): string {
  const t = dictionary.progress;
  const { closing } = reading;
  switch (reading.status) {
    case 'open':
      return t.fineOpenDetail;
    case 'practising':
      return t.finePractisingDetail
        .replace('{run}', String(reading.run))
        .replace('{runTarget}', String(closing.run))
        .replace('{days}', String(reading.daysRight))
        .replace('{daysTarget}', String(closing.days));
    case 'resting':
      return t.fineRestingDetail
        .replace('{clean}', String(reading.cleanPieces))
        .replace('{cleanTarget}', String(closing.cleanPieces))
        .replace('{minWords}', String(closing.minWords));
    case 'closed':
      return t.fineClosedDetail;
  }
}
