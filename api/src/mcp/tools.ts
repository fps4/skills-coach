/**
 * The coach surface as MCP tools.
 *
 * One entry per `/coach/v1` route, calling the **same service function** behind the same capability
 * (ADR-0010). This table is a second door onto the runtime, never a second implementation: if a rule
 * lives here and not in a service, the two transports have already diverged.
 *
 * There are deliberately **no learner tools**. A coach token carries neither `drill:practice` nor
 * `submission:write`, and the MCP must not become the way around that.
 *
 * Input schemas are the ones the HTTP routes validate with, reused verbatim and converted to JSON
 * Schema for the tool listing — so what a model is told to send and what the runtime accepts cannot
 * drift apart.
 */

import { z } from 'zod';

import type { RequestAuth } from '../auth/plugin.js';
import type { Capability } from '../auth/capabilities.js';
import { invalid } from '../http/errors.js';
import { postDrillsSchema } from '../domain/drill-request.js';
import {
  articleSchema,
  learnerProfileSchema,
  packManifestSchema,
  postBlockReviewSchema,
  postCorrectionSchema,
  postSpokenCorrectionSchema,
  postTranscriptSchema,
  publishBlockSchema,
  termSuggestionSchema,
} from '../domain/schemas.js';
import * as brief from '../services/brief.js';
import * as content from '../services/content.js';
import * as corrections from '../services/corrections.js';
import * as drillDisputes from '../services/drill-disputes.js';
import * as drillRequests from '../services/drill-requests.js';
import * as learners from '../services/learners.js';
import * as reading from '../services/reading.js';
import * as recordings from '../services/recordings.js';
import * as submissions from '../services/submissions.js';
import * as termRequests from '../services/term-requests.js';
import * as writtenAnswers from '../services/written-answers.js';
import type { ServiceContext } from '../services/context.js';

export interface AuditEntry {
  action: string;
  resource: string;
  meta?: Record<string, unknown>;
}

export interface ToolDef<Schema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  capability: Capability;
  input: Schema;
  /** Advertised to clients as a hint; the capability is what actually decides. */
  readOnly: boolean;
  run: (
    ctx: ServiceContext,
    args: z.infer<Schema>,
    auth: RequestAuth,
  ) => Promise<{ result: unknown; audit?: AuditEntry }>;
}

const empty = z.object({});
const blockRef = z.object({ blockId: z.string().min(1) });
/** A brief or review is *about* a learner; omitting the id is allowed when only one has evidence. */
const learnerScope = z.object({ blockId: z.string().min(1), learnerId: z.string().min(1).optional() });

function tool<Schema extends z.ZodTypeAny>(definition: ToolDef<Schema>): ToolDef {
  return definition as unknown as ToolDef;
}

