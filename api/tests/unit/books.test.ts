/**
 * A book's chapters and the one a learner is on (US-0034, ADR-0017).
 *
 * Pure rules over invented chapters (ADR-0006): the order they come in, which one is current, and
 * what a re-load keeps.
 */

import { describe, expect, it } from 'vitest';
import { bookFieldsOnLoad, chapterRows, currentChapter, orderChapters } from '../../src/domain/books.js';
import { articleSchema } from '../../src/domain/schemas.js';

const ref = (slug: string, order: number, extra: Partial<{ topic: string; words: string[] }> = {}) => ({
  articleId: `pack.rowner.${slug}`,
  slug,
  order,
  ...extra,
});

describe('the order of a book', () => {
  it('puts chapters by their order, not by the order they were loaded in', () => {
    const chapters = orderChapters([ref('c', 3), ref('a', 1), ref('b', 2)]);
    expect(chapters.map((chapter) => chapter.slug)).toEqual(['a', 'b', 'c']);
  });

  it('settles two chapters with the same order by slug, so the order never changes between reads', () => {
    const chapters = orderChapters([ref('zeta', 1), ref('alpha', 1)]);
    expect(chapters.map((chapter) => chapter.slug)).toEqual(['alpha', 'zeta']);
  });

  it('does not reorder what it was given', () => {
    const given = [ref('b', 2), ref('a', 1)];
    orderChapters(given);
    expect(given.map((chapter) => chapter.slug)).toEqual(['b', 'a']);
  });
});

describe('a chapter as the book lists it', () => {
  it('counts the words of its list', () => {
    const [row] = chapterRows([ref('a', 1, { topic: 'invented topic', words: ['one', 'two', 'three'] })], () => null);
    expect(row).toMatchObject({ slug: 'a', order: 1, topic: 'invented topic', wordCount: 3, readAt: null });
  });

  it('has no topic and counts zero words when none were loaded', () => {
    const [row] = chapterRows([ref('a', 1)], () => null);
    expect(row).toMatchObject({ topic: null, wordCount: 0 });
  });

  it('carries the read mark of the learner it is asked for', () => {
    const at = new Date('2026-01-02T00:00:00Z');
    const rows = chapterRows([ref('a', 1), ref('b', 2)], (articleId) => (articleId.endsWith('.a') ? at : null));
    expect(rows.map((row) => row.readAt)).toEqual([at, null]);
  });

  it('comes in the order of the book', () => {
    const rows = chapterRows([ref('b', 2), ref('a', 1)], () => null);
    expect(rows.map((row) => row.slug)).toEqual(['a', 'b']);
  });
});

describe('the chapter a learner is on', () => {
  const rows = (...read: string[]) =>
    chapterRows([ref('a', 1), ref('b', 2), ref('c', 3)], (id) =>
      read.some((slug) => id.endsWith(`.${slug}`)) ? new Date(0) : null,
    );

  it('is the chapter the learner set, when it is in the book', () => {
    expect(currentChapter(rows(), 'pack.rowner.c')).toEqual({ articleId: 'pack.rowner.c', chosen: true });
  });

  it('is the first unread chapter when none was set', () => {
    expect(currentChapter(rows('a'), null)).toEqual({ articleId: 'pack.rowner.b', chosen: false });
  });

  it('is the first unread in the book order, not the first one that was loaded', () => {
    expect(currentChapter(rows('b'), null)).toEqual({ articleId: 'pack.rowner.a', chosen: false });
  });

  it('keeps the chosen chapter even when it has been read', () => {
    expect(currentChapter(rows('a', 'b'), 'pack.rowner.a')).toEqual({ articleId: 'pack.rowner.a', chosen: true });
  });

  it('falls back to the first unread when the chosen chapter is no longer in the book', () => {
    expect(currentChapter(rows('a'), 'pack.rowner.gone')).toEqual({ articleId: 'pack.rowner.b', chosen: false });
  });

  it('is nothing when every chapter is read and none was set', () => {
    expect(currentChapter(rows('a', 'b', 'c'), null)).toEqual({ articleId: null, chosen: false });
  });

  it('is nothing for a book with no chapters', () => {
    expect(currentChapter([], null)).toEqual({ articleId: null, chosen: false });
  });
});

describe('what a chapter that is loaded again keeps', () => {
  const existing = { book: 'invented-book', order: 4, topic: 'old topic', words: ['x'] };

  it('keeps its place and its list when the load says nothing about a book', () => {
    expect(bookFieldsOnLoad(existing, {})).toEqual(existing);
  });

  it('takes the new place, topic and list when the load names the book', () => {
    expect(
      bookFieldsOnLoad(existing, { book: 'invented-book', order: 2, topic: 'new topic', words: ['y', 'z'] }),
    ).toEqual({
      book: 'invented-book',
      order: 2,
      topic: 'new topic',
      words: ['y', 'z'],
    });
  });

  it('drops a topic and a list the load names the book without, rather than keeping the old ones', () => {
    expect(bookFieldsOnLoad(existing, { book: 'invented-book', order: 2 })).toEqual({
      book: 'invented-book',
      order: 2,
    });
  });

  it('is nothing for an article that was never in a book', () => {
    expect(bookFieldsOnLoad(undefined, {})).toEqual({});
    expect(bookFieldsOnLoad({}, {})).toEqual({});
  });
});

describe('an article loaded as a chapter', () => {
  const bodies = [{ language: 'nl', title: 'Invented title', body: 'Invented text.' }];

  it('needs an order when it names a book', () => {
    expect(articleSchema.safeParse({ slug: 'a', bodies, book: 'invented-book' }).success).toBe(false);
    expect(articleSchema.safeParse({ slug: 'a', bodies, book: 'invented-book', order: 1 }).success).toBe(true);
  });

  it('has no order, topic or words without a book', () => {
    for (const extra of [{ order: 1 }, { topic: 'invented' }, { words: ['one'] }]) {
      expect(articleSchema.safeParse({ slug: 'a', bodies, ...extra }).success).toBe(false);
    }
  });

  it('names its book as a slug', () => {
    expect(articleSchema.safeParse({ slug: 'a', bodies, book: 'Not A Slug', order: 1 }).success).toBe(false);
  });

  it('holds up to 200 words, no more', () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`);
    expect(articleSchema.safeParse({ slug: 'a', bodies, book: 'b', order: 1, words: words(200) }).success).toBe(true);
    expect(articleSchema.safeParse({ slug: 'a', bodies, book: 'b', order: 1, words: words(201) }).success).toBe(false);
  });

  it('is still an article on its own when it names no book', () => {
    expect(articleSchema.safeParse({ slug: 'a', bodies }).success).toBe(true);
  });
});
