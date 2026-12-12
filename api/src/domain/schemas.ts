/**
 * Zod schemas — the validation boundary for everything that enters the system.
 *
 * With no schema enforcement in the storage layer (ADR-0003), these are where shape is guaranteed.
 * Nothing writes to MongoDB without passing through one of them.
 *
 * The nine section kinds are a closed set (ADR-0004): a pack cannot invent one, because the viewer
 * would have no way to render it. Adding a kind is a deliberate platform change — a schema entry
 * here plus a renderer in the web app.
 */

import { z } from 'zod';
import { PRACTICE_EXAM_KINDS, practiceExamProblems } from './practice-exam.js';
import { TOPIC_ID } from './topics.js';
import { ARCHIVE_KIND } from './portable.js';
import { fixDrillProblems } from './fix-drill.js';
import { MAX_REPLY_BYTES, MAX_REPLY_SECONDS, RECORDING_MEDIA_TYPES } from './recordings.js';
import type { FixPayload } from './types.js';

const nonEmpty = z.string().trim().min(1);

/**
 * A skill is written in one language (ADR-0026): its titles, descriptions and labels are one string,
 * not one per language. The message names the rule, because the old `{ nl, en }` shape is exactly
 * what an author who has published here before will reach for.
 */
export const oneLanguageTextSchema = z
  .string({
    invalid_type_error: 'a skill is written in one language — give this as one string, not one per language',
  })
  .trim()
  .min(1);

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const sectionCommon = {
  id: nonEmpty.regex(/^[a-z0-9][a-z0-9-]*$/i, 'section id must be slug-like'),
  title: z.string().optional(),
  instruction: z.string().optional(),
};

const promptItemSchema = z.object({ ref: nonEmpty, prompt: nonEmpty });

/**
 * What a card can carry beyond the pair that is practised (ADR-0023, ADR-0027). Shown, never graded.
 * Language-neutral: a past tense and a plural are both just labelled forms, and a concept's analogy
 * and code are just more lines on the back of the card.
 */
export const termDetailsSchema = z.object({
  partOfSpeech: z.string().trim().max(120).optional(),
  forms: z
    .array(z.object({ label: z.string().trim().max(60), value: z.string().trim().min(1).max(200) }))
    .max(12)
    .optional(),
  exampleTranslation: z.string().trim().max(500).optional(),
  synonyms: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  antonyms: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  note: z.string().trim().max(500).optional(),
  analogy: z.string().trim().max(1_000).optional(),
  // Not trimmed: leading indentation is part of a snippet.
  code: z
    .string()
    .max(4_000)
    .refine((value) => value.trim().length > 0, 'code cannot be blank')
    .optional(),
  source: z.string().trim().max(300).optional(),
});

/**
 * The optional fields of a card, one shape wherever a card is written — a vocabulary row, a drill
 * item, a learner's own word — so a field added here reaches all three (ADR-0027).
 */
const termCardFields = {
  example: z.string().optional(),
  hint: z.string().trim().max(300).optional(),
  group: z.string().trim().max(120).optional(),
  details: termDetailsSchema.optional(),
};

export const sectionSchema = z.discriminatedUnion('kind', [
  z.object({ ...sectionCommon, kind: z.literal('text'), body: nonEmpty }),
  z.object({ ...sectionCommon, kind: z.literal('rules'), body: nonEmpty }),
  z.object({
    ...sectionCommon,
    kind: z.literal('vocabulary'),
    items: z.array(z.object({ term: nonEmpty, translation: nonEmpty, ...termCardFields })).min(1),
  }),
  z.object({ ...sectionCommon, kind: z.literal('questions'), items: z.array(promptItemSchema).min(1) }),
  z.object({
    ...sectionCommon,
    kind: z.literal('speak'),
    prompt: nonEmpty,
    minSentences: z.number().int().positive().optional(),
    requirements: z.array(z.string()).optional(),
  }),
  z.object({
    ...sectionCommon,
    kind: z.literal('write'),
    prompt: nonEmpty,
    minSentences: z.number().int().positive().optional(),
    requirements: z.array(z.string()).optional(),
  }),
  z.object({
    ...sectionCommon,
    kind: z.literal('listening'),
    prompt: nonEmpty,
    sources: z.array(z.object({ title: nonEmpty, note: z.string().optional() })).optional(),
  }),
  // `sentences` and `answers` below are answer keys. They are delivered to the learner and kept
  // behind a reveal in the surface — faithful to the source, where answers were printed at the
  // bottom of the lesson file.
  z.object({
    ...sectionCommon,
    kind: z.literal('dictation'),
    prompt: z.string().optional(),
    sentences: z.array(nonEmpty).min(1),
  }),
  z.object({
    ...sectionCommon,
    kind: z.literal('exercise'),
    prompt: z.string().optional(),
    items: z.array(promptItemSchema).min(1),
    answers: z.array(z.object({ ref: nonEmpty, answer: nonEmpty })).optional(),
  }),
]);

export const lessonSchema = z.object({
  order: z.number().int().positive(),
  title: oneLanguageTextSchema,
  level: z.string().optional(),
  estimatedMinutes: z.number().int().positive().optional(),
  focus: z.string().optional(),
  sections: z.array(sectionSchema).min(1),
});

// ---------------------------------------------------------------------------
// Drill deck
// ---------------------------------------------------------------------------

/**
 * A question carrying its own answer key (ADR-0014). A listening article carries them too
 * (US-0029). Coherence of the key is checked by `checkMcqPayload` wherever one is accepted.
 */
