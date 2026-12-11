/**
 * No textbook text in the tree (ADR-0006, US-0034).
 *
 * A textbook's text is a publisher's and a learner's own material, and this repository is public.
 * Tests use invented chapters. This cannot read meaning into a file, so it guards the shape a book
 * would arrive in: a text or document file in a path that names a book or its chapters, outside the
 * documentation, which only describes them.
 */

import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const TEXT = /\.(md|mdx|txt|pdf|epub|docx?|odt|html?)$/i;
const BOOKISH = /(^|\/)[^/]*(book|chapter|hoofdstuk)[^/]*(\/|\.)/i;

const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);

describe('the public tree', () => {
  it('holds no file of a book or its chapters outside the documentation', () => {
    const found = tracked().filter(
      (file) =>
        TEXT.test(file) &&
        BOOKISH.test(file) &&
        !file.startsWith('docs/') &&
        !/^(README|AGENTS|CODEBASE|GLOSSARY)/.test(file),
    );
    expect(found).toEqual([]);
  });

  it('knows a book when it sees one', () => {
    expect(BOOKISH.test('fixtures/textbook/ch1.md')).toBe(true);
    expect(BOOKISH.test('library/hoofdstuk-3.md')).toBe(true);
    expect(BOOKISH.test('api/src/domain/books.ts')).toBe(true);
    expect(BOOKISH.test('api/src/domain/reading.ts')).toBe(false);
  });
});
