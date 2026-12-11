/**
 * A textbook: an ordered set of chapters in one learner's library (US-0034, ADR-0017).
 *
 * The chapters are invented (ADR-0006): a book's text is a publisher's and a learner's own, and none
 * of it is in this tree.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, seed, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const BOOK = 'invented-book';

const chapter = (slug: string, order: number, extra: Record<string, unknown> = {}) => ({
  slug,
  book: BOOK,
  order,
  topic: `topic of ${slug}`,
  words: [`${slug}-one`, `${slug}-two`],
  bodies: [{ language: 'nl', title: `Hoofdstuk ${slug}`, body: 'Een verzonnen tekst.' }],
  ...extra,
});

interface BookResponse {
  book: {
    book: string;
    chapters: {
      articleId: string;
      slug: string;
      order: number;
      title: string;
      topic: string | null;
      wordCount: number;
      readAt: string | null;
    }[];
    current: string | null;
    currentSet: boolean;
    counts: { total: number; unread: number };
  };
}

describeIfMongo('a textbook', () => {
  let harness: Harness;
  let learnerId: string;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(async () => {
    await harness.reset();
    await seed(harness);
    learnerId = await learnerIdOf('learner-token');
  });

  const learnerIdOf = async (token: string): Promise<string> => {
    const me = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(token) });
    return me.json().learner.learnerId as string;
  };

  const load = async (articles: unknown[], owner = learnerId) =>
    harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${TEST_PACK.packId}/reading`,
      headers: auth('coach-token'),
      payload: { learnerId: owner, articles },
    });

  const readBook = async (token = 'learner-token', book = BOOK) =>
    harness.app.inject({
      method: 'GET',
      url: `/api/v1/packs/${TEST_PACK.packId}/books/${book}`,
      headers: auth(token),
    });

  const setCurrent = async (articleId: string | null, token = 'learner-token', book = BOOK) =>
    harness.app.inject({
      method: 'PUT',
      url: `/api/v1/packs/${TEST_PACK.packId}/books/${book}/current`,
      headers: auth(token),
      payload: { articleId },
    });

  const setRead = async (articleId: string, read = true) =>
    harness.app.inject({
      method: 'POST',
      url: `/api/v1/reading/${articleId}/read`,
      headers: auth('learner-token'),
      payload: { read },
    });

  const idOf = async (slug: string): Promise<string> => {
    const book = ((await readBook()).json() as BookResponse).book;
    return book.chapters.find((entry) => entry.slug === slug)!.articleId;
  };

  // AC-1 ----------------------------------------------------------------------

  it('lists the chapters in their order with topic, word count and read mark', async () => {
    // Loaded out of order: the book reads in its own.
    await load([chapter('c-three', 3), chapter('a-one', 1), chapter('b-two', 2, { words: ['x', 'y', 'z'] })]);
    const first = await idOf('a-one');
    await setRead(first);

    const response = await readBook();
    expect(response.statusCode).toBe(200);
    const { book } = response.json() as BookResponse;
    expect(book.chapters.map((entry) => entry.slug)).toEqual(['a-one', 'b-two', 'c-three']);
    expect(book.chapters[0]).toMatchObject({
      order: 1,
      topic: 'topic of a-one',
      wordCount: 2,
      title: 'Hoofdstuk a-one',
    });
    expect(book.chapters[0]!.readAt).toEqual(expect.any(String));
    expect(book.chapters[1]).toMatchObject({ wordCount: 3, readAt: null });
    expect(book.counts).toEqual({ total: 3, unread: 2 });
  });

  it('leaves other articles out of the book, and a book of another pack is not this one', async () => {
    await load([
      chapter('a-one', 1),
      { slug: 'loose', bodies: [{ language: 'nl', title: 'Los', body: 'Een los stuk.' }] },
      chapter('elsewhere', 1, { book: 'another-book' }),
    ]);
    const { book } = (await readBook()).json() as BookResponse;
    expect(book.chapters.map((entry) => entry.slug)).toEqual(['a-one']);
  });

  it('is a 404 for a book with no chapters', async () => {
    expect((await readBook()).statusCode).toBe(404);
  });

  it('refuses a book whose chapters have no order, so a book never comes in a guessed order', async () => {
    const { order: _order, ...unplaced } = chapter('a-one', 1);
    const response = await load([unplaced]);
    expect(response.statusCode).toBe(400);
  });

  // AC-2 ----------------------------------------------------------------------

  it('has the first unread chapter as the current one when none was set', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2)]);
    let { book } = (await readBook()).json() as BookResponse;
    expect(book).toMatchObject({ current: await idOf('a-one'), currentSet: false });

    await setRead(await idOf('a-one'));
    ({ book } = (await readBook()).json() as BookResponse);
    expect(book).toMatchObject({ current: await idOf('b-two'), currentSet: false });
  });

  it('keeps the chapter the learner sets and returns it with the book', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2), chapter('c-three', 3)]);
    const third = await idOf('c-three');

    const response = await setCurrent(third);
    expect(response.statusCode).toBe(200);
    expect((response.json() as BookResponse).book).toMatchObject({ current: third, currentSet: true });
    expect(((await readBook()).json() as BookResponse).book).toMatchObject({ current: third, currentSet: true });
  });

  it('goes back to the first unread when the learner clears the chapter they set', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2)]);
    await setCurrent(await idOf('b-two'));
    const { book } = (await setCurrent(null)).json() as BookResponse;
    expect(book).toMatchObject({ current: await idOf('a-one'), currentSet: false });
  });

  it('refuses a chapter that is not in the book', async () => {
    await load([chapter('a-one', 1), chapter('elsewhere', 1, { book: 'another-book' })]);
    const response = await setCurrent(
      await (
        (
          await harness.app.inject({
            method: 'GET',
            url: `/api/v1/packs/${TEST_PACK.packId}/books/another-book`,
            headers: auth('learner-token'),
          })
        ).json() as BookResponse
      ).book.chapters[0]!.articleId,
    );
    expect(response.statusCode).toBe(404);
  });

  it('needs the capability to track reading to set a chapter', async () => {
    await load([chapter('a-one', 1)]);
    expect((await setCurrent(await idOf('a-one'), 'coach-token')).statusCode).toBe(403);
  });

  // AC-3 ----------------------------------------------------------------------

  it('keeps a chapter’s place, read mark and the learner’s current chapter when it is loaded again', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2), chapter('c-three', 3)]);
    const second = await idOf('b-two');
    await setRead(second);
    await setCurrent(second);

    // The corrected text arrives without a word about the book.
    const again = await load([
      { slug: 'b-two', bodies: [{ language: 'nl', title: 'Hoofdstuk b-two, verbeterd', body: 'Een betere tekst.' }] },
    ]);
    expect(again.json()).toMatchObject({ added: 0, updated: 1 });

    const { book } = (await readBook()).json() as BookResponse;
    expect(book.chapters.map((entry) => entry.slug)).toEqual(['a-one', 'b-two', 'c-three']);
    expect(book.chapters[1]).toMatchObject({
      articleId: second,
      order: 2,
      topic: 'topic of b-two',
      wordCount: 2,
      title: 'Hoofdstuk b-two, verbeterd',
    });
    expect(book.chapters[1]!.readAt).toEqual(expect.any(String));
    expect(book).toMatchObject({ current: second, currentSet: true });
  });

  it('moves a chapter when the load names its book again with another order', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2)]);
    await load([chapter('a-one', 5, { words: undefined, topic: undefined })]);
    const { book } = (await readBook()).json() as BookResponse;
    expect(book.chapters.map((entry) => entry.slug)).toEqual(['b-two', 'a-one']);
    expect(book.chapters[1]).toMatchObject({ order: 5, topic: null, wordCount: 0 });
  });

  it('shows the coach which book and place a chapter is in', async () => {
    await load([chapter('a-one', 1)]);
    const listed = await harness.app.inject({
      method: 'GET',
      url: `/coach/v1/packs/${TEST_PACK.packId}/reading?learnerId=${learnerId}`,
      headers: auth('coach-token'),
    });
    expect(listed.json().articles[0]).toMatchObject({ book: BOOK, order: 1, topic: 'topic of a-one' });
  });

  // AC-4 ----------------------------------------------------------------------

  it('is a 404 for another learner, who cannot read it, set a chapter in it, or guess a chapter', async () => {
    await load([chapter('a-one', 1), chapter('b-two', 2)]);
    const mine = await idOf('a-one');

    expect((await readBook('other-token')).statusCode).toBe(404);
    expect((await setCurrent(mine, 'other-token')).statusCode).toBe(404);
    expect((await setCurrent(null, 'other-token')).statusCode).toBe(404);
    // Their own book of the same name is theirs alone.
    await load([chapter('only-theirs', 1)], await learnerIdOf('other-token'));
    const theirs = ((await readBook('other-token')).json() as BookResponse).book;
    expect(theirs.chapters.map((entry) => entry.slug)).toEqual(['only-theirs']);
    expect(((await readBook()).json() as BookResponse).book.chapters).toHaveLength(2);
  });

  // The archive ---------------------------------------------------------------

  describe('the archive', () => {
    const exportAs = async (token: string) => {
      const response = await harness.app.inject({ method: 'GET', url: '/api/v1/archive', headers: auth(token) });
      return response.json();
    };
    const importAs = async (token: string, archive: unknown, query = '') =>
      harness.app.inject({
        method: 'POST',
        url: `/api/v1/archive/import${query}`,
        headers: auth(token),
        payload: archive as object,
      });

    it('carries a book with its order, topics, word lists and read marks, and the chapter set', async () => {
      await load([chapter('a-one', 1), chapter('b-two', 2), chapter('c-three', 3)]);
      await setRead(await idOf('a-one'));
      await setCurrent(await idOf('c-three'));

      const archive = await exportAs('learner-token');
      expect(archive.articles).toHaveLength(3);
      expect(archive.articles[0]).toMatchObject({
        book: BOOK,
        order: 1,
        topic: 'topic of a-one',
        words: ['a-one-one', 'a-one-two'],
      });
      expect(archive.books).toEqual([{ pack: TEST_PACK.packId, book: BOOK, current: 'c-three' }]);

      const report = await importAs('other-token', archive);
      expect(report.statusCode).toBe(200);
      expect(report.json().sections.books).toMatchObject({ applied: 1, unresolved: 0 });

      const { book } = (await readBook('other-token')).json() as BookResponse;
      expect(book.chapters.map((entry) => entry.slug)).toEqual(['a-one', 'b-two', 'c-three']);
      expect(book.chapters[0]).toMatchObject({ topic: 'topic of a-one', wordCount: 2 });
      expect(book.chapters[0]!.readAt).toEqual(expect.any(String));
      expect(book.chapters[2]!.articleId).toBe(book.current);
      expect(book.currentSet).toBe(true);
    });

    it('does not move a chapter the learner has already set here, and a second import adds nothing', async () => {
      await load([chapter('a-one', 1), chapter('b-two', 2)]);
      await setCurrent(await idOf('b-two'));
      const archive = await exportAs('learner-token');

      await importAs('other-token', archive);
      const otherId = await learnerIdOf('other-token');
      expect(otherId).not.toBe(learnerId);
      const { book } = (await readBook('other-token')).json() as BookResponse;
      await setCurrent(book.chapters[0]!.articleId, 'other-token');

      const again = await importAs('other-token', archive);
      expect(again.json().sections.books).toMatchObject({ applied: 0, unchanged: 1 });
      expect(((await readBook('other-token')).json() as BookResponse).book.current).toBe(book.chapters[0]!.articleId);
    });

    it('writes nothing on a dry run, and reports a chapter set for a chapter the file lacks', async () => {
      await load([chapter('a-one', 1)]);
      await setCurrent(await idOf('a-one'));
      const archive = await exportAs('learner-token');

      const dry = await importAs('other-token', archive, '?dryRun=true');
      expect(dry.json().sections.books).toMatchObject({ applied: 1 });
      expect(await harness.store.collections.bookState.countDocuments({})).toBe(1);

      const lacking = { ...archive, articles: [], books: [{ pack: TEST_PACK.packId, book: BOOK, current: 'a-one' }] };
      const report = await importAs('other-token', lacking);
      expect(report.json().sections.books).toMatchObject({ applied: 0, unresolved: 1 });
    });

    it('still reads an archive written before books', async () => {
      await load([{ slug: 'loose', bodies: [{ language: 'nl', title: 'Los', body: 'Een los stuk.' }] }]);
      const { books: _books, ...old } = await exportAs('learner-token');
      const report = await importAs('other-token', old);
      expect(report.statusCode).toBe(200);
      expect(report.json().sections.books).toMatchObject({ applied: 0, unresolved: 0 });
    });
  });
});
