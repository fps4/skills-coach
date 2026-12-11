/**
 * Reading a textbook from a folder of chapter files (US-0033, ADR-0017).
 *
 * One folder is one book, and it lives wherever the operator keeps it — never in this repository
 * (ADR-0006): a book's text is a publisher's and a learner's own. One file per chapter *per
 * language*, named for its place in the book, its slug and its language:
 *
 *   my-textbook/
 *     01-begroeting.nl.md
 *     01-begroeting.en.md
 *     02-op-het-station.nl.md
 *
 * Files sharing a slug are the same chapter in two languages, so they must agree on the order. Each
 * file is YAML frontmatter and then markdown, as an article is (`reading-source.ts`), with two
 * facts more — the chapter's `topic`, and its `words`, a list. The markdown is carried, not parsed.
 *
 * A book is loaded whole or not at all. Every file is read and every problem found before a caller
 * is handed anything, and a problem names its file and says what is wrong with it — never what the
 * file says: the importer prints no chapter text, and a parse error that quotes the line it stopped
 * on would be chapter text in a log.
 */

import { readFile, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { articleSchema, type ArticleInput } from '../domain/schemas.js';
import { extractTitle } from './reading-source.js';

/** `NN-slug.lang.md` — the order first, then the slug, then the language tag. */
const CHAPTER_FILE = /^(\d+)-([a-z0-9][a-z0-9-]*)\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.md$/;

const BOOK_SLUG = /^[a-z0-9][a-z0-9-]*$/;

export interface LoadedBook {
  /** The slug the chapters name as their book. */
  book: string;
  /** In the order of the book. */
  chapters: ArticleInput[];
  /** Anything left out or disagreed about, naming files only. */
  warnings: string[];
}

/** A book that cannot be loaded. `problems` is every reason, each naming its file. */
export class BookError extends Error {
  constructor(readonly problems: string[]) {
    super(`the book cannot be loaded — nothing was loaded:\n${problems.map((problem) => `  · ${problem}`).join('\n')}`);
    this.name = 'BookError';
  }
}

interface ChapterFile {
  file: string;
  order: number;
  slug: string;
  language: string;
  title: string;
  body: string;
  topic?: string;
  words?: string[];
}

/** The book's slug: the one asked for, else the folder's name, which must then be one. */
export function bookSlugFor(directory: string, asked?: string): string {
  const slug = asked ?? basename(resolve(directory)).toLowerCase();
  if (!BOOK_SLUG.test(slug)) {
    throw new BookError([
      asked
        ? `--book-slug ${slug}: a book's slug is lower-case letters, digits and dashes`
        : `the folder's name is not a book slug (lower-case letters, digits and dashes) — name one with --book-slug`,
    ]);
  }
  return slug;
}

/** The frontmatter of a file, or the reason it cannot be read — which never quotes the file. */
function readMeta(raw: string): { meta: Record<string, unknown>; body: string } | { error: string } {
  const text = raw.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text.trim() };
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1] ?? '');
  } catch {
    return { error: 'its front matter is not valid YAML' };
  }
  if (parsed !== null && parsed !== undefined && (typeof parsed !== 'object' || Array.isArray(parsed))) {
    return { error: 'its front matter is not a set of keys' };
  }
  return { meta: (parsed ?? {}) as Record<string, unknown>, body: text.slice(match[0].length).trim() };
}

/** One file as a chapter variant, or what is wrong with it. */
async function readChapterFile(directory: string, file: string): Promise<ChapterFile | string[]> {
  const named = CHAPTER_FILE.exec(file);
  if (!named && /\.listening\.md$/.test(file)) {
    return [`${file}: a listening text (<slug>.listening.md) is not a chapter — load it with --source, not in a book`];
  }
  if (!named) {
    return [
      `${file}: not named <order>-<slug>.<language>.md — a chapter's file begins with its place in the book, as 01-…`,
    ];
  }
  const [, order, slug, language] = named as unknown as [string, string, string, string];

  const read = readMeta(await readFile(join(directory, file), 'utf8'));
  if ('error' in read) return [`${file}: ${read.error}`];

  const problems: string[] = [];
  const declaredTitle = typeof read.meta.title === 'string' ? read.meta.title : undefined;
  const { title, body } = extractTitle(read.body, declaredTitle);
  if (!title) problems.push(`${file}: no title in frontmatter and no leading heading`);
  if (!body) problems.push(`${file}: no text under the title`);

  const { topic, words } = read.meta;
  if (topic !== undefined && (typeof topic !== 'string' || topic.trim() === '')) {
    problems.push(`${file}: topic is not a line of text`);
  }
  if (
    words !== undefined &&
    (!Array.isArray(words) || words.some((word) => typeof word !== 'string' || word.trim() === ''))
  ) {
    problems.push(`${file}: words is not a list of words`);
  }
  if (problems.length > 0 || !title) return problems;

  return {
    file,
    order: Number(order),
    slug,
    language,
    title,
    body,
    ...(typeof topic === 'string' ? { topic: topic.trim() } : {}),
    ...(Array.isArray(words) ? { words: (words as string[]).map((word) => word.trim()) } : {}),
  };
}

