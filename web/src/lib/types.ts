/**
 * The API's shapes, as the web app consumes them.
 *
 * Hand-written rather than shared with the api package: the two are deployed independently and
 * versioned by the HTTP contract, and a compile-time coupling between them would be a lie about
 * how they actually relate. `docs/api/endpoints.md` is the contract these follow.
 */

import type { DeclaredTopic, TopicSummary } from './topics';

export interface Learner {
  learnerId: string;
  subject: string;
  email?: string;
  displayName?: string;
}

/** The learner's folders, and which skills show in the menu (ADR-0021). Always complete when read. */
export interface MenuFolder {
  folderId: string;
  name: string;
}

export interface MenuPlacement {
  packId: string;
  folderId: string | null;
  hidden: boolean;
}

export interface LearnerMenu {
  folders: MenuFolder[];
  /** One per started skill, in the learner's order. */
  placements: MenuPlacement[];
}

export interface Enrollment {
  packId: string;
  currentBlockId?: string;
  currentLessonOrder: number;
}

export interface Framework {
  id: string;
  levels: string[];
}

/** A surface this app can render for a pack. The api validates against the same closed set. */
export type PackSurface = 'lessons' | 'reading' | 'drills:terms' | 'drills:word-order' | 'quiz' | 'progress';

/**
 * How a pack asks to be presented. Declared by the pack, resolved here.
 *
 * `palette` and `icon` are keys into this app's registries, deliberately not enums in the api — an
 * unrecognised one falls back rather than failing a publish. See `lib/pack-scope.ts`.
 */
export interface PackPresentation {
  palette?: string;
  icon?: string;
  tagline?: string;
  surfaces?: PackSurface[];
}

/**
 * A skill is written in one language (ADR-0026): every text field here is one string. The api reads
 * packs stored in the older per-language shape into this one, so the viewer never sees it.
 */
/** A kind of mistake a correction names, declared under an error family (ADR-0036 §1). */
export interface FineCategory {
  id: string;
  name: string;
  rule: string;
  example?: { wrong: string; right: string };
}

export interface Pack {
  packId: string;
  title: string;
  description?: string;
  contentLanguage: string;
  translationLanguage: string;
  goal?: string;
  framework: Framework;
  errorCategories: { id: string; label?: string; group?: string; fine?: FineCategory[] }[];
  presentation?: PackPresentation;
  /** How the skill's cards are answered (ADR-0027). Absent means typed. */
  flashcards?: { grading?: CardGrading; topics?: DeclaredTopic[] };
  /** The exam the skill prepares for, as its author declared it: the parts, their minutes and, on a keyed part, a pass mark (US-0037). */
  practiceExam?: PracticeExamDeclaration;
}

export type PracticeExamKind = 'keyed-reading' | 'keyed-listening' | 'written' | 'spoken';

/** A skill's practice exam as declared. A pass mark is on a keyed part only, and is the author's own estimate. */
export interface PracticeExamDeclaration {
  /** Where the parts were read from. */
  source: string;
  parts: { kind: PracticeExamKind; minutes: number; tasks: number; passMark?: number }[];
}

export interface Block {
  blockId: string;
  packId: string;
  order: number;
  slug: string;
  title: string;
  level?: string;
  theme?: string;
  focus?: string[];
  milestone?: string;
  lessonCount: number;
}

export interface BlockProgress {
  lessonCount: number;
  completed: number;
  correctedOrders: number[];
  pendingOrders: number[];
  nextLessonOrder: number | null;
  complete: boolean;
}

export interface DeckSummary {
  total: number;
  stage1Cleared: number;
  stage2Unlocked: number;
  mastered: number;
  inProgress: number;
}

// --- lesson sections -------------------------------------------------------

