/**
 * The operator's way to a learner's archive: by user id, from the database alone (US-0046).
 *
 * `GET /api/v1/archive` gives a learner their own file when they are signed in. When the site is
 * stopped, nobody can be, and skills-coach is being retired with some of what its learners hold
 * still to move (stapje reads the file this writes). This is the same file, made for an operator
 * who names the user id — and a count of what else that id holds, so "what moves?" is answered
 * from what is there.
 *
 * **Nothing here prints content.** Everything a person reads from this task — a count, a size, the
 * user id — is a number or the id the operator typed. A word, a sentence or a learner's text is
 * in the file and nowhere else; the file is written mode 600 and is the operator's to keep safe.
 */

import { constants } from 'node:fs';
import { lstat, open, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Archive } from '../domain/schemas.js';
import { ARCHIVE_GENERATOR, exportArchive } from './archive.js';
import { FROM_LEARNER } from './content.js';
import type { ServiceContext } from './context.js';

/** The pack whose words stapje's load task reads (`ownTerms` and `drillState`). */
export const WORDS_PACK = 'woordtrainer-nl';

/** A reason the task will not run. Its message holds counts and the user id at most. */
export class Refusal extends Error {}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export const USAGE =
  'usage: export:archive --learner <user id> --out <file>  |  export:archive --learner <user id> --inventory';

export interface ExportArgs {
  learner: string;
  out?: string;
  inventory: boolean;
}

/** Strict, unlike the other importers: this runs by hand on a host, and a mistyped flag must not be skipped. */
export function parseExportArgs(argv: string[]): ExportArgs {
  let learner: string | undefined;
  let out: string | undefined;
  let inventory = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--inventory') inventory = true;
    else if (arg === '--learner' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Refusal(`${arg} needs a value. ${USAGE}`);
      if (arg === '--learner') learner = value;
      else out = value;
      i += 1;
    } else throw new Refusal(`an argument is not one this task takes. ${USAGE}`);
  }

  if (!learner) throw new Refusal(`--learner is needed. ${USAGE}`);
  if (inventory && out) throw new Refusal(`--inventory writes nothing, so it takes no --out. ${USAGE}`);
  if (!inventory && !out) throw new Refusal(`--out is needed, or --inventory to count only. ${USAGE}`);
  return { learner, ...(out ? { out } : {}), inventory };
}

// ---------------------------------------------------------------------------
// Who holds it
// ---------------------------------------------------------------------------

export interface Holder {
  /** What the operator typed. The only name that is ever printed. */
  userId: string;
  /** The learner record's id, which every learner-keyed collection carries. */
  learnerId: string;
  /** The identity subject — what audit events are keyed by. */
  subject: string;
}

/**
 * The user id is the token's `sub`, which is what the learner record keeps as `subject`; the record's
 * own id is a random one nobody outside the database knows. The record's id is accepted too, so an id
 * read from the database works. An id with no record is taken as it is: documents can outlive the
 * record they hang from, and the inventory is what says whether any do.
 */
export async function findHolder(ctx: ServiceContext, userId: string): Promise<Holder> {
  const { learners } = ctx.store.collections;
  const record = (await learners.findOne({ subject: userId })) ?? (await learners.findOne({ _id: userId }));
  return { userId, learnerId: record?._id ?? userId, subject: record?.subject ?? userId };
}

// ---------------------------------------------------------------------------
// The inventory
// ---------------------------------------------------------------------------

export interface InventoryRow {
  /** A collection, or a labelled part of one. */
  name: string;
  documents: number;
  /** Per pack, where the collection has one. */
  byPack?: Record<string, number>;
}

interface Spec {
  name: string;
  /** The collection's name in the database, where it differs from the row's. */
  collection?: string;
  filter: (holder: Holder, ownedBlocks: string[]) => Record<string, unknown>;
  /** The documents carry a `packId`, so the count is split by it. */
  packed: boolean;
}

const byLearner = (holder: Holder): Record<string, unknown> => ({ learnerId: holder.learnerId });

/** Every collection a learner's documents can be in (`db/collections.ts`), in the order the archive reads them. */
const SPECS: Spec[] = [
  { name: 'learners', filter: (h) => ({ _id: h.learnerId }), packed: false },
  { name: 'enrollments', filter: byLearner, packed: true },
  { name: 'drillState', filter: byLearner, packed: true },
  { name: 'attempts', filter: byLearner, packed: false },
  { name: 'submissions', filter: byLearner, packed: true },
  { name: 'corrections', filter: byLearner, packed: false },
  { name: 'errorLog', filter: byLearner, packed: true },
  { name: 'fineCategoryState', filter: byLearner, packed: true },
  { name: 'blockReviews', filter: byLearner, packed: false },
  { name: 'quizSessions', filter: byLearner, packed: true },
  { name: 'practiceExams', filter: byLearner, packed: true },
  { name: 'articles', filter: byLearner, packed: true },
  { name: 'readingState', filter: byLearner, packed: true },
  { name: 'bookState', filter: byLearner, packed: true },
  { name: 'termRequests', filter: byLearner, packed: true },
  { name: 'drillRequests', filter: byLearner, packed: true },
  { name: 'drillDisputes', filter: byLearner, packed: true },
  { name: 'usage', filter: byLearner, packed: false },
  { name: 'recordings', filter: byLearner, packed: true },
  { name: 'listeningAudio', filter: byLearner, packed: true },
  // Blocks written for this learner (ADR-0015), and what hangs from them.
  { name: 'blocks', filter: byLearner, packed: true },
  { name: 'lessons', filter: (_h, owned) => ({ blockId: { $in: owned } }), packed: true },
  { name: 'drillItems', filter: byLearner, packed: true },
  // The words the learner added themselves are the part of drillItems that exists nowhere else.
  {
    name: 'drillItems (own words)',
    collection: 'drillItems',
    filter: (h) => ({ ...byLearner(h), ...FROM_LEARNER }),
    packed: true,
  },
  { name: 'auditEvents', filter: (h) => ({ 'actor.subject': h.subject }), packed: false },
];

