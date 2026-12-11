/**
 * One mistake of a correction: what was written, what it should be, which kind of mistake it was and
 * why (ADR-0035 §1, ADR-0036 §1).
 *
 * The category is shown by its name and its rule, read from the skill that declared it, not by its id.
 * Names, rules and sentences are authored content, shown as written and marked with the language they
 * are in so a screen reader switches voice. The view holds no state, so a server page and a client
 * component can both use it — the session log does, and so does speech, which corrects in the same
 * shape.
 *
 * `SlipView` is the speaking half: a restart or a filler is not a mistake, so it is set apart in words,
 * never by colour alone, and names no category (ADR-0035 §4, ADR-0036 §9).
 */

import { describeCategory } from '@/lib/fine-categories';
import type { Dictionary } from '@/i18n/dictionaries';
import type { Correction, Pack, Slip } from '@/lib/types';
import { Pill } from './atoms';

export function CorrectionView({
  item,
  categories,
  contentLanguage,
  dictionary,
}: {
  item: Correction['items'][number];
  /** The skill's error families, with the fine categories declared under them. */
  categories: Pack['errorCategories'];
  contentLanguage: string;
  dictionary: Dictionary;
}) {
  const t = dictionary.correction;
  const named = item.categories.map((id) => describeCategory(categories, id));

  return (
    <div>
      <p className="text-xs text-muted-foreground">{t.original}</p>
      <p className="line-through decoration-destructive/60" lang={contentLanguage}>
        {item.original}
      </p>

      <p className="mt-2 text-xs text-muted-foreground">{t.corrected}</p>
      <p className="font-medium text-success" lang={contentLanguage}>
        {item.corrected}
      </p>

      {named.length > 0 ? (
        <ul className="mt-2 space-y-1.5" aria-label={t.category}>
          {named.map((category) => (
            <li key={category.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <Pill>{category.name}</Pill>
              {category.rule ? (
                <span className="text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">{t.rule}: </span>
                  {category.rule}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {item.explanation ? (
        <p className="mt-2 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{t.why}: </span>
          {item.explanation}
        </p>
      ) : null}
    </div>
  );
}

/** One spoken slip: said as it was, labelled as a slip, and not counted as a mistake. */
export function SlipView({ slip, contentLanguage, dictionary }: { slip: Slip; contentLanguage: string; dictionary: Dictionary }) {
  const t = dictionary.correction;

  return (
    <div>
      <p className="text-xs text-muted-foreground">
        <Pill>{t.slip}</Pill>
        <span className="ml-2">{t.slipNotCounted}</span>
      </p>
      <p className="mt-1 italic" lang={contentLanguage}>
        {slip.original}
      </p>
      {slip.explanation ? <p className="mt-1 text-sm text-muted-foreground">{slip.explanation}</p> : null}
    </div>
  );
}