export const mcqPayloadSchema = z.object({
  kind: z.literal('mcq'),
  stem: nonEmpty,
  options: z.array(z.object({ ref: nonEmpty, text: nonEmpty })).min(2),
  correct: z.array(nonEmpty).min(1),
  explanation: nonEmpty,
  distractors: z.array(z.object({ ref: nonEmpty, why: nonEmpty })).optional(),
  // Checked against the pack's declared vocabulary at publish, where the manifest is in hand.
  categories: z.array(nonEmpty).min(1),
  difficulty: z.string().optional(),
  sourceRefs: z.array(nonEmpty).optional(),
});

export const drillPayloadSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('term'),
    term: nonEmpty,
    translation: nonEmpty,
    ...termCardFields,
  }),
  z.object({
    kind: z.literal('word-order'),
    sentence: nonEmpty,
    parts: z.array(nonEmpty).min(2),
    translation: nonEmpty,
    tip: z.string().optional(),
    // Not validated as a permutation here: a malformed alternative degrades the item to
    // single-order rather than failing the publish (domain/word-order.ts::usableAlternative).
    partsAlt: z.array(nonEmpty).min(2).optional(),
  }),
  /** A question carrying its own answer key (ADR-0014). Coherence of the key is checked below. */
  mcqPayloadSchema,
  /**
   * A drill for one fine category, in one of four forms, with its key (ADR-0036 §4). The key being
   * absent defaults to empty so the rules in `domain/fix-drill.ts` name what is missing; whether the
   * key fits the form is checked there, above the union, and the category against the manifest at
   * publish.
   */
  z.object({
    kind: z.literal('fix'),
    form: z.enum(['gap', 'choose', 'order', 'rewrite']),
    prompt: nonEmpty,
    options: z.array(nonEmpty).optional(),
    parts: z.array(nonEmpty).optional(),
    key: z.union([z.string(), z.array(nonEmpty)]).default(''),
    variants: z.array(nonEmpty).default([]),
    why: nonEmpty,
    fineCategory: nonEmpty,
    source: z.object({ original: nonEmpty, corrected: nonEmpty }),
  }),
]);

/**
 * The ways an mcq can be schema-valid and still broken at runtime.
 *
 * Unlike a word-order alternative — where a malformed `partsAlt` degrades the item to single-order
 * rather than failing the publish — a malformed answer key is not tolerable: an item whose `correct`
 * names an option it does not define would mark every learner wrong forever, silently.
 *
 * These sit above the union rather than in it because `discriminatedUnion` takes objects, and a
 * `.refine()` is no longer one.
 */
function checkMcqPayload(payload: unknown, ctx: z.RefinementCtx, path: (string | number)[] = []): void {
  if (typeof payload !== 'object' || payload === null) return;
  const value = payload as { kind?: unknown; options?: { ref: string }[]; correct?: string[] };
  if (value.kind !== 'mcq' || !Array.isArray(value.options) || !Array.isArray(value.correct)) return;

  const refs = value.options.map((option) => option.ref);
  if (new Set(refs).size !== refs.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...path, 'options'],
      message: 'option refs must be unique within a question',
    });
  }

  const known = new Set(refs);
  const unknown = value.correct.filter((ref) => !known.has(ref));
  if (unknown.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...path, 'correct'],
      message: `correct names options this question does not define: ${unknown.join(', ')}`,
    });
  }

  if (new Set(value.correct).size >= refs.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...path, 'correct'],
      message: 'a question whose every option is correct asks nothing',
    });
  }
}

/** A drill whose key does not fit its form is refused, with the rule it breaks (`domain/fix-drill.ts`). */
function checkFixPayload(payload: { kind: string }, ctx: z.RefinementCtx, path: (string | number)[]): void {
  if (payload.kind !== 'fix') return;
  for (const message of fixDrillProblems(payload as FixPayload)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  }
}

export const drillItemSchema = z
  .object({
    lessonOrder: z.number().int().positive().optional(),
    payload: drillPayloadSchema,
  })
  .superRefine((value, ctx) => {
    checkMcqPayload(value.payload, ctx, ['payload']);
    checkFixPayload(value.payload, ctx, ['payload']);
  });

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * A BCP-47 language tag, loosely checked.
 *
 * Loose on purpose: the runtime matches tags against each other and never interprets one
 * (`domain/reading.ts`), so the only thing worth refusing here is something that plainly is not a
 * tag — a title, a whole sentence, an empty string — because that is what silently costs an article
 * its second language.
 */
const languageTagSchema = nonEmpty
  .max(35)
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, 'language must be a BCP-47 tag, e.g. nl or en-GB');

/**
 * One language's rendering of an article.
 *
 * `body` is markdown and is **never parsed here**. The viewer renders it, which is the same
 * division the rest of the contract keeps: the runtime carries content, the surface presents it.
 * The size cap is a sanity bound on a single document, not an editorial one — a long-form technical
 * article runs to tens of thousands of characters and is exactly what this is for.
 */
export const articleBodySchema = z.object({
  language: languageTagSchema,
  title: nonEmpty.max(300),
  body: nonEmpty.max(400_000),
  summary: z.string().trim().max(1_000).optional(),
});

/**
 * A question an article carries, as it is loaded (ADR-0035 §1). The id is optional: the runtime
 * assigns one and keeps it across a re-load (`domain/written-answers.ts`); one written out pins it.
 */
export const articleQuestionSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'a question id is 1–40 lower-case letters, digits, - or _')
    .optional(),
  prompt: nonEmpty.max(1_000),
  minWords: z.number().int().positive().max(5_000).optional(),
});

