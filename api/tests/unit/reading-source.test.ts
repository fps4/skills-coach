/**
 * Reading the article directory (ADR-0017).
 *
 * The rules that matter here are the lossy ones: what gets skipped, what gets defaulted, and what
 * two variants of the same article are allowed to disagree about. An import that silently drops a
 * translation is the failure this file exists to catch.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractTitle, loadReading, parseQuestions, splitFrontmatter } from '../../src/importer/reading-source.js';

async function directoryWith(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'reading-'));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content, 'utf8');
  }
  return directory;
}

const article = (title: string, extra = '') =>
  `---\ntitle: ${title}\nlabels: [aws]\nsource:\n  url: https://aws.amazon.com/blogs/architecture/post/\n${extra}---\n\nEen paragraaf met genoeg tekst.\n`;

describe('splitFrontmatter', () => {
  it('separates the yaml block from the markdown', () => {
    const { meta, body } = splitFrontmatter('---\ntitle: Hallo\n---\n\n# Kop\n\nTekst.');
    expect(meta.title).toBe('Hallo');
    expect(body).toBe('# Kop\n\nTekst.');
  });

  it('treats a file with no frontmatter as all body', () => {
    const { meta, body } = splitFrontmatter('# Kop\n\nTekst.');
    expect(meta).toEqual({});
    expect(body).toBe('# Kop\n\nTekst.');
  });
});

describe('extractTitle', () => {
  it('takes the leading heading when the frontmatter names no title', () => {
    const { title, body } = extractTitle('# Multi-region failover\n\nTekst.');
    expect(title).toBe('Multi-region failover');
    // Stripped, because the surface renders the title above the markdown itself.
    expect(body).toBe('Tekst.');
  });

  it('prefers the declared title, and keeps a heading that says something else', () => {
    const { title, body } = extractTitle('# Andere kop\n\nTekst.', 'Multi-region failover');
    expect(title).toBe('Multi-region failover');
    expect(body).toBe('# Andere kop\n\nTekst.');
  });

  it('finds nothing to title an article with neither', () => {
    expect(extractTitle('Gewoon tekst.').title).toBeNull();
  });
});

describe('loadReading', () => {
  it('groups files that share a slug into one article, one variant per language', async () => {
    const directory = await directoryWith({
      'failover.nl.md': article('Multi-region failover'),
      'failover.en.md': article('Multi-region failover'),
    });

    const { articles } = await loadReading({ source: directory });

    expect(articles).toHaveLength(1);
    expect(articles[0]?.slug).toBe('failover');
    expect(articles[0]?.bodies.map((body) => body.language).sort()).toEqual(['en', 'nl']);
  });

  it('skips a file that does not name its language, and says so', async () => {
    const directory = await directoryWith({ 'failover.md': article('Failover') });

    const { articles, warnings } = await loadReading({ source: directory });

    expect(articles).toHaveLength(0);
    expect(warnings[0]).toContain('not named <slug>.<language>.md');
  });

  it('skips an untitled variant rather than importing it under its filename', async () => {
    const directory = await directoryWith({
      'failover.nl.md': article('Failover'),
      'failover.en.md': 'Just a paragraph, no heading and no frontmatter.',
    });

    const { articles, warnings } = await loadReading({ source: directory });

    expect(articles[0]?.bodies).toHaveLength(1);
    expect(warnings.some((warning) => warning.includes('no title'))).toBe(true);
  });

  it('merges labels across the variants of one article', async () => {
    const directory = await directoryWith({
      'failover.nl.md': `---\ntitle: Failover\nlabels: [netwerken]\n---\n\nTekst genoeg.\n`,
      'failover.en.md': `---\ntitle: Failover\nlabels: [aws, netwerken]\n---\n\nEnough text.\n`,
    });

    const { articles } = await loadReading({ source: directory });

    expect(articles[0]?.labels).toEqual(['aws', 'netwerken']);
  });

  it('reports variants that disagree about where the article came from', async () => {
    const directory = await directoryWith({
      'failover.nl.md': article('Failover'),
      'failover.en.md': `---\ntitle: Failover\nsource:\n  url: https://example.com/other\n---\n\nEnough text.\n`,
    });

    const { warnings } = await loadReading({ source: directory });

    expect(warnings.some((warning) => warning.includes('different source url'))).toBe(true);
  });

  it('loads one article when asked for one', async () => {
    const directory = await directoryWith({
      'failover.nl.md': article('Failover'),
      'graviton.nl.md': article('Graviton'),
    });

    const { articles } = await loadReading({ source: directory, only: 'graviton' });

    expect(articles.map((entry) => entry.slug)).toEqual(['graviton']);
  });
});

describe('parseQuestions', () => {
  it('reads one question to a list item, bulleted or numbered', () => {
    const { questions, warnings } = parseQuestions('- Waarom faalt het?\n2. Wat doe je dan?\n* Hoe weet je het?\n');
    expect(questions.map((question) => question.prompt)).toEqual([
      'Waarom faalt het?',
      'Wat doe je dan?',
      'Hoe weet je het?',
    ]);
    expect(warnings).toEqual([]);
  });

  it('joins an indented line to the question above it', () => {
    const { questions } = parseQuestions('- Waarom faalt het\n  als de regio uitvalt?\n');
    expect(questions).toEqual([{ prompt: 'Waarom faalt het als de regio uitvalt?' }]);
  });

  it('pins an id written in brackets, and takes minWords from the frontmatter', () => {
    const { questions } = parseQuestions('---\nminWords: 40\n---\n- [waarom] Waarom faalt het?\n- Wat doe je?\n');
    expect(questions).toEqual([
      { id: 'waarom', prompt: 'Waarom faalt het?', minWords: 40 },
      { prompt: 'Wat doe je?', minWords: 40 },
    ]);
  });

  it('says what it left out rather than guessing at it', () => {
    const { questions, warnings } = parseQuestions('Een losse zin.\n- Een vraag?\n');
    expect(questions).toHaveLength(1);
    expect(warnings).toEqual(['not a list item — left out: Een losse zin.']);
  });
});

describe('loadReading with questions', () => {
  it('loads the questions beside an article onto it, and does not mistake the file for a variant', async () => {
    const directory = await directoryWith({
      'failover.nl.md': article('Failover'),
      'failover.questions.md': '- Waarom faalt het?\n- Wat doe je dan?\n',
    });
    const { articles, warnings } = await loadReading({ source: directory });
    expect(warnings).toEqual([]);
    expect(articles).toHaveLength(1);
    expect(articles[0]?.bodies.map((body) => body.language)).toEqual(['nl']);
    expect(articles[0]?.questions?.map((question) => question.prompt)).toEqual([
      'Waarom faalt het?',
      'Wat doe je dan?',
    ]);
  });

  it('leaves questions off an article with no file, so a load keeps the ones it has', async () => {
    const directory = await directoryWith({ 'failover.nl.md': article('Failover') });
    const { articles } = await loadReading({ source: directory });
    expect(articles[0]?.questions).toBeUndefined();
  });

  it('warns about a questions file whose article is not there', async () => {
    const directory = await directoryWith({ 'failover.nl.md': article('Failover'), 'orphan.questions.md': '- Wat?\n' });
    const { warnings } = await loadReading({ source: directory });
    expect(warnings).toEqual(['orphan.questions.md: no article orphan is loaded with it — skipped']);
  });

  it('skips an article with more than twenty questions, naming the reason', async () => {
    const many = Array.from({ length: 21 }, (_, index) => `- Vraag ${index}?`).join('\n');
    const directory = await directoryWith({ 'failover.nl.md': article('Failover'), 'failover.questions.md': many });
    const { articles, warnings } = await loadReading({ source: directory });
    expect(articles).toEqual([]);
    expect(warnings.some((warning) => warning.startsWith('failover:') && warning.endsWith('— skipped'))).toBe(true);
  });
});

describe('a listening file', () => {
  const question = (stem: string, categories = '[spelling]') =>
    `  - stem: ${stem}\n    options:\n      - { ref: a, text: Eerste }\n      - { ref: b, text: Tweede }\n    correct: [a]\n    explanation: Omdat het zo is.\n    categories: ${categories}\n`;
  const listening = (questions: string, extra = '') =>
    `---\nlanguage: nl\ntitle: Een gesprek\nlabels: [luisteren]\nquestions:\n${questions}${extra}---\n\nDit is de tekst die je hoort.\n`;

  it('loads <slug>.listening.md as one listening article with its questions', async () => {
    const source = await directoryWith({ 'gesprek.listening.md': listening(question('Wat hoor je?')) });
    const { articles, warnings } = await loadReading({ source });
    expect(warnings).toEqual([]);
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      slug: 'gesprek',
      mode: 'listen',
      labels: ['luisteren'],
      bodies: [{ language: 'nl', title: 'Een gesprek', body: 'Dit is de tekst die je hoort.' }],
      listeningQuestions: [{ kind: 'mcq', stem: 'Wat hoor je?', correct: ['a'], categories: ['spelling'] }],
    });
  });

  it('skips a file whose key names an option it does not have, naming it', async () => {
    const broken = question('Wat hoor je?').replace('correct: [a]', 'correct: [z]');
    const source = await directoryWith({ 'gesprek.listening.md': listening(broken) });
    const { articles, warnings } = await loadReading({ source });
    expect(articles).toEqual([]);
    expect(warnings.join('\n')).toContain('gesprek.listening.md');
    expect(warnings.join('\n')).toContain('correct names options this question does not define: z');
  });

  it('skips a file with no language or no questions, and says why', async () => {
    const source = await directoryWith({
      'een.listening.md': '---\ntitle: Een\nquestions:\n---\n\nTekst.\n',
      'twee.listening.md': '---\nlanguage: nl\ntitle: Twee\n---\n\nTekst.\n',
    });
    const { articles, warnings } = await loadReading({ source });
    expect(articles).toEqual([]);
    expect(warnings.join('\n')).toContain('een.listening.md: no `language`');
    expect(warnings.join('\n')).toContain('twee.listening.md: no `questions`');
  });

  it('skips a slug that is also a reading article, rather than make two of one', async () => {
    const source = await directoryWith({
      'gesprek.nl.md': article('Lezen'),
      'gesprek.listening.md': listening(question('Wat hoor je?')),
    });
    const { articles, warnings } = await loadReading({ source });
    expect(articles.map((entry) => entry.mode)).toEqual([undefined]);
    expect(warnings.join('\n')).toContain('gesprek.listening.md');
  });
});
