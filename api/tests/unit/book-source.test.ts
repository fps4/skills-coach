/**
 * Reading a textbook's folder of chapter files (US-0033, ADR-0017).
 *
 * The chapters are invented and written to a temporary directory here (ADR-0006): a book's text is a
 * publisher's and a learner's own, and none of it is in this tree.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BookError, loadBook } from '../../src/importer/book-source.js';

const made: string[] = [];

async function folderWith(files: Record<string, string>, name = 'invented-book'): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), 'book-'));
  made.push(parent);
  const directory = join(parent, name);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(directory);
  for (const [file, content] of Object.entries(files)) await writeFile(join(directory, file), content, 'utf8');
  return directory;
}

afterEach(async () => {
  await Promise.all(made.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const chapter = (title: string, extra = '') => `---\ntitle: ${title}\n${extra}---\n\nEen verzonnen alinea.\n`;
const withList = (title: string, topic: string, words: string[]) =>
  chapter(title, `topic: ${topic}\nwords: [${words.join(', ')}]\n`);

const problemsOf = async (directory: string): Promise<string[]> => {
  try {
    await loadBook({ directory });
  } catch (error) {
    if (error instanceof BookError) return error.problems;
    throw error;
  }
  throw new Error('the book loaded');
};

describe('loadBook', () => {
  // AC-1 --------------------------------------------------------------------------------------

  it('makes each file a chapter of the book, in the order its name gives', async () => {
    const directory = await folderWith({
      '02-tweede.nl.md': withList('Tweede', 'de tweede', ['aap', 'noot']),
      '10-derde.nl.md': withList('Derde', 'de derde', ['mies']),
      '01-eerste.nl.md': withList('Eerste', 'de eerste', ['wim', 'zus', 'jet']),
    });
    const { book, chapters, warnings } = await loadBook({ directory });

    expect(book).toBe('invented-book');
    expect(warnings).toEqual([]);
    expect(chapters.map((entry) => [entry.slug, entry.order, entry.book])).toEqual([
      ['eerste', 1, 'invented-book'],
      ['tweede', 2, 'invented-book'],
      ['derde', 10, 'invented-book'],
    ]);
    expect(chapters[0]).toMatchObject({
      topic: 'de eerste',
      words: ['wim', 'zus', 'jet'],
      bodies: [{ language: 'nl', title: 'Eerste', body: 'Een verzonnen alinea.' }],
    });
  });

  it('takes the title from a leading heading, and a topic and a list as optional', async () => {
    const directory = await folderWith({ '01-kaal.nl.md': '# Kaal\n\nTekst.\n' });
    const { chapters } = await loadBook({ directory });
    expect(chapters[0]).toMatchObject({ slug: 'kaal', bodies: [{ title: 'Kaal', body: 'Tekst.' }] });
    expect(chapters[0]?.topic).toBeUndefined();
    expect(chapters[0]?.words).toBeUndefined();
  });

  it('puts the languages of one chapter in one chapter', async () => {
    const directory = await folderWith({
      '01-begin.nl.md': withList('Begin', 'het begin', ['aap']),
      '01-begin.en.md': chapter('Start'),
    });
    const { chapters } = await loadBook({ directory });
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.bodies.map((body) => body.language)).toEqual(['en', 'nl']);
    expect(chapters[0]).toMatchObject({ topic: 'het begin', words: ['aap'] });
  });

  it('names the book for the folder, or as asked', async () => {
    const files = { '01-een.nl.md': chapter('Een') };
    expect((await loadBook({ directory: await folderWith(files, 'Mijn-Boek') })).book).toBe('mijn-boek');
    expect((await loadBook({ directory: await folderWith(files), bookSlug: 'other' })).book).toBe('other');
    await expect(loadBook({ directory: await folderWith(files, 'Mijn Boek') })).rejects.toThrow(/--book-slug/);
  });

  it('leaves what is not markdown alone, and says how many', async () => {
    const directory = await folderWith({ '01-een.nl.md': chapter('Een'), 'cover.png': 'x', '.hidden': 'x' });
    const { chapters, warnings } = await loadBook({ directory });
    expect(chapters).toHaveLength(1);
    expect(warnings).toEqual(['1 file(s) that are not markdown — left alone']);
  });

  // AC-2 --------------------------------------------------------------------------------------

  it('stops at a file with no order prefix and names it', async () => {
    const directory = await folderWith({ '01-een.nl.md': chapter('Een'), 'zonder.nl.md': chapter('Zonder') });
    const problems = await problemsOf(directory);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^zonder\.nl\.md: not named <order>-<slug>\.<language>\.md/);
  });

  it('refuses a listening file in a book folder, naming it', async () => {
    const directory = await folderWith({ '01-een.nl.md': chapter('Een'), '02-twee.listening.md': chapter('Twee') });
    expect(await problemsOf(directory)).toEqual([
      '02-twee.listening.md: a listening text (<slug>.listening.md) is not a chapter — load it with --source, not in a book',
    ]);
  });

  it('stops at two chapters with one order and names both files', async () => {
    const directory = await folderWith({
      '01-een.nl.md': chapter('Een'),
      '02-twee.nl.md': chapter('Twee'),
      '02-drie.nl.md': chapter('Drie'),
    });
    const problems = await problemsOf(directory);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('02-drie.nl.md');
    expect(problems[0]).toContain('02-twee.nl.md');
    expect(problems[0]).toContain('share the order 2');
  });

  it('stops when the languages of a chapter are at different places', async () => {
    const directory = await folderWith({ '01-een.nl.md': chapter('Een'), '02-een.en.md': chapter('One') });
    const problems = await problemsOf(directory);
    expect(problems[0]).toContain('01-een.nl.md, 02-een.en.md');
    expect(problems[0]).toContain('different places');
  });

  it('stops at a chapter with no title or no text, naming its file', async () => {
    const directory = await folderWith({
      '01-kaal.nl.md': 'Alleen tekst, geen titel.\n',
      '02-leeg.nl.md': '---\ntitle: Leeg\n---\n',
    });
    const problems = await problemsOf(directory);
    expect(problems).toEqual([
      '01-kaal.nl.md: no title in frontmatter and no leading heading',
      '02-leeg.nl.md: no text under the title',
    ]);
  });

  it('stops at a topic or a word list of the wrong shape', async () => {
    const directory = await folderWith({
      '01-een.nl.md': chapter('Een', 'words: aap\n'),
      '02-twee.nl.md': chapter('Twee', 'topic: [a]\n'),
      '03-drie.nl.md': chapter('Drie', 'words: [1984]\n'),
    });
    expect(await problemsOf(directory)).toEqual([
      '01-een.nl.md: words is not a list of words',
      '02-twee.nl.md: topic is not a line of text',
      '03-drie.nl.md: words is not a list of words',
    ]);
  });

  it('stops at what the API would refuse, naming the chapter’s files', async () => {
    const many = Array.from({ length: 201 }, (_, index) => `w${index}`);
    const directory = await folderWith({ '01-lang.nl.md': withList('Lang', 'lijst', many) });
    const problems = await problemsOf(directory);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^01-lang\.nl\.md: words/);
  });

  it('reports every bad file at once, and nothing of what is in them', async () => {
    const secret = 'EEN-VERZONNEN-ZIN-DIE-NIET-IN-DE-UITVOER-MAG';
    const directory = await folderWith({
      'a.nl.md': chapter('A'),
      '01-b.nl.md': `---\ntitle: B\ntopic: ${secret}: still: a: mapping:\n  - [\n---\n\n${secret}\n`,
      '02-c.nl.md': chapter('C'),
      '02-d.nl.md': chapter('D'),
    });
    const problems = await problemsOf(directory);
    expect(problems.map((problem) => problem.split(':')[0])).toEqual(expect.arrayContaining(['a.nl.md', '01-b.nl.md']));
    expect(problems.some((problem) => problem.includes('share the order'))).toBe(true);
    expect(problems.join('\n')).not.toContain(secret);
    expect(problems.join('\n')).toContain('01-b.nl.md: its front matter is not valid YAML');
  });

  it('stops at a folder with no chapters in it', async () => {
    expect(await problemsOf(await folderWith({ 'notes.txt': 'x' }))).toEqual([
      'no chapter files (<order>-<slug>.<language>.md) in the folder',
    ]);
  });

  // AC-3 --------------------------------------------------------------------------------------

  it('reads the same slugs again after a chapter is fixed, so a load updates it in place', async () => {
    const files = { '01-een.nl.md': chapter('Een'), '02-twee.nl.md': chapter('Twee') };
    const first = await loadBook({ directory: await folderWith(files) });
    const fixed = await loadBook({
      directory: await folderWith({ ...files, '02-twee.nl.md': chapter('Twee, verbeterd') }),
    });
    expect(fixed.chapters.map((entry) => entry.slug)).toEqual(first.chapters.map((entry) => entry.slug));
    expect(fixed.chapters[1]?.bodies[0]?.title).toBe('Twee, verbeterd');
    expect(fixed.chapters[0]).toEqual(first.chapters[0]);
  });
});