export interface SectionBase {
  id: string;
  title?: string;
  instruction?: string;
}
export type Section =
  | (SectionBase & { kind: 'text'; body: string })
  | (SectionBase & { kind: 'rules'; body: string })
  | (SectionBase & { kind: 'vocabulary'; items: { term: string; translation: string; example?: string }[] })
  | (SectionBase & { kind: 'questions'; items: { ref: string; prompt: string }[] })
  | (SectionBase & { kind: 'speak'; prompt: string; minSentences?: number; requirements?: string[] })
  | (SectionBase & { kind: 'write'; prompt: string; minSentences?: number; requirements?: string[] })
  | (SectionBase & { kind: 'listening'; prompt: string; sources?: { title: string; note?: string }[] })
  | (SectionBase & { kind: 'dictation'; prompt?: string; sentences: string[] })
  | (SectionBase & {
      kind: 'exercise';
      prompt?: string;
      items: { ref: string; prompt: string }[];
      answers?: { ref: string; answer: string }[];
    });

export interface LessonSummary {
  lessonId: string;
  blockId: string;
  packId: string;
  order: number;
  title: string;
  level?: string;
  estimatedMinutes?: number;
  focus?: string;
}

export interface Lesson extends LessonSummary {
  sections: Section[];
}

// --- reading ---------------------------------------------------------------

/**
 * An article in the learner's own library (ADR-0017).
 *
 * `language` is the variant they are being *shown* — the api resolves it, so the list and the
 * article itself cannot disagree — and `inRequestedLanguage` is false when a `?language=` was asked
 * for that the article has no variant in, and the api fell back to the one the pack teaches.
 */
export interface ArticleSummary {
  articleId: string;
  packId: string;
  slug: string;
  labels: string[];
  source?: { url?: string; site?: string; author?: string; publishedAt?: string };
  estimatedMinutes?: number;
  /** The book this is a chapter of, with its place in it and its topic (US-0034). Absent for an article in none. */
  book?: string;
  order?: number;
  topic?: string;
  addedAt: string;
  /** Null means unread. */
  readAt: string | null;
  language: string;
  title: string;
  summary?: string;
  inRequestedLanguage: boolean;
  languages: string[];
  /** `listen` for a text meant for the ear (US-0029). Absent on an api that predates it. */
  mode?: 'read' | 'listen';
  /** A listening text's audio: `preparing` until it arrives, then `ready` (US-0028). Absent for a reading text. */
  audio?: 'preparing' | 'ready';
}

/** A question loaded with an article; answers to it carry its id (ADR-0035 §1). */
export interface ArticleQuestion {
  id: string;
  prompt: string;
  /** A length the learner is asked to reach. Guidance only. */
  minWords?: number;
}

/** The article with the markdown of the resolved variant, and the questions that come with it. */
export interface Article extends ArticleSummary {
  body: string;
  questions: ArticleQuestion[];
  /** True while a listening text is kept back: its text and summary are not in the payload until asked for (US-0029). */
  textWithheld?: boolean;
  /** A listening text's keyed questions: the learner's own block and items, answered as drills are (US-0029). */
  listening?: { blockId: string; itemIds: string[] };
}

export interface LabelFacet {
  label: string;
  total: number;
  unread: number;
}

export interface SourceFacet {
  site: string;
  total: number;
  unread: number;
}

export interface ReadingCounts {
  total: number;
  unread: number;
}

/** What a skill's progress says of its library: the counts, and how many of the texts are for listening (US-0026). */
export interface PackReadingCounts extends ReadingCounts {
  listening?: number;
}

export interface Library {
  articles: ArticleSummary[];
  /** Every label in the library, not merely the filtered subset — a filter must show its way out. */
  labels: LabelFacet[];
  /** Every publication in the library, on the same terms as the labels. */
  sources: SourceFacet[];
  counts: ReadingCounts;
}

// --- usage -----------------------------------------------------------------

