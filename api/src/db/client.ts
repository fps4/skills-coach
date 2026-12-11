/**
 * MongoDB connection and index management.
 *
 * There is no migration runner (ADR-0003): indexes are declared here and applied at boot.
 * `createIndex` is idempotent, so booting twice is harmless and a new index ships with the code
 * that needs it.
 */

import { MongoClient, type Db } from 'mongodb';
import type { MongoCredentials } from '../config.js';
import { COLLECTIONS, collections, type Collections } from './collections.js';

export interface Store {
  client: MongoClient;
  db: Db;
  collections: Collections;
  close(): Promise<void>;
}

export async function connect(uri: string, dbName: string, credentials?: MongoCredentials): Promise<Store> {
  const client = new MongoClient(uri, {
    // Fail fast on a wrong URI rather than hanging a request for the default 30 seconds.
    serverSelectionTimeoutMS: 5_000,
    // Credentials go through the driver rather than into the URI, so nothing has to be
    // percent-encoded and a password containing `@` or `#` cannot corrupt the connection string.
    ...(credentials
      ? { auth: { username: credentials.username, password: credentials.password }, authSource: credentials.authSource }
      : {}),
  });
  await client.connect();
  const db = client.db(dbName);
  return {
    client,
    db,
    collections: collections(db),
    close: () => client.close(),
  };
}

/**
 * Apply every index. Uniqueness here is doing real work: it is what makes republishing a block
 * idempotent, and what stops a learner accumulating duplicate drill state under a race.
 */
