/**
 * The operator's export task (US-0046): one learner's archive by user id, and a count of what they
 * hold, from the database alone.
 *
 * The fixture is made for these tests — a fixture database of invented learners, words and answers
 * (ADR-0006). The task itself runs as a subprocess, the way an operator runs it, so what is checked
 * is what it prints, its exit code and the file it leaves.
 *
 * Invented content only.
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { archiveSchema } from '../../src/domain/schemas.js';
import { createContext } from '../../src/services/context.js';
import { WORDS_PACK, findHolder, inventory } from '../../src/services/archive-export.js';
import { auth, createHarness, mongoAvailable, TEST_BLOCK, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const run = promisify(execFile);
const API = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** What the fixture learner wrote and was given — none of it may ever be printed. */
const CONTENT = [
  'de doorlooptijd',
  'ingewikkeld',
  'lead time',
  'complicated',
  'de steekproef',
  'the sample',
  'Omdat het is belangrijk',
  'Ik denk dat het goed is',
  'learner@example.invalid',
];

describeIfMongo('the operator’s archive export', () => {
  let harness: Harness;
  let wordsBlock: string;
  let otherLesson: string;
  let folder: string;
  let learnerId: string;
  /** The user id: the token's `sub`, which is what an operator knows a person by. */
  const USER = 'learner-under-test';

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });

  const post = (token: string, url: string, payload: object) =>
    harness.app.inject({ method: 'POST', url, headers: auth(token), payload });

  const publish = async (packId: string): Promise<string> => {
    const pack = await post('coach-token', '/coach/v1/packs', { ...TEST_PACK, packId });
    if (pack.statusCode !== 200) throw new Error(`pack failed: ${pack.body}`);
    const block = await post('coach-token', `/coach/v1/packs/${packId}/blocks`, TEST_BLOCK);
    if (block.statusCode !== 201) throw new Error(`block failed: ${block.body}`);
    return block.json().block.blockId as string;
  };

  const deck = async (token: string, blockId: string) =>
    (
      await harness.app.inject({
        method: 'GET',
        url: `/api/v1/drills?blockId=${blockId}&kind=term&limit=50`,
        headers: auth(token),
      })
    ).json().items as { drillItemId: string; prompt: { prompt: string } }[];

  const answer = async (token: string, drillItemId: string, stage: number, given: string, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      await post(token, `/api/v1/drills/${drillItemId}/attempts`, { stage, given });
    }
  };

  beforeEach(async () => {
    await harness.reset();
    wordsBlock = await publish(WORDS_PACK);
    const otherBlock = await publish(TEST_PACK.packId);
    otherLesson = `${otherBlock}.l1`;

    // One learner who has: a mastered word, a word on its second direction, an own word still on its
    // first, and written work in a second pack — and another learner who has some practice of their own.
    const words = await deck('learner-token', wordsBlock);
    const doorlooptijd = words.find((item) => item.prompt.prompt === 'de doorlooptijd')!;
    const ingewikkeld = words.find((item) => item.prompt.prompt === 'ingewikkeld')!;
    await answer('learner-token', doorlooptijd.drillItemId, 1, 'lead time', 2);
    await answer('learner-token', doorlooptijd.drillItemId, 2, 'de doorlooptijd', 2);
    await answer('learner-token', ingewikkeld.drillItemId, 1, 'complicated', 2);
    const own = await post('learner-token', `/api/v1/blocks/${wordsBlock}/terms`, {
      term: 'de steekproef',
      translation: 'the sample',
    });
    await answer('learner-token', own.json().term.drillItemId, 1, 'the sample', 1);
    await post('learner-token', `/api/v1/lessons/${otherLesson}/submissions`, {
      answers: [
        { ref: 'vragen.1', text: 'Omdat het is belangrijk.' },
        { ref: 'schrijf', text: 'Ik denk dat het goed is.' },
      ],
    });
    await answer('other-token', doorlooptijd.drillItemId, 1, 'lead time', 1);

    learnerId = (await harness.app.inject({ method: 'GET', url: '/api/v1/me', headers: auth('learner-token') })).json()
      .learner.learnerId as string;

    folder = await mkdtemp(join(tmpdir(), 'export-archive-'));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  /** The task as an operator runs it, against the fixture database. */
  const task = async (...args: string[]) => {
    try {
      const { stdout, stderr } = await run(
        process.execPath,
        ['--import', 'tsx', 'src/importer/export-archive.ts', ...args],
        {
          cwd: API,
          env: {
            PATH: process.env.PATH,
            COACH_ENV: 'test',
            MONGO_URI: harness.config.mongoUri,
            MONGO_DB: harness.config.mongoDb,
          },
        },
      );
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
    }
  };

  const route = async () => {
    const response = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/archive',
      headers: auth('learner-token'),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Record<string, unknown>;
  };

  // -------------------------------------------------------------------------

  describe('AC-1: it writes the archive, mode 600, and says its size and the words per state', () => {
    it('writes the file `GET /api/v1/archive` gives that learner, its time of export aside', async () => {
      const out = join(folder, 'learner.json');
      const result = await task('--learner', USER, '--out', out);
      expect(result.code, result.stderr).toBe(0);

      const file = JSON.parse(await readFile(out, 'utf8')) as Record<string, unknown>;
      const served = await route();
      expect(file.kind).toBe('skills-coach.learner-archive');
      expect(file.version).toBe(1);
      expect(file.exportedAt).toEqual(expect.any(String));
      delete file.exportedAt;
      delete served.exportedAt;
      expect(file).toEqual(served);
    });

    it('writes it in the shape a reader of the archive accepts, own words and practice state included', async () => {
      const out = join(folder, 'learner.json');
      await task('--learner', USER, '--out', out);

      const parsed = archiveSchema.safeParse(JSON.parse(await readFile(out, 'utf8')));
      expect(parsed.success).toBe(true);
      const archive = parsed.success ? parsed.data : undefined;
      expect(archive?.ownTerms.map((term) => [term.pack, term.term])).toEqual([[WORDS_PACK, 'de steekproef']]);
      expect(archive?.drillState.filter((entry) => entry.item.pack === WORDS_PACK)).toHaveLength(3);
    });

    it('writes it with mode 600', async () => {
      const out = join(folder, 'learner.json');
      await task('--learner', USER, '--out', out);
      expect((await stat(out)).mode & 0o777).toBe(0o600);
    });

    it('prints its size and the words of woordtrainer-nl per state', async () => {
      const out = join(folder, 'learner.json');
      const { stdout } = await task('--learner', USER, '--out', out);

      const size = Number(/wrote (\d+) bytes, mode 600/.exec(stdout)?.[1]);
      expect(size).toBe((await stat(out)).size);
      expect(stdout).toMatch(/direction 1\s+1\b/);
      expect(stdout).toMatch(/direction 2\s+1\b/);
      expect(stdout).toMatch(/mastered\s+1\b/);
      expect(stdout).toContain('woordtrainer-nl own words in the file: 1');
    });

    it('takes the learner record’s own id as well as the user id', async () => {
      const out = join(folder, 'by-record.json');
      expect((await task('--learner', learnerId, '--out', out)).code).toBe(0);
      expect((await stat(out)).size).toBeGreaterThan(0);
    });

    it('holds the one learner’s work and not another’s', async () => {
      const out = join(folder, 'learner.json');
      await task('--learner', USER, '--out', out);
      const file = JSON.parse(await readFile(out, 'utf8')) as { attempts: unknown[] };
      // Seven answers of the fixture learner, one of the other's.
      expect(file.attempts).toHaveLength(7);
    });
  });

  describe('AC-2: --inventory counts per collection and pack, and writes nothing', () => {
    it('prints, per collection that holds anything, its documents and per pack', async () => {
      const { code, stdout } = await task('--learner', USER, '--inventory');
      expect(code).toBe(0);
      expect(stdout).toContain(`held under ${USER}`);
      expect(stdout).toMatch(/learners\s+1\n/);
      expect(stdout).toMatch(/drillState\s+3\n\s+woordtrainer-nl\s+3\n/);
      expect(stdout).toMatch(/attempts\s+7\n/);
      expect(stdout).toMatch(/submissions\s+1\n\s+test-pack\s+1\n/);
      expect(stdout).toMatch(/drillItems \(own words\)\s+1\n\s+woordtrainer-nl\s+1\n/);
      // A collection that holds nothing under the id is not listed.
      expect(stdout).not.toMatch(/recordings|articles|practiceExams/);
    });

    it('counts under the one id only', async () => {
      const ctx = createContext(harness.store, harness.config);
      const rows = await inventory(ctx, await findHolder(ctx, 'other-learner-under-test'));
      expect(rows.find((row) => row.name === 'attempts')?.documents).toBe(1);
      expect(rows.find((row) => row.name === 'drillState')?.byPack).toEqual({ [WORDS_PACK]: 1 });
    });

    it('writes nothing', async () => {
      const before = await harness.store.db.collection('learners').countDocuments();
      await task('--learner', USER, '--inventory');
      expect(await readdir(folder)).toEqual([]);
      expect(await harness.store.db.collection('learners').countDocuments()).toBe(before);
    });
  });

  describe('AC-3: it refuses, says why and writes nothing', () => {
    it('refuses an id that holds nothing, with an inventory too', async () => {
      const out = join(folder, 'nobody.json');
      for (const args of [['--out', out], ['--inventory']]) {
        const result = await task('--learner', 'nobody-holds-this-id', ...args);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('nothing is held under nobody-holds-this-id');
        expect(result.stdout).toBe('');
      }
      expect(await readdir(folder)).toEqual([]);
    });

    it('refuses a file that already exists and leaves it as it was', async () => {
      const out = join(folder, 'learner.json');
      await writeFile(out, 'kept', { mode: 0o644 });
      const result = await task('--learner', USER, '--out', out);

      expect(result.code).toBe(1);
      expect(result.stderr).toContain('already exists');
      expect(result.stdout).toBe('');
      expect(await readFile(out, 'utf8')).toBe('kept');
      expect((await stat(out)).mode & 0o777).toBe(0o644);
    });

    it('refuses a folder that is not there, and creates none', async () => {
      const out = join(folder, 'missing', 'learner.json');
      const result = await task('--learner', USER, '--out', out);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('folder');
      await expect(stat(join(folder, 'missing'))).rejects.toThrow();
    });

    it('refuses a run without --out or --inventory', async () => {
      const result = await task('--learner', USER);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('usage');
      await mkdir(join(folder, 'untouched'));
      expect(await readdir(folder)).toEqual(['untouched']);
    });
  });

  describe('AC-4: what it prints holds counts, sizes and the user id only', () => {
    it('prints none of the fixture learner’s words, sentences or text, nor the record’s own id', async () => {
      const out = join(folder, 'learner.json');
      const written = await task('--learner', USER, '--out', out);
      const counted = await task('--learner', USER, '--inventory');
      const refused = await task('--learner', USER, '--out', out);
      const nobody = await task('--learner', 'nobody-holds-this-id', '--inventory');

      // The file does hold the text — that is what it is for — so the check can be told to bite.
      expect(await readFile(out, 'utf8')).toContain('de steekproef');

      for (const result of [written, counted, refused, nobody]) {
        const everything = `${result.stdout}\n${result.stderr}`;
        for (const text of CONTENT) expect(everything).not.toContain(text);
        expect(everything).not.toContain(learnerId);
      }
    });

    it('names the user id it was given', async () => {
      const out = join(folder, 'learner.json');
      expect((await task('--learner', USER, '--out', out)).stdout).toContain(`learner ${USER}`);
    });
  });
});
