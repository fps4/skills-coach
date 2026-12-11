/**
 * The reading library (ADR-0017).
 *
 * A queue, not an archive: unread first and by default, newest at the top, with the three filters
 * the surface promises — read/unread, label and source — held in the URL rather than in component
 * state. That is what makes a filtered view something a learner can bookmark, share with themselves
 * on another device, and come back to.
 *
 * The filters are links rather than a client component on purpose. There is nothing here that needs
 * to happen without a round trip, and the api is already applying the filters — resolving them
 * twice, once on each side, is how the two end up disagreeing.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BookOpen, BookOpenCheck, Clock, ExternalLink, Newspaper } from 'lucide-react';

import { PageShell, Pill } from '@/components/atoms';
import { Card, CardContent } from '@/components/ui/card';
import { api, query } from '@/lib/api';
import { bookHref, libraryEntries, type LibraryEntry } from '@/lib/books';
import { listeningHref } from '@/lib/listening';
import { formatDate } from '@/lib/text';
import { getDictionary, type Dictionary } from '@/i18n/dictionaries';
import { cn } from '@/lib/utils';
import type { ArticleSummary, Library } from '@/lib/types';

export const dynamic = 'force-dynamic';

interface Search {
  packId?: string;
  labels?: string;
  sources?: string;
  unread?: string;
}

/** A filter link that keeps whatever the other filters are currently set to. */
function filterHref(search: Search, changes: Partial<Search>): string {
  const next = { ...search, ...changes };
  return `/reading${query({
    packId: next.packId,
    labels: next.labels,
    sources: next.sources,
    // `true` is the default the api applies, so it is left out of the URL rather than restated.
    unread: next.unread === 'false' ? 'false' : undefined,
  })}`;
}

/**
 * One filter pill. A link, not a button — the filters live in the URL (see the module note), and
 * the three rows would otherwise repeat this styling three times over.
 */
function FilterLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
        active ? 'border-primary/40 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </Link>
  );
}

