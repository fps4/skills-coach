/**
 * A textbook: an ordered set of chapters in one learner's library (US-0034, ADR-0017).
 *
 * A **book** is not a document of its own. It is the slug that articles of one learner and pack
 * share, and a **chapter** is an article that names it, with a place in the book's order, a topic
 * and a list of words. So everything about a book is derived on read from its chapters and the
 * learner's read marks — nothing here is a stored score, and a book with no chapters does not exist.
 *
 * Pure, like every module in `domain/`: what a chapter list means, not where it is kept.
 */

/** What a chapter is, read from an article that names a book. */
export interface ChapterRef {
  articleId: string;
  slug: string;
  order: number;
  topic?: string;
  words?: string[];
}

export interface ChapterRow {
  articleId: string;
  slug: string;
  order: number;
  /** Null when the chapter was loaded with none. */
  topic: string | null;
  /** How many words its list holds — the list itself is read through the chapter's words. */
  wordCount: number;
  /** Null means unread. */
  readAt: Date | null;
}

/**
 * The chapters in the order of the book. Two with the same order are settled by slug, so a book
 * reads the same way twice. Returns a new list.
 */
export function orderChapters<T extends Pick<ChapterRef, 'order' | 'slug'>>(chapters: T[]): T[] {
  return [...chapters].sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

/** The book's chapters in order, each with the size of its word list and whether it has been read. */
export function chapterRows(chapters: ChapterRef[], readAt: (articleId: string) => Date | null): ChapterRow[] {
  return orderChapters(chapters).map((chapter) => ({
    articleId: chapter.articleId,
    slug: chapter.slug,
    order: chapter.order,
    topic: chapter.topic ?? null,
    wordCount: chapter.words?.length ?? 0,
    readAt: readAt(chapter.articleId),
  }));
}

/**
 * The chapter the learner is on.
 *
 * The one they set, while it is still in the book — even if they have read it, because setting it is
 * saying "here". Otherwise the first unread chapter in the book's order. A book whose chapters are
 * all read, with none set, has no current chapter: it is finished, and saying otherwise would send
 * the learner back to a page they have done.
 *
 * `chosen` says which of the two it was, so a surface can tell "you are here" from "next up".
 */
export function currentChapter(
  rows: Pick<ChapterRow, 'articleId' | 'readAt'>[],
  chosen: string | null,
): { articleId: string | null; chosen: boolean } {
  if (chosen && rows.some((row) => row.articleId === chosen)) return { articleId: chosen, chosen: true };
  const next = rows.find((row) => row.readAt === null);
  return { articleId: next?.articleId ?? null, chosen: false };
}

/** The fields of an article that place it in a book. All absent for an article that is in none. */
export interface BookFields {
  book?: string;
  order?: number;
  topic?: string;
  words?: string[];
}

/**
 * What a chapter holds after it is loaded again.
 *
 * A load that names a book is the chapter's whole description: its place, topic and list are the
 * load's, and a topic or list it leaves out are gone — otherwise a list could never be taken away.
 * A load that names no book says nothing about the book, so the chapter keeps what it had, and a
 * corrected translation sent without the book's fields cannot lift a chapter out of its book.
 */
export function bookFieldsOnLoad(existing: BookFields | undefined, loaded: BookFields): BookFields {
  const from = loaded.book !== undefined ? loaded : (existing ?? {});
  if (from.book === undefined || from.order === undefined) return {};
  return {
    book: from.book,
    order: from.order,
    ...(from.topic ? { topic: from.topic } : {}),
    ...(from.words && from.words.length > 0 ? { words: from.words } : {}),
  };
}
