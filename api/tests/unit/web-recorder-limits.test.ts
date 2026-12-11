/**
 * The learner web's recorder holds its own copy of what a recording may be (US-0024, ADR-0035 §4):
 * the page refuses a take before the upload, so its limits must be the api's. The web image is built
 * from `web/` alone, so a web test cannot read `api/`; this one lives where the whole repository is
 * checked out (the `tests` job of `dod.yml`) and fails when the two drift.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_RECORDING_BYTES,
  MAX_RECORDING_SECONDS,
  RECORDING_MEDIA_TYPES,
  RETENTION_DAYS,
} from '../../src/domain/recordings.js';

const web = readFileSync(join(process.cwd(), '..', 'web', 'src', 'lib', 'recorder.ts'), 'utf8');

/** The array literal a web constant is declared with, read as strings. */
function listOf(name: string): string[] {
  const match = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(web);
  expect(match, `${name} in web/src/lib/recorder.ts`).not.toBeNull();
  return [...(match?.[1] ?? '').matchAll(/'([^']+)'/g)].map((entry) => entry[1] as string);
}

describe("the web recorder's copy of the recording limits", () => {
  it('is ten megabytes, five minutes and thirty days, as the api holds them', () => {
    expect(web).toContain(`MAX_RECORDING_BYTES = ${MAX_RECORDING_BYTES / (1024 * 1024)} * 1024 * 1024`);
    expect(web).toContain(`MAX_RECORDING_SECONDS = ${MAX_RECORDING_SECONDS}`);
    expect(web).toContain(`RETENTION_DAYS = ${RETENTION_DAYS}`);
  });

  it('accepts the media types the api accepts, and asks the browser only for ones it accepts', () => {
    expect(listOf('ACCEPTED_MEDIA_TYPES')).toEqual([...RECORDING_MEDIA_TYPES]);
    for (const type of listOf('PREFERRED_MEDIA_TYPES')) {
      expect(RECORDING_MEDIA_TYPES as readonly string[]).toContain(type.split(';')[0]);
    }
  });
});