/** The learner's own ISO week of model spend, `GET /api/v1/me/usage` (ADR-0035 §7). */
export interface WeekUsage {
  week: string;
  from: string;
  /** The week's end — and the moment the next one starts, when held-back work is let through. */
  to: string;
  /** At list price. */
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  audioSeconds: number;
  /** `null` when no weekly limit is configured. */
  limitUsd: number | null;
  /** True once the cost is past the limit; at the limit is not past it. */
  overLimit: boolean;
}

// --- the coaching loop -----------------------------------------------------

export interface Submission {
  submissionId: string;
  learnerId: string;
  packId: string;
  blockId: string;
  lessonId: string;
  answers: { ref: string; text: string }[];
  speakingNote?: string;
  status: 'pending' | 'corrected';
  createdAt: string;
  correctedAt?: string;
}

/**
 * A learner's written answers to an article's questions, handed in together (ADR-0035 §1).
 *
 * It has no block and no lesson; each answer's `ref` is the id of the question it answers.
 * What it waits on is on the `HandIn`, not here.
 */
export interface HandInSubmission {
  submissionId: string;
  packId: string;
  source: { kind: 'article'; id: string };
  answers: { ref: string; text: string }[];
  status: 'pending' | 'corrected';
  createdAt: string;
  correctedAt?: string;
}

export interface HandIn {
  submission: HandInSubmission;
  /** Null while the answers wait. */
  correction: Correction | null;
  /** True while it is pending and the learner is past the weekly model limit (ADR-0035 §7). */
  waitsForWeeklyLimit: boolean;
}

export interface Correction {
  correctionId: string;
  submissionId: string;
  items: { original: string; corrected: string; categories: string[]; explanation?: string }[];
  categoryTally: Record<string, number>;
  ratings?: { fluency?: number; accuracy?: number; courage?: number };
  note?: string;
  at: string;
}

/**
 * A recorded spoken answer, as its learner reads it (ADR-0035 §4, §9).
 *
 * The audio is never in this payload: it is fetched on request from `/recordings/:id/audio`, and only
 * while `audioKept`. The transcript, the correction and the reply are each null until the worker has
 * posted them; the recording is `analysed` once the reply is.
 */
export interface Recording {
  recordingId: string;
  prompt: { kind: 'lesson'; lessonId: string; sectionId: string } | { kind: 'article'; articleId: string; questionId: string };
  status: 'pending' | 'analysed';
  mediaType: string;
  bytes: number;
  durationSeconds: number;
  createdAt: string;
  analysedAt: string | null;
  /** False once the audio is deleted. */
  audioKept: boolean;
  /** When the audio will be deleted, while it is kept. */
  keptUntil: string | null;
  audioDeletedAt: string | null;
  /** True while it is pending and the learner is past the weekly model limit (ADR-0035 §7). */
  waitsForWeeklyLimit: boolean;
  transcript: { text: string; at: string } | null;
  correction: SpokenCorrection | null;
  /**
   * `hasAudio` is false for a reply posted as text alone (no speech service); `audioKept` is whether its
   * audio can be played now, so it is false too once the recording's audio is deleted.
   */
  reply: {
    text: string;
    hasAudio: boolean;
    mediaType: string | null;
    durationSeconds: number | null;
    at: string;
    audioKept: boolean;
  } | null;
}

/** A spoken restart or filler: kept as said and counted nowhere (ADR-0036 §9). It names no category. */
export interface Slip {
  original: string;
  explanation?: string;
}

/** What a transcript's correction holds: the mistakes, which are counted, and the slips, which are not. */
export interface SpokenCorrection {
  correctionId: string;
  items: Correction['items'];
  slips: Slip[];
  categoryTally: Record<string, number>;
  ratings?: Correction['ratings'];
  note?: string;
  at: string;
}

export type ErrorStatus = 'new' | 'recurring' | 'improving' | 'mastered';

export interface ErrorLogEntry {
  category: string;
  examples: { wrong: string; right: string; at: string }[];
  count: number;
  firstSeen: string;
  lastSeen: string;
  cleanBlocks: number;
  status: ErrorStatus;
}