export const TOOLS: ToolDef[] = [
  // --- reading --------------------------------------------------------------

  tool({
    name: 'list_packs',
    description: 'Every published pack with its manifest: framework, ramp dials and error categories.',
    capability: 'lesson:read',
    input: empty,
    readOnly: true,
    run: async (ctx) => ({ result: { packs: await content.listPacks(ctx) } }),
  }),

  tool({
    name: 'get_block',
    description:
      'One block with its lessons and its drill deck, as published. The deck is included because authoring the ' +
      'next block without seeing the questions already written is how a bank fills up with duplicates.',
    capability: 'lesson:read',
    input: blockRef,
    readOnly: true,
    // No `learnerId` on the drill query, so this returns pack content only — a learner's own words
    // are never on the coach surface (ADR-0012).
    run: async (ctx, { blockId }) => ({
      result: {
        block: await content.getBlock(ctx, blockId),
        lessons: await content.listLessons(ctx, blockId),
        drillItems: await content.listDrillItems(ctx, { blockId }),
      },
    }),
  }),

  tool({
    name: 'get_brief',
    description:
      'The brief for authoring the next block: who it is for and the world their lessons are written about, ' +
      'their error log and lesson record, the next rung on the ramp with its dials, the pack’s teaching ' +
      'method, the program goal, and what the last review asked for. Aggregation, not generation. Pass ' +
      '`blockId` for the block just finished, or `packId` and `learnerId` for a learner who has not ' +
      'finished one — which is how you get a brief for block 1.',
    // About a person, not about content — so the capability that means "may see work that is not
    // yours", never the one every learner holds.
    capability: 'submission:read-all',
    input: z
      .object({
        blockId: z.string().min(1).optional(),
        packId: z.string().min(1).optional(),
        learnerId: z.string().min(1).optional(),
      })
      .refine((value) => Boolean(value.blockId || value.packId), {
        message: 'pass blockId for the block just finished, or packId with learnerId for a first block',
      }),
    readOnly: true,
    run: async (ctx, { blockId, packId, learnerId }) => {
      if (blockId) {
        return { result: await brief.buildBrief(ctx, blockId, await brief.resolveLearnerId(ctx, blockId, learnerId)) };
      }
      // No block to infer a learner from, so this one has to be told who it is about.
      if (!learnerId) throw invalid('a first-block brief needs learnerId — list_learners has the ids');
      return { result: await brief.buildFirstBrief(ctx, packId as string, learnerId) };
    },
  }),

  tool({
    name: 'get_block_review',
    description: 'The review posted when a block was closed.',
    capability: 'submission:read-all',
    input: learnerScope,
    readOnly: true,
    run: async (ctx, { blockId, learnerId }) => ({
      result: {
        review: await brief.getBlockReview(ctx, blockId, await brief.resolveLearnerId(ctx, blockId, learnerId)),
      },
    }),
  }),

  tool({
    name: 'list_learners',
    description:
      'Learner ids and display names — the minimum needed to address a brief or a review to someone, plus ' +
      'whether each has a domain profile yet.',
    capability: 'submission:read-all',
    input: empty,
    readOnly: true,
    run: async (ctx) => ({ result: { learners: await learners.listLearnerSummaries(ctx) } }),
  }),

  tool({
    name: 'get_learner_profile',
    description:
      'The working world a learner’s blocks are written about: their domain, background, target role and ' +
      'register. What the pack’s method is to *how* a block is built, this is to what it is about.',
    capability: 'submission:read-all',
    input: z.object({ learnerId: z.string().min(1) }),
    readOnly: true,
    run: async (ctx, { learnerId }) => {
      const learner = await learners.getLearner(ctx, learnerId);
      return { result: { learnerId, displayName: learner.displayName, profile: learner.profile ?? null } };
    },
  }),

  tool({
    name: 'list_submissions',
    description: 'The work queue. Oldest first, so nothing starves.',
    capability: 'submission:read-all',
    input: z.object({
      status: z.enum(['pending', 'corrected']).optional(),
      packId: z.string().optional(),
      blockId: z.string().optional(),
      learnerId: z.string().optional(),
      limit: z.number().int().positive().max(200).optional(),
    }),
    readOnly: true,
    run: async (ctx, query) => ({ result: { submissions: await submissions.listSubmissions(ctx, query) } }),
  }),

  tool({
    name: 'get_submission',
    description: 'One submission with the lesson it answers, so the prompts sit alongside the answers.',
    capability: 'submission:read-all',
    input: z.object({ submissionId: z.string().min(1) }),
    readOnly: true,
    run: async (ctx, { submissionId }) => {
      const log = await submissions.sessionLog(ctx, submissionId);
      return { result: { ...log, lesson: await content.getLesson(ctx, submissions.lessonOf(log.submission)) } };
    },
  }),

  // --- writing --------------------------------------------------------------

  tool({
    name: 'upsert_pack',
    description:
      'Publish or update a pack manifest. Error category ids are the join key for the whole adaptation loop — ' +
      'adding one is safe, renaming one orphans every entry filed under the old id. A skill is written in one ' +
      'language: its title, description, goal, tagline and category labels are one string each, never one per ' +
      'language. A manifest may declare a practiceExam: a source and ordered parts, each a kind (keyed-reading, ' +
      'keyed-listening, written, spoken), minutes and tasks, and a passMark from 0 to 1 that only a keyed part has.',
    capability: 'pack:publish',
    input: z.object({ manifest: packManifestSchema }),
    readOnly: false,
    run: async (ctx, { manifest }) => {
      const pack = await content.upsertPack(ctx, manifest);
      return { result: { pack }, audit: { action: 'pack.upsert', resource: `pack/${pack.packId}` } };
    },
  }),

  tool({
    name: 'set_learner_profile',
    description:
      'Set the working world a learner’s blocks are written about — domain, background, target role, register. ' +
      'Replaces the profile wholesale. Write this before authoring their first block: it is where the subject ' +
      'matter comes from, now that a pack carries only the methodology.',
    // Not a new capability: this is authoring context, and it carries exactly the authority of
    // publishing the blocks written from it.
    capability: 'pack:publish',
    input: z.object({ learnerId: z.string().min(1), profile: learnerProfileSchema }),
    readOnly: false,
    run: async (ctx, { learnerId, profile }) => {
      const learner = await learners.setLearnerProfile(ctx, learnerId, profile);
      return {
        result: { learnerId, displayName: learner.displayName, profile: learner.profile },
        audit: { action: 'learner.profile.set', resource: `learner/${learnerId}` },
      };
    },
  }),

  tool({
    name: 'publish_block',
    description:
      'Publish a block with its lessons and drill deck. Idempotent: republishing updates in place, and a drill ' +
      'item whose text is unchanged keeps the learner progress attached to it. Name a `learnerId` on the block ' +
      'and only that learner sees it — which is how one pack serves several people, each with lessons written ' +
      'around their own work. Block and lesson titles are one string each, in the skill’s language. A `term` drill ' +
      'item is a flashcard: `term` (front) and `translation` (back — for a concept, its meaning in one sentence) are ' +
      'what gets practised; `hint` (a cue that does not give the answer away), `group` (the source’s section), ' +
      '`example`, and `details.analogy` (the idea in terms the learner already knows), `details.code` (a short ' +
      'snippet) and `details.source` (where in the source it came from) are shown. A flashcards-only skill gets one ' +
      'block with `lessons: []` and its cards in `drillItems`.',
    capability: 'pack:publish',
    input: z.object({ packId: z.string().min(1), block: publishBlockSchema }),
    readOnly: false,
    run: async (ctx, { packId, block }) => {
      const result = await content.publishBlock(ctx, packId, block);
      return {
        result,
        audit: {
          action: 'block.publish',
          resource: `block/${result.block.blockId}`,
          meta: {
            lessons: result.lessonsPublished,
            drillItems: result.drillItemsPublished,
            removed: result.drillItemsRemoved,
            ignoredAlternatives: result.ignoredAlternatives,
          },
        },
      };
    },
  }),

  tool({
    name: 'list_reading',
    description:
      'What reading material a learner already has in a pack: titles, labels, source and whether they have read it. ' +
      'Read this before loading more — the library is idempotent by slug, so knowing what is there is what keeps a ' +
      'second scrape of the same source from arriving as new material.',
    capability: 'submission:read-all',
    input: z.object({ packId: z.string().min(1), learnerId: z.string().min(1) }),
    readOnly: true,
    run: async (ctx, { packId, learnerId }) => ({
      result: { articles: await reading.listForCoach(ctx, packId, learnerId) },
    }),
  }),

  tool({
    name: 'upsert_reading',
    description:
      'Load reading articles into ONE learner’s library. Reading material is personalized: it is the learner’s own ' +
      'domain brought into the pack, and nobody else ever sees it. Each article carries one variant per language — ' +
      'it opens in the pack’s content language and links to the others, so an article with a single variant has ' +
      'nothing to compare with. Idempotent by slug: re-loading a slug replaces that article in place and leaves the learner’s read ' +
      'mark and its position in the library alone, which is how a translation gets corrected. An article that is a ' +
      'chapter of the learner’s textbook names its `book` (a slug) and its `order`, and may carry a `topic` and up to 200 `words`. Always carry ' +
      "`source.url` for material that is not yours. A text meant for the ear is `mode: 'listen'` with its keyed " +
      '`listeningQuestions` (mcq payloads whose categories the skill declares): the learner is not handed its text until they ask to show it.',
    capability: 'pack:publish',
    input: z.object({
      packId: z.string().min(1),
      learnerId: z.string().min(1),
      articles: z.array(articleSchema).min(1).max(50),
    }),
    readOnly: false,
    run: async (ctx, { packId, learnerId, articles }) => {
      const result = await reading.upsertArticles(ctx, packId, learnerId, articles);
      return {
        // Deliberately not the articles: the caller just sent them, and echoing forty translated
        // posts back through a tool result is tokens spent on nothing.
        result: {
          added: result.added,
          updated: result.updated,
          articleIds: result.articles.map((article) => article.articleId),
        },
        audit: {
          action: 'reading.upsert',
          resource: `pack/${packId}`,
          meta: { learnerId, added: result.added, updated: result.updated },
        },
      };
    },
  }),

  tool({
    name: 'remove_reading',
    description: 'Take an article out of a learner’s library, and the read mark with it.',
    capability: 'pack:publish',
    input: z.object({ articleId: z.string().min(1), learnerId: z.string().min(1) }),
    readOnly: false,
    run: async (ctx, { articleId, learnerId }) => {
      await reading.removeArticle(ctx, learnerId, articleId);
      return {
        result: { removed: articleId },
        audit: { action: 'reading.remove', resource: `article/${articleId}`, meta: { learnerId } },
      };
    },
  }),

  tool({
    name: 'archive_block',
    description: 'Take a block out of circulation without deleting what learners did in it.',
    capability: 'pack:publish',
    input: blockRef,
    readOnly: false,
    run: async (ctx, { blockId }) => ({
      result: { block: await content.archiveBlock(ctx, blockId) },
      audit: { action: 'block.archive', resource: `block/${blockId}` },
    }),
  }),

  tool({
    name: 'list_unfiled',
    description:
      'What was filed under a family’s other in a pack: each mistake with its original and corrected sentence and its ' +
      'family, and never whose it was. Read it to see whether a new fine category is warranted; the pack’s manifest is ' +
      'where one is declared.',
    capability: 'submission:read-all',
    input: z.object({ packId: z.string().min(1) }),
    readOnly: true,
    run: async (ctx, { packId }) => ({ result: { unfiled: await corrections.listUnfiled(ctx, packId) } }),
  }),

  tool({
    name: 'list_disputed_drills',
    description:
      'The drills a learner disputed in a pack, newest first: each with its form, prompt, key, variants and why, the ' +
      'learner’s reason and its fine category — and never whose it was. Also the share of the pack’s drills disputed ' +
      'out of those answered (`disputed`, `answered`, `share`): the test of whether generated keys can be trusted, ' +
      'and the reason to reopen the decision when it passes one in ten. A disputed drill is already withdrawn.',
    capability: 'submission:read-all',
    input: z.object({ packId: z.string().min(1), limit: z.number().int().positive().max(200).default(50) }),
    readOnly: true,
    run: async (ctx, { packId, limit }) => ({ result: await drillDisputes.listDisputedDrills(ctx, packId, { limit }) }),
  }),

  tool({
    name: 'post_correction',
    description:
      'Correct a submission. Supply judgement, not counters: name the categories each mistake belongs to and the ' +
      'runtime moves the counts and applies the status transitions. One item per mistake, not per sentence. Name a ' +
      'declared fine category, or a family’s other when none fits; a family id on a family that declares fine ' +
      'categories is filed under its other. An id the pack does not declare is refused.',
    capability: 'correction:write',
    input: z.object({ submissionId: z.string().min(1), correction: postCorrectionSchema }),
    readOnly: false,
    run: async (ctx, { submissionId, correction }) => {
      const result = await corrections.postCorrection(ctx, submissionId, correction);
      return {
        result,
        audit: {
          action: 'correction.post',
          resource: `submission/${submissionId}`,
          meta: { items: result.correction.items.length, categories: Object.keys(result.correction.categoryTally) },
        },
      };
    },
  }),

  tool({
    name: 'post_block_review',
    description:
      'Close a block. This is what makes a mistake retire: every category that did not appear earns a clean block, ' +
      'and two clean blocks means mastered. Skipping it means nothing ever retires.',
    capability: 'review:write',
    input: z.object({ blockId: z.string().min(1), learnerId: z.string().min(1), review: postBlockReviewSchema }),
    readOnly: false,
    run: async (ctx, { blockId, learnerId, review }) => {
      const result = await brief.postBlockReview(ctx, blockId, learnerId, review);
      return {
        result,
        audit: {
          action: 'block.review',
          resource: `block/${blockId}`,
          meta: { learnerId, transitioned: result.transitioned },
        },
      };
    },
  }),

  // --- word requests (ADR-0023) ---------------------------------------------

  tool({
    name: 'list_term_requests',
    description:
      'Words learners asked to have filled in, oldest first. Each carries the word, the language it is in and the ' +
      'language to write the translation and glosses in — and nothing about who asked. Fill each one in with ' +
      '`suggest_term`; the learner reviews every line before anything reaches their deck.',
    capability: 'term:suggest',
    input: z.object({
      status: z.enum(['requested', 'suggested']).default('requested'),
      limit: z.number().int().positive().max(200).default(50),
    }),
    readOnly: true,
    run: async (ctx, query) => ({ result: { requests: await termRequests.listQueue(ctx, query) } }),
  }),

  tool({
    name: 'suggest_term',
    description:
      'Propose the card for one requested word: the translation (what gets practised — give the common meanings, ' +
      'separated by "," or "/"), one natural example sentence in the word’s language, and details: part of speech, ' +
      'the forms a learner needs (article and plural for a noun; past tense and participle, with the auxiliary, for ' +
      'a verb) as labelled forms, the example’s translation, synonyms, antonyms and a short usage note. Write the ' +
      'labels, glosses and note in the translation language. When the request lists `topics`, put the id of the one ' +
      'the word belongs in under `group` (leave it out when none fits). Leave out anything you are not sure of — ' +
      'the learner can add it, but should never have to find and remove a wrong form. Replaces an earlier ' +
      'suggestion that has not been acted on.',
    capability: 'term:suggest',
    input: z.object({ requestId: z.string().min(1), suggestion: termSuggestionSchema }),
    readOnly: false,
    run: async (ctx, { requestId, suggestion }) => ({
      result: { request: await termRequests.suggest(ctx, requestId, suggestion) },
      audit: { action: 'term.suggest', resource: `term-request/${requestId}` },
    }),
  }),

  // --- written answers (ADR-0035 §1) ------------------------------------------

  tool({
    name: 'list_written_answers',
    description:
      'Written answers learners gave to the questions on an article, oldest first. Each carries the article’s text, ' +
      'the questions, the answers, the skill’s fine error categories and the learner’s domain profile — and ' +
      'nothing about who wrote it. Correct each with `post_written_answer_correction`, naming categories the ' +
      'skill declares.',
    capability: 'queue:work',
    input: z.object({
      status: z.enum(['pending', 'corrected']).default('pending'),
      limit: z.number().int().positive().max(200).default(50),
    }),
    readOnly: true,
    run: async (ctx, query) => ({ result: { writtenAnswers: await writtenAnswers.listQueue(ctx, query) } }),
  }),

  tool({
    name: 'post_written_answer_correction',
    description:
      'Correct a written answer to an article’s question. Supply judgement, not counters, exactly as ' +
      '`post_correction` does; a second correction of the same answer is refused and the first stands.',
    capability: 'queue:work',
    input: z.object({ answerId: z.string().min(1), correction: postCorrectionSchema }),
    readOnly: false,
    run: async (ctx, { answerId, correction }) => {
      const result = await writtenAnswers.correctWrittenAnswer(ctx, answerId, correction);
      return {
        result,
        audit: {
          action: 'correction.post',
          resource: `written-answer/${answerId}`,
          meta: { categories: Object.keys(result.categoryTally) },
        },
      };
    },
  }),

  // --- recordings (ADR-0035 §4 steps 2-3, ADR-0036 §9) -------------------------

  tool({
    name: 'post_recording_transcript',
    description:
      'Post what was said in a recording, word for word and not tidied: a learner’s mistakes belong in it, because ' +
      'the correction is of them. Stored once; a second transcript is refused and the first stands. The answer ' +
      'says it was stored and does not repeat the words.',
    capability: 'queue:work',
    input: z.object({ recordingId: z.string().min(1), transcript: postTranscriptSchema }),
    readOnly: false,
    run: async (ctx, { recordingId, transcript }) => ({
      result: await recordings.postTranscript(ctx, recordingId, transcript),
      audit: { action: 'recording.transcript.post', resource: `recording/${recordingId}` },
    }),
  }),

  tool({
    name: 'post_recording_correction',
    description:
      'Correct the transcript of a recording, which must have been posted. Supply judgement, not counters, as ' +
      '`post_written_answer_correction` does, with each item either a `mistake` (original, corrected and the ' +
      'fine categories the skill declares) or a spoken `slip` — a restart, a filler — which names none and is ' +
      'counted nowhere. A second correction of the same recording is refused and the first stands.',
    capability: 'queue:work',
    input: z.object({ recordingId: z.string().min(1), correction: postSpokenCorrectionSchema }),
    readOnly: false,
    run: async (ctx, { recordingId, correction }) => {
      const result = await recordings.correctRecording(ctx, recordingId, correction);
      return {
        result,
        audit: {
          action: 'correction.post',
          resource: `recording/${recordingId}`,
          meta: { categories: Object.keys(result.categoryTally), slips: result.slips },
        },
      };
    },
  }),

  // --- drill requests (ADR-0036 §5) -------------------------------------------

  tool({
    name: 'list_drill_requests',
    description:
      'Requests for drills, oldest first: a fine category the runtime queued after a correction named it. Each ' +
      'carries the category (name, rule, example), the mistake’s original and corrected sentence, the learner’s ' +
      'domain profile and the skill’s content language — and nothing about who it is for. Answer each with ' +
      '`post_drills`.',
    capability: 'queue:work',
    input: z.object({
      status: z.enum(['requested', 'answered']).default('requested'),
      limit: z.number().int().positive().max(200).default(50),
    }),
    readOnly: true,
    run: async (ctx, query) => ({ result: { drillRequests: await drillRequests.listQueue(ctx, query) } }),
  }),

  tool({
    name: 'post_drills',
    description:
      'Answer a drill request with exactly six drills of `kind: "fix"` for its category, each in one of four forms ' +
      '(gap, choose, order, rewrite) with its key, variants, why and the mistake it came from. The first is made ' +
      'from the request’s mistake; write them in the learner’s own working world. Every drill is checked against ' +
      'its form before any is stored, and one that fails refuses the whole post, naming it. A request already ' +
      'answered is refused.',
    capability: 'queue:work',
    input: postDrillsSchema.extend({ requestId: z.string().min(1) }),
    readOnly: false,
    run: async (ctx, { requestId, ...body }) => {
      const result = await drillRequests.postDrills(ctx, requestId, body);
      return {
        result,
        audit: { action: 'drills.post', resource: `drill-request/${requestId}`, meta: { stored: result.stored } },
      };
    },
  }),
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((entry) => [entry.name, entry]));
