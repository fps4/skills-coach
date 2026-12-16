/**
 * `npm run export:archive -- --learner <user id> --out <file>`
 * `npm run export:archive -- --learner <user id> --inventory`
 *
 * One learner's archive, the file their Archive page gives, written for an operator who names the
 * user id (US-0046). It reads the database alone and serves nothing, so it runs against the stopped
 * stack's database: see `docs/guides/export-learner-archive.md`.
 *
 * The file is written mode 600, to a path that must not exist. `--inventory` counts what is held
 * under the id, per collection and pack, and writes nothing. Output and logs hold counts, sizes and
 * the user id only — never a word, a sentence or a learner's text.
 *
 * In the api image, which has no npm, the same task runs as `node dist/importer/export-archive.js`.
 */

import { loadConfig } from '../config.js';
import { connect } from '../db/client.js';
import {
  Refusal,
  exportToFile,
  exportedLines,
  findHolder,
  inventory,
  inventoryLines,
  parseExportArgs,
} from '../services/archive-export.js';
import { createContext } from '../services/context.js';

const print = (lines: string[]): void => {
  process.stdout.write(`${lines.join('\n')}\n`);
};

async function main(): Promise<void> {
  const args = parseExportArgs(process.argv.slice(2));

  const config = loadConfig();
  const store = await connect(config.mongoUri, config.mongoDb, config.mongoCredentials);
  try {
    const ctx = createContext(store, config);
    const holder = await findHolder(ctx, args.learner);

    if (args.inventory) {
      const rows = await inventory(ctx, holder);
      if (rows.length === 0) throw new Refusal(`nothing is held under ${holder.userId}; nothing was written.`);
      print(inventoryLines(holder, rows));
      return;
    }

    print(exportedLines(holder, await exportToFile(ctx, holder, args.out as string)));
  } finally {
    await store.close();
  }
}

main().catch((error: unknown) => {
  // A refusal says why. Anything else is an error of the task or the database, and its message is the
  // driver's or the system's, which name no learner's text.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
