/**
 * A skill's practice exam (US-0037) is published with its manifest and read back with it.
 *
 * The rules are pinned in `tests/unit/practice-exam.test.ts`. What is pinned here is the loading:
 * the exam is stored with the pack and a learner and a coach both read it in the order declared, a
 * republish without it takes it away, a publish that breaks a rule is refused with the part and the
 * field named, and a pack that never had one is read exactly as before.
 *
 * Every figure here is invented (ADR-0006); none of it describes a real exam.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, createHarness, mongoAvailable, TEST_PACK, type Harness } from './helpers.js';

const available = await mongoAvailable();
const describeIfMongo = available ? describe : describe.skip;

const practiceExam = {
  source: 'invented for the tests',
  parts: [
    { kind: 'keyed-reading', minutes: 30, tasks: 12, passMark: 0.6 },
    { kind: 'keyed-listening', minutes: 20, tasks: 8, passMark: 0.5 },
    { kind: 'written', minutes: 45, tasks: 2 },
    { kind: 'spoken', minutes: 10, tasks: 3 },
  ],
};

describeIfMongo('a skill that declares a practice exam', () => {
  let harness: Harness;

  const publish = (payload: Record<string, unknown>) =>
    harness.app.inject({ method: 'POST', url: '/coach/v1/packs', headers: auth('coach-token'), payload });
  const read = async (token: string, url: string) =>
    (await harness.app.inject({ method: 'GET', url, headers: auth(token) })).json().pack;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(async () => {
    await harness.reset();
  });

  it('stores it with the pack and serves it, parts in the order declared, to a learner and to a coach', async () => {
    const response = await publish({ ...TEST_PACK, practiceExam });
    expect(response.statusCode).toBe(200);
    expect(response.json().pack.practiceExam).toEqual(practiceExam);

    expect((await read('learner-token', `/api/v1/packs/${TEST_PACK.packId}`)).practiceExam).toEqual(practiceExam);

    const listed = (await harness.app.inject({ method: 'GET', url: '/coach/v1/packs', headers: auth('coach-token') }))
      .json()
      .packs.find((entry: { packId: string }) => entry.packId === TEST_PACK.packId);
    expect(listed.practiceExam.parts.map((part: { kind: string }) => part.kind)).toEqual([
      'keyed-reading',
      'keyed-listening',
      'written',
      'spoken',
    ]);
  });

  it('accepts a skill with no practice exam unchanged, and says nothing of one', async () => {
    const response = await publish(TEST_PACK);
    expect(response.statusCode).toBe(200);
    expect(response.json().pack).not.toHaveProperty('practiceExam');
    expect(await read('learner-token', `/api/v1/packs/${TEST_PACK.packId}`)).not.toHaveProperty('practiceExam');
  });

  it('takes the exam away when the next publish leaves it out', async () => {
    await publish({ ...TEST_PACK, practiceExam });
    await publish(TEST_PACK);
    expect(await read('learner-token', `/api/v1/packs/${TEST_PACK.packId}`)).not.toHaveProperty('practiceExam');
  });

  it('refuses an exam that breaks a rule, naming the part and the field, and keeps what was published', async () => {
    await publish(TEST_PACK);
    const response = await publish({
      ...TEST_PACK,
      practiceExam: { ...practiceExam, parts: [{ kind: 'written', minutes: 45, tasks: 2, passMark: 0.5 }] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details).toEqual([
      {
        path: 'practiceExam.parts.0.passMark',
        message: 'part 1 (written): passMark is not allowed on a written part, which no key marks',
      },
    ]);
    expect(await read('learner-token', `/api/v1/packs/${TEST_PACK.packId}`)).not.toHaveProperty('practiceExam');
  });
});
