/**
 * A book's page (US-0031, ADR-0017): its chapters in order, the one the learner is on marked, each
 * opening as an article.
 *
 * A book is what the learner's chapters say it is, so everything here is read from the api on each
 * visit and nothing is kept in the page. Three things can be done to a chapter and each is one step:
 * make it the one the learner is on, mark it done (the article's own read mark, so the library and
 * the article agree), and add its words to the deck, which says how many were requested and how many
 * skipped and links the word requests.
 *
 * The current chapter is marked in words as well as by its place and colour, so it is not carried by
 * colour alone, and it is the list item that says so to a screen reader (`aria-current`).
 */

import Link from 'next/link';
import { ArrowLeft, BookOpenCheck, MapPin } from 'lucide-react';

import { ChapterWords, MakeCurrentButton } from '@/components/book-chapter-actions';
import { PageShell, Pill } from '@/components/atoms';
import { ReadToggle } from '@/components/read-toggle';
import { Card, CardContent } from '@/components/ui/card';
import { api, query } from '@/lib/api';
import { currentAfterDone, currentChapter } from '@/lib/books';
import { getDictionary } from '@/i18n/dictionaries';
import { cn } from '@/lib/utils';
import type { Block, BookView, Pack } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function BookPage({
  params,
  searchParams,
}: {
  params: Promise<{ packId: string; book: string }>;
  searchParams: Promise<{ language?: string }>;
}) {
  // Next decodes dynamic segments for the page, and the api path wants them encoded again.
  const { packId, book: slug } = await params;
  const { language } = await searchParams;
  const dictionary = getDictionary();
  const t = dictionary.books;
  const reading = dictionary.reading;
  const bookId = decodeURIComponent(slug);
  const pack = decodeURIComponent(packId);

  const [{ book }, { pack: skill }, { blocks }] = await Promise.all([
    api<{ book: BookView }>(
      `/api/v1/packs/${encodeURIComponent(pack)}/books/${encodeURIComponent(bookId)}${query({ language })}`,
    ),
    api<{ pack: Pack }>(`/api/v1/packs/${encodeURIComponent(pack)}`),
    api<{ blocks: Block[] }>(`/api/v1/packs/${encodeURIComponent(pack)}/blocks`),
  ]);

  const read = book.counts.total - book.counts.unread;
  const current = currentChapter(book);
  const deckBlockId = blocks[0]?.blockId ?? null;
  const library = `/reading?packId=${encodeURIComponent(pack)}`;

  return (
    <PageShell
      title={bookId}
      back={
        <Link
          href={library}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t.backToLibrary}
        </Link>
      }
      subtitle={(book.counts.total === 1 ? t.subtitleOne : t.subtitle)
        .replace('{read}', String(read))
        .replace('{total}', String(book.counts.total))}
    >
      <p className="text-sm" role="status">
        {current ? (
          <>
            <span className="text-muted-foreground">{t.currentIs} </span>
            <Link
              href={`/reading/${current.articleId}`}
              lang={skill.contentLanguage}
              className="font-medium underline underline-offset-2"
            >
              {current.title}
            </Link>
          </>
        ) : (
          <span className="text-muted-foreground">{t.allRead}</span>
        )}
      </p>

      <h2 className="text-sm font-medium text-muted-foreground">{t.chaptersTitle}</h2>
      <ol className="space-y-2">
        {book.chapters.map((chapter) => {
          const isCurrent = chapter.articleId === book.current;
          const done = chapter.readAt !== null;
          const handOver = currentAfterDone(book, chapter.articleId);
          return (
            <li key={chapter.articleId} aria-current={isCurrent ? 'step' : undefined}>
              <Card className={cn(isCurrent ? 'border-primary/60' : undefined)}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <h3 className="font-medium leading-snug">
                        <span className="mr-2 tabular-nums text-muted-foreground">{chapter.order}.</span>
                        <Link
                          href={`/reading/${chapter.articleId}`}
                          lang={skill.contentLanguage}
                          className="underline-offset-2 hover:underline"
                        >
                          {chapter.title}
                        </Link>
                      </h3>
                      <p className="text-sm text-muted-foreground">
                        {chapter.topic ? <span lang={skill.contentLanguage}>{chapter.topic} · </span> : null}
                        {chapter.wordCount === 0
                          ? t.noWords
                          : (chapter.wordCount === 1 ? t.chapterWordsOne : t.chapterWords).replace(
                              '{n}',
                              String(chapter.wordCount),
                            )}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      {isCurrent ? (
                        <Pill tone="primary">
                          <MapPin className="mr-1 h-3 w-3" aria-hidden />
                          {t.currentBadge}
                        </Pill>
                      ) : null}
                      {done ? (
                        <Pill tone="success">
                          <BookOpenCheck className="mr-1 h-3 w-3" aria-hidden />
                          {reading.read}
                        </Pill>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-start gap-2">
                    {isCurrent ? null : (
                      <MakeCurrentButton
                        packId={pack}
                        book={bookId}
                        articleId={chapter.articleId}
                        title={chapter.title}
                        dictionary={dictionary}
                      />
                    )}
                    <ReadToggle
                      articleId={chapter.articleId}
                      readAt={chapter.readAt}
                      library={library}
                      dictionary={dictionary}
                      stay
                      subject={chapter.title}
                      handOver={handOver ? { packId: pack, book: bookId, articleId: handOver.articleId } : undefined}
                    />
                    {chapter.wordCount > 0 ? (
                      <ChapterWords
                        articleId={chapter.articleId}
                        title={chapter.title}
                        deckBlockId={deckBlockId}
                        dictionary={dictionary}
                      />
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>
    </PageShell>
  );
}
