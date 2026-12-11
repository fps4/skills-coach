/**
 * Content: publishing packs and blocks, and reading them back.
 *
 * Publishing is **idempotent by construction** — deterministic ids (see `context.ts`) mean
 * republishing a block updates it in place rather than creating a second copy, and a drill item
 * whose text is unchanged keeps the learner progress attached to it.
 *
 * MongoDB without a replica set has no multi-document transaction (ADR-0003), so publish is written
 * to be *re-runnable* instead: it upserts everything, then removes what the new version no longer
 * contains. A publish interrupted halfway is fixed by publishing again.
 */

import type { Filter } from 'mongodb';
import { undeclaredTopics } from '../domain/topics.js';
import { fineCategoriesOf } from '../domain/fine-categories.js';
import { conflict, notFound } from '../http/errors.js';
import { packManifestSchema, publishBlockSchema } from '../domain/schemas.js';
import type { PackManifestInput, PublishBlockInput } from '../domain/schemas.js';
import type { Block, DrillItem, DrillKind, Lesson, PackManifest } from '../domain/types.js';
import { withoutId, type BlockDoc, type DrillItemDoc, type LessonDoc, type PackDoc } from '../db/collections.js';
import { usableAlternative } from '../domain/word-order.js';
import { termPayload } from '../domain/flashcards.js';
import { normalizeBlockText, normalizeLessonText, normalizePackText } from '../domain/pack-text.js';
import { blockIdFor, drillIdFor, lessonIdFor, type ServiceContext } from './context.js';
import { withheldQuestionIds } from './listening-audio.js';

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

// The read boundary for pack text (ADR-0026). A pack, block or lesson stored before a skill was
// written in one language still holds `{ nl, en }` where a string now goes; it is read as one string
// here, so nothing past this point ever sees the old shape. A republish writes the new one.
const toPack = (doc: PackDoc): PackManifest => {
  const { _id, createdAt: _c, updatedAt: _u, ...rest } = doc;
  return normalizePackText({ ...rest, packId: _id });
};
const toBlock = (doc: BlockDoc): Block => {
  const { _id, ...rest } = doc;
  return normalizeBlockText({ ...rest, blockId: _id });
};
const toLesson = (doc: LessonDoc): Lesson => {
  const { _id, ...rest } = doc;
  return normalizeLessonText({ ...rest, lessonId: _id });
};
const toDrillItem = (doc: DrillItemDoc): DrillItem => {
  const { _id, ...rest } = doc;
  return { ...rest, drillItemId: _id };
};

export async function listPacks(ctx: ServiceContext): Promise<PackManifest[]> {
  const docs = await ctx.store.collections.packs.find({}).sort({ _id: 1 }).toArray();
  return docs.map(toPack);
}

export async function getPack(ctx: ServiceContext, packId: string): Promise<PackManifest> {
  const doc = await ctx.store.collections.packs.findOne({ _id: packId });
  if (!doc) throw notFound(`pack ${packId}`);
  return toPack(doc);
}

export interface BlockQuery {
  /**
   * Whose blocks these are. The pack's own blocks are always included; this adds the ones written
   * for *this* learner. Omitting it yields pack content only — the same default as `listDrillItems`,
   * for the same reason: a coach-side caller that forgets a filter must not spill one learner's
   * material into another's surface (ADR-0015).
   */
  learnerId?: string;
  includeDrafts?: boolean;
}

export async function listBlocks(ctx: ServiceContext, packId: string, query: BlockQuery = {}): Promise<Block[]> {
  const filter: Record<string, unknown> = { packId };
  if (!query.includeDrafts) filter.status = 'published';
  filter.$or = query.learnerId
    ? [{ learnerId: { $exists: false } }, { learnerId: query.learnerId }]
    : [{ learnerId: { $exists: false } }];

  const docs = await ctx.store.collections.blocks.find(filter).sort({ order: 1 }).toArray();
  return docs.map(toBlock);
}

export async function getBlock(ctx: ServiceContext, blockId: string): Promise<Block> {
  const doc = await ctx.store.collections.blocks.findOne({ _id: blockId });
  if (!doc) throw notFound(`block ${blockId}`);
  return toBlock(doc);
}

/** A block is this learner's to read when the pack owns it, or when they do. */
export const blockVisibleTo = (block: Block, learnerId: string): boolean =>
  block.learnerId === undefined || block.learnerId === learnerId;

/**
 * A block, or a `404` if it belongs to somebody else.
 *
 * Ownership is checked on the way in, not only on the way out (ADR-0012 rule 4, ADR-0015): reading
 * another learner's material by guessing an id is a not-found, because whether it exists is not the
 * caller's business.
 */
