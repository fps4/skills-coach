/**
 * A family's fine categories as rows of the error-log table (ADR-0036 §6).
 *
 * Each says what it is called and its rule (the skill's own words, as written), how many times it was
 * named and when last, and its state in words with how far the state has come. A family's implied
 * other is not a kind of mistake but the place the unplaced ones are kept, and reads as such. Nothing
 * here is a score: it is where a mistake stands, advisory like the rest of the page.
 */

import { Pill } from '@/components/atoms';
import type { Dictionary } from '@/i18n/dictionaries';
import { describeCategory } from '@/lib/fine-categories';
import { fineStatusDetail, fineStatusLabel, fineStatusTone } from '@/lib/fine-progress';
import { formatDate } from '@/lib/text';
import type { FineCategoryReading, Pack } from '@/lib/types';

export function FineCategoryRows({
  pack,
  familyId,
  readings,
  dictionary,
}: {
  pack: Pack;
  familyId: string;
  readings: FineCategoryReading[];
  dictionary: Dictionary;
}) {
  const t = dictionary.progress;
  const family = pack.errorCategories.find((candidate) => candidate.id === familyId);
  const familyName = family?.label ?? familyId;

  return (
    <>
      {readings.map((reading) => {
        const view = describeCategory(pack.errorCategories, reading.fineCategory);
        const example = family?.fine?.find((fine) => fine.id === reading.fineCategory)?.example;

        return (
          <tr
            key={reading.fineCategory}
            data-fine-category={reading.fineCategory}
            className="border-b border-border/60 align-top last:border-0"
          >
            <td className="py-2 pl-4 pr-4">
              {reading.implied ? (
                <span className="text-muted-foreground">{t.fineUnfiled}</span>
              ) : (
                <>
                  {/* The skill's own words, rendered as written (ADR-0036 §1). */}
                  <span className="sr-only">{t.fineOf.replace('{family}', familyName)}: </span>
                  <span className="font-medium">{view.name}</span>
                  {view.rule ? <span className="block text-xs text-muted-foreground">{view.rule}</span> : null}
                </>
              )}
            </td>
            <td className="py-2 pr-4 text-muted-foreground" lang={pack.contentLanguage}>
              {example ? (
                <>
                  <span className="line-through decoration-destructive/60">{example.wrong}</span>
                  {' → '}
                  <span className="text-success">{example.right}</span>
                </>
              ) : null}
            </td>
            <td className="py-2 pr-4 text-right tabular-nums">{reading.count}</td>
            <td className="py-2 pr-4 text-muted-foreground">{reading.lastSeen ? formatDate(reading.lastSeen) : ''}</td>
            <td className="py-2">
              {reading.implied ? null : (
                <>
                  <Pill tone={fineStatusTone(reading.status)}>{fineStatusLabel(reading.status, dictionary)}</Pill>
                  <span className="mt-1 block text-xs text-muted-foreground">{fineStatusDetail(reading, dictionary)}</span>
                </>
              )}
            </td>
          </tr>
        );
      })}
    </>
  );
}