/**
 * An article as it is loaded (ADR-0017).
 *
 * `slug` is the identity: re-loading the same slug for the same learner updates the article in
 * place, so a corrected translation replaces the old one and does not arrive as a second copy. It
 * carries no dot, because the article id is `${packId}.r${owner}.${slug}` and the pack is read back
 * off the first one.
 *
 * `source` is not decoration. This surface exists to carry material the learner did not write and
 * we do not own, so where a piece came from travels with it and is shown next to it.
 */
export const articleSchema = z
  .object({
    slug: nonEmpty.max(120).regex(/^[a-z0-9][a-z0-9-]*$/, 'slug must be lower-case slug-like, with no dots'),
    labels: z.array(nonEmpty.max(60)).max(24).default([]),
    bodies: z.array(articleBodySchema).min(1).max(8),
    /** Up to twenty, ordered as supplied (ADR-0035 §1). */
    questions: z.array(articleQuestionSchema).max(20).optional(),
    /**
     * `read` (the default) or `listen`: a text meant for the ear, which the learner is not handed
     * until they ask to show it, and whose questions are keyed (US-0029, ADR-0035 §1, §8).
     */
    mode: z.enum(['read', 'listen']).optional(),
    /** The keyed questions of a listening article, up to twenty; only with `mode: listen` (US-0029). */
    listeningQuestions: z.array(mcqPayloadSchema).max(20).optional(),
    source: z
      .object({
        url: z.string().url().max(2_000).optional(),
        site: z.string().trim().max(200).optional(),
        author: z.string().trim().max(200).optional(),
        publishedAt: z.coerce.date().optional(),
      })
      .optional(),
    estimatedMinutes: z.number().int().positive().max(600).optional(),
    /** The book this article is a chapter of: a slug shared by its chapters (US-0034). */
    book: nonEmpty
      .max(120)
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'book must be lower-case slug-like, with no dots')
      .optional(),
    /** Its place in the book. Only with a book. */
    order: z.number().int().min(0).max(100_000).optional(),
    /** What the chapter is about, in a line. Only with a book. */
    topic: nonEmpty.max(200).optional(),
    /** The words of the chapter's list, up to two hundred. Only with a book. */
    words: z.array(nonEmpty.max(120)).max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.book !== undefined && value.order === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['order'], message: 'a chapter of a book needs its order' });
    }
    if (value.book === undefined) {
      for (const field of ['order', 'topic', 'words'] as const) {
        if (value[field] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} belongs to a chapter, which names its book`,
          });
        }
      }
    }
    if (value.listeningQuestions !== undefined) {
      if (value.mode !== 'listen' && value.listeningQuestions.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['listeningQuestions'],
          message: 'listening questions belong to a listening article, which names mode listen',
        });
      }
      const stems = new Set<string>();
      value.listeningQuestions.forEach((question, index) => {
        checkMcqPayload(question, ctx, ['listeningQuestions', index]);
        // The stem is the question's identity in the learner's own block (`domain/portable.ts`).
        if (stems.has(question.stem)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['listeningQuestions', index, 'stem'],
            message: 'two listening questions of an article cannot share a stem',
          });
        }
        stems.add(question.stem);
      });
    }
    // Two variants in one language means one of them is unreachable: resolution is by language, so
    // the second could never be picked and the learner would silently lose it.
    const ids = (value.questions ?? []).flatMap((question) => (question.id ? [question.id] : []));
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['questions'],
        message: 'two questions of an article cannot share an id',
      });
    }
    const tags = value.bodies.map((entry) => entry.language.toLocaleLowerCase());
    if (new Set(tags).size !== tags.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bodies'],
        message: 'an article cannot carry two variants in the same language',
      });
    }
  });

/**
 * Loading reading material for one learner.
 *
 * The learner is named once, for the whole batch, rather than per article: reading is personalized
 * (ADR-0017), and an endpoint where the owner is a per-item field is one typo away from filing
 * someone else's article in a learner's library.
 */
export const upsertReadingSchema = z.object({
  learnerId: nonEmpty,
  articles: z.array(articleSchema).min(1).max(50),
});

/** The chapter a learner is on in a book, or `null` to go back to the first unread (US-0034). */
export const setCurrentChapterSchema = z.object({ articleId: nonEmpty.max(300).nullable() });

/** Marking an article read, or putting it back. */
export const setReadSchema = z.object({ read: z.boolean().default(true) });

// ---------------------------------------------------------------------------
// Pack manifest
// ---------------------------------------------------------------------------

export const sectionKindSchema = z.enum([
  'text',
  'rules',
  'vocabulary',
  'questions',
  'speak',
  'write',
  'listening',
  'dictation',
  'exercise',
]);

/**
 * The surfaces a pack offers past the landing page.
 *
 * **Closed, like the section kinds, and for the same reason** (ADR-0004): a surface the runtime
 * cannot render is the failure this contract exists to prevent, so a typo must fail the publish
 * rather than silently hide a rail item. Adding one is a platform change with a renderer behind it.
 *
 * `progress` is kept for packs published before ADR-0018, which named it. A pack now lands on its
 * own progress, so the viewer ignores the key rather than refusing it — retiring a surface must not
 * fail the next publish of a manifest that was correct when it was written.
 */
export const packSurfaceSchema = z.enum([
  'lessons',
  'reading',
  'drills:terms',
  'drills:word-order',
  'quiz',
  'progress',
]);

/**
 * How a pack presents itself.
 *
 * `palette` and `icon` are **open strings on purpose**: they are keys into registries the *viewer*
 * owns, and the api has no business enumerating a hue list it does not render. An unrecognised value
 * falls back, exactly as `framework.ramp.dials` is carried without ever being interpreted. Cosmetics
 * are not worth failing a publish over; structure is.
 */
export const packPresentationSchema = z.object({
  palette: nonEmpty.optional(),
  icon: nonEmpty.optional(),
  tagline: oneLanguageTextSchema.optional(),
  surfaces: z.array(packSurfaceSchema).min(1).optional(),
});

/**
 * How a pack's material should be taught.
 *
 * **Open, like a ramp's dials, and for the same reason** (ADR-0001): the author acts on it, the
 * runtime only carries it. There is no key set worth enumerating here — a language pack, a
 * certification syllabus and a craft do not share a lesson shape, and a schema that insisted they
 * did would be the runtime holding an opinion about didactics it cannot act on.
 *
 * Wholly optional. A pack that declares nothing gets an author working from the dials alone, which
 * is what every pack did before this existed.
 */
export const packMethodSchema = z.object({
  principles: z.array(nonEmpty).min(1).optional(),
  lessonArc: z.array(nonEmpty).min(1).optional(),
  rules: z.record(z.string()).optional(),
  sequencing: z.record(z.string()).optional(),
});

/**
 * A skill's practice exam (US-0037): ordered parts, each with its kind, minutes, tasks and — on a keyed
 * part only — its pass mark, and the source they were read from.
 *
 * The rules are `practiceExamProblems`'s, so the message names the part and the field, and the linter
 * reads the same ones. They run on the raw declaration first; only an exam that passes them is parsed
 * into its typed shape, which is why the shape below can be plain.
 */
export const practiceExamSchema = z
  .unknown()
  .superRefine((declared, ctx) => {
    for (const problem of practiceExamProblems(declared)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: problem.path, message: problem.message });
    }
  })
  .pipe(
    z.object({
      source: nonEmpty,
      parts: z.array(
        z.object({
          kind: z.enum(PRACTICE_EXAM_KINDS),
          minutes: z.number().int().positive(),
          tasks: z.number().int().positive(),
          passMark: z.number().min(0).max(1).optional(),
        }),
      ),
    }),
  );

export const packManifestSchema = z.object({
  packId: nonEmpty.regex(/^[a-z0-9][a-z0-9-]*$/, 'packId must be lower-case slug-like'),
  title: oneLanguageTextSchema,
  description: oneLanguageTextSchema.optional(),
  contentLanguage: nonEmpty,
  translationLanguage: nonEmpty,
  skill: nonEmpty,
  goal: oneLanguageTextSchema.optional(),
  framework: z.object({
    id: nonEmpty,
    levels: z.array(nonEmpty).min(1),
    ramp: z
      .array(
        z.object({
          fromBlock: z.number().int().positive(),
          toBlock: z.number().int().positive(),
          level: nonEmpty,
          phase: z.string().optional(),
          dials: z.record(z.string()).optional(),
        }),
      )
      .optional(),
  }),
  method: packMethodSchema.optional(),
  // May be empty (ADR-0022). A skill that is only a word deck or only a reading list has nothing a
  // coach corrects, so it has no vocabulary of mistakes — and a correction naming any category
  // against it is refused, exactly as an unknown one is against a pack that declares some.
  errorCategories: z
    .array(
      z.object({
        id: nonEmpty,
        label: oneLanguageTextSchema.optional(),
        // A free grouping label, e.g. an exam domain. Carried, never interpreted.
        group: oneLanguageTextSchema.optional(),
        // Fine categories under this family (ADR-0036 §1): what a correction names and a drill is
        // written for. Optional — a skill that declares none reads exactly as before. Uniqueness of
        // the ids across the skill is the linter's (`fineCategoryProblems`), as with the families'.
        fine: z
          .array(
            z.object({
              id: nonEmpty,
              name: oneLanguageTextSchema,
              rule: oneLanguageTextSchema,
              example: z.object({ wrong: nonEmpty, right: nonEmpty }),
            }),
          )
          .optional(),
      }),
    )
    .default([]),
  // The numbers that close a category (ADR-0036 §6). Each is optional and defaults in
  // `closingRuleOf`, so a manifest may change one and leave the rest.
  closing: z
    .object({
      run: z.number().int().positive().optional(),
      days: z.number().int().positive().optional(),
      cleanPieces: z.number().int().positive().optional(),
      minWords: z.number().int().positive().optional(),
    })
    .optional(),
  sectionMap: z.array(z.object({ match: nonEmpty, kind: sectionKindSchema })).optional(),
  matchArticles: z.record(z.array(z.string())).optional(),
  presentation: packPresentationSchema.optional(),
  /**
   * The skill's practice exam, in parts (US-0037). Optional: a skill that declares none is read, and
   * behaves, exactly as before.
   */
  practiceExam: practiceExamSchema.optional(),
  /**
   * How the pack's cards are answered (ADR-0027). `typed` — matched on the server, with "accept
   * anyway" — is the default and what a word deck wants; `self` turns the card over and lets the
   * learner say whether they had it, which is what a concept whose back is a sentence wants.
   */
  flashcards: z
    .object({
      grading: z.enum(['typed', 'self']).default('typed'),
      /**
       * The deck's topics (ADR-0032): ids the cards carry in `group`, in the order the skill is
       * learned. Optional — a skill that declares none has its topics read off its cards' labels.
       */
      topics: z
        .array(
          z.object({
            id: z.string().max(60).regex(TOPIC_ID, 'a topic id is lowercase letters, digits and hyphens'),
            title: z.string().trim().min(1).max(120),
            description: z.string().trim().min(1).max(300).optional(),
            guides: z.array(z.string().regex(TOPIC_ID, 'a guide is named by its file slug')).optional(),
          }),
        )
        .refine((topics) => new Set(topics.map((topic) => topic.id)).size === topics.length, 'topic ids must be unique')
        .optional(),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// Coach API payloads
// ---------------------------------------------------------------------------

export const publishBlockSchema = z.object({
  order: z.number().int().positive(),
  slug: nonEmpty.regex(/^[a-z0-9][a-z0-9-]*$/, 'slug must be lower-case slug-like'),
  title: oneLanguageTextSchema,
  level: z.string().optional(),
  theme: z.string().optional(),
  focus: z.array(z.string()).optional(),
  milestone: z.string().optional(),
  status: z.enum(['draft', 'published']).default('published'),
  // May be empty (ADR-0022): a block can be only a deck — the place a skill's words live, with no
  // lessons around them.
  lessons: z.array(lessonSchema).default([]),
  drillItems: z.array(drillItemSchema).default([]),
  /**
   * Who this block is for (ADR-0015). Omit and the pack owns it, which is what a demo or template
   * pack publishes; name a learner and only they ever see it.
   */
  learnerId: nonEmpty.optional(),
});

export const correctionItemSchema = z.object({
  original: nonEmpty,
  corrected: nonEmpty,
  categories: z.array(nonEmpty).min(1),
  explanation: z.string().optional(),
});

/**
 * What the calls behind one post cost (ADR-0035 §7), posted by the worker beside its answer.
 *
 * The cost arrives worked out at list price: the runtime holds no price list and calls no model.
 * Tokens and audio default to zero because a call uses one or the other. No learner is named in it —
 * the runtime files it against whoever the queue item belongs to.
 */
export const usageSchema = z.object({
  model: z.string().trim().min(1).max(100),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  audioSeconds: z.number().nonnegative().default(0),
  costUsd: z.number().nonnegative(),
});

export const postCorrectionSchema = z.object({
  items: z.array(correctionItemSchema).default([]),
  ratings: z
    .object({
      fluency: z.number().min(0).max(5).optional(),
      accuracy: z.number().min(0).max(5).optional(),
      courage: z.number().min(0).max(5).optional(),
    })
    .optional(),
  note: z.string().optional(),
  model: z.string().optional(),
  usage: usageSchema.optional(),
});

/**
 * What a recording's transcript is (ADR-0035 §4 step 2): the words said, as transcribed and not
 * tidied. The service that made it is not named, and the cost of making it rides in `usage`.
 */
export const postTranscriptSchema = z.object({
  text: nonEmpty.max(20_000),
  usage: usageSchema.optional(),
});

/**
 * The correction of a transcript (ADR-0035 §4 step 3, ADR-0036 §9): the written correction's shape,
 * with each item either a mistake — one or more fine categories the skill declares — or a spoken slip,
 * which names none and is counted nowhere.
 */
export const spokenCorrectionItemSchema = z.discriminatedUnion('kind', [
  correctionItemSchema.extend({ kind: z.literal('mistake') }).strict(),
  z.object({ kind: z.literal('slip'), original: nonEmpty, explanation: z.string().optional() }).strict(),
]);

export const postSpokenCorrectionSchema = postCorrectionSchema.extend({
  items: z.array(spokenCorrectionItemSchema).default([]),
});

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * A short reply (ADR-0035 §4 step 4): its text, and — when the worker has a speech service — its audio,
 * base64, a minute at the most. With no speech service the worker posts the text alone (US-0020 AC-2).
 * The three audio fields go together: some without the others is a `400` that names the missing ones.
 */
export const postReplySchema = z
  .object({
    text: nonEmpty.max(2_000),
    audio: z
      .string()
      .min(1)
      .max(Math.ceil((MAX_REPLY_BYTES * 4) / 3) + 4)
      .regex(BASE64, 'audio is base64')
      .optional(),
    mediaType: z.enum(RECORDING_MEDIA_TYPES).optional(),
    durationSeconds: z.number().positive().max(MAX_REPLY_SECONDS).optional(),
    usage: usageSchema.optional(),
  })
  .superRefine((reply, ctx) => {
    const fields = ['audio', 'mediaType', 'durationSeconds'] as const;
    const sent = fields.filter((field) => reply[field] !== undefined);
    if (sent.length === 0 || sent.length === fields.length) return;
    const missing = fields.filter((field) => reply[field] === undefined);
    for (const field of missing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `a reply with audio needs ${fields.join(', ')}; ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`,
      });
    }
  });

export const postBlockReviewSchema = z.object({
  whatWentWell: z.string().optional(),
  topErrors: z.array(z.string()).optional(),
  wordsToRevise: z.array(z.string()).optional(),
  skillRatings: z.record(z.number().min(0).max(5)).optional(),
  nextBlockBrief: z.object({
    redrill: z.array(z.string()).default([]),
    retire: z.array(z.string()).default([]),
    themeAndDifficulty: z.string().optional(),
  }),
});

// ---------------------------------------------------------------------------
// Learner API payloads
// ---------------------------------------------------------------------------

export const createSubmissionSchema = z.object({
  answers: z.array(z.object({ ref: nonEmpty, text: z.string() })).min(1),
  speakingNote: z.string().optional(),
});

/**
 * A learner's written answers to an article's questions (ADR-0035 §1). Which questions the article
 * carries, and whether any answer has text, is the service's to check once the article is in hand.
 */
export const createArticleAnswersSchema = z.object({
  answers: z
    .array(z.object({ questionId: nonEmpty.max(40), text: z.string().max(20_000) }))
    .min(1)
    .max(20),
});

export const postAttemptSchema = z.object({
  stage: z.union([z.literal(1), z.literal(2)]),
  /** Free text for a term item; the built chunk order for a word-order item. Empty for a self grade. */
  given: z.union([z.string(), z.array(z.string())]).default(''),
  override: z.boolean().default(false),
  /**
   * The learner's own verdict on a card they turned over (ADR-0027). Accepted only on a pack whose
   * cards are self-graded — checked in the service, where the manifest is in hand.
   */
  self: z.enum(['got', 'missed']).optional(),
});

/** Asking for the back of a card on a self-graded pack. Records nothing (ADR-0027). */
export const revealCardSchema = z.object({
  stage: z.union([z.literal(1), z.literal(2)]),
});

/**
 * A word the learner adds to their own deck (ADR-0012).
 *
 * The same three fields a pack's vocabulary entry carries, and no more: this is the learner filling
 * the same shape from another source, not a second kind of content. `term` is in the pack's content
 * language and `translation` in its translation language, exactly as a published entry would be.
 */
export const createLearnerTermSchema = z.object({
  term: nonEmpty.max(200),
  translation: nonEmpty.max(200),
  ...termCardFields,
  example: z.string().trim().max(500).optional(),
});

/**
 * Moving one of the learner's own cards to another topic, or out of any (ADR-0031). A blank topic
 * means none: the box was cleared.
 */
export const setTermTopicSchema = z.object({
  group: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .transform((group) => group || null),
});

// ---------------------------------------------------------------------------
// Word requests (ADR-0023)
// ---------------------------------------------------------------------------

/** A learner asking for words to be filled in: one, or a pasted list. Cleaned by `requestedTerms`. */
export const requestTermsSchema = z.object({
  terms: z.array(z.string().max(500)).min(1).max(500),
});

/**
 * A learner adding a chapter's words (US-0032). The deck they join is the skill's own block when it
 * has only one; otherwise the learner names it.
 */
export const requestChapterWordsSchema = z.object({
  blockId: nonEmpty.max(200).optional(),
});

/** What a coach proposes for one requested word. */
export const termSuggestionSchema = z.object({
  translation: nonEmpty.max(200),
  example: z.string().trim().max(500).optional(),
  hint: termCardFields.hint,
  group: termCardFields.group,
  details: termDetailsSchema.optional(),
  /** What the suggestion cost. Filed as usage and never stored on the suggestion the learner reads. */
  usage: usageSchema.optional(),
});

/** The learner's decision: their edits over the suggestion, and the fields to leave off the card. */
export const acceptTermRequestSchema = z.object({
  translation: z.string().trim().max(200).optional(),
  example: z.string().trim().max(500).optional(),
  hint: termCardFields.hint,
  group: termCardFields.group,
  details: termDetailsSchema.optional(),
  omit: z
    .array(
      z.enum([
        'example',
        'hint',
        'group',
        'exampleTranslation',
        'partOfSpeech',
        'forms',
        'synonyms',
        'antonyms',
        'note',
        'analogy',
        'code',
        'source',
      ]),
    )
    .default([]),
});

/**
 * Starting a sitting.
 *
 * `mode` is the learner's, not the pack's: rehearsing under exam conditions and learning from
 * immediate feedback are two different uses of the same bank, and which one someone needs today is
 * not something a manifest can know.
 */
export const startQuizSchema = z.object({
  blockId: nonEmpty,
  mode: z.enum(['practice', 'exam']).default('practice'),
  size: z.number().int().positive().max(75).optional(),
  /** A clock the learner asked to be held to. Advisory — nothing is voided when it runs out. */
  limitSeconds: z
    .number()
    .int()
    .positive()
    .max(4 * 60 * 60)
    .optional(),
});

export const answerQuizSchema = z.object({
  drillItemId: nonEmpty,
  /** Option refs. An empty array is a deliberate skip, and is graded as wrong — as the exam does. */
  chosen: z.array(nonEmpty).default([]),
});

/** Sitting a practice exam of a skill (US-0036). The parts, and how long each lasts, are the skill's, not the request's. */
export const startPracticeExamSchema = z.object({ packId: nonEmpty.max(200) });

/**
 * An answer to one task of a practice exam's part (US-0036): the option refs chosen on a keyed task, or
 * the words written on a written one. Which of the two a part takes is the part's kind, checked by the
 * service; a body with both, or neither, is refused here. An empty `chosen` is a deliberate skip.
 */
export const answerPracticeExamSchema = z
  .object({
    taskId: nonEmpty.max(40),
    chosen: z.array(nonEmpty.max(100)).max(20).optional(),
    text: z.string().max(20_000).optional(),
  })
  .refine((value) => (value.chosen === undefined) !== (value.text === undefined), {
    message: 'answer a task with `chosen` (option refs) or `text` (words), one of the two',
  });

/**
 * The working world a learner's blocks are written about (ADR-0015).
 *
 * Free text throughout, and bounded only so a profile cannot become an essay: an author reads this
 * alongside the pack's method, and neither is parsed by anything. Every field optional, because a
 * half-filled profile is more useful to an author than an empty one.
 */
export const learnerProfileSchema = z.object({
  domain: z.string().trim().max(200).optional(),
  background: z.string().trim().max(4000).optional(),
  targetRole: z.string().trim().max(200).optional(),
  register: z.string().trim().max(200).optional(),
  avoid: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

/**
 * The learner's menu as a client proposes it (ADR-0021).
 *
 * Only the shape is checked here. Reconciling it with what the learner has actually started — which
 * skills exist, which folders a placement may name — is `domain/menu.ts::normalizeMenu`, because the
 * same rule has to repair a stale stored menu on the way out.
 */
export const menuSchema = z.object({
  folders: z
    .array(
      z.object({
        folderId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'a folder id is 1–40 letters, digits, - or _'),
        name: z.string().max(200),
      }),
    )
    .max(200),
  placements: z
    .array(
      z.object({
        packId: z.string().min(1).max(120),
        folderId: z.string().max(40).nullable(),
        hidden: z.boolean(),
      }),
    )
    .max(1000),
});

/**
 * Adding a skill from the library (ADR-0024): which one, and optionally the folder it was added from.
 * A folder that no longer exists is not an error — the skill lands outside any folder instead.
 */
export const addSkillSchema = z.object({
  packId: z.string().min(1).max(120),
  folderId: z.string().max(40).nullable().optional(),
});

/**
 * What a learner may change about themselves. There is no interface language among it: the interface
 * is English only (ADR-0025), and a client that still sends `uiLanguage` has it stripped, not refused.
 */
export const patchMeSchema = z.object({
  displayName: z.string().max(120).optional(),
  profile: learnerProfileSchema.optional(),
});

// ---------------------------------------------------------------------------
// The portable archive
// ---------------------------------------------------------------------------

/**
 * A learner's archive, as it arrives from a file.
 *
 * This is the least trusted input the system takes. A pack manifest comes from a coach holding
 * `pack:publish`; an archive comes off somebody's disk, possibly hand-edited, possibly written by a
 * build of this product that no longer exists. So it is validated exactly as strictly as anything
 * else here, and the import refuses the whole file rather than applying the half of it that parsed —
 * a partly-applied archive is worse than a rejected one, because nobody can tell which half landed.
 *
 * References carry no identifier that embeds an owner; see `domain/portable.ts` for why.
 */
const blockRefSchema = z.object({
  pack: nonEmpty.max(120),
  block: z.number().int().positive().max(10_000),
  /** The block was written for one learner (ADR-0015), so its id carries an owner tag. */
  owned: z.boolean().default(false),
});

const itemRefSchema = blockRefSchema.extend({
  kind: z.enum(['term', 'word-order', 'mcq', 'fix']),
  digest: z.string().regex(/^[0-9a-f]{12}$/, 'a content digest is twelve hex characters'),
  /** The learner added this word themselves (ADR-0012), so its id carries an owner tag too. */
  own: z.boolean().default(false),
});

const progressSchema = z.object({
  stage: z.union([z.literal(1), z.literal(2)]),
  streak: z.number().int().min(0).max(1_000),
  stage1Cleared: z.boolean(),
  stage2Cleared: z.boolean(),
  mastered: z.boolean(),
  attempts: z.number().int().min(0),
  correct: z.number().int().min(0),
});

/**
 * Whether a learner has read an article rides on the article rather than in a section of its own.
 *
 * Live they are two documents, deliberately — re-loading a corrected translation must not mark an
 * article unread. In a file there is nothing to re-load: the article and the fact arrive together
 * and leave together, and splitting them would only invite one to appear without the other.
 */
const archiveArticleSchema = articleSchema.and(
  z.object({
    pack: nonEmpty.max(120),
    addedAt: z.coerce.date(),
    readAt: z.coerce.date().nullable().default(null),
  }),
);

export const archiveSchema = z.object({
  kind: z.literal(ARCHIVE_KIND),
  /** Checked against `READABLE_VERSIONS` by the importer, which can say more than a schema can. */
  version: z.number().int().positive(),
  exportedAt: z.coerce.date(),
  /** What wrote the file. Advisory — for a human reading a support thread, not for a branch here. */
  generator: z.string().max(200).optional(),
  /** Pack versions at export time, so an import can report that the material has moved on. */
  packs: z.array(z.object({ packId: nonEmpty.max(120), version: z.number().int().min(0) })).default([]),
  learner: z
    .object({
      displayName: z.string().max(120).optional(),
      // An older file may still carry `uiLanguage`; it is stripped on parse (ADR-0025).
      profile: learnerProfileSchema.optional(),
      menu: menuSchema.optional(),
    })
    .default({}),
  enrollments: z
    .array(
      z.object({
        pack: nonEmpty.max(120),
        currentBlock: blockRefSchema.nullable().default(null),
        currentLessonOrder: z.number().int().min(0),
        startedAt: z.coerce.date(),
      }),
    )
    .default([]),
  drillState: z
    .array(z.object({ item: itemRefSchema, progress: progressSchema, updatedAt: z.coerce.date() }))
    .default([]),
  ownTerms: z.array(blockRefSchema.and(createLearnerTermSchema)).default([]),
  attempts: z
    .array(
      z.object({
        item: itemRefSchema,
        stage: z.union([z.literal(1), z.literal(2)]),
        given: z.string(),
        correct: z.boolean(),
        acceptedOverride: z.boolean().default(false),
        selfGraded: z.boolean().default(false),
        at: z.coerce.date(),
      }),
    )
    .default([]),
  submissions: z
    .array(
      z.object({
        /** Kept from the file so a correction can still name its submission after the move. */
        id: nonEmpty.max(120),
        lesson: blockRefSchema.extend({ lesson: z.number().int().positive().max(10_000) }),
        answers: z.array(z.object({ ref: nonEmpty, text: z.string() })).default([]),
        speakingNote: z.string().optional(),
        status: z.enum(['pending', 'corrected']),
        createdAt: z.coerce.date(),
        correctedAt: z.coerce.date().optional(),
      }),
    )
    .default([]),
  corrections: z
    .array(
      z.object({
        id: nonEmpty.max(120),
        submissionId: nonEmpty.max(120),
        items: z.array(correctionItemSchema).default([]),
        categoryTally: z.record(z.number().int().min(0)).default({}),
        ratings: z
          .object({
            fluency: z.number().min(0).max(5).optional(),
            accuracy: z.number().min(0).max(5).optional(),
            courage: z.number().min(0).max(5).optional(),
          })
          .optional(),
        note: z.string().optional(),
        model: z.string().optional(),
        at: z.coerce.date(),
      }),
    )
    .default([]),
  errorLog: z
    .array(
      z.object({
        pack: nonEmpty.max(120),
        category: nonEmpty.max(200),
        fine: z.object({ familyId: nonEmpty.max(200) }).optional(),
        examples: z
          .array(
            z.object({
              wrong: z.string(),
              right: z.string(),
              lessonRef: z.string().optional(),
              at: z.coerce.date(),
            }),
          )
          .default([]),
        count: z.number().int().min(0),
        firstSeen: z.coerce.date(),
        lastSeen: z.coerce.date(),
        lastBlockOrder: z.number().int().min(0),
        closedThrough: z.number().int().min(0),
        cleanBlocks: z.number().int().min(0),
        status: z.enum(['new', 'recurring', 'improving', 'mastered']),
      }),
    )
    .default([]),
  // Where each fine category stands (ADR-0036 §6). Absent in a file from before it existed.
  fineCategoryStates: z
    .array(
      z.object({
        pack: nonEmpty.max(120),
        fineCategory: nonEmpty.max(200),
        familyId: nonEmpty.max(200),
        status: z.enum(['open', 'practising', 'resting', 'closed']),
        run: z.number().int().min(0),
        days: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
        cleanPieces: z.number().int().min(0),
        since: z.coerce.date(),
        updatedAt: z.coerce.date(),
      }),
    )
    .default([]),
  blockReviews: z.array(blockRefSchema.and(postBlockReviewSchema).and(z.object({ at: z.coerce.date() }))).default([]),
  quizSessions: z
    .array(
      z.object({
        id: nonEmpty.max(120),
        block: blockRefSchema,
        mode: z.enum(['practice', 'exam']),
        items: z.array(itemRefSchema).default([]),
        answers: z
          .array(
            z.object({
              item: itemRefSchema,
              chosen: z.array(z.string()).default([]),
              correct: z.boolean(),
              categories: z.array(z.string()).default([]),
              at: z.coerce.date(),
            }),
          )
          .default([]),
        limitSeconds: z.number().int().positive().optional(),
        startedAt: z.coerce.date(),
        finishedAt: z.coerce.date().optional(),
      }),
    )
    .default([]),
  articles: z.array(archiveArticleSchema).default([]),
  // Recorded answers (ADR-0035 §9): each one's record, and its audio only when the learner asked for it
  // (`archiveRecordingSchema`). Read on import and not restored — a recording is made through its route —
  // so what is in the list is never looked at: an import is not refused for recordings it ignores.
  recordings: z.array(z.unknown()).default([]),
  /**
   * The chapter a learner set in each book — by slug, because an article's id carries its owner. The
   * chapters themselves, their order, topics and word lists, travel as articles. An archive from
   * before books has none (US-0034).
   */
  books: z
    .array(z.object({ pack: nonEmpty.max(120), book: nonEmpty.max(120), current: nonEmpty.max(120) }))
    .default([]),
});

export type Archive = z.infer<typeof archiveSchema>;

export type PackManifestInput = z.infer<typeof packManifestSchema>;
export type PublishBlockInput = z.infer<typeof publishBlockSchema>;
export type ArticleInput = z.infer<typeof articleSchema>;
export type CreateArticleAnswersInput = z.infer<typeof createArticleAnswersSchema>;
export type UpsertReadingInput = z.infer<typeof upsertReadingSchema>;
export type SetCurrentChapterInput = z.infer<typeof setCurrentChapterSchema>;
export type SetReadInput = z.infer<typeof setReadSchema>;
export type UsageInput = z.infer<typeof usageSchema>;
export type PostCorrectionInput = z.infer<typeof postCorrectionSchema>;
export type PostTranscriptInput = z.infer<typeof postTranscriptSchema>;
export type PostSpokenCorrectionInput = z.infer<typeof postSpokenCorrectionSchema>;
export type PostReplyInput = z.infer<typeof postReplySchema>;
export type PostBlockReviewInput = z.infer<typeof postBlockReviewSchema>;
export type CreateSubmissionInput = z.infer<typeof createSubmissionSchema>;
export type CreateLearnerTermInput = z.infer<typeof createLearnerTermSchema>;
export type PostAttemptInput = z.infer<typeof postAttemptSchema>;
export type PatchMeInput = z.infer<typeof patchMeSchema>;
export type MenuInput = z.infer<typeof menuSchema>;
export type AddSkillInput = z.infer<typeof addSkillSchema>;
export type TermSuggestionInput = z.infer<typeof termSuggestionSchema>;
export type AcceptTermRequestInput = z.infer<typeof acceptTermRequestSchema>;
export type StartQuizInput = z.infer<typeof startQuizSchema>;
export type AnswerQuizInput = z.infer<typeof answerQuizSchema>;
export type AnswerPracticeExamInput = z.infer<typeof answerPracticeExamSchema>;
export type LearnerProfileInput = z.infer<typeof learnerProfileSchema>;
export type SetTermTopicInput = z.input<typeof setTermTopicSchema>;