/**
 * Load a folder as a book.
 *
 * Nothing is partly loaded: a file with no order, two chapters with one order, two languages of a
 * chapter that disagree on it, a chapter with no title, or one the API would refuse, stops the load,
 * and every such file is named. Files that are not markdown are left alone and counted.
 */
export async function loadBook(options: { directory: string; bookSlug?: string }): Promise<LoadedBook> {
  const book = bookSlugFor(options.directory, options.bookSlug);
  const entries = (await readdir(options.directory)).filter((entry) => !entry.startsWith('.')).sort();

  const problems: string[] = [];
  const warnings: string[] = [];
  const files: ChapterFile[] = [];
  let skipped = 0;

  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith('.md')) {
      skipped += 1;
      continue;
    }
    const read = await readChapterFile(options.directory, entry);
    if (Array.isArray(read)) problems.push(...read);
    else files.push(read);
  }
  if (skipped > 0) warnings.push(`${skipped} file(s) that are not markdown — left alone`);

  const bySlug = new Map<string, ChapterFile[]>();
  for (const file of files) bySlug.set(file.slug, [...(bySlug.get(file.slug) ?? []), file]);

  // One chapter, one place: the languages of a chapter agree on the order, and no other chapter has it.
  const byOrder = new Map<number, string[]>();
  for (const [slug, group] of bySlug) {
    const orders = [...new Set(group.map((file) => file.order))];
    if (orders.length > 1) {
      problems.push(
        `${group.map((file) => file.file).join(', ')}: the languages of ${slug} are at different places in the book`,
      );
      continue;
    }
    byOrder.set(orders[0] as number, [...(byOrder.get(orders[0] as number) ?? []), slug]);
  }
  for (const [order, slugs] of byOrder) {
    if (slugs.length < 2) continue;
    const named = slugs.flatMap((slug) => (bySlug.get(slug) ?? []).map((file) => file.file));
    problems.push(`${named.join(', ')}: ${slugs.length} chapters share the order ${order}`);
  }

  const chapters: ArticleInput[] = [];
  for (const [slug, group] of [...bySlug].sort(([a], [b]) => a.localeCompare(b))) {
    const topics = [...new Set(group.flatMap((file) => (file.topic ? [file.topic] : [])))];
    const lists = group.filter((file) => file.words);
    const first = group.find((file) => file.topic) ?? group[0]!;
    if (topics.length > 1) {
      warnings.push(
        `${group.map((file) => file.file).join(', ')}: name different topics — kept the one in ${first.file}`,
      );
    }
    const listed = lists[0];
    if (lists.some((file) => JSON.stringify(file.words) !== JSON.stringify(listed?.words))) {
      warnings.push(
        `${lists.map((file) => file.file).join(', ')}: carry different word lists — kept the one in ${listed?.file}`,
      );
    }

    // The same schema the API publishes through, so a chapter it would refuse is refused here, with
    // its files in hand to name.
    const parsed = articleSchema.safeParse({
      slug,
      book,
      order: group[0]!.order,
      ...(first.topic ? { topic: first.topic } : {}),
      ...(listed?.words && listed.words.length > 0 ? { words: listed.words } : {}),
      bodies: group.map((file) => ({ language: file.language, title: file.title, body: file.body })),
    });
    if (!parsed.success) {
      const why = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'chapter'}: ${issue.message}`);
      problems.push(`${group.map((file) => file.file).join(', ')}: ${why.join('; ')}`);
      continue;
    }
    chapters.push(parsed.data);
  }

  if (files.length === 0 && problems.length === 0)
    problems.push('no chapter files (<order>-<slug>.<language>.md) in the folder');
  if (problems.length > 0) throw new BookError(problems);

  chapters.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { book, chapters, warnings };
}
