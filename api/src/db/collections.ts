/**
 * Collection names, stored document shapes, and typed accessors.
 *
 * Documents use application-generated string `_id`s rather than ObjectIds, so an identifier that
 * appears in a URL is the same string that is stored — nothing to convert, nothing to leak.
 *
 * With no schema enforcement in the storage layer (ADR-0003), the guarantee that these shapes hold
 * comes from every write passing through a service that validated against `domain/schemas.ts`.
 */

import type { Collection, Db, ObjectId } from 'mongodb';
import type {
  Article,
  BookState,
  Attempt,
  Block,
  BlockReview,
  Correction,
  DrillItem,
  Enrollment,
  ErrorLogEntry,
  FixPayload,
  Learner,
  Lesson,
  PackManifest,
  QuizSession,
  ReadingState,
  Submission,
  SubmissionSource,
} from '../domain/types.js';
import type { DrillProgress } from '../domain/drill-progress.js';
import type { DrillRequestStatus, Mistake } from '../domain/drill-request.js';
import type { FineCategoryState } from '../domain/fine-category-state.js';
import type { TermRequestStatus, TermSuggestion } from '../domain/term-request.js';
import type { RecordingPrompt, RecordingStatus } from '../domain/recordings.js';
import type { SittingPart } from '../domain/practice-exam-sitting.js';

export const COLLECTIONS = {
  packs: 'packs',
  blocks: 'blocks',
  lessons: 'lessons',
  drillItems: 'drillItems',
  learners: 'learners',
  enrollments: 'enrollments',
  drillState: 'drillState',
  attempts: 'attempts',
  submissions: 'submissions',
  corrections: 'corrections',
  errorLog: 'errorLog',
  fineCategoryState: 'fineCategoryState',
  blockReviews: 'blockReviews',
  quizSessions: 'quizSessions',
  articles: 'articles',
  readingState: 'readingState',
  bookState: 'bookState',
  termRequests: 'termRequests',
  drillRequests: 'drillRequests',
  drillDisputes: 'drillDisputes',
  usage: 'usage',
  recordings: 'recordings',
  listeningAudio: 'listeningAudio',
  practiceExams: 'practiceExams',
  auditEvents: 'auditEvents',
} as const;

export type PackDoc = PackManifest & { _id: string; createdAt: Date; updatedAt: Date };
export type BlockDoc = Omit<Block, 'blockId'> & { _id: string };
export type LessonDoc = Omit<Lesson, 'lessonId'> & { _id: string };
export type DrillItemDoc = Omit<DrillItem, 'drillItemId'> & { _id: string };
export type LearnerDoc = Omit<Learner, 'learnerId'> & { _id: string };
export type EnrollmentDoc = Enrollment & { _id: string };
export type AttemptDoc = Attempt & { _id: string };
/** A submission stored before `source` existed has none, and is a lesson's — `toSubmission` says so. */
export type SubmissionDoc = Omit<Submission, 'submissionId' | 'source'> & { _id: string; source?: SubmissionSource };
export type CorrectionDoc = Omit<Correction, 'correctionId'> & { _id: string };
export type ErrorLogDoc = ErrorLogEntry & { _id: string };
/**
 * Where one fine category stands for one learner (ADR-0036 §6): per learner, pack and fine category,
 * written by `services/fine-categories.ts` and nowhere else. `familyId` is kept so a read need not
 * open the manifest to place it under its family.
 */