function ArticleCard({ article, readLabel, minutesLabel }: { article: ArticleSummary; readLabel: string; minutesLabel: string }) {
  return (
    // A text for the ear opens on the Listening page, where it is played (US-0026).
    <Link href={article.mode === 'listen' ? listeningHref(article.articleId) : `/reading/${article.articleId}`} className="block">
      <Card className={cn('transition-colors hover:border-primary/50', article.readAt ? 'opacity-60' : undefined)}>
        <CardContent className="space-y-2 p-4">
          <div className="flex items-start justify-between gap-3">
            {/* The title is content, in whichever variant the api resolved — so it is marked up as
                that language, not as the interface's. */}
            <h2 className="font-medium leading-snug" lang={article.language}>
              {article.title}
            </h2>
            {article.readAt ? (
              <Pill tone="success" className="shrink-0">
                <BookOpenCheck className="mr-1 h-3 w-3" />
                {readLabel}
              </Pill>
            ) : null}
          </div>

          {article.summary ? (
            <p className="line-clamp-2 text-sm text-muted-foreground" lang={article.language}>
              {article.summary}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {article.source?.site ? <span>{article.source.site}</span> : null}
            {article.source?.publishedAt ? <span>{formatDate(article.source.publishedAt)}</span> : null}
            {article.estimatedMinutes ? (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {article.estimatedMinutes} {minutesLabel}
              </span>
            ) : null}
            {article.languages.length > 1 ? (
              <span className="uppercase tracking-wide">{article.languages.join(' · ')}</span>
            ) : null}
          </div>

          {article.labels.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {article.labels.map((label) => (
                <Pill key={label}>{label}</Pill>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </Link>
  );
}

/**
 * A book as one entry (US-0031): its name, how many of its chapters are read, and the way in. The
 * chapters themselves are on its page, so the list stays a list of things to read next.
 */
function BookCard({ entry, dictionary }: { entry: Extract<LibraryEntry, { kind: 'book' }>; dictionary: Dictionary }) {
  const t = dictionary.books;
  const finished = entry.read === entry.chapters;
  return (
    <Link href={bookHref(entry.packId, entry.book)} className="block" aria-label={`${t.openBook}: ${entry.book}`}>
      <Card className={cn('transition-colors hover:border-primary/50', finished ? 'opacity-60' : undefined)}>
        <CardContent className="space-y-2 p-4">
          <div className="flex items-start justify-between gap-3">
            <h2 className="font-medium leading-snug">{entry.book}</h2>
            <Pill className="shrink-0">
              <BookOpen className="mr-1 h-3 w-3" aria-hidden />
              {t.book}
            </Pill>
          </div>
          <p className="text-xs text-muted-foreground">
            {(entry.chapters === 1 ? t.chaptersReadOne : t.chaptersRead)
              .replace('{read}', String(entry.read))
              .replace('{total}', String(entry.chapters))}
          </p>
        </CardContent>
      </Card>
    </Link>
  );
}

export default async function ReadingPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  // The library belongs to a pack, so without one there is nothing to show — back to the packs.
  if (!search.packId) redirect('/');

  const dictionary = getDictionary();
  const t = dictionary.reading;
  const selected = search.labels?.split(',').filter(Boolean) ?? [];
  const selectedSources = search.sources?.split(',').filter(Boolean) ?? [];

  const library = await api<Library>(
    `/api/v1/packs/${search.packId}/reading${query({
      labels: search.labels,
      sources: search.sources,
      unread: search.unread,
    })}`,
  );

  const unreadOnly = search.unread !== 'false';

  // A book is one entry, and how many of its chapters are read is the book's own count, so when the
  // view is filtered and holds a chapter the whole library is read for it (summaries, no text).
  const hasChapters = library.articles.some((article) => article.book !== undefined);
  const whole =
    hasChapters && (unreadOnly || search.labels || search.sources)
      ? (await api<Library>(`/api/v1/packs/${search.packId}/reading${query({ unread: 'false' })}`)).articles
      : library.articles;
  const entries = libraryEntries(library.articles, whole);

  return (
    <PageShell
      tab
      title={t.title}
      subtitle={
        library.counts.total > 0
          ? `${library.counts.unread} ${t.unread} ${dictionary.common.of} ${library.counts.total}`
          : t.subtitle
      }
    >
      {library.counts.total === 0 ? (
        <Card>
          <CardContent className="space-y-1 p-8 text-center">
            <Newspaper className="mx-auto h-6 w-6 text-muted-foreground" />
            <p className="font-medium">{t.empty}</p>
            <p className="text-sm text-muted-foreground">{t.emptyHint}</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <FilterLink href={filterHref(search, { unread: unreadOnly ? 'false' : 'true' })} active={unreadOnly}>
              {unreadOnly ? t.unreadOnly : t.showRead}
            </FilterLink>

            <span className="mx-1 h-4 w-px bg-border" aria-hidden />

            <FilterLink href={filterHref(search, { labels: undefined })} active={selected.length === 0}>
              {t.allLabels}
            </FilterLink>

            {library.labels.map((facet) => {
              const active = selected.includes(facet.label);
              return (
                <FilterLink
                  key={facet.label}
                  href={filterHref(search, { labels: active ? undefined : facet.label })}
                  active={active}
                >
                  {facet.label}
                  <span className="ml-1.5 tabular-nums text-muted-foreground">{unreadOnly ? facet.unread : facet.total}</span>
                </FilterLink>
              );
            })}
          </div>

          {/* A row of its own, and only once there is a choice to make: with everything from one
              publication the filter would be a single pill that does nothing. */}
          {library.sources.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2">
              <FilterLink href={filterHref(search, { sources: undefined })} active={selectedSources.length === 0}>
                {t.allSources}
              </FilterLink>

              {library.sources.map((facet) => {
                const active = selectedSources.includes(facet.site);
                return (
                  <FilterLink
                    key={facet.site}
                    href={filterHref(search, { sources: active ? undefined : facet.site })}
                    active={active}
                  >
                    {facet.site}
                    <span className="ml-1.5 tabular-nums text-muted-foreground">{unreadOnly ? facet.unread : facet.total}</span>
                  </FilterLink>
                );
              })}
            </div>
          ) : null}

          {library.articles.length === 0 ? (
            <Card>
              <CardContent className="space-y-2 p-8 text-center">
                <p className="text-sm text-muted-foreground">
                  {selected.length > 0 || selectedSources.length > 0 ? t.noMatch : t.allRead}
                </p>
                {unreadOnly ? (
                  <Link
                    href={filterHref(search, { unread: 'false' })}
                    className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-2"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t.showRead}
                  </Link>
                ) : null}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {entries.map((entry) =>
                entry.kind === 'book' ? (
                  <BookCard key={`book:${entry.book}`} entry={entry} dictionary={dictionary} />
                ) : (
                  <ArticleCard
                    key={entry.article.articleId}
                    article={entry.article}
                    readLabel={t.read}
                    minutesLabel={t.readingTime}
                  />
                ),
              )}
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}
