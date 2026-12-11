/**
 * The learner's own view of where they are: position, decks, and the live error log.
 *
 * This is the artifact the source program maintained by hand across three markdown files. Here it
 * is derived on read from what actually happened, so it cannot fall out of date.
 */

import { blockProgress, type BlockProgress } from '../domain/progression.js';
import { redrillCategories, retireCategories, topRecurring } from '../domain/error-log.js';
import type { DeckSummary } from '../domain/drill-progress.js';
import type { TopicSummary } from '../domain/topics.js';
import type { ReadingCounts } from '../domain/reading.js';
import type { Block, ErrorLogEntry, PackManifest } from '../domain/types.js';
import { getBlockFor, getPack, listBlocks } from './content.js';
import { listErrorLog } from './corrections.js';
import { listFineCategoryStates, type FineCategoryReading } from './fine-categories.js';
import { deckSummary, topicSummaries } from './drills.js';
import { getEnrollment, listEnrollments } from './learners.js';
import { packBreakdown } from './quiz.js';
import { counts as readingCountsFor } from './reading.js';
import { blockSubmissionState } from './submissions.js';
import { countRequests } from './term-requests.js';
import type { CategoryBreakdown, QuizScore } from '../domain/quiz.js';
import type { ServiceContext } from './context.js';

export interface PackProgress {
  pack: PackManifest;
  currentBlock: Block | null;
  blockProgress: BlockProgress | null;
  blocks: { block: Block; progress: BlockProgress }[];
  decks: {
    terms: DeckSummary;
    wordOrder: DeckSummary;
    quiz: DeckSummary;
    /** The drills that fix a mistake, the learner's own: what the Today's drills tab is present on (ADR-0019, ADR-0036 §7). */
    fix: DeckSummary;
    /**
     * The topics of the deck the Flashcards tab opens — the current block's — each with its counts
     * (ADR-0031). Empty when that deck's cards have no topic, or there is no current block.
     */
    topics: TopicSummary[];
  };
  /** How much is in this learner's library and how much is unread — what the rail shows (ADR-0017). */
  reading: ReadingCounts;
  /** Words asked to be filled in: waiting on a coach, and ready for the learner to review (ADR-0023). */
  wordRequests: { waiting: number; ready: number };
  /** Per-category accuracy across every sitting. Advisory, derived on read (ADR-0014). */
  quiz: { byCategory: CategoryBreakdown[]; sessions: number; score: QuizScore };
  errorLog: {
    entries: ErrorLogEntry[];
    redrill: string[];
    retire: string[];
    top: ErrorLogEntry[];
    /**
     * Each of the learner's fine categories in this skill and where it stands (ADR-0036 §6), beside
     * the families above: a family's own entry is unchanged and still counts them all.
     */
    fine: FineCategoryReading[];
  };
}

export async function packProgress(ctx: ServiceContext, learnerId: string, packId: string): Promise<PackProgress> {
  const pack = await getPack(ctx, packId);
  // Scoped to this learner, or a pack whose blocks are all written for individuals reports no blocks
  // at all and the surface renders an empty pack (ADR-0015). This is the list the pack page actually
  // draws from — `listBlocks` on its own is not.
  const blocks = await listBlocks(ctx, packId, { learnerId });
  const enrollment = await getEnrollment(ctx, learnerId, packId);

  const perBlock: { block: Block; progress: BlockProgress }[] = [];
  for (const block of blocks) {
    const { correctedOrders, pendingOrders } = await blockSubmissionState(ctx, learnerId, block.blockId);
    perBlock.push({ block, progress: blockProgress(block.lessonCount, correctedOrders, pendingOrders) });
  }

  // The learner's current block, or — before they have started anything — the first published one.
  const current =
    perBlock.find((entry) => entry.block.blockId === enrollment?.currentBlockId) ??
    perBlock.find((entry) => !entry.progress.complete) ??
    perBlock[0] ??
    null;

  const entries = await listErrorLog(ctx, learnerId, packId);

  return {
    pack,
    currentBlock: current?.block ?? null,
    blockProgress: current?.progress ?? null,
    blocks: perBlock,
    decks: {
      terms: await deckSummary(ctx, learnerId, { packId, kind: 'term' }),
      wordOrder: await deckSummary(ctx, learnerId, { packId, kind: 'word-order' }),
      quiz: await deckSummary(ctx, learnerId, { packId, kind: 'mcq' }),
      fix: await deckSummary(ctx, learnerId, { packId, kind: 'fix' }),
      topics: current
        ? await topicSummaries(ctx, learnerId, { blockId: current.block.blockId }, pack.flashcards?.topics)
        : [],
    },
    reading: await readingCountsFor(ctx, learnerId, packId),
    wordRequests: await countRequests(ctx, learnerId, packId),
    quiz: await packBreakdown(ctx, learnerId, packId),
    errorLog: {
      entries,
      redrill: redrillCategories(entries),
      retire: retireCategories(entries),
      top: topRecurring(entries),
      fine: await listFineCategoryStates(ctx, learnerId, packId),
    },
  };
}

export interface LearnerOverview {
  packs: PackProgress[];
}

export async function overview(ctx: ServiceContext, learnerId: string): Promise<LearnerOverview> {
  const enrollments = await listEnrollments(ctx, learnerId);
  const packs: PackProgress[] = [];
  for (const enrollment of enrollments) {
    packs.push(await packProgress(ctx, learnerId, enrollment.packId));
  }
  return { packs };
}

/** Progress within one block, for the block page. */
export async function progressForBlock(ctx: ServiceContext, learnerId: string, blockId: string) {
  // Gated here as well as at the route: this already knows whose progress it is being asked for, so
  // it should not depend on a caller having checked ownership first.
  const block = await getBlockFor(ctx, blockId, learnerId);
  const { correctedOrders, pendingOrders } = await blockSubmissionState(ctx, learnerId, blockId);
  return {
    block,
    progress: blockProgress(block.lessonCount, correctedOrders, pendingOrders),
    decks: {
      terms: await deckSummary(ctx, learnerId, { blockId, kind: 'term' }),
      wordOrder: await deckSummary(ctx, learnerId, { blockId, kind: 'word-order' }),
      quiz: await deckSummary(ctx, learnerId, { blockId, kind: 'mcq' }),
    },
  };
}
