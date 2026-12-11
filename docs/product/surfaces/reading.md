---
title: Reading — the reading library
surface: reading
status: built
---

# Reading (reading library)

|                  |                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Surface key**  | `reading`                                                                                                                                        |
| **Routes**       | `/reading?packId=…` · `/reading/{articleId}` · `/books/{packId}/{book}`                                                                          |
| **Capability**   | `lesson:read` to read · `reading:track` to mark read                                                                                             |
| **Appears when** | the learner has at least one article in this pack, and the pack has not opted out ([ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0)) |
| **Decides**      | `readingState`                                                                                                                                   |

A learner's own library of long-form material, held as **parallel text** — the same piece in both
languages, the target language first, the original there when comprehension breaks down
([ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03)).

## What it is for

A pack is a methodology; the material a learner practises on should come from their own working
world. A block is the wrong container for _volume of input_ — a learner at B1.2 needs to read far
more than six lessons a month, on subjects nobody is going to hand-author. So the library carries
professional writing the learner would have been reading in English anyway, translated, with the
original one link away.

## Data it needs

An article is content **owned by one learner** — the third thing in the system to be owned this way,
after a learner's own drill items and a block written for them.

```jsonc
{
  "slug": "multi-region-failover", // stable per pack+learner; re-loading updates in place
  "labels": ["netwerken", "aws"], // free strings, ≤ 24
  "bodies": [
    // 1–8, one per language, no two in the same language
    { "language": "nl", "title": "…", "body": "# markdown…", "summary": "…" },
    { "language": "en", "title": "…", "body": "…" },
  ],
  "source": {
    "url": "…",
    "site": "AWS Architecture Blog",
    "author": "…",
    "publishedAt": "…",
  },
  "estimatedMinutes": 7,
  "questions": [{ "id": "q1", "prompt": "…", "minWords": 40 }], // optional, ≤ 20; ids stable across a re-load
}
```

