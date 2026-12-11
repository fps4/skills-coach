/**
 * Reading a library of articles from a directory on disk (ADR-0017).
 *
 * The layout is one file per article *per language*, named for both:
 *
 *   articles/
 *     multi-region-failover.nl.md
 *     multi-region-failover.en.md
 *     graviton-migratie.nl.md
 *
 * Files sharing a slug are the same article, and the tag after it is the language that variant is
 * written in. That convention is doing real work: an article is a parallel text, and a layout where
 * the two languages are separate files is one an agent can write, a person can proofread, and a
 * diff can show — which a single file holding both would not be.
 *
 * An article's questions sit beside it in `<slug>.questions.md` (ADR-0035 §1): a list, one question
 * to an item, written in the language the article is read in. See `parseQuestions`.
 *
 * A text meant for the ear is one file, `<slug>.listening.md` (US-0029): its frontmatter names the
 * `language` it is written in and carries its keyed `questions` — the same shape the coach API takes,
 * without `kind` — and the markdown after it is the text. It loads as one listening article.
 *
 * Each file is YAML frontmatter and then markdown. The markdown is never parsed here: the runtime
 * carries it and the viewer renders it, so anything the surface understands can be written without
 * touching this.
 */

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { articleSchema, type ArticleInput } from '../domain/schemas.js';

/** `slug.questions.md` — the questions an article carries, written once for all its variants. */
const QUESTIONS_FILE = /^([a-z0-9][a-z0-9-]*)\.questions\.md$/;

/** `slug.listening.md` — a text for the ear, with its keyed questions in the frontmatter (US-0029). */
const LISTENING_FILE = /^([a-z0-9][a-z0-9-]*)\.listening\.md$/;

/** `slug.lang.md` — the slug may hold dashes, the language tag may hold one region subtag. */
const ARTICLE_FILE = /^([a-z0-9][a-z0-9-]*)\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.md$/;

interface Frontmatter {
  title?: string;
  summary?: string;
  labels?: string[];
  source?: { url?: string; site?: string; author?: string; publishedAt?: string };
  estimatedMinutes?: number;
  /** A listening file: the language its text is written in, and its keyed questions. */
  language?: string;
  questions?: unknown;
}

interface VariantFile {
  slug: string;
  language: string;
  file: string;
  meta: Frontmatter;
  body: string;
}

export interface LoadedReading {
  articles: ArticleInput[];
  /** Anything dropped, defaulted or disagreed about. An import that loses material says so. */
  warnings: string[];
}

/**
 * Split YAML frontmatter from the markdown after it.
 *
 * A file with no frontmatter is not an error — its title comes from the first `#` heading, which is
 * how most markdown in the wild already carries one.
 */
export function splitFrontmatter(raw: string): { meta: Frontmatter; body: string } {
  // A byte-order mark ahead of the `---` would stop the frontmatter matching at all, and a file
  // saved by a Windows editor routinely carries one.
  const text = raw.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text.trim() };

  const parsed: unknown = parseYaml(match[1] ?? '');
  const meta = parsed && typeof parsed === 'object' ? (parsed as Frontmatter) : {};
  return { meta, body: text.slice(match[0].length).trim() };
}

/**
 * The article's title, and the body with that title removed when it was a heading.
 *
 * Removing it matters: the surface renders the title itself, above the markdown. A body that opens
 * with the same text as an `<h1>` shows it twice, which looks like a bug in the renderer and is
 * really a bug in the source.
 */
export function extractTitle(body: string, declared?: string): { title: string | null; body: string } {
  const heading = /^#\s+(.+?)\s*$/m.exec(body);
  const first = heading && body.slice(0, heading.index).trim() === '' ? heading : null;

  const title = declared?.trim() || first?.[1]?.trim() || null;
  if (!first) return { title, body };

  // Only strip the leading heading when it *is* the title, so a file whose frontmatter names
  // something else keeps both.
  const sameAsTitle = title && first[1]?.trim() === title;
  return { title, body: sameAsTitle ? body.slice((first.index ?? 0) + first[0].length).trim() : body };
}

/**
 * The questions of one `<slug>.questions.md`.
 *
 * Each list item (`-`, `*`, `1.` or `1)`) is one question, and a following line indented under it
 * continues it. An item may open with `[id]` to pin the question's id across a reword; otherwise the
 * runtime assigns one and keeps it for as long as the prompt stands (`domain/written-answers.ts`).
 * Frontmatter may give `minWords`, the length asked of every answer. Anything else in the file is
 * left out and said so: a question the learner cannot see is better reported than guessed at.
 */