const NO_PACK = '(no pack)';

/** Per collection that holds anything under the id: how many documents, and per pack where there is one. */
export async function inventory(ctx: ServiceContext, holder: Holder): Promise<InventoryRow[]> {
  const { db, collections } = ctx.store;
  const ownedBlocks = (await collections.blocks.distinct('_id', byLearner(holder))) as string[];
  const rows: InventoryRow[] = [];

  for (const spec of SPECS) {
    const collection = db.collection(spec.collection ?? spec.name);
    const filter = spec.filter(holder, ownedBlocks);

    if (!spec.packed) {
      const documents = await collection.countDocuments(filter);
      if (documents > 0) rows.push({ name: spec.name, documents });
      continue;
    }

    const groups = await collection
      .aggregate<{ _id: string | null; n: number }>([
        { $match: filter },
        { $group: { _id: '$packId', n: { $sum: 1 } } },
      ])
      .toArray();
    const byPack = Object.fromEntries(
      groups.map((group) => [group._id ?? NO_PACK, group.n] as const).sort(([a], [b]) => a.localeCompare(b)),
    );
    const documents = groups.reduce((sum, group) => sum + group.n, 0);
    if (documents > 0) rows.push({ name: spec.name, documents, byPack });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// What the file holds
// ---------------------------------------------------------------------------

export const WORD_STATES = ['direction 1', 'direction 2', 'mastered'] as const;
export type WordState = (typeof WORD_STATES)[number];

export interface WordCounts {
  /** Practised words of the pack, by where the learner stands on them. */
  perState: Record<WordState, number>;
  /** The learner's own words of the pack, which the file carries whole. */
  ownWords: number;
}

/**
 * A word is a `term` the learner has practised. Where it stands: still on its first direction, on the
 * reverse one once the first is cleared, or mastered when both are (GLOSSARY: Stage, Streak). A word
 * never practised has no state and is not in the file, so it is not counted.
 */
export function wordCounts(archive: Archive, pack: string = WORDS_PACK): WordCounts {
  const perState: Record<WordState, number> = { 'direction 1': 0, 'direction 2': 0, mastered: 0 };
  for (const entry of archive.drillState) {
    if (entry.item.pack !== pack || entry.item.kind !== 'term') continue;
    const { progress } = entry;
    if (progress.mastered) perState.mastered += 1;
    else if (progress.stage === 2) perState['direction 2'] += 1;
    else perState['direction 1'] += 1;
  }
  return { perState, ownWords: archive.ownTerms.filter((term) => term.pack === pack).length };
}

// ---------------------------------------------------------------------------
// Writing it
// ---------------------------------------------------------------------------

export interface Exported {
  bytes: number;
  words: WordCounts;
}

/** Whether anything is at this path, a link to nowhere included — `open` with `wx` refuses either. */
const present = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );

/**
 * Write the archive `GET /api/v1/archive` gives this learner, to a new file with mode 600.
 *
 * Refuses, and writes nothing, for an id that holds nothing or a file that is already there — the
 * second is checked first, since it costs nothing, and checked again by the open itself, which is
 * what makes two runs at once leave one file rather than one on top of the other.
 */
export async function exportToFile(ctx: ServiceContext, holder: Holder, file: string): Promise<Exported> {
  if (await present(file)) throw new Refusal('the output file already exists; nothing was written.');
  const folder = await stat(dirname(file)).catch(() => null);
  if (!folder?.isDirectory()) throw new Refusal('the folder of the output file does not exist; nothing was written.');

  if ((await inventory(ctx, holder)).length === 0) {
    throw new Refusal(`nothing is held under ${holder.userId}; nothing was written.`);
  }

  const archive = await exportArchive(ctx, holder.learnerId, ARCHIVE_GENERATOR);
  // As the route sends it: two spaces, so the file reads as the learner's own.
  const text = JSON.stringify(archive, null, 2);

  let handle;
  try {
    handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Refusal('the output file already exists; nothing was written.');
    }
    throw error;
  }
  try {
    // The mode given to `open` is cut by the process's umask; this says what it is.
    await handle.chmod(0o600);
    await handle.writeFile(text);
  } catch (error) {
    await handle.close();
    await unlink(file).catch(() => undefined);
    throw error;
  }
  await handle.close();

  return { bytes: Buffer.byteLength(text), words: wordCounts(archive) };
}

// ---------------------------------------------------------------------------
// What is printed
// ---------------------------------------------------------------------------

/** The inventory as lines: counts per collection, and per pack beneath it. */
export function inventoryLines(holder: Holder, rows: InventoryRow[]): string[] {
  const lines = [`held under ${holder.userId}:`];
  for (const row of rows) {
    lines.push(`  ${row.name.padEnd(24)} ${row.documents}`);
    for (const [pack, n] of Object.entries(row.byPack ?? {})) lines.push(`    ${pack.padEnd(22)} ${n}`);
  }
  return lines;
}

/** The result of a write as lines: the size, and the words of the pack per state. */
export function exportedLines(holder: Holder, result: Exported): string[] {
  return [
    `learner ${holder.userId}`,
    `wrote ${result.bytes} bytes, mode 600`,
    `${WORDS_PACK} words per state:`,
    ...WORD_STATES.map((state) => `  ${state.padEnd(12)} ${result.words.perState[state]}`),
    `${WORDS_PACK} own words in the file: ${result.words.ownWords}`,
  ];
}
