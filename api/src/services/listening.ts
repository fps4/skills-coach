/**
 * The keyed questions of a listening article (US-0029, ADR-0035 §1).
 *
 * A listening article's questions are `mcq` items in the learner's own block for the skill (ADR-0015),
 * so the learner answers them through `POST /api/v1/drills/:id/attempts` and a wrong answer is graded
 * by the key and written to the error log by the same code as any keyed answer (ADR-0014). The article
 * keeps the payloads it was loaded with, so an archive carries them and a re-load can tell what changed;
 * the items are derived from them and filed here.
 *
 * An item's id is its block's id and the digest of its stem — no owner tag of its own, because the block's
 * already names the learner and an archive re-derives it the same way (`services/archive.ts`). A question
 * reloaded with the same stem is the same item, its key replaced and its progress kept; one the load no
 * longer carries is removed with its progress.
 */

import { conflict, invalid } from '../http/errors.js';
import { contentDigest } from '../domain/portable.js';
import { LISTENING_BLOCK, listeningOnLoad, undeclaredCategories } from '../domain/listening.js';
import type { ArticleInput } from '../domain/schemas.js';
import type { McqPayload, PackManifest } from '../domain/types.js';
import type { BlockDoc, DrillItemDoc } from '../db/collections.js';
import { blockIdFor, drillIdWithDigest, type ServiceContext } from './context.js';

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number }).code === 11000;

/** The learner's listening block in a skill. */
export const listeningBlockId = (packId: string, learnerId: string): string =>
  blockIdFor(packId, LISTENING_BLOCK.order, learnerId);

/** The id of the item a question is filed as. */
export const listeningItemId = (packId: string, learnerId: string, payload: McqPayload): string =>
  drillIdWithDigest(listeningBlockId(packId, learnerId), contentDigest(payload));

/**
 * Refuse a load whose questions name a category the skill does not declare, naming each and listing
 * what is declared. The same refusal, in the same words, as publishing a block (`content.ts`): a
 * category is how a wrong answer reaches the error log, so a typo would break it without a sound.
 */
export function assertCategoriesDeclared(pack: Pick<PackManifest, 'errorCategories'>, articles: ArticleInput[]): void {
  const declared = pack.errorCategories.map((category) => category.id);
  const unknown = undeclaredCategories(
    articles.flatMap((article) => article.listeningQuestions ?? []),
    declared,
  );
  if (unknown.length > 0) {
    throw conflict(
      `question categories the pack does not declare: ${unknown.join(', ')} — declared: ${[...declared].sort().join(', ')}`,
    );
  }
}

/** What an article keeps of its listening side, as stored. */
export interface StoredListening {
  mode?: 'listen';
  listeningQuestions?: McqPayload[];
}

/** The learner's own block for the skill's listening questions, created when the first arrive. */
async function ensureListeningBlock(ctx: ServiceContext, learnerId: string, packId: string): Promise<string> {
  const blockId = listeningBlockId(packId, learnerId);
  const doc: Omit<BlockDoc, '_id'> = {
    packId,
    order: LISTENING_BLOCK.order,
    slug: LISTENING_BLOCK.slug,
    title: LISTENING_BLOCK.title,
    status: 'draft',
    version: 1,
    lessonCount: 0,
    learnerId,
  };
  try {
    await ctx.store.collections.blocks.updateOne({ _id: blockId }, { $setOnInsert: doc }, { upsert: true });
  } catch (error) {
    // Another load created it between the read and the write; it is the same block.
    if (!isDuplicateKey(error)) throw error;
  }
  return blockId;
}

/** File the questions as the learner's own items; one already there is kept, with its key replaced. */
export async function fileQuestions(
  ctx: ServiceContext,
  packId: string,
  learnerId: string,
  questions: McqPayload[],
): Promise<string[]> {
  if (questions.length === 0) return [];
  const c = ctx.store.collections;
  const blockId = await ensureListeningBlock(ctx, learnerId, packId);
  const ids: string[] = [];
  for (const payload of questions) {
    const _id = listeningItemId(packId, learnerId, payload);
    const insertOnly: Omit<DrillItemDoc, '_id' | 'payload'> = { packId, blockId, learnerId, origin: 'pack' };
    await c.drillItems
      .updateOne({ _id }, { $set: { payload }, $setOnInsert: insertOnly }, { upsert: true })
      .catch((error: unknown) => {
        // Two loads at once both inserted; the item is there, and the key of one stands.
        if (!isDuplicateKey(error)) throw error;
        return c.drillItems.updateOne({ _id }, { $set: { payload } });
      });
    ids.push(_id);
  }
  return ids;
}

/** Take items away, with the progress on them. The attempts already made stay, as history. */
export async function removeQuestions(ctx: ServiceContext, learnerId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const c = ctx.store.collections;
  await c.drillItems.deleteMany({ _id: { $in: ids }, learnerId });
  await c.drillState.deleteMany({ learnerId, drillItemId: { $in: ids } });
}

/**
 * What an article is left with by a load, with the questions filed and the ones it no longer carries
 * removed. Returns the fields the article's document holds, which are none for a reading article.
 */
export async function applyOnLoad(
  ctx: ServiceContext,
  packId: string,
  learnerId: string,
  parsed: Pick<ArticleInput, 'mode' | 'listeningQuestions'>,
  existing: StoredListening | null | undefined,
): Promise<StoredListening> {
  const before = existing?.listeningQuestions ?? [];
  const decided = listeningOnLoad({
    mode: parsed.mode,
    given: parsed.listeningQuestions,
    before: existing ? { mode: existing.mode ?? 'read', questions: before } : undefined,
  });
  if (!decided.ok) throw invalid(decided.message);

  const kept = await fileQuestions(ctx, packId, learnerId, decided.questions);
  const dropped = before
    .map((payload) => listeningItemId(packId, learnerId, payload))
    .filter((id) => !kept.includes(id));
  await removeQuestions(ctx, learnerId, dropped);

  return decided.mode === 'listen' ? { mode: 'listen', listeningQuestions: decided.questions } : {};
}

/** Remove the questions of an article that is taken out of the library. */
export async function removeFor(
  ctx: ServiceContext,
  packId: string,
  learnerId: string,
  stored: StoredListening,
): Promise<void> {
  await removeQuestions(
    ctx,
    learnerId,
    (stored.listeningQuestions ?? []).map((payload) => listeningItemId(packId, learnerId, payload)),
  );
}

/** What the learner is told of an article's questions: where they are answered, not the keys. */
export function listeningRefs(
  packId: string,
  learnerId: string,
  stored: StoredListening,
): { blockId: string; itemIds: string[] } | undefined {
  if (stored.mode !== 'listen') return undefined;
  return {
    blockId: listeningBlockId(packId, learnerId),
    itemIds: (stored.listeningQuestions ?? []).map((payload) => listeningItemId(packId, learnerId, payload)),
  };
}
