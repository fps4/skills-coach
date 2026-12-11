/**
 * Books: a learner's textbooks, read in the order of their chapters (US-0034, ADR-0017).
 *
 * A book is not stored. It is the articles of one learner and pack that name it (`domain/books.ts`),
 * so a book with no chapters does not exist — and, as everywhere in reading, the learner is part of
 * the filter, not a check after it: another learner's book is not found, because to them it is not
 * there. The only thing kept for a book is which chapter the learner says they are on, and that is
 * kept beside the chapters, not in them, so loading a chapter again cannot lose it.
 */

import { notFound } from '../http/errors.js';
import { chapterRows, currentChapter, type ChapterRow } from '../domain/books.js';
import { pickBody } from '../domain/reading.js';
import type { ArticleDoc } from '../db/collections.js';
import { getPack } from './content.js';
import type { ServiceContext } from './context.js';

export const bookStateIdFor = (learnerId: string, packId: string, book: string): string =>
  `${learnerId}:${packId}:${book}`;

export interface BookChapter extends ChapterRow {
  /** The chapter's title in the resolved language. */
  title: string;
}

export interface BookView {
  packId: string;
  book: string;
  /** In the order of the book. */
  chapters: BookChapter[];
  /** The chapter the learner is on, or null when the book is finished. */
  current: string | null;
  /** True when the learner set it; false when it is the first unread, derived. */
  currentSet: boolean;
  counts: { total: number; unread: number };
}

type ChapterDoc = Pick<ArticleDoc, 'slug' | 'order' | 'topic' | 'words'> & {
  _id: string;
  bodies: { language: string; title: string }[];
};

/** A book as the learner sees it, or not found. */
export async function getBook(
  ctx: ServiceContext,
  learnerId: string,
  packId: string,
  book: string,
  language?: string,
): Promise<BookView> {
  const c = ctx.store.collections;
  // Scoped by the filter: another learner's book is not found, never forbidden.
  const docs = await c.articles
    .find({ learnerId, packId, book })
    .project<ChapterDoc>({ slug: 1, order: 1, topic: 1, words: 1, 'bodies.language': 1, 'bodies.title': 1 })
    .toArray();
  if (docs.length === 0) throw notFound(`book ${book}`);

  const pack = await getPack(ctx, packId);
  const marks = await c.readingState
    .find({ learnerId, packId, articleId: { $in: docs.map((doc) => doc._id) } })
    .toArray();
  const readAt = new Map(marks.map((mark) => [mark.articleId, mark.readAt]));
  const titles = new Map(
    docs.map((doc) => {
      const picked = pickBody(
        doc.bodies.map((entry) => ({ ...entry, body: '' })),
        language,
        pack.contentLanguage,
      );
      return [doc._id, picked?.body.title ?? doc.slug] as const;
    }),
  );

  const rows = chapterRows(
    docs.map((doc) => ({
      articleId: doc._id,
      slug: doc.slug,
      order: doc.order ?? 0,
      ...(doc.topic ? { topic: doc.topic } : {}),
      ...(doc.words ? { words: doc.words } : {}),
    })),
    (articleId) => readAt.get(articleId) ?? null,
  );

  const state = await c.bookState.findOne({ _id: bookStateIdFor(learnerId, packId, book) });
  const current = currentChapter(rows, state?.articleId ?? null);

  return {
    packId,
    book,
    chapters: rows.map((row) => ({ ...row, title: titles.get(row.articleId) ?? row.slug })),
    current: current.articleId,
    currentSet: current.chosen,
    counts: { total: rows.length, unread: rows.filter((row) => row.readAt === null).length },
  };
}

/**
 * Say which chapter the learner is on. `null` takes it back: the first unread is current again.
 * A chapter that is not in this learner's book is not found.
 */
export async function setCurrentChapter(
  ctx: ServiceContext,
  learnerId: string,
  packId: string,
  book: string,
  articleId: string | null,
  language?: string,
): Promise<BookView> {
  const c = ctx.store.collections;
  const _id = bookStateIdFor(learnerId, packId, book);

  if (articleId === null) {
    // Reads first, so a book that is not theirs is still not found.
    await getBook(ctx, learnerId, packId, book, language);
    await c.bookState.deleteOne({ _id });
  } else {
    const chapter = await c.articles.findOne({ _id: articleId, learnerId, packId, book }, { projection: { _id: 1 } });
    if (!chapter) throw notFound(`chapter ${articleId} of book ${book}`);
    await c.bookState.replaceOne(
      { _id },
      { learnerId, packId, book, articleId, updatedAt: ctx.now() },
      { upsert: true },
    );
  }
  return getBook(ctx, learnerId, packId, book, language);
}
