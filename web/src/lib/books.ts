/**
 * What the reading screens know about books (US-0031, ADR-0017).
 *
 * A book has no document of its own: it is what the learner's chapters say it is. These are the
 * rules the screens apply on top of that, kept apart from the components so each reads as a rule —
 * how the library shows a book, and where "the chapter I am on" goes when it is marked done.
 */

import type { ArticleSummary, BookChapter, BookView, ChapterWordsResult } from './types';

/** An entry of the reading library: an article on its own, or a whole book as one. */
export type LibraryEntry =
  { kind: 'article'; article: ArticleSummary } | { kind: 'book'; packId: string; book: string; chapters: number; read: number };

/**
 * The library's entries, in the order of the articles given.
 *
 * `shown` is what the filters left; `whole` is the learner's whole library for the pack. A book is
 * one entry, at the place of its first chapter in `shown`, and its counts come from `whole` — so the
 * count of chapters read is the book's own, not the filtered view's. A book none of whose chapters
 * is shown has no entry, the same as any article the filters leave out.
 */
export function libraryEntries(shown: ArticleSummary[], whole: ArticleSummary[]): LibraryEntry[] {
  const chapters = new Map<string, { chapters: number; read: number }>();
  for (const article of whole) {
    if (article.book === undefined) continue;
    const count = chapters.get(article.book) ?? { chapters: 0, read: 0 };
    count.chapters += 1;
    if (article.readAt !== null) count.read += 1;
    chapters.set(article.book, count);
  }

  const entries: LibraryEntry[] = [];
  const placed = new Set<string>();
  for (const article of shown) {
    if (article.book === undefined) {
      entries.push({ kind: 'article', article });
      continue;
    }
    if (placed.has(article.book)) continue;
    placed.add(article.book);
    // A chapter in `shown` is always in `whole`; the fallback is the filtered view's own count.
    const count = chapters.get(article.book) ?? { chapters: 1, read: article.readAt === null ? 0 : 1 };
    entries.push({ kind: 'book', packId: article.packId, book: article.book, ...count });
  }
  return entries;
}

export const bookHref = (packId: string, book: string): string =>
  `/books/${encodeURIComponent(packId)}/${encodeURIComponent(book)}`;

/**
 * Where "the chapter I am on" goes when `doneId` is marked done: the next chapter, so the page that
 * returns has the next one current (AC-4).
 *
 * Only a chapter the learner set needs moving. While none is set the api's own rule already makes the
 * first unread chapter current, which is the next one; and finishing a chapter that is not the current
 * one does not move the learner from where they are. The next is the next unread chapter after the one
 * done, in the book's order; with none left the choice is cleared, and the book is finished (or the
 * first unread behind it is current).
 */
export function currentAfterDone(book: BookView, doneId: string): { articleId: string | null } | null {
  if (!book.currentSet || book.current !== doneId) return null;
  const at = book.chapters.findIndex((chapter) => chapter.articleId === doneId);
  const next = book.chapters.slice(at + 1).find((chapter) => chapter.readAt === null);
  return { articleId: next?.articleId ?? null };
}

/** The chapter marked as the one the learner is on, if the book has one. */
export function currentChapter(book: BookView): BookChapter | null {
  return book.chapters.find((chapter) => chapter.articleId === book.current) ?? null;
}

/**
 * What the page says after a chapter's words were added: how many were requested and how many were
 * skipped, and — when the call stopped at its limit — that the rest can be added next. The strings
 * carry `{n}`; plurals are the dictionary's two forms.
 */
export function wordsOutcome(
  result: ChapterWordsResult,
  t: {
    requested: string;
    requestedOne: string;
    skipped: string;
    skippedOne: string;
    nothingNew: string;
    more: string;
  },
): string[] {
  const lines: string[] = [];
  if (result.made === 0) lines.push(t.nothingNew);
  else lines.push((result.made === 1 ? t.requestedOne : t.requested).replace('{n}', String(result.made)));
  if (result.skipped > 0) lines.push((result.skipped === 1 ? t.skippedOne : t.skipped).replace('{n}', String(result.skipped)));
  if (result.remaining > 0) lines.push(t.more.replace('{n}', String(result.remaining)));
  return lines;
}