// --- drills ----------------------------------------------------------------

export type Stage = 1 | 2;

export interface DrillProgress {
  stage: Stage;
  streak: number;
  stage1Cleared: boolean;
  stage2Cleared: boolean;
  mastered: boolean;
  attempts: number;
  correct: number;
}

export interface McqOption {
  ref: string;
  text: string;
}

export type DrillPrompt =
  // `hint` is the card's cue, masked wherever it would give the answer away; `group` its section.
  | { kind: 'term'; stage: Stage; prompt: string; hint?: string; group?: string }
  | { kind: 'word-order'; stage: Stage; prompt: string; bank: string[]; leadCue?: string; tip?: string }
  // No answer key here on purpose: the browser learns which option is right only after the learner
  // has committed to one. See ADR-0014.
  | { kind: 'mcq'; stage: Stage; prompt: string; options: McqOption[]; choose: number; multiple: boolean };

export interface DueItem {
  drillItemId: string;
  stage: Stage;
  prompt: DrillPrompt;
  progress: DrillProgress;
  /** The back of the card — only in learn mode, which the learner asked for (ADR-0027). */
  card?: CardFace;
}

/** How a skill's cards are answered (ADR-0027). Absent on the manifest means typed. */
export type CardGrading = 'typed' | 'self';

/** Practise asks; learn shows. Learn records nothing (ADR-0027). */
export type DeckMode = 'practice' | 'learn';

/** The back of a card: a reveal's answer, or learn mode's. */
export interface CardFace {
  /** The answer for the stage asked — the meaning in direction 1, the term in direction 2. */
  expected: string;
  hint?: string;
  group?: string;
  example?: string;
  details?: TermDetails;
}

/** `POST /drills/:id/reveal` — the back of a card on a self-graded skill. Records nothing. */
export interface RevealResult extends CardFace {
  drillItemId: string;
  stage: Stage;
}

/** A word the learner added themselves — a `term` item they own (ADR-0012). */
/** What a word's card can carry beyond the pair that is practised (ADR-0023). Shown, never graded. */
export interface TermDetails {
  partOfSpeech?: string;
  forms?: { label: string; value: string }[];
  exampleTranslation?: string;
  synonyms?: string[];
  antonyms?: string[];
  note?: string;
  /** "Map onto what you know" (ADR-0027). */
  analogy?: string;
  /** A snippet, rendered monospace. */
  code?: string;
  /** Where in the guide the card came from. */
  source?: string;
}

export interface LearnerTerm {
  drillItemId: string;
  blockId: string;
  packId: string;
  payload: {
    kind: 'term';
    term: string;
    translation: string;
    example?: string;
    hint?: string;
    group?: string;
    details?: TermDetails;
  };
}

/** What a coach proposed for a word the learner asked to have filled in. */
export interface TermSuggestion {
  translation: string;
  example?: string;
  hint?: string;
  /** The topic a coach suggests the word belongs in (ADR-0031). */
  group?: string;
  details?: TermDetails;
}

export type TermRequestStatus = 'requested' | 'suggested' | 'added' | 'discarded';

/** A word the learner asked to have filled in, and where it has got to (ADR-0023). */
export interface TermRequest {
  requestId: string;
  packId: string;
  blockId: string;
  term: string;
  status: TermRequestStatus;
  suggestion?: TermSuggestion;
  requestedAt: string;
  suggestedAt?: string;
  resolvedAt?: string;
  drillItemId?: string;
}

/** A field the learner can leave off the card; the translation is not one. */
export type OptionalTermField = 'example' | 'hint' | 'group' | keyof TermDetails;