export async function getBlockFor(ctx: ServiceContext, blockId: string, learnerId: string): Promise<Block> {
  const block = await getBlock(ctx, blockId);
  if (!blockVisibleTo(block, learnerId)) throw notFound(`block ${blockId}`);
  return block;
}

export async function listLessons(ctx: ServiceContext, blockId: string): Promise<Lesson[]> {
  const docs = await ctx.store.collections.lessons.find({ blockId }).sort({ order: 1 }).toArray();
  return docs.map(toLesson);
}

export async function getLesson(ctx: ServiceContext, lessonId: string): Promise<Lesson> {
  const doc = await ctx.store.collections.lessons.findOne({ _id: lessonId });
  if (!doc) throw notFound(`lesson ${lessonId}`);
  return toLesson(doc);
}

/** A lesson, gated on the block that holds it — a lesson has no owner of its own. */
export async function getLessonFor(ctx: ServiceContext, lessonId: string, learnerId: string): Promise<Lesson> {
  const lesson = await getLesson(ctx, lessonId);
  await getBlockFor(ctx, lesson.blockId, learnerId);
  return lesson;
}

/**
 * Query fragments for a drill item's provenance, tolerating documents written before `origin`
 * existed — back then only a learner's own words carried a `learnerId`, so the old field answers the
 * old question exactly. The runtime equivalent is `drillOrigin` in `domain/types.ts`; these are the
 * same rule expressed where Mongo can use it.
 *
 * Each contributes an `$or`, so a filter may spread one of them and no more.
 */
export const FROM_PACK: Filter<DrillItemDoc> = {
  $or: [{ origin: 'pack' }, { origin: { $exists: false }, learnerId: { $exists: false } }],
};

export const FROM_LEARNER: Filter<DrillItemDoc> = {
  $or: [{ origin: 'learner' }, { origin: { $exists: false }, learnerId: { $exists: true } }],
};

export interface DrillQuery {
  blockId?: string;
  packId?: string;
  lessonOrder?: number;
  kind?: DrillKind;
  /**
   * Whose deck this is. The pack's own items are always included; this adds the words *this* learner
   * added themselves. Omitting it yields published content only — which is what every coach-side
   * caller wants, and means a learner's own words cannot leak into one by forgetting a filter
   * (ADR-0012).
   *
   * Without a learner, "published" is decided by `origin`, not by the absence of a `learnerId`: the
   * published items of a block written for one learner carry that learner's id too (ADR-0015), and
   * the absence test hid the whole deck of every such block from the coach who wrote it.
   */
  learnerId?: string;
}

export async function listDrillItems(ctx: ServiceContext, query: DrillQuery): Promise<DrillItem[]> {
  const filter: Record<string, unknown> = {};
  if (query.blockId) filter.blockId = query.blockId;
  if (query.packId) filter.packId = query.packId;
  if (query.lessonOrder !== undefined) filter.lessonOrder = query.lessonOrder;
  if (query.kind) filter['payload.kind'] = query.kind;
  filter.$or = query.learnerId ? [{ learnerId: { $exists: false } }, { learnerId: query.learnerId }] : FROM_PACK.$or;

  const docs = await ctx.store.collections.drillItems.find(filter).sort({ lessonOrder: 1, _id: 1 }).toArray();
  // A listening question waits for its text's audio, wherever a learner meets drills (US-0028).
  const withheld = query.learnerId ? await withheldQuestionIds(ctx, query.learnerId) : new Set<string>();
  return docs.filter((doc) => !withheld.has(doc._id)).map(toDrillItem);
}

