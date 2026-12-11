/**
 * The listening list: the learner's texts for the ear, each with its length and how many of its questions
 * are answered, and the ones whose audio is still being prepared marked as that (US-0026, AC-1).
 *
 * A text being prepared is listed and says so, and offers nothing: it is not a link, because there is
 * nothing behind it that can work yet — the api does not open a text, or deal its questions, before its
 * audio has arrived (US-0028). Words, never colour alone: the state is a label, with an icon beside it.
 * The text itself is not here; a listening text has no summary, and its title is all the list says of it.
 */

import Link from 'next/link';
import { Clock, Headphones, Hourglass } from 'lucide-react';

import { Pill } from '@/components/atoms';
import { Card, CardContent } from '@/components/ui/card';
import { isPreparing, listeningHref, questionsLine } from '@/lib/listening';
import { cn } from '@/lib/utils';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ArticleSummary } from '@/lib/types';

/** A listening text, and how its questions stand when that is known (it is not for one being prepared). */
export interface ListeningEntry {
  article: ArticleSummary;
  questions?: { total: number; answered: number };
}

export function ListeningList({ entries, dictionary }: { entries: ListeningEntry[]; dictionary: Dictionary }) {
  const t = dictionary.listening;

  if (entries.length === 0) {
    return (
      <Card>
        <CardContent className="space-y-1 p-8 text-center">
          <Headphones className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">{t.empty}</p>
          <p className="text-sm text-muted-foreground">{t.emptyHint}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <ul className="space-y-2">
      {entries.map(({ article, questions }) => {
        const preparing = isPreparing(article);
        const body = (
          <Card className={cn(preparing ? 'border-dashed' : 'transition-colors hover:border-primary/50')}>
            <CardContent className="space-y-2 p-4">
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-medium leading-snug" lang={article.language}>
                  {article.title}
                </h2>
                {preparing ? (
                  <Pill className="shrink-0">
                    <Hourglass className="mr-1 h-3 w-3" aria-hidden="true" />
                    {t.preparing}
                  </Pill>
                ) : (
                  <Pill tone="success" className="shrink-0">
                    <Headphones className="mr-1 h-3 w-3" aria-hidden="true" />
                    {t.ready}
                  </Pill>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {article.estimatedMinutes ? (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    {t.minutes.replace('{n}', String(article.estimatedMinutes))}
                  </span>
                ) : null}
                {preparing ? (
                  <span>{t.preparingHint}</span>
                ) : questions ? (
                  <span>{questionsLine({ many: t.answered, one: t.answeredOne }, questions.answered, questions.total)}</span>
                ) : null}
              </div>
            </CardContent>
          </Card>
        );

        return (
          <li key={article.articleId}>
            {preparing ? (
              body
            ) : (
              <Link
                href={listeningHref(article.articleId)}
                className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {body}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
