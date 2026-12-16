/**
 * The operator's export task, without a database: its arguments, how it counts words, and what it
 * prints. Invented content only (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import {
  Refusal,
  WORDS_PACK,
  exportedLines,
  inventoryLines,
  parseExportArgs,
  wordCounts,
} from '../../src/services/archive-export.js';
import type { Archive } from '../../src/domain/schemas.js';

const holder = { userId: 'user-under-test', learnerId: 'record-under-test', subject: 'user-under-test' };

const progress = (over: Record<string, unknown>) => ({
  stage: 1,
  streak: 0,
  stage1Cleared: false,
  stage2Cleared: false,
  mastered: false,
  attempts: 1,
  correct: 1,
  ...over,
});

const entry = (pack: string, kind: string, over: Record<string, unknown>) => ({
  item: { pack, block: 1, owned: false, kind, digest: '0123456789ab', own: false },
  progress: progress(over),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
});

describe('the export task’s arguments', () => {
  it('reads a user id and an output file', () => {
    expect(parseExportArgs(['--learner', 'u1', '--out', '/x/u1.json'])).toEqual({
      learner: 'u1',
      out: '/x/u1.json',
      inventory: false,
    });
  });

  it('reads --inventory in place of --out', () => {
    expect(parseExportArgs(['--learner', 'u1', '--inventory'])).toEqual({ learner: 'u1', inventory: true });
  });

  it.each([
    ['no user id', ['--out', '/x']],
    ['neither --out nor --inventory', ['--learner', 'u1']],
    [
      '--inventory with --out, which would say it writes nothing and then write',
      ['--learner', 'u1', '--inventory', '--out', '/x'],
    ],
    ['a flag it does not know', ['--learner', 'u1', '--inventory', '--audio']],
    ['a flag with no value', ['--learner', '--inventory']],
  ])('refuses %s', (_why, argv) => {
    expect(() => parseExportArgs(argv)).toThrow(Refusal);
  });
});

describe('counting a learner’s words from the archive', () => {
  const archive = {
    drillState: [
      entry(WORDS_PACK, 'term', { mastered: true, stage: 2, stage1Cleared: true, stage2Cleared: true }),
      entry(WORDS_PACK, 'term', { stage: 2, stage1Cleared: true }),
      entry(WORDS_PACK, 'term', { stage: 1 }),
      entry(WORDS_PACK, 'term', { stage: 1 }),
      // Not words of this pack, and not words at all.
      entry('another-pack', 'term', { mastered: true }),
      entry(WORDS_PACK, 'mcq', { mastered: true }),
    ],
    ownTerms: [
      { pack: WORDS_PACK, block: 1, owned: false, term: 'a', translation: 'a' },
      { pack: 'another-pack', block: 1, owned: false, term: 'b', translation: 'b' },
    ],
  } as unknown as Archive;

  it('counts the pack’s practised words per state', () => {
    expect(wordCounts(archive).perState).toEqual({ 'direction 1': 2, 'direction 2': 1, mastered: 1 });
  });

  it('counts the learner’s own words of the pack apart', () => {
    expect(wordCounts(archive).ownWords).toBe(1);
  });

  it('counts nothing for a pack the learner never practised', () => {
    expect(wordCounts(archive, 'no-such-pack')).toEqual({
      perState: { 'direction 1': 0, 'direction 2': 0, mastered: 0 },
      ownWords: 0,
    });
  });
});

describe('what the task prints', () => {
  it('prints an inventory as the user id, then counts per collection and pack', () => {
    const lines = inventoryLines(holder, [
      { name: 'attempts', documents: 7 },
      { name: 'drillState', documents: 3, byPack: { [WORDS_PACK]: 3 } },
    ]);
    expect(lines[0]).toBe('held under user-under-test:');
    expect(lines.join('\n')).toMatch(/attempts\s+7/);
    expect(lines.join('\n')).toMatch(/drillState\s+3\n\s+woordtrainer-nl\s+3/);
  });

  it('prints a write as the user id, the size and the words per state', () => {
    const lines = exportedLines(holder, {
      bytes: 1234,
      words: { perState: { 'direction 1': 2, 'direction 2': 1, mastered: 4 }, ownWords: 5 },
    });
    const text = lines.join('\n');
    expect(text).toContain('learner user-under-test');
    expect(text).toContain('wrote 1234 bytes, mode 600');
    expect(text).toMatch(/direction 1\s+2/);
    expect(text).toMatch(/mastered\s+4/);
    expect(text).toContain('own words in the file: 5');
  });

  it('never prints the learner record’s own id', () => {
    const text = [
      ...inventoryLines(holder, [{ name: 'learners', documents: 1 }]),
      ...exportedLines(holder, {
        bytes: 1,
        words: { perState: { 'direction 1': 0, 'direction 2': 0, mastered: 0 }, ownWords: 0 },
      }),
    ].join('\n');
    expect(text).not.toContain(holder.learnerId);
  });
});