export type FineCategoryStateDoc = FineCategoryState & {
  _id: string;
  learnerId: string;
  packId: string;
  fineCategory: string;
  familyId: string;
  /**
   * When a correction last named it: where the answers that count toward Open and Practising begin.
   * What the state is worked out again from when a drill is disputed (`replayDrillAnswers`). Absent on
   * a state written before it was kept, which then reads from `since`.
   */
  openedAt?: Date;
  updatedAt: Date;
  /** Counts writes. A write names the revision it read, so two at once cannot both win (`services/fine-categories.ts`). */
  rev: number;
};
export type BlockReviewDoc = BlockReview & { _id: string };
/** A sitting is an event, so its id is random. What it *scored* is derived, never stored. */
export type QuizSessionDoc = Omit<QuizSession, 'sessionId'> & { _id: string };
export type ArticleDoc = Omit<Article, 'articleId'> & { _id: string };
/** Per learner, per article. Present means read — there is no "unread" row to write (ADR-0017). */
export type ReadingStateDoc = ReadingState & { _id: string };
/** Per learner, per book: the chapter they set as the one they are on (US-0034). */
export type BookStateDoc = BookState & { _id: string };

/**
 * A learner's request to have a word filled in, and what a coach suggested for it (ADR-0023).
 * Private to the learner; the coach sees the word and the languages, never who asked.
 */
export interface TermRequestDoc {
  _id: string;
  learnerId: string;
  packId: string;
  /** The deck the word joins once accepted. */
  blockId: string;
  term: string;
  status: TermRequestStatus;
  suggestion?: TermSuggestion;
  requestedAt: Date;
  suggestedAt?: Date;
  /** When it was added or discarded. */
  resolvedAt?: Date;
  /** The word it became, once added. */
  drillItemId?: string;
  /**
   * The topic of the chapter the word came from (US-0032): the accepted word is filed under it. The
   * learner's own, so it is never in what a coach reads.
   */
  topic?: string;
}

/**
 * A request for drills for one learner's fine category, queued by the runtime from a correction and
 * answered by the worker or a coach (ADR-0036 §5). The learner is kept here and never leaves: what the
 * queue hands out is read through `services/drill-requests.ts`, which names no one.
 */
export interface DrillRequestDoc {
  _id: string;
  learnerId: string;
  packId: string;
  fineCategory: string;
  familyId: string;
  status: DrillRequestStatus;
  /** The mistake the first drill is made from. */
  mistake: Mistake;
  requestedAt: Date;
  answeredAt?: Date;
}

/**
 * A learner's dispute of one drill's key (ADR-0036 §8). One per learner and drill: the drill is
 * withdrawn from the moment it is filed. `_id` is random and is what a coach reads it by, because a
 * drill's own id carries a tag derived from its owner. The drill is kept as it was disputed, so the
 * coach can read the key after a republish has swept the drill away.
 */
export interface DrillDisputeDoc {
  _id: string;
  learnerId: string;
  drillItemId: string;
  packId: string;
  fineCategory: string;
  familyId?: string;
  reason: string;
  drill: Pick<FixPayload, 'form' | 'prompt' | 'options' | 'parts' | 'key' | 'variants' | 'why'>;
  at: Date;
}

/**
 * What one post from the worker cost (ADR-0035 §7): evidence, appended and never edited. A week's
 * figure is added up from these when it is read — there is no counter to drift.
 *
 * Filed against the learner the queue item belongs to and the ISO week it was posted in. It never
 * goes back to the worker, and a learner reads only the sum of their own.
 */
export interface UsageDoc {
  _id: string;
  learnerId: string;
  /** `2026-W50`. */
  week: string;
  at: Date;
  model: string;
  inputTokens: number;
  outputTokens: number;
  audioSeconds: number;
  costUsd: number;
  /** The post it came with: a word suggestion, the correction of a submission or of a recording, or a recording's transcript or reply. */
  source: {
    kind: 'term-suggestion' | 'correction' | 'drills' | 'transcript' | 'reply' | 'listening-audio';
    id: string;
  };
}

/** Per learner, per drill item: the spaced-repetition state. */
export type DrillStateDoc = DrillProgress & {
  _id: string;
  learnerId: string;
  drillItemId: string;
  packId: string;
  blockId: string;
  updatedAt: Date;
};

/**
 * A learner's recorded answer to a speaking prompt (ADR-0035 §4, §9). The audio is not here: it is a
 * file in the `recordings` GridFS bucket, `fileId`, and `audioKept` says whether it is still there. The prompt's words are copied at the time, so a republish does not change what was asked.
 */
