/**
 * A textbook folder loaded through the coach API, and loaded again (US-0033, ADR-0017).
 *
 * The chapters are invented and written to a temporary directory (ADR-0006).
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadBook } from '../../src/importer/book-source.js';
import { auth, createHarness, mongoAvailable, seed, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

interface BookResponse {
  book: {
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
  };
}

const file = (title: string, topic: string, words: string[]) =>
  `---\ntitle: ${title}\ntopic: ${topic}\nwords: [${words.join(', ')}]\n---\n\nEen verzonnen alinea.\n`;

describeIfMongo('a textbook folder, loaded', () => {
  let harness: Harness;
  let learnerId: string;
  let root: string;
  let directory: string;

  beforeAll(async () => {
    harness = await createHarness();
    root = await mkdtemp(join(tmpdir(), 'book-import-'));
    directory = join(root, 'invented-book');
    await mkdir(directory);
  });
  afterAll(async () => {
    await harness.close();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await harness.reset();
    await seed(harness);
    const me = await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth('learner-token') });
    learnerId = me.json().learner.learnerId as string;
  });

  const loadFolder = async () => {
    const { chapters } = await loadBook({ directory });
    return harness.app.inject({
      method: 'POST',
      url: `/coach/v1/packs/${TEST_PACK.packId}/reading`,
      headers: auth('coach-token'),
      payload: { learnerId, articles: chapters },
    });
  };
  const readBook = async () =>
    (
      (
        await harness.app.inject({
          method: 'GET',
          url: `/api/v1/packs/${TEST_PACK.packId}/books/invented-book`,
          headers: auth('learner-token'),
        })
      ).json() as BookResponse
    ).book;

  it('becomes the learner’s book in order, and a second load after a fix keeps the marks and the chapter set', async () => {
    await writeFile(join(directory, '01-eerste.nl.md'), file('Eerste', 'het begin', ['aap', 'noot']));
    await writeFile(join(directory, '02-tweede.nl.md'), file('Tweede', 'het midden', ['mies']));
    await writeFile(join(directory, '03-derde.nl.md'), file('Derde', 'het einde', ['wim']));

    expect((await loadFolder()).json()).toMatchObject({ added: 3, updated: 0 });
    const first = await readBook();
    expect(first.chapters.map((entry) => [entry.slug, entry.order, entry.topic, entry.wordCount])).toEqual([
      ['eerste', 1, 'het begin', 2],
      ['tweede', 2, 'het midden', 1],
      ['derde', 3, 'het einde', 1],
    ]);

    // The learner reads the second and says they are on it.
    const second = first.chapters[1]!.articleId;
    await harness.app.inject({
      method: 'POST',
      url: `/api/v1/reading/${second}/read`,
      headers: auth('learner-token'),
      payload: { read: true },
    });
    await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/packs/${TEST_PACK.packId}/books/invented-book/current`,
      headers: auth('learner-token'),
      payload: { articleId: second },
    });

    // The operator fixes the third chapter's title and runs the same folder again.
    await writeFile(join(directory, '03-derde.nl.md'), file('Derde, verbeterd', 'het einde', ['wim']));
    expect((await loadFolder()).json()).toMatchObject({ added: 0, updated: 3 });

    const again = await readBook();
    expect(again.chapters.map((entry) => entry.articleId)).toEqual(first.chapters.map((entry) => entry.articleId));
    expect(again.chapters.map((entry) => entry.title)).toEqual(['Eerste', 'Tweede', 'Derde, verbeterd']);
    expect(again.chapters.map((entry) => entry.readAt === null)).toEqual([true, false, true]);
    expect(again).toMatchObject({ current: second, currentSet: true });
  });
});
