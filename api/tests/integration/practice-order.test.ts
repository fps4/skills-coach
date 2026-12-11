/**
 * The practice order of a textbook (US-0030): what a learner does next follows the chapter they are on.
 *
 * Pinned here, end to end: flashcards open on the current chapter's topic when it has cards due, and
 * the picker lists it first; today's drills put those whose source sentence was corrected in an answer
 * to that chapter first, inside the limit of twenty; a learner with no book, or with a book whose
 * chapter has no topic in the deck, is served exactly as before; and nothing of another learner's book
 * or answers leads anything. The ordering rules themselves are in `tests/unit`. Invented content only
 * (ADR-0006): the chapters, sentences and cards are made up for the test.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const BOOK = 'invented-book';
const fine = (id: string) => ({
  id,
  name: `Name of ${id}`,
  rule: `The rule of ${id}.`,
  example: { wrong: 'a wrong sentence', right: 'a right sentence' },
});

const PACK = {
  ...TEST_PACK,
  packId: 'practice-pack',
  contentLanguage: 'en',
  translationLanguage: 'en',
  flashcards: { grading: 'self' },
  errorCategories: [{ id: 'word-order', label: 'Word order', fine: ['verb-last', 'inversion'].map(fine) }],
  closing: { run: 9, days: 9, cleanPieces: 1, minWords: 5 },
};

const CARDS = [
  { kind: 'term', term: 'Widget join', translation: 'Matching widgets on a key.', group: '1 · Basics' },
  { kind: 'term', term: 'Gadget fan-out', translation: 'One gadget event to many consumers.', group: '1 · Basics' },
  { kind: 'term', term: 'Sprocket sharding', translation: 'Splitting sprockets across stores.', group: '10 · Scale' },
];

const chapter = (slug: string, order: number, topic?: string) => ({
  slug,
  book: BOOK,
  order,
  ...(topic ? { topic } : {}),
  bodies: [{ language: 'en', title: `Chapter ${slug}`, body: 'An invented text.' }],
});

const gap = (fineCategory: string, n: number, original: string) => ({
  kind: 'fix' as const,
  form: 'gap',
  why: 'A reason.',
  fineCategory,
  source: { original, corrected: `${original} (put right)` },
  prompt: `Sentence ${n} of ${fineCategory} ___.`,
  key: `secret-${n}`,
  variants: [],
});

type Deck = {
  items: { drillItemId: string; prompt: { prompt: string } }[];
  summary: { total: number };
  topics: { id: string }[];
  openedOn?: string;
  leading?: string;
};

describeIfMongo('the practice order of a textbook', () => {
  let harness: Harness;
  let clock = new Date('2026-03-01T10:00:00Z');
  let mine: string;
  let other: string;
  const blockId = `${PACK.packId}.b1`;

  beforeAll(async () => {
    harness = await createHarness(() => clock);
  });
  afterAll(async () => {
    await harness.close();
  });

  const whoAmI = async (token: string): Promise<string> => {
    const response = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth(token) });
    return response.json().learner.learnerId as string;
  };

  beforeEach(async () => {
    await harness.reset();
    clock = new Date('2026-03-01T10:00:00Z');
    expect(
      (
        await harness.app.inject({
          method: 'POST',
          url: '/coach/v1/packs',
          headers: auth('coach-token'),
          payload: PACK,
        })
      ).statusCode,
    ).toBe(200);
    const deck = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/blocks`,
      headers: auth('coach-token'),
      payload: { order: 1, slug: 'deck', title: 'Deck', drillItems: CARDS.map((payload) => ({ payload })) },
    });
    expect(deck.statusCode).toBeLessThan(300);
    mine = await whoAmI('learner-token');
    other = await whoAmI('other-token');
  });

  const loadBook = async (owner: string, chapters: ReturnType<typeof chapter>[]) => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${PACK.packId}/reading`,
      headers: auth('coach-token'),
      payload: { learnerId: owner, articles: chapters },
    });
    expect(response.statusCode).toBeLessThan(300);
  };

  const chapterId = async (slug: string, token = 'learner-token'): Promise<string> => {
    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/packs/${PACK.packId}/books/${BOOK}`,
      headers: auth(token),
    });
    return (response.json().book.chapters as { slug: string; articleId: string }[]).find((c) => c.slug === slug)!
      .articleId;
  };

  const setCurrent = async (slug: string) => {
    const response = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/packs/${PACK.packId}/books/${BOOK}/current`,
      headers: auth('learner-token'),
      payload: { articleId: await chapterId(slug) },
    });
    expect(response.statusCode).toBe(200);
  };

  const flashcards = async (query = '', token = 'learner-token'): Promise<Deck> => {
    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/drills?blockId=${blockId}&kind=term&limit=100${query}`,
      headers: auth(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Deck;
  };

  // AC-1 ----------------------------------------------------------------------

  describe('flashcards', () => {
    it('open on the current chapter’s topic when no topic is chosen, and the picker lists it first', async () => {
      await loadBook(mine, [chapter('one', 1, '1 · Basics'), chapter('two', 2, '10 · Scale')]);
      await setCurrent('two');

      const deck = await flashcards('&lead=true');
      expect(deck.openedOn).toBe('10 · Scale');
      expect(deck.leading).toBe('10 · Scale');
      expect(deck.items.map((entry) => entry.prompt.prompt)).toEqual(['Sprocket sharding']);
      expect(deck.summary.total).toBe(1);
      expect(deck.topics.map((topic) => topic.id)).toEqual(['10 · Scale', '1 · Basics']);
    });

    it('follow the chapter when it changes, and the first unread is the chapter when none was set', async () => {
      await loadBook(mine, [chapter('one', 1, '1 · Basics'), chapter('two', 2, '10 · Scale')]);
      expect((await flashcards('&lead=true')).openedOn).toBe('1 · Basics');
      await setCurrent('two');
      expect((await flashcards('&lead=true')).openedOn).toBe('10 · Scale');
    });

    it('list the chapter’s topic first even when the learner did not ask to be led', async () => {
      await loadBook(mine, [chapter('two', 1, '10 · Scale')]);
      const deck = await flashcards();
      expect(deck.openedOn).toBeUndefined();
      expect(deck.leading).toBe('10 · Scale');
      expect(deck.items).toHaveLength(3);
      expect(deck.topics.map((topic) => topic.id)).toEqual(['10 · Scale', '1 · Basics']);
    });

    it('stay on the topic the learner chose, and on the whole deck when they chose it', async () => {
      await loadBook(mine, [chapter('two', 1, '10 · Scale')]);
      const chosen = await flashcards(`&lead=true&topic=${encodeURIComponent('1 · Basics')}`);
      expect(chosen.openedOn).toBeUndefined();
      expect(chosen.items).toHaveLength(2);
      const whole = await flashcards('&lead=true&topic=_all');
      expect(whole.openedOn).toBeUndefined();
      expect(whole.items).toHaveLength(3);
      expect(whole.topics.map((topic) => topic.id)).toEqual(['10 · Scale', '1 · Basics']);
    });

    it('open on the whole deck when the chapter’s topic is none of the deck’s, or the chapter has none', async () => {
      await loadBook(mine, [chapter('one', 1, 'a topic with no cards')]);
      const elsewhere = await flashcards('&lead=true');
      expect(elsewhere.openedOn).toBeUndefined();
      expect(elsewhere.items).toHaveLength(3);
      expect(elsewhere.topics.map((topic) => topic.id)).toEqual(['1 · Basics', '10 · Scale']);

      await loadBook(mine, [chapter('one', 1)]);
      expect((await flashcards('&lead=true')).items).toHaveLength(3);
    });

    it('open on the whole deck when the chapter’s topic has no card due', async () => {
      await loadBook(mine, [chapter('two', 1, '10 · Scale')]);
      const [scale] = (await flashcards(`&topic=${encodeURIComponent('10 · Scale')}`)).items;
      // Two right answers in a row put a card away until its interval has passed.
      for (let i = 0; i < 2; i++) {
        const response = await harness.app.inject({
          method: 'POST',
          url: `/api/v1/drills/${scale!.drillItemId}/attempts`,
          headers: auth('learner-token'),
          payload: { stage: 1, self: 'got' },
        });
        expect(response.statusCode).toBe(200);
      }
      // Its only card is at the other direction now, so for the first it has none due.
      const deck = await flashcards('&stage=1&lead=true');
      expect(deck.openedOn).toBeUndefined();
      expect(deck.items).toHaveLength(2);
      expect(deck.topics.map((topic) => topic.id)).toEqual(['10 · Scale', '1 · Basics']);
    });
  });

  // AC-3 ----------------------------------------------------------------------

  describe('a learner with no book', () => {
    it('is served flashcards exactly as before, led or not', async () => {
      const plain = await flashcards();
      const led = await flashcards('&lead=true');
      expect(led).toEqual(plain);
      expect(plain.openedOn).toBeUndefined();
      expect(plain.leading).toBeUndefined();
      expect(plain.items).toHaveLength(3);
      expect(plain.topics.map((topic) => topic.id)).toEqual(['1 · Basics', '10 · Scale']);
    });

    it('is not led by another learner’s book', async () => {
      await loadBook(other, [chapter('two', 1, '10 · Scale')]);
      const deck = await flashcards('&lead=true');
      expect(deck.openedOn).toBeUndefined();
      expect(deck.items).toHaveLength(3);
      expect(deck.topics.map((topic) => topic.id)).toEqual(['1 · Basics', '10 · Scale']);
    });
  });

  // AC-2 ----------------------------------------------------------------------

  describe('today’s drills', () => {
    const SENTENCES = ['An invented sentence about the first chapter', 'An invented sentence about the second chapter'];

    const stand = async (fineCategory: string, since: Date) => {
      await harness.store.collections.fineCategoryState.insertOne({
        _id: `${mine}:${PACK.packId}:${fineCategory}`,
        learnerId: mine,
        packId: PACK.packId,
        fineCategory,
        familyId: 'word-order',
        status: 'practising',
        run: 0,
        days: [],
        cleanPieces: 0,
        since,
        updatedAt: since,
        rev: 0,
      } as never);
    };

    /** A written answer to a chapter, and the correction that came back naming a sentence. */
    const answerTo = async (articleId: string, original: string, learnerId = mine) => {
      const submissionId = `s-${articleId}-${learnerId}-${original.length}`;
      await harness.store.collections.submissions.insertOne({
        _id: submissionId,
        learnerId,
        packId: PACK.packId,
        source: { kind: 'article', id: articleId },
        answers: [{ ref: 'q1', text: original }],
        status: 'corrected',
        createdAt: clock,
      } as never);
      await harness.store.collections.corrections.insertOne({
        _id: `c-${submissionId}`,
        submissionId,
        learnerId,
        items: [{ original, corrected: `${original} (put right)`, categories: ['verb-last'] }],
        categoryTally: { 'verb-last': 1 },
        correctedBy: 'external-coach',
        at: clock,
      } as never);
    };

    const publish = async (drills: ReturnType<typeof gap>[]) => {
      const response = await harness.app.inject({
        method: 'POST',
        url: `/coach/v1/packs/${PACK.packId}/blocks`,
        headers: auth('coach-token'),
        payload: {
          order: 2,
          slug: 'mine',
          title: 'Mine',
          learnerId: mine,
          drillItems: drills.map((payload) => ({ payload })),
        },
      });
      expect(response.statusCode).toBe(201);
    };

    const today = async (): Promise<string[]> => {
      const response = await harness.app.inject({
        method: 'GET',
        url: '/api/v1/drills/today',
        headers: auth('learner-token'),
      });
      expect(response.statusCode).toBe(200);
      return (response.json().items as { prompt: { prompt: string } }[]).map((entry) => entry.prompt.prompt);
    };

    beforeEach(async () => {
      // `inversion` was wrong more recently than `verb-last`, so on its own it comes first.
      await stand('verb-last', new Date('2026-02-01T10:00:00Z'));
      await stand('inversion', new Date('2026-02-20T10:00:00Z'));
      await publish([
        gap('inversion', 1, 'An unrelated invented sentence'),
        gap('verb-last', 2, SENTENCES[0]!),
        gap('verb-last', 3, SENTENCES[1]!),
      ]);
      await loadBook(mine, [chapter('one', 1, '1 · Basics'), chapter('two', 2, '10 · Scale')]);
    });

    it('with no answer to the chapter, are in the order they were', async () => {
      expect((await today())[0]).toContain('inversion');
    });

    it('put first the drills whose source sentence came from answers to the current chapter', async () => {
      await answerTo(await chapterId('one'), SENTENCES[0]!);
      await answerTo(await chapterId('two'), SENTENCES[1]!);
      // Chapter one is the first unread, so it is the one the learner is on.
      const first = await today();
      expect(first[0]).toBe('Sentence 2 of verb-last ___.');
      expect(first).toHaveLength(3);
      expect(first).toContain('Sentence 3 of verb-last ___.');
      expect(first[2]).toBe('Sentence 3 of verb-last ___.');

      await setCurrent('two');
      const second = await today();
      expect(second[0]).toBe('Sentence 3 of verb-last ___.');
    });

    it('are not led by answers to a chapter the learner is not on, or by another learner’s', async () => {
      await answerTo(await chapterId('two'), SENTENCES[1]!);
      await answerTo(await chapterId('one'), SENTENCES[0]!, other);
      expect((await today())[0]).toContain('inversion');
    });

    it('are as before for a learner with no book', async () => {
      await harness.store.collections.articles.deleteMany({ learnerId: mine });
      expect((await today())[0]).toContain('inversion');
      expect(await today()).toHaveLength(3);
    });
  });
});