export interface DeckPage {
  items: DueItem[];
  /** The chosen topic's counts when there is one, the deck's otherwise. */
  summary: DeckSummary;
  /** The whole deck's topics, whichever is chosen (ADR-0031). Empty when its cards have none. */
  topics: TopicSummary[];
  /** The topic the deck opened on because the chapter the learner is on leads it (US-0030). */
  openedOn?: string;
  /** The topic listed first because that chapter is on it, whether or not the deck opened on it. */
  leading?: string;
}

export interface AttemptResult {
  drillItemId: string;
  correct: boolean;
  overridden: boolean;
  /** The verdict is the learner's own, given after turning the card over (ADR-0027). */
  selfGraded?: boolean;
  expected: string;
  acceptedAlso?: string[];
  /** The whole card, once answered — a `term` item only (ADR-0023). */
  example?: string;
  details?: TermDetails;
  marks?: boolean[];
  otherValidOrder?: boolean;
  alternative?: string;
  tip?: string;
  progress: DrillProgress;
}

// --- quiz sittings ---------------------------------------------------------

export type QuizMode = 'practice' | 'exam';

export interface QuizAnswer {
  drillItemId: string;
  chosen: string[];
  correct: boolean;
  categories: string[];
  at: string;
}

export interface QuizSession {
  sessionId: string;
  packId: string;
  blockId: string;
  mode: QuizMode;
  itemIds: string[];
  answers: QuizAnswer[];
  limitSeconds?: number;
  startedAt: string;
  finishedAt?: string;
}

export interface QuizScore {
  asked: number;
  answered: number;
  correct: number;
  accuracy: number | null;
}

export interface CategoryBreakdown {
  category: string;
  asked: number;
  correct: number;
  accuracy: number;
}

export interface QuizSessionView {
  session: QuizSession;
  score: QuizScore;
  current: { drillItemId: string; prompt: DrillPrompt; index: number } | null;
}

/** The verdict for one answer. Null in exam mode — it arrives with the results instead. */
export interface QuizAnswerResult {
  correct: boolean;
  expected: string;
  correctRefs: string[];
  explanation?: string;
  distractors?: { ref: string; why: string }[];
  sourceRefs?: string[];
}

/**
 * The verdict on a listening question answered through the drills (US-0026): a keyed `mcq` attempt, which
 * carries the key and why once the learner has committed to an answer, and not before.
 */
export interface McqAttemptResult extends AttemptResult {
  correctRefs: string[];
  explanation?: string;
  distractors?: { ref: string; why: string }[];
  sourceRefs?: string[];
}

export interface QuizAnswerOutcome {
  session: QuizSessionView;
  result: QuizAnswerResult | null;
}

export interface QuizReviewItem {
  drillItemId: string;
  stem: string;
  options: McqOption[];
  chosen: string[];
  correctRefs: string[];
  correct: boolean;
  explanation: string;
  distractors?: { ref: string; why: string }[];
  categories: string[];
  sourceRefs?: string[];
}

export interface QuizResults {
  session: QuizSession;
  score: QuizScore;
  byCategory: CategoryBreakdown[];
  complete: boolean;
  review: QuizReviewItem[];
}

// --- composed responses ----------------------------------------------------

export interface PackProgress {
  pack: Pack;
  currentBlock: Block | null;
  blockProgress: BlockProgress | null;
  blocks: { block: Block; progress: BlockProgress }[];
  /** `topics` are the current block's deck's — the one the Flashcards tab opens (ADR-0031). */
  decks: { terms: DeckSummary; wordOrder: DeckSummary; quiz: DeckSummary; fix: DeckSummary; topics: TopicSummary[] };
  reading: PackReadingCounts;
  /** Words this learner asked to have filled in: waiting on a coach, and waiting on them (ADR-0023). */
  wordRequests: { waiting: number; ready: number };
  quiz: { byCategory: CategoryBreakdown[]; sessions: number; score: QuizScore };
  errorLog: {
    entries: ErrorLogEntry[];
    redrill: string[];
    retire: string[];
    top: ErrorLogEntry[];
    /** The skill's fine categories the learner has, and where each stands (ADR-0036 §6). */
    fine: FineCategoryReading[];
  };
}