export async function ensureIndexes(db: Db, auditRetentionDays: number): Promise<void> {
  const c = collections(db);

  // A block's position is (pack, owner, order): a pack-wide block 1 and one learner's block 1 are
  // different blocks, and two learners' block 1s are too (ADR-0015). A missing `learnerId` indexes
  // as null, which is what lets the pack-wide and owned forms coexist under one unique key.
  //
  // Superseded `block_order_unique` on (packId, order). A key change cannot reuse a name, so the new
  // index goes up under a new one and the old is dropped — the only place this codebase does
  // anything a migration runner would, and it stays idempotent.
  await c.blocks.createIndex({ packId: 1, learnerId: 1, order: 1 }, { unique: true, name: 'block_position_unique' });
  await dropIfExists(c.blocks, 'block_order_unique');
  await c.blocks.createIndex({ packId: 1, status: 1 }, { name: 'block_by_status' });

  await c.lessons.createIndex({ blockId: 1, order: 1 }, { unique: true, name: 'lesson_order_unique' });
  await c.lessons.createIndex({ packId: 1 }, { name: 'lesson_by_pack' });

  await c.drillItems.createIndex({ blockId: 1, lessonOrder: 1 }, { name: 'drill_by_block_lesson' });
  await c.drillItems.createIndex({ packId: 1 }, { name: 'drill_by_pack' });
  // Sparse: an owner is carried by a learner's own words and by the content of a block written for
  // them, and pack-wide items still far outnumber both.
  await c.drillItems.createIndex({ learnerId: 1, blockId: 1 }, { sparse: true, name: 'drill_by_owner' });

  // The token's `sub` is the only identity we keep, so it must map to exactly one learner.
  await c.learners.createIndex({ subject: 1 }, { unique: true, name: 'learner_subject_unique' });

  await c.enrollments.createIndex({ learnerId: 1, packId: 1 }, { unique: true, name: 'enrollment_unique' });

  await c.drillState.createIndex({ learnerId: 1, drillItemId: 1 }, { unique: true, name: 'drill_state_unique' });
  await c.drillState.createIndex({ learnerId: 1, blockId: 1 }, { name: 'drill_state_by_block' });

  await c.attempts.createIndex({ learnerId: 1, at: -1 }, { name: 'attempt_by_learner' });
  await c.attempts.createIndex({ drillItemId: 1, at: -1 }, { name: 'attempt_by_item' });

  // The coach's work queue: pending submissions, oldest first.
  await c.submissions.createIndex({ status: 1, createdAt: 1 }, { name: 'submission_queue' });
  // The written-answer queue (ADR-0035 §1): pending answers to an article's questions, oldest first.
  await c.submissions.createIndex(
    { 'source.kind': 1, status: 1, createdAt: 1 },
    { name: 'submission_by_source_queue' },
  );
  await c.submissions.createIndex({ learnerId: 1, lessonId: 1 }, { name: 'submission_by_lesson' });
  await c.submissions.createIndex({ learnerId: 1, blockId: 1 }, { name: 'submission_by_block' });

  await c.corrections.createIndex({ submissionId: 1 }, { unique: true, name: 'correction_unique' });

  await c.errorLog.createIndex({ learnerId: 1, packId: 1, category: 1 }, { unique: true, name: 'error_log_unique' });

  await c.fineCategoryState.createIndex(
    { learnerId: 1, packId: 1, fineCategory: 1 },
    { unique: true, name: 'fine_category_state_unique' },
  );

  await c.blockReviews.createIndex({ blockId: 1, learnerId: 1 }, { unique: true, name: 'block_review_unique' });

  // A learner's sittings, newest first — what the results screen and the brief both read.
  await c.quizSessions.createIndex({ learnerId: 1, startedAt: -1 }, { name: 'quiz_by_learner' });
  await c.quizSessions.createIndex({ learnerId: 1, blockId: 1, startedAt: -1 }, { name: 'quiz_by_block' });

  // A learner's sittings of a practice exam, newest first (US-0036). Every read is scoped to one learner.
  await c.practiceExams.createIndex({ learnerId: 1, packId: 1, createdAt: -1 }, { name: 'practice_exam_by_learner' });
  // One sitting of a skill may be under way for a learner (US-0036): the store decides it, so two starts at once leave one.
  await c.practiceExams.createIndex(
    { learnerId: 1, packId: 1 },
    { unique: true, partialFilterExpression: { underway: true }, name: 'practice_exam_underway_unique' },
  );

  // A learner's library, newest first — the order the reading surface lists in. Every read of it is
  // already scoped to one learner, so the owner leads the key.
  await c.articles.createIndex({ learnerId: 1, packId: 1, addedAt: -1 }, { name: 'article_by_owner' });
  await c.articles.createIndex({ learnerId: 1, labels: 1 }, { name: 'article_by_label' });

  await c.readingState.createIndex({ learnerId: 1, articleId: 1 }, { unique: true, name: 'reading_state_unique' });
  await c.readingState.createIndex({ learnerId: 1, packId: 1 }, { name: 'reading_state_by_pack' });
  // A book is its chapters: the learner's articles that name it, read in order (US-0034).
  await c.articles.createIndex(
    { learnerId: 1, packId: 1, book: 1, order: 1 },
    { name: 'article_by_book', partialFilterExpression: { book: { $exists: true } } },
  );
  await c.bookState.createIndex({ learnerId: 1, packId: 1, book: 1 }, { unique: true, name: 'book_state_unique' });
  // Word requests (ADR-0023): the learner's list per deck, and the coach's queue oldest-first.
  await c.termRequests.createIndex({ learnerId: 1, blockId: 1, status: 1 }, { name: 'term_request_by_deck' });
  await c.termRequests.createIndex({ status: 1, requestedAt: 1 }, { name: 'term_request_queue' });

  // Drill requests (ADR-0036 §5): the queue, oldest first; and at most one request waiting per learner
  // and category, which is what keeps two corrections at once from asking twice.
  await c.drillRequests.createIndex({ status: 1, requestedAt: 1 }, { name: 'drill_request_queue' });
  await c.drillRequests.createIndex(
    { learnerId: 1, packId: 1, fineCategory: 1 },
    { unique: true, partialFilterExpression: { status: 'requested' }, name: 'drill_request_open_unique' },
  );

  // Disputed keys (ADR-0036 §8): one per learner and drill, which is what makes disputing twice one
  // dispute; and a skill's, newest first, for the coach's list and its share.
  await c.drillDisputes.createIndex({ learnerId: 1, drillItemId: 1 }, { unique: true, name: 'drill_dispute_unique' });
  await c.drillDisputes.createIndex({ packId: 1, at: -1 }, { name: 'drill_dispute_by_pack' });

  // Model spend (ADR-0035 §7): a learner's week is read to give them their figure and to decide
  // whether their items wait; a week across learners is read to find who is past the limit.
  await c.usage.createIndex({ learnerId: 1, week: 1 }, { name: 'usage_by_learner_week' });
  await c.usage.createIndex({ week: 1, learnerId: 1 }, { name: 'usage_by_week' });

  // Recordings (ADR-0035 §4, §9): the queue, oldest first; a learner's own; and the audio due for deletion.
  await c.recordings.createIndex({ status: 1, createdAt: 1 }, { name: 'recording_queue' });
  await c.recordings.createIndex({ learnerId: 1, createdAt: -1 }, { name: 'recording_by_learner' });
  await c.recordings.createIndex({ audioKept: 1, analysedAt: 1 }, { name: 'recording_audio_due' });

  // The audio of listening texts (US-0028): the queue, oldest first; an article's own; and one request
  // per article and wording, which is what makes a re-load with the same words ask once.
  await c.listeningAudio.createIndex({ status: 1, createdAt: 1 }, { name: 'listening_audio_queue' });
  await c.listeningAudio.createIndex({ articleId: 1, digest: 1 }, { unique: true, name: 'listening_audio_unique' });
  await c.listeningAudio.createIndex({ packId: 1 }, { name: 'listening_audio_by_pack' });

  // Retention rather than pruning logic — the whole point of the TTL index.
  await c.auditEvents.createIndex(
    { at: 1 },
    { name: 'audit_ttl', expireAfterSeconds: auditRetentionDays * 24 * 60 * 60 },
  );
  await c.auditEvents.createIndex({ 'actor.subject': 1, at: -1 }, { name: 'audit_by_actor' });
}

/**
 * Drop an index that a later version replaced, tolerating its absence.
 *
 * Booting a fresh database has nothing to drop, and booting an upgraded one drops it once — either
 * way this is safe to run on every start, which is what keeps `ensureIndexes` the whole of the
 * migration story.
 */
async function dropIfExists(
  collection: { indexExists(name: string): Promise<boolean>; dropIndex(name: string): Promise<unknown> },
  name: string,
): Promise<void> {
  if (await collection.indexExists(name).catch(() => false)) {
    await collection.dropIndex(name).catch(() => undefined);
  }
}

/** Drop everything. Test support only — never called by the application. */
export async function dropAll(db: Db): Promise<void> {
  for (const name of Object.values(COLLECTIONS)) {
    await db.collection(name).deleteMany({});
  }
  // The recordings' audio lives in GridFS, outside the list above.
  await db.collection('recordings.files').deleteMany({});
  await db.collection('recordings.chunks').deleteMany({});
  await db.collection('listening-audio.files').deleteMany({});
  await db.collection('listening-audio.chunks').deleteMany({});
}