export async function getDrillItem(ctx: ServiceContext, drillItemId: string): Promise<DrillItem> {
  const doc = await ctx.store.collections.drillItems.findOne({ _id: drillItemId });
  if (!doc) throw notFound(`drill item ${drillItemId}`);
  return toDrillItem(doc);
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export async function upsertPack(ctx: ServiceContext, input: PackManifestInput): Promise<PackManifest> {
  const manifest = packManifestSchema.parse(input);
  const now = ctx.now();
  const existing = await ctx.store.collections.packs.findOne({ _id: manifest.packId });

  const { packId, ...rest } = manifest;
  const doc: PackDoc = {
    ...rest,
    packId,
    _id: packId,
    version: (existing?.version ?? 0) + 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  await ctx.store.collections.packs.replaceOne({ _id: packId }, withoutId(doc), { upsert: true });
  // A result names its skill, and the title may be what changed (ADR-0030).
  await ctx.search?.skillsChanged();
  return toPack(doc);
}

export interface PublishResult {
  block: Block;
  lessonsPublished: number;
  drillItemsPublished: number;
  /** Drill items the new version dropped. Their learner progress is removed with them. */
  drillItemsRemoved: number;
  lessonsRemoved: number;
  /** Alternative word orders ignored because they were not permutations of the same chunks. */
  ignoredAlternatives: number;
}

/**
 * Publish a block with its lessons and drill deck.
 *
 * Categories referenced by a block's `focus` are checked against the pack's declared vocabulary:
 * error categories are the join key for the whole adaptation loop, so a typo there would quietly
 * break re-drilling rather than fail loudly.
 */
export async function publishBlock(
  ctx: ServiceContext,
  packId: string,
  input: PublishBlockInput,
): Promise<PublishResult> {
  const parsed = publishBlockSchema.parse(input);
  const pack = await getPack(ctx, packId);
  const now = ctx.now();

  const known = new Set(pack.errorCategories.map((category) => category.id));
  const unknownFocus = (parsed.focus ?? []).filter(
    (entry) => entry.startsWith('category:') && !known.has(entry.slice(9)),
  );
  if (unknownFocus.length > 0) {
    throw conflict(`block focus references categories the pack does not declare: ${unknownFocus.join(', ')}`);
  }

  // A question's categories are the join key that makes a wrong answer reach the error log
  // (ADR-0014), so an invented one is the same silent break an invented correction category would
  // be — and it is rejected the same way, at the edge, with the declared list in the message.
  const unknownTags = [
    ...new Set(parsed.drillItems.flatMap((item) => (item.payload.kind === 'mcq' ? item.payload.categories : []))),
  ].filter((id) => !known.has(id));
  if (unknownTags.length > 0) {
    throw conflict(
      `question categories the pack does not declare: ${unknownTags.join(', ')} — declared: ${[...known].sort().join(', ')}`,
    );
  }

  // A drill names the fine category it is for, and a name the skill does not declare would leave it
  // filed under nothing (ADR-0036 §1): refused here, where the manifest is in hand.
  const fineIds = new Set(fineCategoriesOf(pack).map((fine) => fine.id));
  const unknownFine = [
    ...new Set(parsed.drillItems.flatMap((item) => (item.payload.kind === 'fix' ? [item.payload.fineCategory] : []))),
  ].filter((id) => !fineIds.has(id));
  if (unknownFine.length > 0) {
    throw conflict(
      `drill fine categories the skill does not declare: ${unknownFine.join(', ')} — declared: ${[...fineIds].sort().join(', ')}`,
    );
  }

  // A skill that declares its topics names every card's topic from that list (ADR-0032). A label
  // outside it is a typo that would quietly become a topic of its own, so it is refused the same way.
  const declaredTopics = pack.flashcards?.topics ?? [];
  const unknownTopics = undeclaredTopics(
    parsed.drillItems.map((item) => (item.payload.kind === 'term' ? item.payload.group : undefined)),
    declaredTopics,
  );
  if (unknownTopics.length > 0) {
    throw conflict(
      `card topics the skill does not declare: ${unknownTopics.join(', ')} — declared: ${declaredTopics.map((topic) => topic.id).join(', ')}`,
    );
  }

  // Position is (pack, owner, order): a pack-wide block 1 and one learner's block 1 are different
  // blocks, and two learners' block 1s are too.
  const owner = parsed.learnerId;
  const existing = await ctx.store.collections.blocks.findOne({
    packId,
    order: parsed.order,
    ...(owner ? { learnerId: owner } : { learnerId: { $exists: false } }),
  });

  // Reuse whatever id the block already has rather than recomputing it. Lesson, drill-item,
  // submission and review identifiers all hang off a block id, so minting a new one for a block
  // that exists would orphan every streak attached to it — including for blocks published before
  // ownership existed, which keep their unnamespaced ids forever (ADR-0015).
  const blockId = existing?._id ?? blockIdFor(packId, parsed.order, owner);

  // A slug change on an existing block would break inbound links for no benefit.
  if (existing && existing.slug !== parsed.slug) {
    throw conflict(
      `block ${parsed.order} already exists as "${existing.slug}"; publish it under that slug or archive it first`,
    );
  }

  const blockDoc: BlockDoc = {
    _id: blockId,
    packId,
    order: parsed.order,
    slug: parsed.slug,
    title: parsed.title,
    level: parsed.level,
    theme: parsed.theme,
    focus: parsed.focus,
    milestone: parsed.milestone,
    status: parsed.status,
    version: (existing?.version ?? 0) + 1,
    lessonCount: parsed.lessons.length,
    publishedAt: parsed.status === 'published' ? now : existing?.publishedAt,
    // Spread rather than assigned, so pack-wide blocks carry no key at all and the `$exists`
    // filters above and in `listBlocks` stay honest.
    ...(owner ? { learnerId: owner } : {}),
  };
  await ctx.store.collections.blocks.replaceOne({ _id: blockId }, withoutId(blockDoc), { upsert: true });

  // Lessons — upsert by deterministic id, then drop any the new version no longer defines.
  const lessonIds: string[] = [];
  for (const lesson of parsed.lessons) {
    const lessonId = lessonIdFor(blockId, lesson.order);
    lessonIds.push(lessonId);
    await ctx.store.collections.lessons.replaceOne({ _id: lessonId }, { ...lesson, blockId, packId }, { upsert: true });
  }
  const lessonsRemoved = await ctx.store.collections.lessons.deleteMany({ blockId, _id: { $nin: lessonIds } });

  // Drill items — same shape. Vocabulary sections also contribute term items, so a pack author
  // never has to write a word twice.
  const drillIds: string[] = [];
  let ignoredAlternatives = 0;

  for (const item of collectDrillItems(parsed)) {
    const drillItemId = drillIdFor(blockId, item.payload);
    if (drillIds.includes(drillItemId)) continue; // the same term listed twice in one block
    drillIds.push(drillItemId);
    // A malformed alternative order degrades the item to single-order rather than failing the
    // publish — but it is counted and reported, so an authoring typo is visible.
    if (item.payload.kind === 'word-order' && item.payload.partsAlt && !usableAlternative(item.payload)) {
      ignoredAlternatives += 1;
    }
    await ctx.store.collections.drillItems.replaceOne(
      { _id: drillItemId },
      {
        packId,
        blockId,
        lessonOrder: item.lessonOrder,
        payload: item.payload,
        origin: 'pack' as const,
        // An owned block's items are only ever this learner's to see, so visibility is stamped here
        // rather than resolved by joining back to the block on every deck read.
        ...(owner ? { learnerId: owner } : {}),
      },
      { upsert: true },
    );
  }

  // `origin` guards the sweep: a republish removes what the *pack* no longer defines, and a
  // learner's own words were never in the payload to begin with. Without it, every publish would
  // quietly delete them and the progress attached to them (ADR-0012).
  //
  // It is `origin` rather than `learnerId` because the two came apart once a whole block could
  // belong to one learner: an owned block's published items carry a `learnerId` and must still be
  // swept. The second branch reads documents written before `origin` existed, where `learnerId`
  // alone still answered the question (ADR-0015).
  const staleDrills = await ctx.store.collections.drillItems
    .find({ blockId, _id: { $nin: drillIds }, ...FROM_PACK })
    .project<{ _id: string }>({ _id: 1 })
    .toArray();
  if (staleDrills.length > 0) {
    const staleIds = staleDrills.map((doc) => doc._id);
    await ctx.store.collections.drillItems.deleteMany({ _id: { $in: staleIds } });
    // Progress on an item that no longer exists is meaningless; leaving it would inflate counts.
    await ctx.store.collections.drillState.deleteMany({ drillItemId: { $in: staleIds } });
  }

  // Searchable as soon as it is published — and gone from search as soon as it is not (ADR-0030).
  await ctx.search?.blockChanged(blockId);

  return {
    block: toBlock(blockDoc),
    lessonsPublished: lessonIds.length,
    drillItemsPublished: drillIds.length,
    drillItemsRemoved: staleDrills.length,
    lessonsRemoved: lessonsRemoved.deletedCount ?? 0,
    ignoredAlternatives,
  };
}

/** Explicit drill items, plus a term item for every vocabulary entry a lesson introduces. */
function collectDrillItems(parsed: PublishBlockInput): { lessonOrder?: number; payload: DrillItem['payload'] }[] {
  const items: { lessonOrder?: number; payload: DrillItem['payload'] }[] = [];

  for (const lesson of parsed.lessons) {
    for (const section of lesson.sections) {
      if (section.kind !== 'vocabulary') continue;
      for (const entry of section.items) {
        items.push({
          lessonOrder: lesson.order,
          payload: termPayload(entry),
        });
      }
    }
  }

  for (const item of parsed.drillItems) {
    items.push({ lessonOrder: item.lessonOrder, payload: item.payload });
  }

  return items;
}

export async function archiveBlock(ctx: ServiceContext, blockId: string): Promise<Block> {
  const result = await ctx.store.collections.blocks.findOneAndUpdate(
    { _id: blockId },
    { $set: { status: 'archived' as const } },
    { returnDocument: 'after' },
  );
  if (!result) throw notFound(`block ${blockId}`);
  await ctx.search?.blockChanged(blockId);
  return toBlock(result);
}