export interface RecordingDoc {
  _id: string;
  learnerId: string;
  packId: string;
  prompt: RecordingPrompt;
  promptText: string;
  requirements?: string[];
  fileId: ObjectId;
  mediaType: string;
  bytes: number;
  durationSeconds: number;
  status: RecordingStatus;
  createdAt: Date;
  /** Set when the recording is analysed; the thirty days run from it (ADR-0035 §9). */
  analysedAt?: Date;
  audioKept: boolean;
  audioDeletedAt?: Date;
  /** What was said, as posted (ADR-0035 §4 step 2). Set once; a second post is a conflict. */
  transcript?: { text: string; at: Date };
  /**
   * When its transcript was corrected (step 3). The correction itself is a document of `corrections`
   * keyed, as a submission's is, by this recording's id, so one rule — one correction, the first —
   * holds for both.
   */
  correctedAt?: Date;
  /**
   * The short reply (step 4): its text, and its audio, a file in the `recordings` bucket that is
   * deleted with the recording's own. A reply posted as text alone (no speech service, US-0020 AC-2)
   * has no file, and so none of the four audio fields. Posting it finishes the analysis.
   */
  reply?: RecordingReply;
}

/** A recording's reply as stored: with its audio's four fields, or without any of them. */
export interface RecordingReply {
  text: string;
  fileId?: ObjectId;
  mediaType?: string;
  bytes?: number;
  durationSeconds?: number;
  at: Date;
}

/**
 * One request for the audio of a listening text (US-0028, ADR-0035 §1). Its id is random and opaque: the
 * queue hands it to the worker, so it is derived from neither the learner nor the article. The audio is a
 * file in the `listening-audio` GridFS bucket, `fileId`, once `status` is `ready`.
 *
 * `pending` waits for audio; `receiving` has been claimed by the post that is writing it; `ready` holds it.
 * An article holds at most one `ready` document — the arrival of newer audio replaces it — and the
 * wording's digest, with the article, is unique, which is what makes a re-load ask once.
 */
export interface ListeningAudioDoc {
  _id: string;
  learnerId: string;
  packId: string;
  articleId: string;
  /** Digest of the wording and its language (`domain/listening-audio.ts`). */
  digest: string;
  /** What is to be spoken, copied at the time, and its language. */
  text: string;
  language: string;
  status: 'pending' | 'receiving' | 'ready';
  createdAt: Date;
  fileId?: ObjectId;
  mediaType?: string;
  bytes?: number;
  storedAt?: Date;
}

/**
 * A sitting of a practice exam (US-0036): the draw, the answers and the clock, and nothing else. There is
 * no score here and no field a score could be read from: what a part came to is worked out from the
 * draw and the answers every time it is read (`domain/practice-exam-sitting.ts`). The id is random.
 */
export interface PracticeExamDoc {
  _id: string;
  learnerId: string;
  packId: string;
  /** Where the declared parts were read from, copied from the manifest at the start. */
  source: string;
  createdAt: Date;
  /** In the order sat. Each part holds its own declaration as it was when the sitting began. */
  parts: SittingPart[];
  /**
   * Set while the sitting may be under way, so that a learner holds at most one such sitting of a skill:
   * a unique index on it is what makes two starts at once leave one. It is a lock and says nothing of the
   * learner: it is cleared, when the next start finds the sitting over (`sittingOver`), and until then may
   * outlast the sitting, so nothing reads it as a state.
   */
  underway?: true;
}

/** Append-only. Bounded by a TTL index rather than by pruning logic (ADR-0003). */
export interface AuditEventDoc {
  _id: string;
  at: Date;
  actor: { subject: string; kind: 'user' | 'client'; roles: string[] };
  action: string;
  resource: string;
  meta?: Record<string, unknown>;
}