export function parseQuestions(raw: string): {
  questions: { id?: string; prompt: string; minWords?: number }[];
  warnings: string[];
} {
  const { meta, body } = splitFrontmatter(raw);
  const minWords = (meta as { minWords?: unknown }).minWords;
  const defaultWords =
    typeof minWords === 'number' && Number.isInteger(minWords) && minWords > 0 ? minWords : undefined;

  const items: string[] = [];
  const warnings: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const item = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      items.push((item[1] ?? '').trim());
    } else if (/^\s+\S/.test(line) && items.length > 0) {
      items[items.length - 1] += ` ${line.trim()}`;
    } else {
      warnings.push(`not a list item — left out: ${line.trim().slice(0, 60)}`);
    }
  }

  const questions = items.flatMap((text) => {
    const pinned = /^\[([a-z0-9][a-z0-9_-]{0,39})\]\s+(.*)$/.exec(text);
    const prompt = (pinned ? pinned[2] : text)?.trim() ?? '';
    if (!prompt) return [];
    return [
      {
        ...(pinned ? { id: pinned[1] } : {}),
        prompt,
        ...(defaultWords ? { minWords: defaultWords } : {}),
      },
    ];
  });
  return { questions, warnings };
}

async function readVariants(directory: string): Promise<{
  variants: VariantFile[];
  listening: VariantFile[];
  questions: Map<string, string>;
  warnings: string[];
}> {
  const entries = (await readdir(directory)).sort();
  const variants: VariantFile[] = [];
  const listening: VariantFile[] = [];
  const questions = new Map<string, string>();
  const warnings: string[] = [];

  for (const entry of entries) {
    if (!entry.endsWith('.md')) continue;

    const asked = QUESTIONS_FILE.exec(entry);
    if (asked) {
      questions.set(asked[1] as string, await readFile(join(directory, entry), 'utf8'));
      continue;
    }

    const heard = LISTENING_FILE.exec(entry);
    if (heard) {
      const { meta, body } = splitFrontmatter(await readFile(join(directory, entry), 'utf8'));
      listening.push({ slug: heard[1] as string, language: meta.language ?? '', file: entry, meta, body });
      continue;
    }

    const match = ARTICLE_FILE.exec(entry);
    if (!match) {
      warnings.push(`${entry}: not named <slug>.<language>.md — skipped`);
      continue;
    }

    const [, slug, language] = match as unknown as [string, string, string];
    const { meta, body } = splitFrontmatter(await readFile(join(directory, entry), 'utf8'));
    variants.push({ slug, language, file: entry, meta, body });
  }

  return { variants, listening, questions, warnings };
}

/**
 * Article-level facts, taken from whichever variant declares them.
 *
 * Labels, source and reading time belong to the *article*, not to a translation of it, so the two
 * files are expected to agree. Where they disagree the first one alphabetically wins and the
 * disagreement is reported — silently preferring one file's source URL is how an article ends up
 * attributed to the wrong post.
 */
function mergeArticleMeta(
  variants: VariantFile[],
  warnings: string[],
  // The *unparsed* shape, because this feeds `articleSchema` — which is what turns a frontmatter
  // date string into a Date. Declaring the parsed shape here would be claiming a coercion that has
  // not happened yet.
): Pick<Frontmatter, 'source' | 'estimatedMinutes'> & { labels: string[] } {
  const slug = variants[0]?.slug ?? '';
  const first = variants[0]?.meta ?? {};

  for (const other of variants.slice(1)) {
    const declaredUrl = other.meta.source?.url;
    if (declaredUrl && first.source?.url && declaredUrl !== first.source.url) {
      warnings.push(`${slug}: ${other.file} names a different source url — kept ${first.source.url}`);
    }
  }

  const labels = [...new Set(variants.flatMap((variant) => variant.meta.labels ?? []))].sort();
  const source = variants.find((variant) => variant.meta.source)?.meta.source;
  const estimatedMinutes = variants.find((variant) => variant.meta.estimatedMinutes)?.meta.estimatedMinutes;

  return {
    labels,
    ...(source ? { source } : {}),
    ...(estimatedMinutes ? { estimatedMinutes } : {}),
  };
}

