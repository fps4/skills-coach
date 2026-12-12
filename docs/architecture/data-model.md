---
title: Data model
status: current
date: 2026-08-01
---

# Data model

One MongoDB database ([ADR-0003](https://maestro.fps4.nl/artifacts/art-r0zn05qxrp)). Indexes are declared in
`api/src/db/client.ts` and applied at boot — there is no migration runner, because `createIndex` is
idempotent.

## Identifiers

Content identifiers are **deterministic**, derived from position and content rather than generated:

```
pack            demo-conversation-nl
block           demo-conversation-nl.b1              packId + order
  owned by a learner
                dutch-conversation-nl.ua1f3c9e2.b1   packId + hash(learnerId) + order
lesson          demo-conversation-nl.b1.l2           blockId + order
drill item      demo-conversation-nl.b1.d.00250fd6   blockId + hash(kind|term|sentence|stem)
  added by a learner
                demo-conversation-nl.b1.ua1f3c9e2.00250fd6
article         dutch-conversation-nl.r8f14e45f.multi-region-failover
                                                     packId + hash(learnerId) + slug
```

For a question the hashed key is its **stem**, so rewording a distractor or fixing a typo in an
explanation keeps the item — and the learner's progress on it. Changing the scenario itself makes a
new question, which is the right outcome: it is one.

This is what makes republishing safe. A lesson keeps its id when the block is re-imported, and a
drill item whose text has not changed keeps the learner progress attached to it — with random ids
every republish would silently reset everyone's streaks.

The owner is hashed rather than embedded, because these ids travel in URLs and do not need to name
anybody ([ADR-0012](https://maestro.fps4.nl/artifacts/art-3e10mq73dt),
[ADR-0015](https://maestro.fps4.nl/artifacts/art-brx6m1sth4)).

**An existing id is reused, never recomputed.** Everything above hangs off a block id, so giving a
block an owner by re-deriving its id would orphan every streak, submission and review under it.
`publishBlock` reads the block's stored `_id` and mints a new one only when there is none — which is
why blocks published before ownership existed keep their unnamespaced form permanently, and why the
migration that gave them an owner changed no identifier at all.

Events (submissions, corrections) get random ids: each is a new thing that happened, not a thing
that has an identity.

Derived keys: `enrollment = learnerId:packId`, `drillState = learnerId:drillItemId`,
`errorLog = learnerId:packId:category`, `blockReview = blockId:learnerId`,
`readingState = learnerId:articleId`.

## Collections

### Content

| Collection | Key | Notable indexes |
|---|---|---|
| `packs` | `_id = packId` | — |
| `blocks` | deterministic | `(packId, learnerId, order)` unique · `(packId, status)` |
| `lessons` | deterministic | `(blockId, order)` unique · `packId` |
| `drillItems` | content hash | `(blockId, lessonOrder)` · `packId` · `(learnerId, blockId)` sparse |
| `articles` | deterministic | `(learnerId, packId, addedAt desc)` · `(learnerId, labels)` |

A block's position is `(pack, owner, order)`. A missing `learnerId` indexes as null, which is what
lets a pack-wide block 1 and one learner's block 1 coexist under a single unique key. This is the one
index the codebase has had to replace rather than simply declare — `ensureIndexes` creates the new
one and drops the superseded `block_order_unique`, idempotently, on every boot.

A `lesson` holds `sections: Section[]` — an ordered array of the nine kinds
([ADR-0004](https://maestro.fps4.nl/artifacts/art-k3kayyraxs)). Nesting stays nested; this is the
shape that would have needed a table per section kind in a relational store.

`drillItems` are held separately from lesson prose because the two are read differently: prose is
read once, drill items are scheduled independently and forever. A vocabulary section appears in the
lesson *and* contributes term items — and because ids are content-derived, a term listed in both
places collapses to one item.

`articles` is content, but content owned by one learner
([ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03)): every read is scoped by
`learnerId` in the query filter itself, so another learner's article is *not found* rather than
forbidden. An article holds `bodies: ArticleBody[]` — one authored variant per language, which is
what makes it parallel text — plus free `labels` and an optional `source` (`url`, `site`, `author`,
`publishedAt`). Both `labels` and `source.site` are filter and facet axes on the library, and the
runtime interprets neither. Keying on the slug is what makes loading idempotent: re-importing a
corrected translation updates the article in place and keeps the learner's read mark, which lives
elsewhere.

The list endpoint never reads the bodies' markdown — it projects titles and summaries only, since
the text is most of the document and none of it is shown on a library screen.

### Learner state

| Collection | Key | Notable indexes |
|---|---|---|
| `learners` | random | `subject` **unique** |
| `enrollments` | derived | `(learnerId, packId)` unique |
| `drillState` | derived | `(learnerId, drillItemId)` unique · `(learnerId, blockId)` |
| `attempts` | random, append-only | `(learnerId, at)` · `(drillItemId, at)` |
| `readingState` | derived | `(learnerId, articleId)` unique · `(learnerId, packId)` |
| `bookState` | derived | `(learnerId, packId, book)` unique |

`learners` is keyed on the token's `sub` and holds no credentials
([ADR-0002](https://maestro.fps4.nl/artifacts/art-0k4nzt24qm)): display name
and a `profile` — the working world their blocks are written about
([ADR-0015](https://maestro.fps4.nl/artifacts/art-brx6m1sth4)). Free text, carried to an author
and interpreted by nothing. The unique index on `subject` is what makes lazy creation safe under
concurrent first requests.

A `drillItem` carries two things that used to be one. `learnerId` is *who sees it* — a word they
added, or the content of a block written for them. `origin` is *where it came from*, which decides
whether a republish may sweep it away and whether the learner may delete it. Absent on documents
written before the distinction existed, where `learnerId` still answered both.

`drillState` is the spaced-repetition state: `stage`, `streak`, `stage1Cleared`, `stage2Cleared`,
`mastered`, plus attempt counters. `attempts` is the append-only record behind it, including whether
the learner overrode a rejection.

`readingState` is to `articles` what `drillState` is to `drillItems`, and split off for the same
reason: an article is content and gets re-loaded, and a corrected translation must not arrive as
something unread. There is no document for "not yet read" — its absence *is* unread — so marking an
article unread again deletes the row rather than writing a flag.

A **book** is not a collection: it is the `articles` of one learner and pack that carry the same `book` slug, each a
chapter with `order`, `topic` and `words` (US-0034). `bookState` (`learnerId:packId:book`) keeps only the chapter the
learner set as the one they are on, apart from the chapters for the same reason; everything else about a book is derived
on read.

### The coaching loop

| Collection | Key | Notable indexes |
|---|---|---|
| `submissions` | random | `(status, createdAt)` — the queue · `(learnerId, lessonId)` · `(learnerId, blockId)` |
| `corrections` | random | `submissionId` **unique** |
| `errorLog` | derived | `(learnerId, packId, category)` unique |
| `blockReviews` | derived | `(blockId, learnerId)` unique |
| `quizSessions` | random | `(learnerId, startedAt)` · `(learnerId, blockId, startedAt)` |
| `practiceExams` | random | `(learnerId, packId, createdAt)` |
| `recordings` | random | `(status, createdAt)` — the queue · `(learnerId, createdAt)` · `(audioKept, analysedAt)` — the clean-up |
| `recordings.files`, `recordings.chunks` | GridFS | the audio itself, named by the recording's id; deleted 30 days after the analysis |
| `auditEvents` | random | `at` **TTL** · `(actor.subject, at)` |

`errorLog` now has **two** writers ([ADR-0014](https://maestro.fps4.nl/artifacts/art-xs9jprraf6)):
a coach's correction, and a wrong answer against a question's published key. Both go through
`services/error-log.ts::recordOccurrences`, so there is one implementation of the arithmetic and not
two that can drift.

A `quizSessions` document holds which items were asked and what was answered — and **nothing that was
derived from them**. The score, the per-category breakdown and anything resembling readiness are
computed on read, exactly as error-log status is, so they cannot disagree with the answers behind
them. A stored score would also be a persisted judgement about a person, which
[`../../AGENTS.md`](../../AGENTS.md) rules out.

A `practiceExams` document (US-0036) holds a sitting's draw, its answers and its clock, and no score: a keyed part's share is graded from the draw
and the answers on every read, and a written or spoken part's corrections are those of the submission or recording its answer became. It is not in
the learner's archive, and removing a pack removes it.

`(status, createdAt)` is the coach's work queue, oldest first. The unique index on
`corrections.submissionId` is what makes double-correction a `409` rather than a duplicate history.

An `errorLog` entry carries `count`, `firstSeen`, `lastSeen`, `lastBlockOrder`, `closedThrough`,
`cleanBlocks` and a derived `status`. **Status is never stored independently of the counters**, so
the two cannot disagree; and `cleanBlocks` is derived as `closedThrough − lastBlockOrder` rather
than accumulated, which is what makes closing a block idempotent.

There is no `sessionLogs` collection. A session log is a *view* over a submission and its
correction — deriving it means it can never drift from what actually happened.

`auditEvents` is bounded by a TTL index rather than by pruning logic.

## What the runtime derives rather than stores

- **Session logs** — submission + correction
- **Error-log status** — from `count` and `cleanBlocks`
- **Block progress** — from which lessons have corrected submissions
- **Deck summaries** — from `drillState`
- **Quiz scores and per-category accuracy** — from a sitting's answers
- **Which questions the next sitting asks** — from the error log, in `domain/quiz.ts`
- **The next-block brief** — from the error log, quiz accuracy, the ramp, the pack goal and method,
  and the learner's profile; and for a learner with no finished block, the same payload with the
  evidence half empty, so block 1 is not the one block written blind

That list is the point of the design: everything an author needs in order to write the next block is
computed from what happened, not maintained by hand alongside it.
