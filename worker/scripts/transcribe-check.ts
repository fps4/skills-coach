/**
 * Runs the transcription check (ADR-0035 §5) on a folder of recordings the operator names, outside
 * the repository, and prints a table per candidate. See `src/transcribe-check.ts` for the folder's shape.
 *
 *   npx tsx scripts/transcribe-check.ts <folder> [--service openai,deepgram,elevenlabs]
 *
 * A candidate runs when its key is in the environment (`OPENAI_API_KEY`, `DEEPGRAM_API_KEY`,
 * `ELEVENLABS_API_KEY`); `--service` narrows the list. The recordings are sent to each service the
 * operator names a key for, so use the ten recordings made for the test and no learner's.
 */
import { buildTranscriber, TRANSCRIBE_SERVICES } from '../src/adapters/index.js';
import { checkCandidate, formatCandidate, readRecordings } from '../src/transcribe-check.js';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const flag = args.indexOf('--service');
  const named = flag >= 0 ? args[flag + 1]?.split(',').filter(Boolean) : undefined;
  const folder = args.find((arg, i) => !arg.startsWith('--') && (flag < 0 || i !== flag + 1));
  if (!folder || (named !== undefined && named.length === 0)) {
    process.stderr.write(`usage: transcribe-check <folder> [--service ${TRANSCRIBE_SERVICES.join(',')}]\n`);
    return 2;
  }

  const recordings = await readRecordings(folder);
  process.stdout.write(`${recordings.length} recordings in ${folder}\n\n`);

  let ran = 0;
  for (const service of named ?? TRANSCRIBE_SERVICES) {
    const built = buildTranscriber(service, process.env);
    if (!('transcriber' in built)) {
      process.stdout.write(`${service}: not run — ${built.problem}\n\n`);
      continue;
    }
    ran += 1;
    process.stdout.write(`${formatCandidate(await checkCandidate(built.transcriber, recordings))}\n\n`);
  }
  return ran > 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