// --- the portable archive --------------------------------------------------

/** The sections an archive is reported in, in the order the report lists them. */
export const ARCHIVE_SECTIONS = [
  'enrollments',
  'drillState',
  'ownTerms',
  'attempts',
  'submissions',
  'corrections',
  'errorLog',
  'blockReviews',
  'quizSessions',
  'articles',
] as const;

export type ArchiveSection = (typeof ARCHIVE_SECTIONS)[number];

export interface ArchiveSectionReport {
  applied: number;
  unchanged: number;
  unresolved: number;
}

export interface ArchiveImportReport {
  dryRun: boolean;
  archive: { version: number; exportedAt: string; generator?: string };
  packs: { packId: string; archived: number; live: number | null }[];
  sections: Record<ArchiveSection, ArchiveSectionReport>;
  examples: { section: ArchiveSection; ref: string; why: string }[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// --- fine categories (ADR-0036) --------------------------------------------

export type FineCategoryStatus = 'open' | 'practising' | 'resting' | 'closed';

/** One of a learner's fine categories: where it stands, and what is left before it moves on. */
export interface FineCategoryReading {
  packId: string;
  familyId: string;
  fineCategory: string;
  name: string;
  status: FineCategoryStatus;
  /** Right drill answers in a row, and the distinct days among them. */
  run: number;
  daysRight: number;
  /** Corrected pieces long enough, without it, since it began Resting. */
  cleanPieces: number;
  since: string;
  /** A family's implied other: where a mistake that fits no declared category is filed. */
  implied: boolean;
  /** How many times it was named, and when last; 0 and null when never logged. */
  count: number;
  lastSeen: string | null;
  /** The skill's numbers: what the counts above are counting towards. */
  closing: { run: number; days: number; cleanPieces: number; minWords: number };
}

// --- today's drills (ADR-0036 §4, §7) ----------------------------------------

/** The four forms of a drill that fixes one mistake. */
export type FixForm = 'gap' | 'choose' | 'order' | 'rewrite';

/** What the learner is shown of a `fix` drill. The key, the variants and the reason stay on the server. */
export interface FixDrillPrompt {
  kind: 'fix';
  stage: Stage;
  form: FixForm;
  prompt: string;
  fineCategory: string;
  /** `choose`: the options, in a fixed shuffled order. */
  options?: string[];
  /** `order`: the words, in a fixed shuffled order. */
  bank?: string[];
}

export interface TodaysDrillCategory {
  packId: string;
  familyId: string;
  fineCategory: string;
  name: string;
  status: 'open' | 'practising';
}

export interface TodaysDrill {
  drillItemId: string;
  stage: 1;
  prompt: FixDrillPrompt;
  category: TodaysDrillCategory;
}

export interface TodaysDrillsReading {
  items: TodaysDrill[];
  /** How many were due, of which `items` is the first twenty. */
  due: number;
}

/** The verdict on a `fix` drill: the shared one, with the line of why and where the mistake came from. */
export interface FixAttemptResult extends AttemptResult {
  explanation?: string;
  fineCategory?: string;
  source?: { original: string; corrected: string };
}

// --- books -----------------------------------------------------------------

/** One chapter of a book, `GET /api/v1/packs/:packId/books/:book` (US-0034). */
export interface BookChapter {
  articleId: string;
  slug: string;
  order: number;
  /** The chapter's title in the resolved language. */
  title: string;
  topic: string | null;
  /** How many words its list holds. */
  wordCount: number;
  /** Null means unread. */
  readAt: string | null;
}

export interface BookView {
  packId: string;
  book: string;
  /** In the order of the book. */
  chapters: BookChapter[];
  /** The chapter the learner is on; null once every chapter is read and none is set. */
  current: string | null;
  /** True when the learner set it; false when it is the first unread, derived. */
  currentSet: boolean;
  counts: { total: number; unread: number };
}

/**
 * What adding a chapter's words answers, `POST /api/v1/reading/:articleId/words` (US-0032): the word
 * requests made now (each says its deck), how many that is, how many words were skipped because they
 * were in the deck or already requested, and how many new ones were left over the fifty a call asks for.
 */
export interface ChapterWordsResult {
  requests: { requestId: string; blockId: string; term: string }[];
  made: number;
  skipped: number;
  remaining: number;
}

// --- a practice exam sitting (US-0036, US-0035) ----------------------------

export type ExamPartStatus = 'not-started' | 'open' | 'closed' | 'not-taken';

/** A keyed task as shown: its question and options, never its key. */
export interface ExamKeyedTask {
  taskId: string;
  /** A listening task's text; the tasks of one text share it. */
  articleId?: string;
  stem: string;
  options: McqOption[];
  choose: number;
  multiple: boolean;
  answered: boolean;
  chosen: string[] | null;
}

/** A written or spoken task: the question of an article to answer in writing or by speaking. */
export interface ExamPromptTask {
  taskId: string;
  articleId: string;
  questionId: string;
  prompt: string;
  minWords?: number;
  answered: boolean;
  submissionId?: string;
  recordingId?: string;
}

export interface ExamPart {
  /** From 1, in the order sat. */
  part: number;
  kind: PracticeExamKind;
  minutes: number;
  taskCount: number;
  status: ExamPartStatus;
  startedAt: string | null;
  deadline: string | null;
  secondsLeft: number;
  /** Only once the part has been started. */
  tasks?: (ExamKeyedTask | ExamPromptTask)[];
}

/** The sitting as the runtime reads it, with its own clock in `now`. */
export interface ExamSitting {
  practiceExamId: string;
  packId: string;
  source: string;
  createdAt: string;
  now: string;
  parts: ExamPart[];
  current: number | null;
  next: number | null;
  finished: boolean;
}

export interface ExamSittingSummary {
  practiceExamId: string;
  packId: string;
  createdAt: string;
  parts: { part: number; kind: PracticeExamKind; status: ExamPartStatus }[];
  finished: boolean;
}

export interface ExamKeyedTaskResult {
  taskId: string;
  articleId?: string;
  stem: string;
  options: McqOption[];
  chosen: string[];
  answered: boolean;
  correct: boolean;
  correctRefs: string[];
  explanation: string;
  distractors?: { ref: string; why: string }[];
  categories: string[];
}

export interface ExamKeyedPartResult {
  asked: number;
  answered: number;
  correct: number;
  /** Correct as a share of the tasks asked: 0 to 1. */
  share: number;
  /** The skill author's estimate of the mark; not the exam's own. */
  passMark: number;
  reachesPassMark: boolean;
  tasks: ExamKeyedTaskResult[];
}

export interface ExamPromptTaskResult {
  taskId: string;
  articleId: string;
  questionId: string;
  prompt: string;
  status: 'unanswered' | 'waiting' | 'corrected';
  waitsForWeeklyLimit: boolean;
  submissionId?: string;
  recordingId?: string;
  correction: {
    correctionId: string;
    items: Correction['items'];
    slips?: Slip[];
    categoryTally: Record<string, number>;
    note?: string;
    at: string;
  } | null;
}

export interface ExamPartResult {
  part: number;
  kind: PracticeExamKind;
  status: ExamPartStatus;
  keyed?: ExamKeyedPartResult;
  prompts?: {
    tasks: ExamPromptTaskResult[];
    unanswered: number;
    waiting: number;
    corrected: number;
    mistakesByCategory: Record<string, number>;
  };
}

export interface ExamResult {
  practiceExamId: string;
  packId: string;
  source: string;
  now: string;
  finished: boolean;
  passMarkNote: string;
  parts: ExamPartResult[];
}