Nothing is machine-translated by the runtime. Both variants are **authored**, on the far side of
`/coach/v1` — which is also what keeps this from breaking
[ADR-0005](https://maestro.fps4.nl/artifacts/art-t0zfejgy5e).

Loading is **idempotent by slug**: a scrape can be re-run and a bad translation fixed by loading it
again, and the learner keeps their place and their read mark — because read state lives in a
separate document.

## The rules

### Language resolution — the one surface where the switch changes content

The API resolves the variant, not the surface, and resolves it **once** so the list and the article
cannot disagree. Order:

1. exact language tag
2. same base language (`nl-BE` matches `nl`)
3. the pack's `contentLanguage` — a Dutch program showing English by default would quietly stop
   being practice
4. whatever exists

`inRequestedLanguage: false` says it fell back. A list of Dutch titles that silently turns English
because one article was never translated is worse than one that says so.

With no `language` asked for, an article opens in the pack's `contentLanguage` — there is no
interface-language setting to consult any more
([ADR-0025](https://maestro.fps4.nl/artifacts/art-dbxsm38th5)). The article page
lists the article's other variants as links (`?language=en`), so comparing with the original is one
click and the choice lives in the URL, like every other view state.

### The three filters

All three compose by **intersection**, and all are held in the URL rather than in component state —
that is what makes a filtered view bookmarkable and shareable-with-yourself-on-another-device.

| Filter    | Quantifier                            | Default                           |
| --------- | ------------------------------------- | --------------------------------- |
| `unread`  | —                                     | **true**: a queue, not an archive |
| `labels`  | **every** label named must be carried | none                              |
| `sources` | **any one** of the publications named | none                              |

`labels` narrows and `sources` widens because an article carries several labels but has exactly one
source: asking for two sources the way `labels` asks for two labels would always yield nothing.

Unread-by-default is the rule the whole surface is built on. A library where finished articles keep
their place stops being a queue and becomes an archive, and nothing in it says what to read next.
Read articles are never removed — the filter is a view, and `unread=false` brings them all back.

An article with no `source.site` has no source facet, and drops out of any source-filtered view the
same way one missing a label does. "Unknown" is not a publication a learner would ever mean to
choose; it would collect everything hand-loaded and read as if it were one more feed.

### Facets cover the whole library

Both `labels` and `sources` facets are computed over the learner's **entire** library for the pack,
never the filtered view. A filter that hides its own way out is a trap: narrow to one label and every
other label would vanish along with the articles carrying it.

Facets are sorted by unread descending, then total, then alphabetically — the list is a place to go
next, so whatever has most waiting belongs at the top. A facet with nothing unread is kept, showing
`0`, rather than disappearing.

### Listening texts

A text meant for the ear is an article with `mode: listen` and up to twenty keyed `listeningQuestions`
([US-0029](https://maestro.fps4.nl/artifacts/art-bxr1krtjxf), on ADR-0017, ADR-0014 and ADR-0035 §1). Who writes the
text and its questions is a coach session, beforehand; the runtime makes no audio and calls no model.

- The questions are `mcq` payloads, filed as **the learner's own items** in their own block `listening-questions` of
  the skill (a draft, never one of the skill's blocks on their pack page). The learner answers them through
  `POST /drills/:id/attempts`, graded by the key, and a wrong answer records an occurrence on **each category the
  question names** — the error log is written by the code that writes it for any keyed answer.
- **The text is for the ear.** The library list has no summary for a listening article, and `GET /reading/:articleId`
  gives no text or summary (`textWithheld: true`) until the learner asks with `?show=true`.
- A load is refused, naming it, for a key that names an option the question does not have, a category the skill does
  not declare, two questions with one stem, questions on an article that is not `listen`, or a listening article with no
  question; nothing of the batch is stored.
- Re-loading by slug keeps the progress on a question with the same stem (its key replaced), removes the ones no longer
  carried, and a load that says nothing about them leaves them. Removing the article, or the pack with its history,
  removes the questions and the progress on them.
- **The archive carries it**: the article with its `mode` and `listeningQuestions`, and the progress and attempts on the
  questions, which an import files before applying them.
- The audio of the text is US-0028 and its page is [Listening](listening.md) (US-0026); the library lists a listening text
  and opens it there. Not built here: the worker that writes the audio (US-0027).

### Questions and written answers

An article may carry up to twenty **questions**, loaded with it by a coach (who writes them is not decided
here); the importer reads them from `<slug>.questions.md` beside the article — a list, one question to an item,
an item optionally opening with `[id]` and the file's frontmatter optionally giving `minWords`. Each question
has an id that survives loading the article again (same prompt, or the id written out) and is never reused for
another question (the article remembers every id it has carried), so an answer given yesterday still says which question it answered.

The learner hands in written answers to them with `POST /reading/:articleId/answers`. Each hand-in is stored
`pending` as a written answer — a submission whose source is the article, with no block — and waits in the
written-answer queue, which the worker and a coach read through `/coach/v1/written-answers`. The queue item
carries the article's text in the content language, the questions, the answers, the skill's fine error
categories and the learner's domain profile, and no learner id or name. A correction of it goes through the
lesson's path: the same category check, the same counting on the error log (in the block the learner is on,
because the answer has none), and the same conflict on a second correction. The runtime judges nothing. The learner's own hand-ins to one
article, with their corrections, are read back with `GET /reading/:articleId/answers`.

### Textbooks

A learner may study from a **book**: their own textbook, held as an ordered set of **chapters**. A chapter is an
article that names its `book` (a slug the chapters share), with its `order` in the book, a `topic` and a list of up
to 200 `words` ([US-0034](https://maestro.fps4.nl/artifacts/art-9hsfnj0rpj), on ADR-0017). A book is no document of
its own: it is what the learner's chapters say it is, so it exists while it has chapters and is read in their order.

- A chapter is loaded like any article, by slug, and is the learner's alone: another learner's book is a `404`.
  The chapter's text is its bodies. **No text of a book is ever in this repository** (ADR-0006) — a publisher's or the
  learner's own, it is loaded into the database by a coach and tests use invented chapters.
- The book lists its chapters in order, each with topic, the count of its word list and the read mark. Read marks are
  the article's own (`readingState`), so reading a chapter anywhere in the library marks it here.
- The learner says which chapter they are on, `PUT /packs/:packId/books/:book/current`; one set stays until they
  change it, even once read. None set: the first unread chapter is current. A book with every chapter read and none set
  has no current chapter. Only that choice is stored (`bookState`); everything else is derived on read, and no score
  is kept.
- Loading a chapter again by its slug keeps its read mark and the learner's current chapter; its place, topic and list
  stay unless the load names the book again, when the load's are the chapter's.
- **The archive carries a book**: its chapters are articles in the archive, with book, order, topic, words and read
  mark, and the chapter set goes in `books` (by slug), applied on import only where the learner has none set.
- **The book's page** (`/books/{packId}/{book}`, US-0031) is where the learner works through it; see below.
- Not built here: loading a folder of chapters (US-0033), the chapter's words in the deck (US-0032) and topics as
  the order of practice (US-0030).

### Read state

Reversible, and **deliberately not automatic**. A surface that marks an article read when you scroll
to the bottom is guessing, and it guesses wrong for exactly the article you opened, skimmed and meant
to come back to. Read is a filter the learner controls, not a measurement of them.

There is no document for "not yet read" — its absence _is_ unread, so putting an article back deletes
the row.

Marking read **returns to the library**: the visit is over, the queue is what you want next, and the
article has left the default view. Putting it back does **not** navigate — undoing a mark is
something you do in order to stay.

### Ordering

Newest first, by `addedAt`. A fresh load lands at the top.

## API

```http
GET  /api/v1/packs/:packId/reading?labels=a,b&sources=a,b&unread=true|false&language=nl
GET  /api/v1/reading/:articleId?language=nl&show=true   (a listening article's text only with show=true)
POST /api/v1/reading/:articleId/read   { read: boolean }
GET  /api/v1/packs/:packId/books/:book   → { book: { chapters, current, currentSet, counts } }
PUT  /api/v1/packs/:packId/books/:book/current   { articleId | null }
POST /api/v1/reading/:articleId/answers   { answers: [{ questionId, text }] }
GET  /api/v1/reading/:articleId/answers   → { handIns: [{ submission, correction | null, waitsForWeeklyLimit }] }
```

Response shape and the four contract commitments are specified in
[`docs/api/endpoints.md`](../../api/endpoints.md#get-packspackidreading).

Every route is scoped to the calling learner **by the query filter itself**. Another learner's
article is a **`404`**, not a `403`: to them it does not exist. This is personalized content, and a
route that could return someone else's by guessing an id would be the whole feature's failure mode.

The list projection reads titles and summaries but **not** the markdown — the text is most of the
document and none of it is shown on a library screen.

## The screen

**The library** — filter rows, then cards:

```
Lezen                                                    12 · 9 ongelezen
[Alleen ongelezen] │ [Alles] [netwerken 4] [aws 2]
[Alle bronnen] [AWS Architecture Blog 3] [AG Connect 2]     ← only when >1 source
┌──────────────────────────────────────────────────────────────────────┐
│ Failover over meerdere regio's                    AWS Architecture   │
│ Een samenvatting…                                 7 min · nl         │
└──────────────────────────────────────────────────────────────────────┘
```

- **Filters are links, not a client component.** Nothing here needs to happen without a round trip,
  and the API is already applying the filters — resolving them twice, once on each side, is how the
  two end up disagreeing.
- A filter link **keeps whatever the other filters are set to**. `unread=true` is the API's default
  so it is left out of the URL rather than restated.
- The source row appears **only when there is more than one source**: with everything from one
  publication the filter would be a single pill that does nothing.
- The empty state distinguishes _nothing matches this filter_ from _all read_ — and when unread-only
  is on, offers the way back.

**The article** — title, source line, reading time, the resolved language, a fallback notice when
`inRequestedLanguage` is false, the markdown, and the read toggle.

**The library shows a book as one entry** (US-0031) — at the place of its first chapter in the list, with its name and
_n of m chapters read_, leading to the book's page; its chapters are not listed one by one. The count is the book's own:
with unread-only on (or a label or source chosen) the library is read once more, whole, so a book with two chapters read
says so. A book appears under the same filters as any article — when one of its chapters passes them — and an article in
no book is a card as before.

**The book's page** — the chapters in order, as a numbered list, each with its title (opening it as an article), topic,
the count of its word list and what the learner can do to it:

- The chapter the learner is on is marked with the words _You are here_ and `aria-current="step"`, and the line above the
  list names it (_You are on …_, or _Every chapter is read_). It is never carried by colour alone; a read chapter says
  _Read_.
- **Make current** says this is the chapter the learner is on (`PUT …/current`); the page reloads from the api.
- **Mark as read** is the article's own read toggle (`read-toggle.tsx`), staying on the page. When the chapter marked is
  the one the learner had set as current, the page also sets the next unread chapter after it as current — or clears the
  choice when there is none — so the page that returns has the next chapter current. With none set the api's rule
  (the first unread chapter) already gives it. The rule is `currentAfterDone` in `web/src/lib/books.ts`.
- **Add its words** (a chapter with a word list) calls `POST /reading/:articleId/words` (US-0032) and says in words, as a
  live region, how many were requested and how many skipped, that the rest can be added next when the call stopped at its
  limit, and links the word requests (`/flashcards?blockId=…&view=add`: the deck the new requests went to, else the pack's first).

**Under the text, when the article carries questions** — the learner answers where they read and reads the
correction in the same place (ADR-0035 §1, §11):

- Each question has a labelled answer box. A **draft** is kept in the browser (`localStorage`, per article) as the
  learner types and restored after a reload; it is dropped when the answers are handed in. A hand-in with no
  answer is refused on the page, before the api is asked.
- Each question can also be **answered by speaking**: under it, a closed "Answer this by speaking" opens the recorder
  ([speaking](speaking.md#the-recorder-us-0024)). The recording is a recording, not a hand-in, and has its own page; no
  audio is ever kept in the browser, unlike the draft.
- **What you handed in** lists every hand-in, newest first, each with its answers beside the questions and one
  status line, announced as it changes:

  | State                                                   | The page says                                                                                                           |
  | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | handed in, under ten minutes                            | it **waits for correction**                                                                                             |
  | ten minutes with no correction                          | the correction is **late**, and the answers **stay queued**                                                             |
  | the api says `waitsForWeeklyLimit: true` on the hand-in | it **waits for the weekly limit** (ADR-0035 §7) — never "late"                                                          |
  | corrected, with mistakes                                | each mistake: the learner's sentence, the corrected one, its fine category's **name and rule**, and the line of **why** |
  | corrected, no mistakes                                  | it was **corrected with nothing to change** — not the same as waiting                                                   |

  The rule is `web/src/lib/written-answers.ts`. While any hand-in waits, the page looks again every thirty
  seconds, so a correction appears without a reload. A category's name and rule are read from the skill
  (`GET /packs/:packId`), not from the correction, which carries the id only; an implied `.other` is named from its
  family and has no rule. One mistake is drawn by `correction-view.tsx`, which the session log uses too and speech
  will.

Reading time is `estimatedMinutes` when the loader gave one, otherwise counted **from the variant on
screen**, so a translation that runs longer than its original reports its own length.

### The markdown pipeline

`react-markdown` with `remark-gfm`, `rehype-slug` and `rehype-highlight`, styled by `article-prose`,
rendered on the server so the body ships as HTML with no client JavaScript. (It was the wiki's
pipeline until the wiki was removed, ADR-0028.)

> **`rehype-raw` must not be added to the reading route.** An article is scraped from somewhere
> else. `react-markdown` does not render raw HTML unless `rehype-raw` is added, and it refuses
> `javascript:` hrefs — which is precisely what makes this pipeline safe to point at untrusted text.

## Loading a library

`<slug>.<lang>.md` files in a directory, YAML frontmatter then markdown — one file per article _per
language_. An agent can write that layout, a person can proofread it, and a diff can show it, which
a single file holding both languages would not.

```
make import-reading SOURCE=./articles PACKID=… LEARNER=…
```

- Files sharing a slug are the same article; the tag after it is that variant's language.
- Article-level facts (`labels`, `source`, `estimatedMinutes`) belong to the article, not to a
  translation of it, and are taken from whichever variant declares them — first alphabetically wins,
  and a differing `source.url` is **warned** about rather than silently preferred.
- A variant with no title in frontmatter and no leading `#` heading is **dropped**, not imported
  under its filename: an untitled article is unfindable, and a wrong title is harder to notice than a
  missing file.
- A leading `#` that _is_ the title is stripped from the body, because the surface renders the title
  itself.
- `<slug>.listening.md` is a text for the ear, one file: its frontmatter names the `language` and the keyed
  `questions` (the shape the coach API takes, without `kind`), and the markdown is the text. It loads as one listening
  article; a slug that is also a reading article, a file with no `language` or no question, or a key that is broken is
  skipped with a warning naming the file.
- The importer validates with the **same schema** the API publishes through, so a file that would be
  refused on publish is refused here, where the filename is still in hand to name in the error.

### Loading a textbook

A textbook is loaded from a **folder of chapter files** with `--book` ([US-0033](https://maestro.fps4.nl/artifacts/art-kxj3r267sz)),
an operator task like the library's: run it where the book's files are, with a folder the operator names. The folder
stays outside this repository (ADR-0006) — a book's text is a publisher's and the learner's own — and the importer
prints no chapter text: its output and errors name files, slugs, orders and counts, never what a file says.

```
make import-book BOOK=~/books/my-textbook PACKID=… LEARNER=… [BOOKSLUG=…] [DRYRUN=1]
cd api && npm run import:reading -- --book ~/books/my-textbook --pack … --learner … [--book-slug …] [--dry-run]
```

```
my-textbook/
  01-begroeting.nl.md      <order>-<slug>.<language>.md
  01-begroeting.en.md      the same chapter in another language: same order, same slug
  02-op-het-station.nl.md
```

Each file is YAML frontmatter and then markdown, as an article is, with the chapter's facts in the frontmatter:

```
---
title: Begroeting                # or a leading "# Begroeting" heading
topic: Mensen begroeten          # optional: what the chapter is about, in a line
words: [de begroeting, groeten]  # optional: the chapter's word list, up to 200
---
```

- **The name is the place.** The number before the first dash is the chapter's `order`; the slug is what a later load
  finds it by. The book's slug is the folder's name in lower case, or `--book-slug`.
- **A bad book loads nothing.** Every file is read first. A file with no order prefix, a duplicate order, languages of
  one chapter at different places, no title, no text, a topic or word list of the wrong shape, or anything the API would
  refuse, stops the run before a request is made, and every such file is named. A parse error says the front matter
  is not valid, never what is in it.
- **A listening text is not a chapter.** A `<slug>.listening.md` in a book's folder stops the load, naming the file; load it with `--source`.
- **`--dry-run`** reads and checks the whole folder, lists each chapter by order, slug, languages and the size of its
  word list, and sends nothing.
- **Load it again after a fix.** A chapter is found by its slug and replaced in place: the learner's read marks and the
  chapter they set stay, and a chapter whose file did not change comes back as it was. A chapter dropped from the folder
  is not removed from the book; the importer only adds and updates.

## Deliberate refusals

- **No machine translation** anywhere in the runtime.
- **No inferred read state.**
- **No `rehype-raw`.**
- **Another learner's article does not exist** (`404`, never `403`).
- **Copyright is the loader's problem, not the runtime's.** Articles carry `source.url` and the
  surface shows it, but nothing here grants a right to copy anything. Material stays in one
  learner's private library, is never committed
  ([ADR-0006](https://maestro.fps4.nl/artifacts/art-69vqf82kdw)),
  and is never republished to anyone.

## Where the code is

|                                                     |                                                                                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Language resolution, filters, facets                | `api/src/domain/reading.ts`                                                                                                 |
| Library and article                                 | `api/src/services/reading.ts`                                                                                               |
| A listening article's questions, the text kept back | `api/src/domain/listening.ts` · `api/src/services/listening.ts`                                                             |
| Books: chapter order, the current chapter           | `api/src/domain/books.ts` · `api/src/services/books.ts`                                                                     |
| Routes                                              | `api/src/http/learner.ts` (learner) · `api/src/http/coach.ts` (loading)                                                     |
| Importer                                            | `api/src/importer/reading-source.ts`, `import-reading.ts`                                                                   |
| Screens                                             | `web/src/app/(app)/reading/page.tsx`, `[articleId]/page.tsx`, `web/src/components/read-toggle.tsx`                          |
| The book's page                                     | `web/src/app/(app)/books/[packId]/[book]/page.tsx` · `web/src/components/book-chapter-actions.tsx` · `web/src/lib/books.ts` |
| Questions, answers, corrections                     | `web/src/components/article-questions.tsx`, `correction-view.tsx`; `web/src/lib/written-answers.ts`, `fine-categories.ts`   |
| A learner's hand-ins to an article                  | `api/src/services/written-answers.ts` → `listForArticle`                                                                    |
| Strings                                             | `web/src/i18n/dictionaries.ts` → `reading`, `books`                                                                         |