/**
 * Load every article in a directory, grouped by slug.
 *
 * A variant with no title anywhere is dropped rather than imported under its filename: an untitled
 * article in a library is unfindable, and a wrong title is harder to notice than a missing file.
 */
export async function loadReading(options: { source: string; only?: string }): Promise<LoadedReading> {
  const { variants, listening, questions: questionFiles, warnings } = await readVariants(options.source);

  const bySlug = new Map<string, VariantFile[]>();
  for (const variant of variants) {
    if (options.only && variant.slug !== options.only) continue;
    bySlug.set(variant.slug, [...(bySlug.get(variant.slug) ?? []), variant]);
  }

  const articles: ArticleInput[] = [];

  for (const [slug, group] of [...bySlug.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const bodies: ArticleInput['bodies'] = [];

    for (const variant of group) {
      const { title, body } = extractTitle(variant.body, variant.meta.title);
      if (!title) {
        warnings.push(`${variant.file}: no title in frontmatter and no leading heading — skipped`);
        continue;
      }
      if (!body) {
        warnings.push(`${variant.file}: no text under the title — skipped`);
        continue;
      }
      bodies.push({
        language: variant.language,
        title,
        body,
        ...(variant.meta.summary ? { summary: variant.meta.summary } : {}),
      });
    }

    if (bodies.length === 0) {
      warnings.push(`${slug}: no usable variant — skipped`);
      continue;
    }

    // The schema is the same one the API validates with, so a file that would be refused on
    // publish is refused here — where the filename is still in hand to name in the error.
    const asked = questionFiles.get(slug);
    const questions = asked === undefined ? undefined : parseQuestions(asked);
    for (const problem of questions?.warnings ?? []) warnings.push(`${slug}.questions.md: ${problem}`);
    if (questions && questions.questions.length === 0) {
      warnings.push(`${slug}.questions.md: no questions in it — the article will carry none`);
    }

    const parsed = articleSchema.safeParse({
      slug,
      bodies,
      ...(questions ? { questions: questions.questions } : {}),
      ...mergeArticleMeta(group, warnings),
    });
    if (!parsed.success) {
      warnings.push(`${slug}: ${parsed.error.issues.map((issue) => issue.message).join('; ')} — skipped`);
      continue;
    }

    articles.push(parsed.data);
  }

  for (const file of listening) {
    if (options.only && file.slug !== options.only) continue;
    const loaded = listeningArticle(file, bySlug.has(file.slug) || questionFiles.has(file.slug), warnings);
    if (loaded) articles.push(loaded);
  }

  // A questions file whose article is not in this load asks nothing of anyone — say so.
  for (const slug of [...questionFiles.keys()].sort()) {
    if (options.only && slug !== options.only) continue;
    if (!articles.some((article) => article.slug === slug)) {
      warnings.push(`${slug}.questions.md: no article ${slug} is loaded with it — skipped`);
    }
  }

  return { articles: articles.sort((a, b) => a.slug.localeCompare(b.slug)), warnings };
}

/**
 * One `<slug>.listening.md` as a listening article, or null — with the reason in `warnings` — when
 * it cannot be one. A file that would be refused on load is refused here, where its name is in hand;
 * a slug that is also a reading article is refused, since the two would be one article in the library.
 */
function listeningArticle(file: VariantFile, clashes: boolean, warnings: string[]): ArticleInput | null {
  const skip = (why: string): null => {
    warnings.push(`${file.file}: ${why} — skipped`);
    return null;
  };
  if (clashes) return skip(`${file.slug} is also a reading article or has a questions file`);
  if (!file.meta.language) return skip('no `language` in the frontmatter');
  const { title, body } = extractTitle(file.body, file.meta.title);
  if (!title) return skip('no title in frontmatter and no leading heading');
  if (!body) return skip('no text under the title');
  if (!Array.isArray(file.meta.questions) || file.meta.questions.length === 0) {
    return skip('no `questions` in the frontmatter, and a listening text without one cannot be answered');
  }

  const parsed = articleSchema.safeParse({
    slug: file.slug,
    mode: 'listen',
    bodies: [
      {
        language: file.meta.language,
        title,
        body,
        ...(file.meta.summary ? { summary: file.meta.summary } : {}),
      },
    ],
    listeningQuestions: file.meta.questions.map((question: unknown) => ({
      kind: 'mcq',
      ...(question && typeof question === 'object' ? question : {}),
    })),
    ...mergeArticleMeta([file], warnings),
  });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    return skip(issues.join('; '));
  }
  return parsed.data;
}
