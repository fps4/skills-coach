/**
 * The check that chooses the first transcription service (ADR-0035 §5): on ten recordings with known
 * mistakes, does the transcript keep them? A service that tidies a mistake away is not used, however
 * cheap.
 *
 * A folder holds recordings, each with its known mistakes beside it:
 *
 *     01-something.webm
 *     01-something.mistakes.json      ["the wrong phrase as it was spoken", "another"]
 *
 * A mistake is kept when its words are found, in order and whole, in the transcript, compared without
 * capitals or punctuation. A recording counts when every one of its known mistakes is kept. The bar is
 * eight recordings of ten. Nothing is written anywhere: the table goes to the terminal, and the
 * recordings stay where the operator put them, outside the repository.
 */
import { readFile, readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Transcriber } from './transcribe.js';

/** The decision's bar, and the number of recordings it is stated for. */
export const PASS_AT = 8;
export const RECORDINGS_EXPECTED = 10;

const TYPES: Record<string, string> = {
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.mp4': 'audio/mp4',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export interface CheckRecording {
  name: string;
  audio: Uint8Array;
  contentType: string;
  mistakes: string[];
}

/** Lower case, letters and digits only, one space between words: so punctuation a service adds or drops does not matter. */
export const normalise = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Which of the known mistakes the transcript kept, and which it lost. */
export function scoreMistakes(transcript: string, mistakes: string[]): { kept: string[]; lost: string[] } {
  const haystack = ` ${normalise(transcript)} `;
  const kept: string[] = [];
  const lost: string[] = [];
  for (const mistake of mistakes) {
    const needle = normalise(mistake);
    (needle.length > 0 && haystack.includes(` ${needle} `) ? kept : lost).push(mistake);
  }
  return { kept, lost };
}

export interface RecordingResult {
  name: string;
  /** Why no transcript came back, when none did. */
  failure?: string;
  kept: string[];
  lost: string[];
  costUsd: number;
}

export interface CandidateResult {
  candidate: string;
  results: RecordingResult[];
  /** Recordings that kept every known mistake. */
  score: number;
  total: number;
  costUsd: number;
}

/** One candidate through every recording, one at a time. A failed call is a recording that kept nothing. */
export async function checkCandidate(transcriber: Transcriber, recordings: CheckRecording[]): Promise<CandidateResult> {
  const results: RecordingResult[] = [];
  for (const recording of recordings) {
    const outcome = await transcriber.transcribe({ audio: recording.audio, contentType: recording.contentType });
    if (!outcome.ok) {
      results.push({
        name: recording.name,
        failure: `${outcome.failure.reason}: ${outcome.failure.message}`,
        kept: [],
        lost: recording.mistakes,
        costUsd: 0,
      });
      continue;
    }
    const { kept, lost } = scoreMistakes(outcome.transcript.text, recording.mistakes);
    results.push({ name: recording.name, kept, lost, costUsd: outcome.transcript.costUsd });
  }
  const score = results.filter((r) => !r.failure && r.lost.length === 0 && r.kept.length > 0).length;
  const costUsd = Math.round(results.reduce((sum, r) => sum + r.costUsd, 0) * 1_000_000) / 1_000_000;
  return {
    candidate: `${transcriber.service}/${transcriber.model}`,
    results,
    score,
    total: recordings.length,
    costUsd,
  };
}

/** The recordings of a folder, each with its known mistakes. Throws, with what to put right, on a folder that cannot be used. */
export async function readRecordings(folder: string): Promise<CheckRecording[]> {
  const files = (await readdir(folder)).filter((file) => TYPES[extname(file).toLowerCase()]).sort();
  if (files.length === 0) throw new Error(`${folder} holds no recordings (${Object.keys(TYPES).join(', ')})`);
  const recordings: CheckRecording[] = [];
  for (const file of files) {
    const name = basename(file, extname(file));
    let mistakes: unknown;
    try {
      mistakes = JSON.parse(await readFile(join(folder, `${name}.mistakes.json`), 'utf8'));
    } catch {
      throw new Error(`${name}.mistakes.json is missing or is not JSON — a list of the wrong phrases as spoken`);
    }
    if (
      !Array.isArray(mistakes) ||
      mistakes.length === 0 ||
      mistakes.some((m) => typeof m !== 'string' || !normalise(m))
    ) {
      throw new Error(`${name}.mistakes.json must be a non-empty list of phrases`);
    }
    recordings.push({
      name,
      audio: new Uint8Array(await readFile(join(folder, file))),
      contentType: TYPES[extname(file).toLowerCase()] as string,
      mistakes: mistakes as string[],
    });
  }
  return recordings;
}

const pad = (text: string, width: number) => text.padEnd(width);

/** The table for one candidate: per recording, which known mistakes the transcript kept. */
export function formatCandidate(result: CandidateResult): string {
  const width = Math.max(9, ...result.results.map((r) => r.name.length));
  const lines = [result.candidate, `${pad('recording', width)}  kept  lost / failure`];
  for (const r of result.results) {
    const total = r.kept.length + r.lost.length;
    const what = r.failure ?? (r.lost.length === 0 ? '-' : r.lost.map((m) => `"${m}"`).join(', '));
    lines.push(`${pad(r.name, width)}  ${r.kept.length}/${total}   ${what}`);
  }
  const bar =
    result.total === RECORDINGS_EXPECTED
      ? result.score >= PASS_AT
        ? `meets the bar of ${PASS_AT} of ${RECORDINGS_EXPECTED}`
        : `does not meet the bar of ${PASS_AT} of ${RECORDINGS_EXPECTED}`
      : `the decision's test is ${RECORDINGS_EXPECTED} recordings; this folder holds ${result.total}, so no verdict`;
  lines.push(
    `score ${result.score} of ${result.total} recordings kept every known mistake — ${bar}; cost $${result.costUsd.toFixed(4)}`,
  );
  return lines.join('\n');
}