export interface Collections {
  packs: Collection<PackDoc>;
  blocks: Collection<BlockDoc>;
  lessons: Collection<LessonDoc>;
  drillItems: Collection<DrillItemDoc>;
  learners: Collection<LearnerDoc>;
  enrollments: Collection<EnrollmentDoc>;
  drillState: Collection<DrillStateDoc>;
  attempts: Collection<AttemptDoc>;
  submissions: Collection<SubmissionDoc>;
  corrections: Collection<CorrectionDoc>;
  errorLog: Collection<ErrorLogDoc>;
  fineCategoryState: Collection<FineCategoryStateDoc>;
  blockReviews: Collection<BlockReviewDoc>;
  quizSessions: Collection<QuizSessionDoc>;
  articles: Collection<ArticleDoc>;
  readingState: Collection<ReadingStateDoc>;
  bookState: Collection<BookStateDoc>;
  termRequests: Collection<TermRequestDoc>;
  drillRequests: Collection<DrillRequestDoc>;
  drillDisputes: Collection<DrillDisputeDoc>;
  usage: Collection<UsageDoc>;
  recordings: Collection<RecordingDoc>;
  listeningAudio: Collection<ListeningAudioDoc>;
  practiceExams: Collection<PracticeExamDoc>;
  auditEvents: Collection<AuditEventDoc>;
}

/**
 * Strip `_id` from a document about to be used as a replacement.
 *
 * `replaceOne` refuses a replacement that restates `_id` — the filter already fixes it, and on an
 * upsert MongoDB takes the `_id` from the filter. Doing this through one helper keeps every call
 * site honest about which value is authoritative.
 */
export function withoutId<T extends { _id: string }>(doc: T): Omit<T, '_id'> {
  const { _id: _ignored, ...rest } = doc;
  return rest;
}

export function collections(db: Db): Collections {
  return {
    packs: db.collection<PackDoc>(COLLECTIONS.packs),
    blocks: db.collection<BlockDoc>(COLLECTIONS.blocks),
    lessons: db.collection<LessonDoc>(COLLECTIONS.lessons),
    drillItems: db.collection<DrillItemDoc>(COLLECTIONS.drillItems),
    learners: db.collection<LearnerDoc>(COLLECTIONS.learners),
    enrollments: db.collection<EnrollmentDoc>(COLLECTIONS.enrollments),
    drillState: db.collection<DrillStateDoc>(COLLECTIONS.drillState),
    attempts: db.collection<AttemptDoc>(COLLECTIONS.attempts),
    submissions: db.collection<SubmissionDoc>(COLLECTIONS.submissions),
    corrections: db.collection<CorrectionDoc>(COLLECTIONS.corrections),
    errorLog: db.collection<ErrorLogDoc>(COLLECTIONS.errorLog),
    fineCategoryState: db.collection<FineCategoryStateDoc>(COLLECTIONS.fineCategoryState),
    blockReviews: db.collection<BlockReviewDoc>(COLLECTIONS.blockReviews),
    quizSessions: db.collection<QuizSessionDoc>(COLLECTIONS.quizSessions),
    articles: db.collection<ArticleDoc>(COLLECTIONS.articles),
    readingState: db.collection<ReadingStateDoc>(COLLECTIONS.readingState),
    bookState: db.collection<BookStateDoc>(COLLECTIONS.bookState),
    termRequests: db.collection<TermRequestDoc>(COLLECTIONS.termRequests),
    drillRequests: db.collection<DrillRequestDoc>(COLLECTIONS.drillRequests),
    drillDisputes: db.collection<DrillDisputeDoc>(COLLECTIONS.drillDisputes),
    usage: db.collection<UsageDoc>(COLLECTIONS.usage),
    recordings: db.collection<RecordingDoc>(COLLECTIONS.recordings),
    listeningAudio: db.collection<ListeningAudioDoc>(COLLECTIONS.listeningAudio),
    practiceExams: db.collection<PracticeExamDoc>(COLLECTIONS.practiceExams),
    auditEvents: db.collection<AuditEventDoc>(COLLECTIONS.auditEvents),
  };
}
