import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCandidate,
  formatCandidate,
  normalise,
  readRecordings,
  scoreMistakes,
  type CheckRecording,
} from '../src/transcribe-check.js';
import type { Transcriber, TranscribeOutcome } from '../src/transcribe.js';

const bytes = new Uint8Array([1, 2, 3]);

/** A candidate that answers each call, in order, with the text it is given, or fails. */
const candidate = (answers: (string | Error)[], service = 'fake'): Transcriber => {
  let call = 0;
  return {
    service,
    model: 'm1',
    async transcribe(): Promise<TranscribeOutcome> {
      const answer = answers[call++] ?? '';
      if (answer instanceof Error) {
        return { ok: false, failure: { kind: 'retry', reason: 'timeout', message: answer.message } };
      }
      return { ok: true, transcript: { text: answer, words: [], seconds: 10, costUsd: 0.01, service, model: 'm1' } };
    },
  };
};

const recording = (name: string, mistakes: string[]): CheckRecording => ({
  name,
  audio: bytes,
  contentType: 'audio/webm',
  mistakes,
});

describe('which known mistakes a transcript kept', () => {
  it('compares without capitals or punctuation, so a service that adds a comma is not penalised', () => {
    expect(normalise('Ik heb, gisteren — naar de winkel gegaan!')).toBe('ik heb gisteren naar de winkel gegaan');
    const { kept, lost } = scoreMistakes('Ik heb, gisteren, naar de winkel gegaan.', [
      'heb gisteren naar de winkel gegaan',
    ]);
    expect(kept).toHaveLength(1);
    expect(lost).toHaveLength(0);
  });

  it('counts a mistake lost when the service corrected it', () => {
    const { kept, lost } = scoreMistakes('Ik ben gisteren naar de winkel gegaan.', [
      'ik heb gisteren naar de winkel gegaan',
    ]);
    expect(kept).toEqual([]);
    expect(lost).toEqual(['ik heb gisteren naar de winkel gegaan']);
  });

  it('matches whole words only: "ga" is not kept by "gaan"', () => {
    expect(scoreMistakes('wij gaan', ['ga']).kept).toEqual([]);
  });

  it('keeps accented letters, which Dutch needs', () => {
    expect(scoreMistakes('Dat is één fout.', ['één fout']).kept).toEqual(['één fout']);
  });
});

describe('one candidate through the recordings', () => {
  const recordings = [
    recording('01', ['ik heb gegaan']),
    recording('02', ['hij lopen', 'zij is gekocht']),
    recording('03', ['de huis']),
  ];

  it('scores a recording when every known mistake of it was kept, and prints which were', async () => {
    const result = await checkCandidate(candidate(['uh ik heb gegaan', 'hij lopen naar huis', 'het huis']), recordings);
    expect(result.score).toBe(1);
    expect(result.total).toBe(3);
    expect(result.results[1]).toMatchObject({ kept: ['hij lopen'], lost: ['zij is gekocht'] });
    expect(result.costUsd).toBeCloseTo(0.03, 6);

    const table = formatCandidate(result);
    expect(table).toContain('fake/m1');
    expect(table).toMatch(/02\s+1\/2\s+"zij is gekocht"/);
    expect(table).toMatch(/01\s+1\/1\s+-/);
    expect(table).toContain('score 1 of 3');
  });

  it('counts a call that failed as a recording that kept nothing, and says why', async () => {
    const result = await checkCandidate(candidate([new Error('no answer within 90 s')]), [
      recording('01', ['ik heb gegaan']),
    ]);
    expect(result.score).toBe(0);
    expect(formatCandidate(result)).toContain('timeout: no answer within 90 s');
  });

  it('gives a verdict only on the ten recordings the decision names', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => recording(`r${i}`, ['ik heb gegaan']));
    const eight = await checkCandidate(
      candidate(Array(8).fill('ik heb gegaan').concat('ik ben gegaan', 'ik ben gegaan')),
      ten,
    );
    expect(eight.score).toBe(8);
    expect(formatCandidate(eight)).toContain('meets the bar of 8 of 10');
    const seven = await checkCandidate(candidate(Array(7).fill('ik heb gegaan').concat('x', 'x', 'x')), ten);
    expect(formatCandidate(seven)).toContain('does not meet the bar of 8 of 10');
    expect(formatCandidate(await checkCandidate(candidate(['ik heb gegaan']), [ten[0]!]))).toContain('no verdict');
  });
});

describe('the folder the operator names', () => {
  const folder = async (files: Record<string, string | Uint8Array>) => {
    const dir = await mkdtemp(join(tmpdir(), 'transcribe-check-'));
    for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
    return dir;
  };

  it('reads each recording with its known mistakes, in name order', async () => {
    const dir = await folder({
      '02.wav': bytes,
      '02.mistakes.json': '["a b"]',
      '01.webm': bytes,
      '01.mistakes.json': '["c d", "e f"]',
      'notes.txt': 'ignored',
    });
    const recordings = await readRecordings(dir);
    expect(recordings.map((r) => [r.name, r.contentType, r.mistakes])).toEqual([
      ['01', 'audio/webm', ['c d', 'e f']],
      ['02', 'audio/wav', ['a b']],
    ]);
  });

  it('says what to put right when the folder cannot be used', async () => {
    await expect(readRecordings(await folder({ 'a.txt': 'x' }))).rejects.toThrow(/holds no recordings/);
    await expect(readRecordings(await folder({ '01.webm': bytes }))).rejects.toThrow(/01\.mistakes\.json is missing/);
    await expect(readRecordings(await folder({ '01.webm': bytes, '01.mistakes.json': '[]' }))).rejects.toThrow(
      /non-empty list/,
    );
  });
});
