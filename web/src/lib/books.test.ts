import { describe, expect, it } from 'vitest';

import { bookHref, currentAfterDone, libraryEntries, wordsOutcome } from './books';
import type { ArticleSummary, BookChapter, BookView } from './types';

function article(slug: string, over: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    articleId: `demo.r1.${slug}`,
    packId: 'demo',
    slug,
    labels: [],
    addedAt: '2026-01-01T00:00:00.000Z',
    readAt: null,
    language: 'nl',
    title: slug,
    inRequestedLanguage: true,
    languages: ['nl'],
    ...over,
  };
}

const READ = '2026-02-01T00:00:00.000Z';

describe('libraryEntries', () => {
  it('shows a book as one entry, with how many of its chapters are read', () => {
    const whole = [
      article('one', { book: 'a-book', order: 1, readAt: READ }),
      article('two', { book: 'a-book', order: 2 }),
      article('three', { book: 'a-book', order: 3 }),
    ];
    // Unread-only leaves two chapters; the book's own count still counts the one read.
    const entries = libraryEntries([whole[1]!, whole[2]!], whole);
    expect(entries).toEqual([{ kind: 'book', packId: 'demo', book: 'a-book', chapters: 3, read: 1 }]);
  });

  it('keeps an article in no book as an entry of its own, and the order of the list', () => {
    const loose = article('loose');
    const first = article('one', { book: 'a-book', order: 1 });
    const second = article('two', { book: 'a-book', order: 2 });
    const other = article('other');
    const entries = libraryEntries([other, first, loose, second], [other, first, loose, second]);
    expect(entries.map((entry) => (entry.kind === 'book' ? `book:${entry.book}` : entry.article.slug))).toEqual([
      'other',
      'book:a-book',
      'loose',
    ]);
  });

  it('gives a book no entry when the filters leave none of its chapters', () => {
    const whole = [article('one', { book: 'a-book', order: 1, readAt: READ })];
    expect(libraryEntries([], whole)).toEqual([]);
  });

  it('keeps two books apart', () => {
    const whole = [article('a1', { book: 'a', order: 1 }), article('b1', { book: 'b', order: 1, readAt: READ })];
    expect(libraryEntries(whole, whole)).toEqual([
      { kind: 'book', packId: 'demo', book: 'a', chapters: 1, read: 0 },
      { kind: 'book', packId: 'demo', book: 'b', chapters: 1, read: 1 },
    ]);
  });
});

describe('bookHref', () => {
  it('is the book’s page, encoded', () => {
    expect(bookHref('demo', 'a book')).toBe('/books/demo/a%20book');
  });
});

function chapter(order: number, readAt: string | null = null): BookChapter {
  return { articleId: `c${order}`, slug: `c${order}`, order, title: `Chapter ${order}`, topic: null, wordCount: 0, readAt };
}

function book(over: Partial<BookView>): BookView {
  const chapters = over.chapters ?? [chapter(1), chapter(2), chapter(3)];
  return {
    packId: 'demo',
    book: 'a-book',
    chapters,
    current: 'c1',
    currentSet: false,
    counts: { total: chapters.length, unread: chapters.filter((entry) => entry.readAt === null).length },
    ...over,
  };
}

describe('currentAfterDone', () => {
  it('leaves the choice to the api while none is set — the first unread is already the next', () => {
    expect(currentAfterDone(book({ currentSet: false }), 'c1')).toBeNull();
  });

  it('moves a chosen current chapter to the next unread one once it is done', () => {
    expect(currentAfterDone(book({ currentSet: true, current: 'c1' }), 'c1')).toEqual({ articleId: 'c2' });
  });

  it('skips a chapter after it that is already read', () => {
    const chapters = [chapter(1), chapter(2, READ), chapter(3)];
    expect(currentAfterDone(book({ chapters, currentSet: true, current: 'c1' }), 'c1')).toEqual({ articleId: 'c3' });
  });

  it('clears the choice when no unread chapter is left after it', () => {
    const chapters = [chapter(1, READ), chapter(2)];
    expect(currentAfterDone(book({ chapters, currentSet: true, current: 'c2' }), 'c2')).toEqual({ articleId: null });
  });

  it('does not move the learner when the chapter done is not the one they are on', () => {
    expect(currentAfterDone(book({ currentSet: true, current: 'c3' }), 'c1')).toBeNull();
  });
});

const strings = {
  requested: '{n} words requested.',
  requestedOne: '1 word requested.',
  skipped: '{n} skipped.',
  skippedOne: '1 skipped.',
  nothingNew: 'Nothing new.',
  more: '{n} more can be added next.',
};

describe('wordsOutcome', () => {
  it('says how many were requested and how many skipped', () => {
    expect(wordsOutcome({ requests: [], made: 7, skipped: 3, remaining: 0 }, strings)).toEqual([
      '7 words requested.',
      '3 skipped.',
    ]);
  });

  it('uses the singular forms', () => {
    expect(wordsOutcome({ requests: [], made: 1, skipped: 1, remaining: 0 }, strings)).toEqual([
      '1 word requested.',
      '1 skipped.',
    ]);
  });

  it('says so when nothing was new, and leaves out a skipped count of none', () => {
    expect(wordsOutcome({ requests: [], made: 0, skipped: 0, remaining: 0 }, strings)).toEqual(['Nothing new.']);
  });

  it('says the rest can be added next when the call stopped at its limit', () => {
    expect(wordsOutcome({ requests: [], made: 50, skipped: 0, remaining: 12 }, strings)).toEqual([
      '50 words requested.',
      '12 more can be added next.',
    ]);
  });
});
