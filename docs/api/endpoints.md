---
title: API reference
status: current
date: 2026-08-01
---

# API reference

Two surfaces, deliberately disjoint. A learner works through material; a coach authors it and
corrects it. Neither can do the other's job — see [ADR-0002](https://maestro.fps4.nl/artifacts/art-0k4nzt24qm).

Every request carries `Authorization: Bearer <token>` issued by identity-service. Errors are always
`{ "error": { "code", "message", "details"? } }` with one of: `unauthenticated` (401), `forbidden`
(403), `not_found` (404), `invalid_request` (400), `conflict` (409), `internal` (500).

## Capabilities

| Role | Capabilities |
|---|---|
| `learner` | `lesson:read` `drill:practice` `drill:curate` `reading:track` `submission:write` `progress:read` `progress:restore` `speech:record` |
| `coach` | `lesson:read` `pack:publish` `submission:read-all` `correction:write` `review:write` `term:suggest` `queue:work` |
| `worker` | `queue:work` `term:suggest` |

`worker` is the worker's own role ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §10): the
word queue's two calls and the written-answer queue's two, and nothing else. It cannot publish, review, read
a submission or a learner, and `/mcp` refuses it as holding no coach capability. It corrects only through
`queue:work`, and only a written answer. A coach holds `queue:work` too, so a session can work a queue by
hand as the worker does. The worker's client in identity-service is `skills-coach-worker`.

An unrecognised role grants nothing and is logged. An absent `roles` claim is treated as `learner`.

## Ops

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Liveness — the process is up |
| GET | `/ready` | none | Readiness — MongoDB answers. `503` when it does not |
| GET | `/.well-known/oauth-protected-resource` | none | Protected-resource metadata (RFC 9728) — which authorization server guards this API. Served only when `MCP_RESOURCE_URL` is set; also at `…/mcp`, the resource-path form the RFC specifies |

Discovery is unauthenticated by necessity: a client cannot present a token it has no way to obtain.
The exemption is an exact-match path list (`http/ops.ts` plus the well-known paths), never a prefix.

`AUTH_AUDIENCE` is comma-separated, and `MCP_RESOURCE_URL` is appended to it automatically — one
service can be more than one OAuth *resource*, and a token bound to the MCP endpoint (RFC 8707)
carries that URL as its `aud` rather than the application's.

## Learner API — `/api/v1`

Every route is scoped to the calling learner. No route takes a learner id, so one learner cannot
reach another's work.

| Method | Path | Capability | Purpose |
|---|---|---|---|
| GET | `/me` | `progress:read` | Profile and enrollments. Creates the profile on first call |
| PATCH | `/me` | `progress:read` | `{ displayName?, profile? }`. No interface language (ADR-0025): a `uiLanguage` sent by an older client is stripped |
| GET | `/me/menu` | `progress:read` | Your folders and which skills show — every started skill placed exactly once |
| PUT | `/me/menu` | `progress:read` | Replace the menu wholesale. Reconciled with what you have started, never refused for it |
| GET | `/me/usage` | `progress:read` | This ISO week's model spend on your work and the weekly limit — see below |
| POST | `/me/menu/skills` | `lesson:read` | `{ packId, folderId? }` — add a skill from the library: **enrols** and shows it. `404` for an unpublished skill |
| GET | `/packs` | `lesson:read` | Every published pack, each with its `practiceExam` when its manifest declares one |
| GET | `/packs/:packId` | `lesson:read` | Pack and its blocks. **Enrols the learner** |
| GET | `/packs/:packId/blocks` | `lesson:read` | Published blocks only |
| GET | `/blocks/:blockId` | `lesson:read` | Block, lesson index, progress, deck summaries |
| GET | `/lessons/:lessonId` | `lesson:read` | Full lesson with typed sections, plus own submissions |
| POST | `/lessons/:lessonId/submissions` | `submission:write` | Submit written answers → `201` |
| GET | `/submissions` | `submission:write` | Own submissions. `?lessonId`, `?blockId`, `?status` |
| GET | `/submissions/:id` | `submission:write` | The session log. `403` for another learner's |
| GET | `/drills` | `drill:practice` | Due items as **prompts**. Requires `blockId` or `packId`. `?mode=learn` adds each card's back and records nothing. `?topic=` narrows a deck to one topic (`_all` is the whole deck); `?lead=true` opens it on the topic of the chapter you are on when that topic has cards due, and the topics list that topic first either way (`openedOn`, `leading` say so) |
| GET | `/drills/today` | `drill:practice` | Today's drills: the waiting drills of your Open and Practising fine categories as prompts, most recently wrong first, at most twenty; drills whose source sentence was corrected in your answers to the chapter you are on come first. `?packId`. See below |
| POST | `/drills/:drillItemId/attempts` | `drill:practice` | Grade an attempt — typed, or `{ self: got\|missed }` on a self-graded skill. A drill whose key was disputed is withdrawn: `409` |
| POST | `/drills/:drillItemId/dispute` | `drill:practice` | `{ reason }` — mark the key of one of your drills as wrong. The drill is withdrawn and its answers are left out of its category's state → `201`; again, `200`. See below |
| POST | `/drills/:drillItemId/reveal` | `drill:practice` | `{ stage }` — the back of a card on a self-graded skill. Records nothing |
| POST | `/drills/reset` | `drill:practice` | Clear progress for a scope. Refuses an unscoped reset |
| POST | `/quiz/sessions` | `drill:practice` | Start a sitting → `201` |
| GET | `/quiz/sessions` | `drill:practice` | Own sittings, newest first. `?packId`, `?blockId`, `?limit` |
| GET | `/quiz/sessions/:id` | `drill:practice` | Results and full review. `403` for another learner's |
| POST | `/quiz/sessions/:id/answers` | `drill:practice` | Answer one question |
| POST | `/quiz/sessions/:id/finish` | `drill:practice` | Close the sitting. Idempotent |
| POST | `/practice-exams` | `drill:practice` | `{ packId }` — sit the practice exam the skill declares: each part is drawn from what is loaded for you and the first part's clock starts → `201 { practiceExam }`. `409` names a part that cannot be filled; `404` when the skill declares no exam. See below |
| GET | `/practice-exams` | `drill:practice` | Own sittings, newest first, with where each part stands. `?packId`, `?limit` |
| GET | `/practice-exams/:id` | `drill:practice` | The sitting, the clock as of now, and the tasks of the parts started — never a key. `404` for another learner's |
| POST | `/practice-exams/:id/parts/next` | `drill:practice` | Start the next part's clock; only when the part before it is closed. `409` otherwise |
| POST | `/practice-exams/:id/parts/:part/answers` | `drill:practice` · `submission:write` for `text` | `{ taskId, chosen: [ref…] }` on a keyed part, `{ taskId, text }` on a written one → `201`. `409` once the part is closed or the task answered |
| POST | `/practice-exams/:id/parts/:part/recordings` | `speech:record` | `?taskId&durationSeconds`, the audio as the body — a spoken answer, stored and queued as `POST /recordings` does → `201 { recording, practiceExam }` |
| POST | `/practice-exams/:id/parts/:part/finish` | `drill:practice` | Close a part before its time runs out. Closing a closed part changes nothing |
| POST | `/practice-exams/:id/end` | `drill:practice` | End your sitting: every part not yet closed is closed now, started or not, and the skill is free for another sitting. A part never started reads `not-taken`; one ended early is graded on what was answered. Repeating it changes nothing |
| GET | `/practice-exams/:id/result` | `drill:practice` | Derived on read: a closed keyed part's share right against its pass mark, a written or spoken part's corrections as they arrive |
| POST | `/blocks/:blockId/terms` | `drill:curate` | Add a word of your own to this block's deck → `201` |
| GET | `/blocks/:blockId/terms` | `drill:curate` | The words you added to this block |
| PATCH | `/terms/:drillItemId` | `drill:curate` | `{ group }` — move one of your words to a topic, or out of any with blank. Streak kept |
| DELETE | `/terms/:drillItemId` | `drill:curate` | Remove one of your words, and its progress → `204` |
| POST | `/blocks/:blockId/term-requests` | `drill:curate` | `{ terms }` — ask a coach to fill words in → `201` |
| GET | `/blocks/:blockId/term-requests` | `drill:curate` | Your requests for this deck: open ones, and what was resolved in the last week |
| POST | `/term-requests/:requestId/accept` | `drill:curate` | Add the suggestion, with your edits, to the deck |
| POST | `/term-requests/:requestId/retry` | `drill:curate` | Send it back to the coach, dropping the suggestion |
| DELETE | `/term-requests/:requestId` | `drill:curate` | Throw it away. It can be asked for again |
| GET | `/search` | `lesson:read` | `?q` (≤ 200 chars), `?kind=guide\|card`, `?skill`, `?limit` (≤ 50, default 20) — guide sections and cards, ranked, with marked snippets, per-kind and per-skill counts. Only cards you may see; an empty `q` is an empty answer, not an error. Records nothing, and the query is not logged (ADR-0030) |
| GET | `/packs/:packId/reading` | `lesson:read` | Your reading library for this pack. `?labels`, `?sources`, `?unread`, `?language` |
| GET | `/reading/:articleId` | `lesson:read` | One article, in the resolved language. `?language`. A listening article's text is kept back until `?show=true`, and it opens only once its audio has arrived (`409` before) — see below |
| GET | `/reading/:articleId/audio` | `lesson:read` | The audio of your own listening text, in the type it was posted. `404` for another's, for a text that is not for listening, and while the audio has not arrived. See below |
| POST | `/reading/:articleId/read` | `reading:track` | `{ read: boolean }` — mark read, or put it back |
| POST | `/reading/:articleId/answers` | `submission:write` | `{ answers: [{ questionId, text }] }` — hand in written answers to the article's questions → `201` `{ submission }`. See below |
| GET | `/reading/:articleId/answers` | `submission:write` | Your own hand-ins to this article's questions, newest first, each with its correction or `null` while it waits, and `waitsForWeeklyLimit` → `{ handIns: [{ submission, correction, waitsForWeeklyLimit }] }`. `404` for another learner's article |
| POST | `/recordings` | `speech:record` | The body is the audio, `Content-Type` its type; `?lessonId&sectionId` or `?articleId&questionId`, and `?durationSeconds` — a recorded answer to a speaking prompt → `201` `{ recording }`. See Recordings below |
| GET | `/recordings/:recordingId` | `speech:record` | Your own recording: status, whether its audio is still kept and until when, and what has been made of it — `transcript`, `correction` (mistakes and slips apart) and `reply` (`text`, `hasAudio`, `audioKept`), each `null` until posted. `404` for another's |
| GET | `/recordings/:recordingId/audio` | `speech:record` | Your own audio, in the type it was sent. `404` for another's, and once deleted |
| GET | `/recordings/:recordingId/reply/audio` | `speech:record` | The audio of the reply to your recording. `404` for another's, before there is a reply, for a reply posted as text alone (`hasAudio` false), and once the recording's audio is deleted |
| GET | `/packs/:packId/books/:book` | `lesson:read` | One of your textbooks: its chapters in order, each with topic, word count and read mark, and the chapter you are on → `{ book }`. `404` for a book that is not yours. See below |
| PUT | `/packs/:packId/books/:book/current` | `reading:track` | `{ articleId }` — the chapter you are on; `{ articleId: null }` goes back to the first unread → `{ book }`. `404` for a chapter that is not in your book |
| POST | `/reading/:articleId/words` | `drill:curate` | `{ blockId? }` — a chapter's word list becomes word requests under the chapter's topic, skipping words already in the deck or already requested; at most 50 per call → `201` `{ requests, made, skipped, remaining }`. `404` for another learner's article; `409` for an article that is not a chapter. See below |
| GET | `/progress` | `progress:read` | Overview, or one pack with `?packId`. `decks.topics` is the current block's deck by topic; `errorLog.fine` is the pack's fine categories as `GET /error-log/categories` lists them, under the families in `errorLog.entries`; `decks.fix` counts your drills that fix a mistake; `reading` is `{ total, unread, listening }`, `listening` the listening texts among your articles (what the Listening tab is present on) |
| GET | `/error-log/categories` | `progress:read` | Where each of your fine categories stands: Open, Practising, Resting or Closed. `?packId`. See below |
| GET | `/archive` | `progress:read` | Everything about you, as a JSON attachment. `?audio=1` also carries the audio of your recordings — see Recordings |
| POST | `/archive/import` | `progress:restore` | Put an archive back. `?dryRun=true` reports and writes nothing |

### `GET /me/menu` and `PUT /me/menu`

```jsonc
{
  "folders": [{ "folderId": "nl", "name": "Nederlands" }],
  "placements": [
    { "packId": "woordtrainer-nl", "folderId": "nl", "hidden": false },
    { "packId": "some-other-skill", "folderId": null, "hidden": true }
  ]
}
```

The learner's own arrangement of their skills ([ADR-0021](https://maestro.fps4.nl/artifacts/art-qvnk9275y0)).
Order is array order — of folders, and of skills within a folder. `folderId` is chosen by the client
and must be 1–40 letters, digits, `-` or `_`; a malformed one is a `400`.

Both directions run through the same reconciliation, so the response is always complete: every skill
the learner has started appears exactly once, one never placed is appended loose and shown, a
placement for a skill they have not started is dropped, and one naming a missing folder moves out of
it. A `PUT` is therefore never refused for naming the wrong skills — it is corrected, and the
corrected menu is what comes back. Private to the learner; not on the coach surface. Travels in the
archive under `learner.menu`.

### `POST /me/menu/skills`

`{ "packId": "knowledge-graphs", "folderId": "arch" }` → `{ "menu": … }`, the whole reconciled menu.

Adding a skill from the "All my skills" page ([ADR-0024](https://maestro.fps4.nl/artifacts/art-th01aavge1)).
Enrols the learner exactly as opening the skill would, then places it **shown** — in `folderId` if
that folder exists, otherwise outside any folder. For a skill already started it shows it again and,
when `folderId` is given, moves it there; progress is untouched. `404` if no such skill is published.

### `GET /drills`

`?blockId` · `?packId` · `?lessonOrder` · `?kind=term|word-order|mcq|fix` · `?stage=1|2` · `?limit` ·
`?mode=practice|learn` · `?topic=<group>|_none|_all` · `?lead=true`

Returns `{ items: DueItem[], summary: DeckSummary, topics: TopicSummary[] }`, ordered least-practised
first.

**`?topic=`** serves only the cards whose `group` is that topic — or, with `_none`, the cards that have
none ([ADR-0031](https://maestro.fps4.nl/artifacts/art-x96hvpj8sa)). It applies in learn
mode too, and `summary` is then the topic's. `topics` is always the **whole** deck's —
`{ id, title?, description?, guides?, summary }` per topic — the skill's declared topics first, in
manifest order, with their title, line and guide slugs
([ADR-0032](https://maestro.fps4.nl/artifacts/art-wv9jymw50p)); then any undeclared label,
titled by itself, ordered with numbers compared as numbers; `_none` last and untitled — and empty for
a deck none of whose cards has a topic. A topic the deck does not have
serves nothing rather than the whole deck; a blank one is a `400`. `_all` is the whole deck, named.

**The chapter you are on leads** (US-0030). When you have a book in the deck's skill and its current
chapter's topic is one of the deck's, `topics` lists that topic first and `leading` names it. With
`?lead=true` and no `?topic=`, a deck whose chapter topic has a card due opens on it: `items` and
`summary` are that topic's, and `openedOn` names it. Without a book, or with no card due in the topic,
nothing differs from a deck without the parameter. Derived on read; nothing is stored.

**A prompt never contains its answer.** The trainers this replaces had to ship the answer to the
page in order to check it; here grading is server-side, so the answer arrives only after the learner
commits. An integration test asserts this.

A `term` prompt carries `hint` — the card's authored cue, or failing that its example — masked
wherever it contains the answer of the stage being asked, and `group`, the section the card belongs
to ([ADR-0027](https://maestro.fps4.nl/artifacts/art-ayah48kv09)).

**`?mode=learn`** is the one deliberate exception, and only because the learner asked for it: each
item also carries `card` — `{ expected, hint?, group?, example?, details? }`, the back of the card,
unmasked. Only `term` items are served in learn mode (a question bank in learn mode would be an
answer sheet), the stage gate still holds, and **nothing is written**: no attempt, no streak.

```jsonc
{
  "items": [{
    "drillItemId": "pack.b1.d.00250fd6b17e",
    "stage": 1,
    "prompt": { "kind": "term", "stage": 1, "prompt": "nadat", "hint": "Nadat ik had gegeten, …" },
    "progress": { "stage": 1, "streak": 0, "stage1Cleared": false, "mastered": false, "attempts": 0 }
  }],
  "summary": { "total": 20, "stage1Cleared": 3, "stage2Unlocked": 2, "mastered": 1, "inProgress": 19 },
  "topics": []
}
```

A `word-order` prompt carries `bank` (chunks, deterministically shuffled), `leadCue` (which chunk
must lead, when the item drills two orders) and `tip`.

An `mcq` prompt carries `options` (deterministically shuffled, and **carrying no marker of which are
correct**), `choose` (how many to select) and `multiple`. It has one stage — a question has no
reverse direction.

A `fix` prompt (a drill for one fine category) carries `form` (`gap`, `choose`, `order` or `rewrite`), `prompt`, `fineCategory`, and
`options` (`choose`) or `bank` (`order`), each deterministically shuffled. It never carries the key, its variants,
the reason or the mistake it came from. One stage.

### `POST /drills/:drillItemId/attempts`

```jsonc
{ "stage": 1, "given": "lead time", "override": false }
// word-order: "given": ["ik", "begin", "morgen", "met de cursus"]
```

`override: true` records that the learner rejected the grading and asserted they were right. It
counts as correct and is stored as an override — tolerant matching can never be complete, and hiding
the disagreement would be worse than recording it.

Returns the verdict, the expected answer, `acceptedAlso` (every form that would have been taken),
`marks` (per-chunk verdict), `otherValidOrder`, `alternative`, `tip`, and the new `progress`.

**Self-graded cards** ([ADR-0027](https://maestro.fps4.nl/artifacts/art-ayah48kv09)).
On a skill whose manifest says `flashcards: { grading: self }`, a card is answered with the learner's
own verdict after turning it over:

```jsonc
{ "stage": 1, "self": "got" }          // or "missed"; `given` may be omitted
```

It moves the same streak machine a typed answer does, and the attempt row records
`selfGraded: true`. A `self` grade is a `400` on a typed skill, on anything but a `term` item, and
alongside `override: true`. The response carries `selfGraded` (`false` for a typed answer).

### `POST /drills/:drillItemId/reveal`

```jsonc
{ "stage": 1 }
// → { "drillItemId": "…", "stage": 1, "expected": "…", "hint": "…", "group": "…",
//     "example": "…", "details": { "analogy": "…", "code": "…", "source": "…", "note": "…" } }
```

Turns a card over on a self-graded skill. **Records nothing** — no attempt, no drill state; the
learner's `self` attempt that follows is what moves the streak. It is logged at `info` like any read.
The gates an attempt passes apply: someone else's own word is a `404`, stage 2 before stage 1 is
cleared is a `400`, and a typed skill's card is a `400` — it is revealed by answering it.

`otherValidOrder: true` with `correct: false` means the learner built the *other* correct order —
good material, wrong round. Requesting stage 2 before stage 1 is cleared is a `400`.

### `POST /drills/:drillItemId/dispute`

`{ "reason": "…" }` — one line (1 to 300 characters, trimmed), and nothing else in the body.

A learner marks the key of a drill that fixes a mistake as wrong ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §8).
The drill is **withdrawn in the same write**: it is no longer in `GET /drills/today` or in `GET /drills`, and an
attempt at it is a `409`. Its answers are **left out of its category's state**, which is worked out again from the
answers that remain, since the correction that last named the category, each by the rule it was given by: a wrong
answer left out lets the run it broke carry on; a right one left out takes itself from the run and its day from the
days; with none left the category is Open again. A Resting category moves back only if the answers that remain no
longer rest it, and a Closed one stays. A drill disputed is also not one of the six waiting, so the next correction of
its category asks for new drills in its place.

`201 { drillItemId, withdrawn: true, reason, at }`. Disputing a drill again is the same dispute: `200`, the same body,
and the first reason stands; two at once file one. Someone else's drill, or one that is not there, is a `404`. A drill
that does not fix a mistake (a card, a question) has no generated key to dispute: `400`, as is a missing, blank or
over-long reason. Nothing is scored: the dispute is a record for the coach and the share below.

### `GET /drills/today`

`?packId`

Today's drills ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §7): `{ items, due }`.
`items` are prompts, never the key, each with the `category` it fixes (`packId`, `familyId`,
`fineCategory`, `name`, `status`); `due` is how many were waiting before the twenty-a-day limit cut
them. Answer each at `POST /drills/:drillItemId/attempts`. Only the caller's own, derived on every
read from their category states and their attempts; nothing is stored for it.

- Only the drills of **Open** and **Practising** categories. A Resting or Closed category offers none,
  and a category nothing has named has no state and offers none.
- The category **most recently wrong** first: the later of its last wrong drill answer and, while it
  is Open, the correction that named it. Within a category the drill left longest first (never
  answered first), then by id.
- Drills **from the chapter you are on** first (US-0030): one whose source sentence is a sentence
  corrected in your written answers to that chapter. They keep the order above among themselves,
  the rest follow, and the twenty counts them first. No book, or no answer to the chapter, changes nothing.
- At most **twenty**.
- **Never the same drill twice in a day** (UTC), right or wrong: a drill answered today is left out.
- A drill never answered, or last answered wrong, is due the next day. One answered right while its
  category is Practising returns **one day** after its first right answer, **three** after the second
  in a row and **seven** after the third and every later one; a wrong answer starts the count again.
  While the category is Open again, a drill answered before today is due whatever its run.

### `GET /error-log/categories`

Where each of the caller's fine categories stands ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §6).
Only the caller's own; a category nothing has named has no state and is not listed. Those that need
work come first (Open, Practising), then Resting and Closed, then by pack, family and id.

```jsonc
{ "categories": [{
  "packId": "demo-conversation-nl", "familyId": "word-order", "fineCategory": "verb-last",
  "name": "Verb last in a subordinate clause",
  "status": "practising",          // open | practising | resting | closed
  "run": 3, "daysRight": 2,        // right drill answers in a row, and the days they fall on
  "cleanPieces": 0,                // long clean pieces since it began resting
  "since": "2026-03-02T10:00:00.000Z",
  "implied": false,                // true on a family's `.other`
  "count": 4, "lastSeen": "2026-03-09T10:00:00.000Z",   // times named, and when last (0 and null if never logged)
  "closing": { "run": 5, "days": 3, "cleanPieces": 2, "minWords": 80 }   // the skill's numbers
}] }
```

The state moves by rule and only on two events. A **drill** for the category (`kind: fix`) answered:
the first answer makes it Practising; a run of `run` right answers on at least `days` different days
(UTC) makes it Resting; a wrong answer puts the run back at nothing. A **correction**: one that names
the category returns it to Open, whatever its state; a piece of at least `minWords` words (the
learner's own words, not the corrections') that does not name a Resting category is one clean piece,
and `cleanPieces` of them close it. The numbers are the skill manifest's `closing`, each defaulting
to 5, 3, 2 and 80. The state is advisory: it says nothing about the person.

### `GET /archive` and `POST /archive/import`

The learner's portable archive ([ADR-0020](https://maestro.fps4.nl/artifacts/art-fdst38c2hy)).
`GET` returns the whole file as `attachment; filename="skills-coach-YYYY-MM-DD.json"`.

```jsonc
{
  "kind": "skills-coach.learner-archive",
  "version": 1,
  "exportedAt": "2026-08-31T09:12:04.318Z",
  "packs": [{ "packId": "aws-sap-c02", "version": 7 }],
  "learner": { "profile": { "domain": "integration architecture" } },
  "drillState": [{
    "item": { "pack": "aws-sap-c02", "block": 1, "owned": false,
              "kind": "term", "digest": "00250fd6b17e", "own": false },
    "progress": { "stage": 2, "streak": 1, "stage1Cleared": true, "stage2Cleared": false,
                  "mastered": false, "attempts": 6, "correct": 4 },
    "updatedAt": "2026-08-30T20:11:00.000Z"
  }],
  "ownTerms": [], "attempts": [], "submissions": [], "corrections": [],
  "errorLog": [], "fineCategoryStates": [], "blockReviews": [], "quizSessions": [], "articles": [], "recordings": []
}
```

**References, not identifiers.** Several ids embed a hash of the `learnerId`, which is a
`randomUUID()` per identity subject — so the file carries what an id is made of and the import
re-derives it under whoever is importing. That is what makes a move to another deployment work.
A drill item's **content digest** travels; its text never does, so a learner's file holds no pack
material.

`POST /archive/import` returns a report rather than the data:

```jsonc
{
  "dryRun": true,
  "archive": { "version": 1, "exportedAt": "2026-08-31T09:12:04.318Z" },
  "packs": [{ "packId": "aws-sap-c02", "archived": 7, "live": 9 }],
  "sections": { "drillState": { "applied": 44, "unchanged": 0, "unresolved": 3 }, "…": "…" },
  "examples": [{ "section": "drillState", "ref": "aws-sap-c02/p1/pab12cd34ef56",
                 "why": "no such drill item on this system" }]
}
```

**Merge never demotes**: the further-along side wins, taken whole, and counters are maxed rather than
summed. There is no replace mode. A reference to material this system does not have is reported as
unresolved and skipped, never invented.

`400` for a file that is not an archive, a `version` this build cannot read, or a malformed row —
and in every case **nothing is applied**, because nobody can tell which half of a half-applied
archive landed. `403` for a coach token: this is a learner surface.

### `POST /quiz/sessions`

```jsonc
{ "blockId": "aws-sap-c02.b1", "mode": "practice", "size": 20, "limitSeconds": 2880 }
```

Assembles a sitting from the block's `mcq` items, weighted by what the learner keeps getting wrong:
questions testing a `recurring` category first, then least-practised, then id. Mastered items are
excluded. The order is **fixed at start**, so reloading resumes the same sitting rather than
assembling a fresh one from evidence that has since moved.

`mode` is the learner's choice, not the pack's. `practice` returns a verdict with each answer;
`exam` returns `result: null` until the sitting is finished. `limitSeconds` is advisory — the clock
runs out and says so, and nothing is voided.

`404` when the block has no questions; `400` when every question in it is mastered.

### `POST /quiz/sessions/:id/answers`

```jsonc
{ "drillItemId": "aws-sap-c02.b1.d.4f1c9a02", "chosen": ["b", "d"] }
```

Graded by the same path as any other drill attempt, so the sitting moves the same drill state and —
on a miss — writes the same error-log occurrence a coach's correction would
([ADR-0014](https://maestro.fps4.nl/artifacts/art-xs9jprraf6)).

Scoring is **set equality**: for a multiple-response question every correct option must be selected
and no incorrect one. No partial credit, and no `override` — tolerant matching exists because free
text cannot be enumerated, and a list can be. An empty `chosen` is a deliberate skip and is graded
wrong, as the exam does.

Returns `{ session, result }`, where `result` is `null` in exam mode and otherwise carries `correct`,
`expected`, `correctRefs`, `explanation`, `distractors` and `sourceRefs`. Answering the same question
twice, or one not in this sitting, is a `400`.

### `POST /quiz/sessions/:id/finish`

Returns `{ session, score, byCategory, complete, review }`. `score` and `byCategory` are computed on
read and never stored. `review` is every question asked with its key and explanation — in exam mode
this is the first point at which any of it is revealed.

Idempotent: finishing twice keeps the first `finishedAt`.

### `/practice-exams` — a sitting of the exam a skill declares

([US-0036](https://maestro.fps4.nl/artifacts/art-64atr78kn1), on ADR-0035 §1, §4 and ADR-0014.) The skill's `practiceExam` (see below) says
how a sitting is laid out; the runtime draws it, keeps the clock and works out the result. It calls no model.

**Starting.** One sitting of a skill at a time: while you have one with a part not yet closed (a part not started counts as not closed; one whose time ran out counts as closed), a start is a `409` naming it and saying it can be ended (`POST /practice-exams/:id/end`). Decided in the store, so two starts at once leave one sitting. `POST /practice-exams { "packId": "…" }` draws each declared part, in order, and starts the **first part's clock** in the runtime.
The sitting copies each part's declaration, so a republish does not change one under way. The draw takes whole groups from what is loaded for you:
a **reading** part from the `mcq` questions of the skill's published blocks (not a drill you disputed, and not the drafts your listening
questions and drills are filed in); a **listening** part from the questions on your listening texts **whose audio has arrived** (a text with no
audio cannot be drawn); a **written** and a **spoken** part from the questions on the articles in your library that are meant to be read, a
question drawn for one part never drawn for another in the sitting. A part that cannot be filled is a `409` that names it and what is there —
`part 2 (keyed-listening) cannot be filled: it needs 8 tasks and 5 of listening questions whose audio is ready are there` — and nothing is stored.
`404` for a skill with no `practiceExam`.

**The clock is the runtime's.** A part is open from its stored start for its `minutes` and closed from then on, or when you close it; the browser's
clock decides nothing. Every call that reads the sitting shows a part whose time has passed as closed, and an answer that arrives late is judged
against the stored start and refused with `409`, not kept. Nothing extends a part or starts it again: **the next part starts only when you ask**
(`POST …/parts/next`), and only once the one before it is closed. Two requests at once start it once and answer the other `409`.

**Answering.** `chosen` on a keyed part (an empty list is a deliberate skip), `text` on a written one, audio on a spoken one; the part decides
which, and the other kind is a `400`. A task is answered **once**: a replay, and all but one of any that arrive together, are `409`. A keyed
answer stores the options chosen and nothing about whether they were right. A written answer enters the written-answer queue as an answer to the
article's question — a submission whose source is the article, as a hand-in on the article's page is — and a spoken one the recordings queue, with
a recording's own limits. What those queues hand the worker is what they hand it for any answer: the work, and nothing that names you or the
sitting. The weekly limit holds these as it holds any (`waitsForWeeklyLimit` in the result).

**What you are shown.** The sitting names each part's `status` (`not-started`, `open`, `closed`), `startedAt`, `deadline` and `secondsLeft`, and
the tasks of the parts that have started. A keyed task is its question and options — the key is not in it, nor in anything else, **until the part is
closed**. `current` is the part under way and `next` the one you may start, both from 1; `now` is the runtime's clock when it was read.

**Ending a sitting.** `POST /practice-exams/:id/end` closes every part not yet closed, started or not, at the runtime's time, and gives up the
skill's place in the same write; an answer or a start arriving at the same moment is either before it, and counted, or after it, and refused. A part
ended early is graded on what was answered, as one that ran out is; a part never started has status `not-taken` and shows no tasks, and in the
result is not a result of nothing right. Ending twice changes nothing; another learner's sitting is a `404`. Answers already handed in stay queued.

**The result** is worked out from the draw and the answers on every read and is never stored:

```jsonc
{ "result": { "finished": false, "passMarkNote": "A pass mark is the skill author's estimate …",
  "parts": [
    { "part": 1, "kind": "keyed-reading", "status": "closed",
      "keyed": { "asked": 12, "answered": 9, "correct": 7, "share": 0.5833, "passMark": 0.6, "reachesPassMark": false,
                 "tasks": [ { "taskId": "p1t1", "stem": "…", "options": […], "chosen": ["a"], "answered": true, "correct": true,
                              "correctRefs": ["a"], "explanation": "…", "categories": ["…"] } ] } },
    { "part": 3, "kind": "written", "status": "open",
      "prompts": { "unanswered": 0, "waiting": 1, "corrected": 1, "mistakesByCategory": { "word-order": 2 },
                   "tasks": [ { "taskId": "p3t1", "status": "corrected", "waitsForWeeklyLimit": false, "submissionId": "…",
                                "correction": { "items": […], "categoryTally": { "word-order": 2 }, "note": "…", "at": "…" } } ] } } ] } }
```

A keyed part's result appears once the part is closed, with its key and why; a task left unanswered counts as wrong. `passMark` is **the skill
author's estimate** — the real exam's pass mark is a scale score whose raw equivalent is not published — so `reachesPassMark` says how a part went
against that estimate, and nothing in a result says that you would pass the exam. A written or spoken part has **no pass mark**: how one is
judged is not decided, so the result lists its corrections and their mistakes by category as they arrive (a spoken one with its slips set apart,
and its transcript and reply on `GET /recordings/:id`).

**Stored:** the draw, the answers and the clock — no score, and no field one could be read from. **In the archive:** no. A sitting is bound to this
runtime's clock and to a draw made from what is loaded here, so it is not part of what a learner takes away; the recordings handed in during one
are, as any are; its written answers are not, since an article's written answers are not carried in the file (ADR-0035 §1). Removing a skill with its history removes its sittings.

### `POST /blocks/:blockId/terms`

```jsonc
{ "term": "de begroting", "translation": "the budget", "example": "De begroting klopt." }
// optional, as on any card: "hint", "group", "details": { …, "analogy", "code", "source" }
```

A word the learner adds themselves ([ADR-0012](https://maestro.fps4.nl/artifacts/art-3e10mq73dt)).
It becomes an ordinary `term` item in that block's deck — same prompting, same tolerant matching,
same streak machine — owned by the learner who added it.

**Idempotent by content**, as publishing is: adding a word already there returns the same
`drillItemId` and updates its translation, so a correction does not cost the streak. Private —
another learner cannot list it, practise it or delete it even knowing its id, and it does not appear
on the coach surface. **A republish of the block never deletes it**; the publish sweep only removes
what the pack itself no longer defines.

### Word requests — `/blocks/:blockId/term-requests` and `/coach/v1/term-requests`

A learner names words; a coach fills them in; the learner decides
([ADR-0023](https://maestro.fps4.nl/artifacts/art-n783dnmv51)).

```jsonc
// POST /api/v1/blocks/woordtrainer-nl.b1/term-requests
{ "terms": ["verdwijnen", "ondanks"] }        // trimmed, deduplicated case-insensitively, at most 50

// GET /coach/v1/term-requests — what a coach sees. No learner, no deck.
{ "requests": [{ "requestId": "…", "term": "verdwijnen", "contentLanguage": "nl",
                 "translationLanguage": "en", "status": "requested", "requestedAt": "…",
                 "topics": [{ "id": "work", "title": "Work & meetings" }, …] }] }   // the skill's declared topics

// PUT /coach/v1/term-requests/:requestId/suggestion
{
  "translation": "to disappear, to vanish",
  "example": "De kat verdween achter het huis.",
  "details": {
    "partOfSpeech": "verb — strong",
    "forms": [{ "label": "past", "value": "verdween, verdwenen" }, { "label": "perfect", "value": "is verdwenen" }],
    "exampleTranslation": "The cat disappeared behind the house.",
    "synonyms": ["wegraken"], "antonyms": ["verschijnen"],
    "note": "Perfect tense takes zijn."
  }
}

// POST /api/v1/term-requests/:requestId/accept — edits win field by field; `omit` leaves fields off
{ "translation": "to disappear", "omit": ["antonyms"] }
```

A chapter's words come in the same way (US-0032):

```jsonc
// POST /api/v1/reading/:articleId/words    — body optional; `blockId` names the deck when the skill has more than one block
{ "blockId": "woordtrainer-nl.b1" }
// → 201
{ "requests": [{ "requestId": "…", "term": "verdwijnen", "status": "requested", "topic": "the chapter's topic", … }],
  "made": 1, "skipped": 3, "remaining": 0 }
```

A word already in the deck, or already requested and not yet decided, is skipped. No more than 50 are asked for in
one call; `remaining` counts the new words past that, to be added by calling again. The request keeps the chapter's
topic, and accepting it files the word there — the learner's own edit of the topic wins, and the suggestion's topic
yields to the chapter's. The topic is the learner's: the coach queue does not carry it.

A suggestion may also carry `hint`, and `details.analogy`, `details.code` and `details.source` — the
lines of a concept card ([ADR-0027](https://maestro.fps4.nl/artifacts/art-ayah48kv09));
`omit` takes each of them too.

A suggestion may carry `group`: the topic the word belongs in, ideally one of the request's `topics` by
id ([ADR-0033](https://maestro.fps4.nl/artifacts/art-7rt63cqhhk)). `topics` is
the skill's **declared** list only — never the labels a learner made up for their own words. Accepting
takes `group` like any field — an edit moves the word, `omit: ["group"]` leaves it in no topic.

`requested → suggested → added`, or `discarded`; `retry` sends a suggested or discarded request back
to `requested`. Accepting what was never suggested, or touching an added one, is a `409`. Asking for a
word already waiting returns the existing request. Another learner's request is a `404`.

The accepted card becomes an ordinary own word — the same as `POST /blocks/:blockId/terms`, which
also takes `details` now. Details are shown after an answer (`example` and `details` on a term's
attempt result) and never graded.

### `GET /packs/:packId/reading`

`?labels=a,b` · `?sources=a,b` · `?unread=true|false` · `?language=nl`

The learner's own library ([ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03)).

```jsonc
{
  "articles": [{
    "articleId": "dutch-conversation-nl.r8f14e45f.multi-region-failover",
    "slug": "multi-region-failover",
    "labels": ["netwerken", "aws"],
    "source": { "url": "https://aws.amazon.com/blogs/…", "site": "AWS Architecture Blog" },
    "addedAt": "2026-08-08T09:00:00.000Z",
    "readAt": null,
    "language": "nl",
    "title": "Failover over meerdere regio's",
    "inRequestedLanguage": true,
    "languages": ["nl", "en"]
  }],
  "labels": [{ "label": "netwerken", "total": 6, "unread": 4 }],
  "sources": [{ "site": "AWS Architecture Blog", "total": 5, "unread": 3 }],
  "counts": { "total": 12, "unread": 9 }
}
```

Four things this contract commits to:

- **Unread by default.** `unread=false` brings read articles back; nothing is ever deleted by being
  read. `POST /reading/:articleId/read` with `{ "read": false }` puts one back.
- **`labels` narrows** — an article must carry *every* label named. The facets describe the whole
  library rather than the filtered view, so a filter always shows its own way out.
- **`sources` matches any** — an article must come from *one of* the publications named. The
  opposite quantifier to `labels`, because an article carries several labels but has only one
  source: asking for two sources the way `labels` asks for two labels would always return nothing.
  An article with no `source.site` has no facet and drops out of any source-filtered view. All
  three filters compose by intersection, and the `sources` facets cover the whole library for the
  same reason the label ones do.
- **The api resolves the language, not the surface.** With no `language`, the variant is the
  pack's `contentLanguage` (ADR-0025). A `language` picks a variant by exact tag, then same base
  language, then falls back to the pack's `contentLanguage`, then whatever exists. `inRequestedLanguage: false` says it fell back, so the
  surface can tell the learner instead of silently changing language on them.

`GET /reading/:articleId` returns the same shape plus `body` — the markdown of the resolved variant — and
`questions`: `[{ id, prompt, minWords? }]`, up to twenty, empty when the article carries none. Another learner's
article is a `404`, not a `403`: to them it does not exist.

**A listening article** (`mode: "listen"`, US-0029) is a text for the ear. The list and the article carry `mode` (`"read"` or
`"listen"`); for a listening article the library list has no `summary`, and `GET /reading/:articleId` has `body: ""`, no
`summary` and `textWithheld: true` until the learner asks with **`?show=true`**, which returns them as for any article
(`textWithheld: false`). It also carries `listening: { blockId, itemIds }`: its keyed questions, which are the learner's own
`mcq` items, read with `GET /drills?blockId=` (no key in them) and answered with `POST /drills/:id/attempts`, graded by the key,
a wrong answer recording an occurrence on each category the question names. Nothing is added to the learner's route list: it is the
same route, and the question handling is the drills'.

**The audio of a listening text** (US-0028). The runtime makes no audio and calls no speech service: loading a listening text
queues one request for its audio, the worker or a coach speaks the text and posts the bytes, and the runtime keeps and serves them.

- **The queue.** `GET /coach/v1/listening-audio` (`queue:work`, for the worker and a coach) hands the work and never the learner:
  `{ requests: [{ requestId, createdAt, text, contentLanguage, characters }] }`, oldest first. `requestId` is random and opaque; there
  is no learner id, name or email in it, and no article id (those embed a hash of the owner). A learner past `WEEKLY_MODEL_LIMIT_USD`
  has their requests left out until the week turns. Two loads of the same wording at once ask once.
- **Posting.** `POST /coach/v1/listening-audio/:requestId` takes **the audio as the body** (`Content-Type` one of `audio/webm`,
  `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`, `audio/x-wav`; at most 10 MB, as a recording is; a body past it is refused by
  its declared length, or as soon as it passes the limit when sent chunked, and is never buffered beyond it). Optional
  `?model&costUsd&audioSeconds` — `model` and `costUsd` together — are filed as the learner's usage for the week, as any post's cost
  is (`GET /me/usage`), and are never echoed back. `201 { audio: { requestId, mediaType, bytes } }`; `400` for another type, no
  audio, too much, or a cost without a model; `404` for a request that is not there; **`409` when the request already has its audio
  or is being given it** — the first post stands, also when two arrive at once.
- **Once per wording.** A request is keyed by a digest of the text and its language. Loading the same wording again queues nothing;
  changed wording queues one new request, and the old audio is served until the new arrives, then replaced. A text that becomes a
  reading text takes its requests and audio away.
- **The learner.** `GET /packs/:packId/reading` lists a listening text with `audio: "preparing"` until its audio has arrived, then
  `"ready"` (absent for a reading text). A text whose audio has not arrived cannot be opened: `GET /reading/:articleId` is a `409`.
  `GET /reading/:articleId/audio` serves the bytes with `Cache-Control: private, no-cache` — the learner's own only, another's is a
  `404`. The text itself stays withheld as above.
- **Its questions wait for the audio.** While a listening text has never had audio, its keyed questions are not offered anywhere a
  learner meets drills — `GET /drills` and its counts, `GET /drills/today`, a quiz sitting's questions — and `POST /drills/:id/attempts` on
  one is a `409` saying the audio is being prepared. They appear when the first audio arrives. While the audio is made again after
  changed wording the old audio still plays, so the questions the load left stay offered. Derived on every read; nothing is stored for it.
- **Kept, and removed.** The audio is kept as long as the text is: removing the article (`DELETE /coach/v1/reading/:articleId`) or
  the pack (`remove-pack --including-history`) removes the bytes. **It does not travel in the learner's archive** — the text does,
  and importing a listening text asks for its audio again, as loading it does.
- There is no MCP tool for either coach route: a tool result is JSON text, and `/mcp` is shut to the worker.

### `GET /packs/:packId/books/:book`

`?language=nl` picks the language the chapter titles are shown in, as for the library.

A textbook ([ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03), US-0034). A book is not a document of its own: it is the learner's articles in this pack that name it, each a **chapter** with its place in the order, a topic and a word list.

```jsonc
{
  "book": {
    "packId": "dutch-conversation-nl",
    "book": "invented-book",
    "chapters": [{                       // in the order of the book
      "articleId": "dutch-conversation-nl.r8f14e45f.chapter-one",
      "slug": "chapter-one",
      "order": 1,
      "title": "Hoofdstuk een",
      "topic": "the topic of the chapter",   // null when none was loaded
      "wordCount": 24,                       // the size of its word list
      "readAt": null
    }],
    "current": "dutch-conversation-nl.r8f14e45f.chapter-one",   // null once every chapter is read and none was set
    "currentSet": false,                 // true when the learner set it; false when it is the first unread
    "counts": { "total": 12, "unread": 12 }
  }
}
```

- **The learner's own.** A book of another learner, or one with no chapters, is a `404`, never a `403`. `PUT …/current` is a `404` for a chapter that is not in this learner's book.
- **Derived on read.** Nothing is scored or stored for a book but the chapter the learner set; `current` is that chapter while it is in the book, otherwise the first unread chapter.
- **Re-loading a chapter by slug** keeps its read mark, and its place, topic and word list unless the load names the book again; the chapter the learner set is kept too.
- **It travels in the archive** (`GET /archive`): the chapters as articles, with their book, order, topic, words and read mark, and the chapter set per book in `books: [{ pack, book, current }]`, applied on import only where the learner has none.

### `POST /reading/:articleId/answers`

```jsonc
{ "answers": [{ "questionId": "q1", "text": "…" }, { "questionId": "q2", "text": "…" }] }
```

Stores one written answer per hand-in, `pending`, with `source: { kind: "article", id }` and no block, and
returns `201 { submission }`. It waits in the written-answer queue (`GET /coach/v1/written-answers`).
Answers with no text are dropped. `400` when none has text, when a `questionId` is not one of the article's
questions, when the same question is answered twice, or when the article carries no questions. Another
learner's article is a `404`. The learner reads the correction back from `GET /submissions/:id`, which
says `waitsForWeeklyLimit: true` for a pending written answer while the learner is past the weekly model limit
(see `GET /me/usage`).

### `GET /me/usage`

[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §7. The caller's own week, added up from what the
worker posted for their work — the figure is derived on every read, nothing is counted in advance:

```jsonc
{ "usage": {
  "week": "2026-W50", "from": "2026-12-07T00:00:00.000Z", "to": "2026-12-14T00:00:00.000Z",   // ISO week, UTC
  "costUsd": 0.75, "inputTokens": 1510, "outputTokens": 305, "audioSeconds": 12.5,
  "limitUsd": 5,             // WEEKLY_MODEL_LIMIT_USD, or null when none is configured
  "overLimit": false         // true once costUsd is past limitUsd (at the limit is not past it)
} }
```

While `overLimit`, the learner's new items are left out of the worker's queues and their own reads say so: a
word request in `GET /blocks/:blockId/term-requests` and a written answer in `GET /submissions/:id` carry
`waitsForWeeklyLimit`. They are listed again once the week turns, nothing is lost. With no limit configured
nothing is held back.

### `GET /reading/:articleId/answers`

`{ "handIns": [{ "submission": { … }, "correction": { … } | null, "waitsForWeeklyLimit": false }] }` — the
caller's own hand-ins to the article, newest first, at most twenty, each shaped as `GET /submissions/:id`
shapes it, `waitsForWeeklyLimit` included (true while the hand-in is pending and the learner is past the
weekly model limit). It is how the article
page shows what was handed in, and what was said of it, when the learner comes back. Empty when nothing was
handed in. Another learner's article is a `404`; a hand-in is never returned to anyone but its writer.

### Recordings — `/api/v1/recordings` and `/coach/v1/recordings`

[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 step 1, §8, §9. A learner's spoken answer to a speaking prompt: a
lesson's `speak` section or one of an article's questions. The audio is kept in the runtime's own MongoDB (GridFS, [ADR-0003](https://maestro.fps4.nl/artifacts/art-r0zn05qxrp)),
which is a sizing point: at most 10 MB a recording.

`POST /recordings` takes **the audio itself as the body**, not JSON. `Content-Type` is one of `audio/webm`, `audio/ogg`,
`audio/mp4`, `audio/mpeg`, `audio/wav`, `audio/x-wav` (parameters such as `;codecs=opus` are allowed and not kept).
The query says which prompt it answers, and how long it lasts (the length is the client's word; the size is checked on the bytes):

```
POST /api/v1/recordings?lessonId=<lesson>&sectionId=<speak section>&durationSeconds=42
POST /api/v1/recordings?articleId=<article>&questionId=<q1>&durationSeconds=42
```

`201 { recording }`, stored `pending`: `{ recordingId, prompt, status, mediaType, bytes, durationSeconds, createdAt,
analysedAt, audioKept, keptUntil, audioDeletedAt, waitsForWeeklyLimit }`. `400` for audio over 10 MB (refused by its declared
length before it is read), another media type, no audio, a length over 300 seconds or none, a section that is not a speaking
prompt, an article question that does not exist, or a prompt named in both ways or neither. `404` for a lesson or article that is
another learner's, as for reading it. Another learner's recording, and its audio, are a `404`.

**Thirty days, and a backstop.** The audio is kept for 30 days after the recording is analysed, then deleted by the runtime.
The api runs the clean-up once when it starts and then every 24 hours (`services/recordings.ts::deleteExpiredAudio`): it removes
the file and its chunks from GridFS and marks the recording `audioKept: false` with `audioDeletedAt`. Nothing else of the
recording is touched, so its transcript and correction stay. **A recording never analysed has its audio deleted
`RECORDING_UNANALYSED_KEEP_DAYS` (default 90) days after it was made**, by the same job, so a worker that never comes does not leave
a voice stored without end — **a choice made by the builder, for the architect to confirm** (ADR-0035 §9 counts only from the
analysis). `keptUntil` is the 30th day after the analysis, and until there is one the backstop's day.

**How much one learner may hold.** At most `RECORDING_MAX_KEPT_MB` (default 200) megabytes and `RECORDING_MAX_KEPT_COUNT`
(default 100) recordings with their audio kept, whichever comes first; a further upload is a `400` saying so and that audio is
deleted 30 days after its analysis. Audio that has been deleted no longer counts. A removed pack
(`remove-pack --including-history`) takes its recordings and their audio with it.

**In the archive.** `GET /archive` carries a `recordings` list with each recording's record and **not its bytes**: `audio: null`,
and `audioKept` saying whether the runtime still holds the audio (`true` with `audio: null` means it was left out of the file, not
deleted). `GET /archive?audio=1` adds the base64 audio of the ones still kept, oldest first, up to 48 MB of audio in all; one past
that is left out as by default. **An archive with audio can be too large to import** (the import takes 32 MB); the default one is
small. An import reads the list and ignores it entirely — it is never refused for it — and restores no recording.

**Over the limit.** Audio past 10 MB is a `400`, refused on its declared length before it is read, and, when sent chunked with
no length, as soon as the body passes 10 MB.

**The queue** (`GET /coach/v1/recordings`, for the worker and a coach, both `queue:work`) hands the work and never the learner:

```jsonc
{ "recordings": [{
  "recordingId": "…",                       // opaque, random; the path of the audio
  "status": "pending", "createdAt": "…", "mediaType": "audio/webm", "bytes": 61440, "durationSeconds": 42,
  "contentLanguage": "nl",
  "prompt": { "text": "…", "requirements": ["…"] },
  "article": { "title": "…", "language": "nl", "text": "…" },     // for an article's question, else null
  "fineCategories": [{ "id": "word-order.verb-last", "familyId": "word-order", "name": "…", "rule": "…", "example": { "wrong": "…", "right": "…" }, "implied": false }],
  "profile": { "domain": "…" }                                    // the learner's working world, or null
}] }
```

No learner id, name or email, and no lesson or article id (those embed a hash of the owner). A learner past
`WEEKLY_MODEL_LIMIT_USD` has their recordings left out until the week turns. `GET /coach/v1/recordings/:recordingId/audio`
returns the bytes with `Cache-Control: private, no-store`. There is no MCP tool for either: a tool result is JSON text,
and `/mcp` is shut to the worker. Each item also says where the worker has got to — `transcript` (the text once posted,
else `null`), `corrected` and `replied` — so a pass after a failed one posts only what is missing.

**What the worker posts back** ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 steps 2-4, §7;
[ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §9), in this order, all `queue:work`:

- `POST /coach/v1/recordings/:recordingId/transcript` `{ text, usage? }` — what was said, word for word, up to 20 000
  characters. The learner reads it at once (`GET /recordings/:recordingId` → `transcript`). `201 { recordingId, stored: "transcript", at }`.
- `POST /coach/v1/recordings/:recordingId/correction` — the body of a written answer's correction (`items`, `ratings`,
  `note`, `model`, `usage`) with each item either `{ kind: "mistake", original, corrected, categories, explanation? }` —
  at least one category the skill declares, a family's id filing under its `.other`, as for writing — or
  `{ kind: "slip", original, explanation? }`, a restart or a filler, which names no category (naming one is a `400`).
  The mistakes go through the same code a written correction does: they count on their fine category and its family in
  the error log, move the fine categories' states (the transcript's words are the piece's length), and ask for drills.
  **A slip is counted nowhere**: it is kept on the correction, as said, and the learner reads it marked apart. Mistakes
  that fell under a family's `.other` are in `GET /packs/:packId/unfiled` as a written one's are. `201 { recordingId,
  stored: "correction", correctionId, categoryTally, slips, at }`, where `slips` is a number. `409` if there is no
  transcript yet.
- `POST /coach/v1/recordings/:recordingId/reply` `{ text, audio, mediaType, durationSeconds, usage? }` or `{ text, usage? }` —
  the short reply: `text` up to 2 000 characters, `audio` base64 of at most 3 MB in one of the recording types,
  `durationSeconds` more than 0 and at most 60. **The audio is optional, as a whole**: the worker posts a reply with
  no `audio`, `mediaType` or `durationSeconds` when it has no speech service (US-0020). Some of the three without the
  others is a `400` whose `details` name each one missing. The body may be up to about 4 MB, which only this route
  allows. It is posted as JSON because a tool cannot carry audio, so it has no MCP tool. Storing it **analyses the
  recording** — `status: "analysed"`, `analysedAt` now, so its thirty days start — in the same write, whether it has
  audio or not. `201 { recordingId, stored: "reply", status: "analysed", at }`. `409` if there is no transcript yet,
  or if the recording's audio is no longer kept. A reply with audio keeps it with the recording's and deletes it with
  it (`GET /recordings/:recordingId/reply/audio` is a `404` after), its text stays. A reply without audio stores no
  file: the learner's read of the recording has `reply.hasAudio: false` and `GET …/reply/audio` is a `404`.

A second of any of the three is a `409` and the first stands (a reply as text alone and one with audio are the same reply), also when two arrive at once (the write is conditioned on
there being none; a correction is held by the same unique index a written one is). A post for a recording that is not
there is a `404`. **What a post answers is the least it can be**: not the transcript, not the items, no learner id, no
cost, nothing derived from the learner. `usage` on each is filed against the recording's learner and week as on any worker
post (`usage` below), the source being `transcript`, `correction` or `reply`; a refused post files nothing. A coach holds
`queue:work` too, so a session can post the first two by hand.

**In the archive**, an entry also carries `transcript`, `correction` (`items`, `slips`, `note`, `at`) and `replyText` once
they exist, and they stay when the audio is deleted. An import still ignores the list.

## Coach API — `/coach/v1`

The only way content and corrections enter the system
([ADR-0001](https://maestro.fps4.nl/artifacts/art-k1rxg0twaw)).

| Method | Path | Capability | Purpose |
|---|---|---|---|
| GET | `/packs` | `lesson:read` | Every pack |
| POST | `/packs` | `pack:publish` | Upsert a pack manifest. A manifest may declare a `practiceExam` — see below. `400` names the part and the field of one that breaks a rule |
| POST | `/packs/:packId/blocks` | `pack:publish` | Publish a block with lessons and drills → `201` |
| POST | `/blocks/:blockId/archive` | `pack:publish` | Archive a block |
| POST | `/packs/:packId/reading` | `pack:publish` | Load articles into one learner's library → `201` |
| GET | `/packs/:packId/reading` | `submission:read-all` | What a learner has been given. `?learnerId` required |
| DELETE | `/reading/:articleId` | `pack:publish` | Remove an article and its read mark. `?learnerId` → `204` |
| GET | `/blocks/:blockId` | `lesson:read` | Block with full lessons and its drill deck |
| GET | `/packs/:packId/unfiled` | `submission:read-all` | What fell under any family's other: original and corrected sentence and family, no learner |
| GET | `/submissions` | `submission:read-all` | The lesson work queue. `?status=pending` first-in-first-out. An article's written answers are not in it |
| GET | `/submissions/:id` | `submission:read-all` | Submission, correction and the lesson it answers |
| POST | `/submissions/:id/correction` | `correction:write` | Post a correction → `201` |
| POST | `/blocks/:blockId/review` | `review:write` | Post a review; **closes the block** → `201` |
| GET | `/blocks/:blockId/review` | `submission:read-all` | Read a review back |

**Text is one string per field** ([ADR-0026](https://maestro.fps4.nl/artifacts/art-qedcq2y777)).
A pack's `title`, `description`, `goal`, `presentation.tagline` and each category's `label` and
`group`, and a block's and lesson's `title`, are strings — in requests and in every response, here and
under `/api/v1`. A `{ "nl": …, "en": … }` value is refused with a `400` naming the rule. Packs stored
before that still hold the old shape and are served as one string: English if present, else the
pack's `contentLanguage`, else the first value.
| GET | `/blocks/:blockId/brief` | `submission:read-all` | The assembled brief for the next block |
| GET | `/learners` | `submission:read-all` | Learner ids and display names. No email |
| GET | `/written-answers` | `queue:work` | Written answers to articles' questions, oldest first. `?status=pending\|corrected`, `?limit`. No learner. See below |
| POST | `/written-answers/:answerId/correction` | `queue:work` | Post a correction → `201`; a second is `409` and the first stands. See below |
| GET | `/packs/:packId/disputed-drills` | `submission:read-all` | The drills learners disputed in a skill, newest first, and the share disputed out of those answered. `?limit`. No learner. See below |
| GET | `/drill-requests` | `queue:work` | Requests for drills a correction queued, oldest first. `?status=requested\|answered`, `?limit`. No learner. See below |
| POST | `/drill-requests/:requestId/drills` | `queue:work` | Answer a request with six drills → `201`; a second answer is `409`. May carry `usage`. See below |
| GET | `/listening-audio` | `queue:work` | Listening texts waiting for their audio, oldest first: the words to speak and their language. `?limit`. No learner. See below. No MCP tool |
| POST | `/listening-audio/:requestId` | `queue:work` | The body is the audio, `Content-Type` its type; `?model&costUsd&audioSeconds` say what it cost → `201` `{ audio }`; a second post is `409`. See below. No MCP tool |
| GET | `/recordings` | `queue:work` | Recorded answers waiting, oldest first, whose audio is still kept. `?status=pending\|analysed`, `?limit`. No learner. See Recordings below. No MCP tool |
| GET | `/recordings/:recordingId/audio` | `queue:work` | The audio of one, in the type it was sent. `404` once deleted. No MCP tool |
| POST | `/recordings/:recordingId/transcript` | `queue:work` | `{ text, usage? }` — what was said → `201`; a second is `409`. Tool `post_recording_transcript`. See Recordings below |
| POST | `/recordings/:recordingId/correction` | `queue:work` | The written correction's body with each item a `mistake` or a `slip` → `201`; a second is `409`. Tool `post_recording_correction`. See Recordings below |
| POST | `/recordings/:recordingId/reply` | `queue:work` | `{ text, audio (base64), mediaType, durationSeconds ≤ 60, usage? }`, or `{ text, usage? }` alone → `201`; the recording is analysed; a second is `409`; some audio fields without the others is `400`. No MCP tool. See Recordings below |
| GET | `/term-requests` | `queue:work` or `term:suggest` | Words waiting to be filled in, oldest first. `?status=requested\|suggested`, `?limit`. No learner |
| PUT | `/term-requests/:requestId/suggestion` | `term:suggest` | Propose the card for one word. May carry `usage` — see below |

### `usage` on a post

Every post the worker makes through the coach API — a word suggestion, a correction of a written answer or of
a lesson — may carry an optional `usage` object
([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §7):

```jsonc
"usage": { "model": "…", "inputTokens": 1200, "outputTokens": 300, "audioSeconds": 0, "costUsd": 0.0123 }
```

`model` and `costUsd` are required; tokens and audio seconds default to `0`; none may be negative (`400`).
The cost is at list price, worked out by the one who made the calls — the runtime holds no price list. It is
stored as evidence against the learner the item belongs to and the ISO week it was posted in, only once the
post itself succeeded (a `409` files nothing), and is never stored on the suggestion or the correction the
learner reads. What goes back to the worker is unchanged: no learner, no figure. A learner past
`WEEKLY_MODEL_LIMIT_USD` has their items left out of `GET /term-requests`, `GET /written-answers` and `GET /drill-requests`.

### `GET /coach/v1/written-answers` and `POST /coach/v1/written-answers/:answerId/correction`

For the worker and for a coach ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §1, §3). Each item is the work and
never the learner:

```jsonc
{ "writtenAnswers": [{
  "answerId": "…",                                  // opaque; the path of the correction
  "status": "pending", "createdAt": "…", "contentLanguage": "nl",
  "article": { "title": "…", "language": "nl", "text": "…markdown…" },   // the content language's variant
  "questions": [{ "id": "q1", "prompt": "…", "minWords": 40 }],
  "answers": [{ "questionId": "q1", "text": "…" }],
  "fineCategories": [{ "id": "word-order.verb-last", "familyId": "word-order", "name": "…", "rule": "…", "example": { "wrong": "…", "right": "…" }, "implied": false }],
  "profile": { "domain": "…", "targetRole": "…" }   // the learner's working world, or null
}] }
```

No learner id, name or email is in an item. The correction's response is `{ answerId, status: "corrected", correctionId, categoryTally, at }` and nothing more: no error-log entry, no example, no reference derived from the learner. Two corrections at once give one `201` and a `409`. An answer whose skill or
article has been removed is left out. The correction body is a lesson's (`items`, `ratings`, `note`,
`model`) and goes through the same path: categories are checked and rolled up as a lesson's are (an undeclared one is a `400`; a fine category
counts on itself and its family; a family id with fine categories is filed under its `.other`, which
`GET /packs/:packId/unfiled` then shows), and the occurrences are counted on the error log as a lesson's are. An article's answer has no block, so it is
counted in the block the learner is on when it is corrected (the first when they have none started).
`404` for an id that is not a written answer.

### `GET /coach/v1/drill-requests` and `POST /coach/v1/drill-requests/:requestId/drills`

For the worker and for a coach ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §5). The runtime queues a
request when a correction names a fine category — a lesson's or a written answer's, by a coach or by the worker —
for that learner and category, unless six unanswered drills of it already wait (a request still open counts as
the six it will bring, so one correction after another asks once). Whoever corrects does not ask. Each item is the
work and never the learner:

```jsonc
{ "drillRequests": [{
  "requestId": "…",                                 // random and opaque; the path of the answer
  "status": "requested", "requestedAt": "…", "contentLanguage": "nl",
  "drills": 6,                                      // how many to post
  "fineCategory": { "id": "word-order.verb-last", "familyId": "word-order", "name": "…", "rule": "…", "example": { "wrong": "…", "right": "…" }, "implied": false },
  "mistake": { "original": "…", "corrected": "…" },  // the first drill is made from it
  "profile": { "domain": "…" }                      // the learner's working world, or null
}] }
```

No learner id, name or email is in an item, and nothing derived from one. A request whose skill no longer declares
the category is left out. An implied `<family>.other` is a category like any other, with no `rule`.

The post is `{ "drills": [six drills], "usage"? }`, each drill written as `POST /packs/:packId/blocks` takes a
`fix` drill (`form`, `prompt`, `key`, `variants`, `options` or `parts`, `why`, `fineCategory`, `source`). Every drill is
checked before any is stored: it must be a `fix` drill for the request's category, its key must fit its form
(`400` naming the rule), and no two may share a form and prompt, since that is a drill's identity. A post that
fails any check is refused whole with `400` naming the drill (`drills[2]: …`), and the request still waits. Fewer or more
than six is a `400`. On success `201 { requestId, status: "answered", stored, at }` and nothing else: no learner, no
drill id, no figure. The drills are filed in the learner's own drill block of the skill, a draft that is created
on first use and is not listed among the skill's blocks; a drill the learner already has (same form and prompt) is left as it
was, with its progress, and not counted in `stored`. `usage` is filed against the learner once the post
succeeded. A request already answered is `409` and the first answer stands; two posts at once give one `201` and a `409`.
`404` for an id that is not a request.

### `practiceExam` on a pack manifest

`POST /coach/v1/packs` (and the `upsert_pack` tool) takes an optional `practiceExam` in the manifest
(US-0037), and `GET /api/v1/packs`, `GET /api/v1/packs/:packId` and `GET /coach/v1/packs` give it back
exactly as declared; a skill without one has no `practiceExam` key, and is published and read as before.
It is the exam's shape, declared once and read by the runtime. It is not the certification `exam` of
objectives and shares, and it marks no sitting.

```json
"practiceExam": {
  "source": "where the parts were read from",
  "parts": [
    { "kind": "keyed-reading", "minutes": 30, "tasks": 12, "passMark": 0.6 },
    { "kind": "written", "minutes": 45, "tasks": 2 }
  ]
}
```

- `source` — required, a non-empty string. `parts` — required, at least one, in the order the exam is sat.
- A part's `kind` is `keyed-reading`, `keyed-listening`, `written` or `spoken`. `minutes` and `tasks` are
  whole numbers above 0.
- `passMark` is a number from 0 to 1, **required** on a keyed part and **refused** on a written or spoken one.
- An unknown field is refused. Every problem is returned at once in `error.details`, each message naming the part
  and the field: `{ "path": "practiceExam.parts.1.passMark", "message": "part 2 (written): passMark is not allowed on a written part, which no key marks" }`.

### `GET /coach/v1/packs/:packId/disputed-drills`

For a coach ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §8; the worker holds only the queues and is refused), `?limit` (default 50,
at most 200). A learner who finds a drill's key wrong disputes it (`POST /api/v1/drills/:drillItemId/dispute`) and the
drill is withdrawn; this is where a coach reads them, to see whether a key was wrong and what to write instead:

```jsonc
{
  "packId": "…",
  "disputed": 3, "answered": 40, "share": 0.075,    // share is null while nothing has been answered
  "drills": [{
    "disputeId": "…",                                // random and opaque: names the dispute, not the drill or the learner
    "at": "…", "reason": "the learner's line of why",
    "form": "gap", "prompt": "…", "options": ["…"], "parts": ["…"],   // options for choose, parts for order
    "key": "…", "variants": ["…"], "why": "…",
    "category": { "fineCategory": "word-order.verb-last", "familyId": "word-order", "name": "…" }
  }]
}
```

`share` is the drills disputed out of the drills answered in the skill: the number that reopens the decision when it
passes one in ten. A drill disputed before it was answered counts among those answered, so the share cannot pass one,
and a drill answered twice counts once. It is counted over every dispute, not only the page `limit` returns. The list is
the disputes as they were filed: the drill is kept as it was, so it reads the same after a republish has swept it away.
No learner id, name or email is in it, and nothing derived from one (a drill's own id carries a tag derived from its
owner, so it is not here). `404` for a skill that does not exist.

### `POST /coach/v1/packs/:packId/blocks`

Idempotent. Identifiers are derived from position and content, so republishing a block updates it in
place and a drill item whose text is unchanged **keeps its learner progress**.

`lessons` may be empty: a block can be only a deck, the place a word skill's words live
([ADR-0022](https://maestro.fps4.nl/artifacts/art-cbjc8mjx0h)). Likewise a
manifest (`POST /coach/v1/packs`) may omit `errorCategories` — a skill with nothing to correct. Vocabulary sections
also contribute `term` drills, so an author never writes a word twice.

An `mcq` drill item carries its own answer key:

```jsonc
{
  "payload": {
    "kind": "mcq",
    "stem": "A company runs a regulated workload in two Regions and must meet an RPO of five minutes…",
    "options": [
      { "ref": "a", "text": "Amazon S3 Cross-Region Replication" },
      { "ref": "b", "text": "Amazon Aurora global database" }
    ],
    "correct": ["b"],                       // more than one ⇒ multiple response, all-or-nothing
    "explanation": "An Aurora global database replicates with sub-second typical lag.",
    "distractors": [{ "ref": "a", "why": "S3 CRR replicates objects, not the transactional store." }],
    "categories": ["d1-3-reliable-resilient"],   // pack-declared ids — the join key
    "sourceRefs": ["https://docs.aws.amazon.com/…"]
  }
}
```

A `fix` drill item is one learner's drill for one fine category, in one of four forms, stored with its key
([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §4). It is published in a block written for that learner
([ADR-0015](https://maestro.fps4.nl/artifacts/art-brx6m1sth4)), so no other learner is served it or can answer it (`404`):

```jsonc
{
  "payload": {
    "kind": "fix",
    "form": "gap",                       // gap | choose | order | rewrite
    "prompt": "Ik weet dat zij thuis ___.",   // gap: the sentence, the gap marked ___; choose: the question; order: the meaning; rewrite: the sentence to correct
    "key": "is",                         // gap/choose/rewrite: a string; order: the words in order (an array)
    "variants": ["zal zijn"],            // gap and rewrite only: other answers as right as the key
    "options": ["…", "…"],               // choose only: at least two, differing; the key is one of them
    "parts": ["dat", "is", "zij"],       // order only: the words, any order; the key is a permutation of them
    "why": "The verb goes to the end of a subordinate clause.",
    "fineCategory": "verb-last",         // declared by the skill, or a family's `<family>.other` — else 409
    "source": { "original": "Ik weet dat zij is thuis", "corrected": "Ik weet dat zij thuis is" }
  }
}
```

Free text (`gap`, `rewrite`) is right when it equals the key or a variant ignoring case, spacing and final
punctuation, and nothing looser. A `choose` is right only for the key's option, an `order` only for the key
order. A key that does not fit its form is refused with `400`, naming the rule. There is no override, and a wrong
answer is an attempt: it never adds an occurrence to the error log.

A `term` drill item — and a `vocabulary` row, which becomes one — is a flashcard
([ADR-0027](https://maestro.fps4.nl/artifacts/art-ayah48kv09)).
Beyond `term` and `translation` every field is optional, and only the pair is ever graded:

```jsonc
{
  "payload": {
    "kind": "term",
    "term": "Widget join",                                   // the front
    "translation": "Matching two widget lists on a key.",    // the back — "translation" for a concept too
    "hint": "Works like a zipper.",                          // ≤ 300; masked where it holds the answer
    "group": "basics",                                       // ≤ 120; its topic — a declared id, if the skill declares topics
    "example": "A widget join pairs each left widget with its twin.",
    "details": {
      "analogy": "Like a SQL inner join, but for widgets.",  // ≤ 1000; "map onto what you know"
      "code": "left JOIN right USING (key)",                 // ≤ 4000; monospace, indentation kept
      "source": "Widgets guide · Joining",                   // ≤ 300; "from the guide · …"
      "note": "…", "forms": [], "synonyms": [], "antonyms": [], "partOfSpeech": "…"
    }
  }
}
```

Two ways this fails the publish, both deliberately loud rather than degrading:

- `correct` naming an option the question does not define, or every option being correct → `400`.
  Unlike a malformed word-order alternative, a broken key would silently mark every learner wrong
  forever.
- `categories` naming an id the pack does not declare → `409`, with the declared list in the
  message. Same rule as a correction's categories, and for the same reason: an invented one would
  accumulate its own history and never join anything.
- A card's `group` naming a topic the skill does not declare, when it declares any under
  `flashcards.topics` → `409`, with the declared ids in the message
  ([ADR-0032](https://maestro.fps4.nl/artifacts/art-wv9jymw50p)). A skill that declares no
  topics keeps free labels.

Returns counts, including `ignoredAlternatives` — alternative word orders dropped because they were
not permutations of the same chunks. An authoring typo degrades an item to single-order rather than
failing the publish, but it is always reported.

A `focus` entry of the form `category:<id>` must name a category the pack declares, or the publish
is a `409`.

### `POST /coach/v1/packs/:packId/reading`

```jsonc
{
  "learnerId": "…",
  "articles": [{
    "slug": "multi-region-failover",
    "labels": ["netwerken", "aws"],
    "bodies": [
      { "language": "nl", "title": "Failover over meerdere regio's", "body": "# …markdown…", "summary": "…" },
      { "language": "en", "title": "Multi-region failover", "body": "# …markdown…" }
    ],
    "source": { "url": "https://aws.amazon.com/blogs/…", "site": "AWS Architecture Blog", "publishedAt": "2026-07-22" },
    "estimatedMinutes": 11,
    "questions": [{ "prompt": "Waarom …?", "minWords": 40 }],    // optional; up to 20
    "book": "a-textbook", "order": 3, "topic": "…", "words": ["…"]  // optional: a chapter of a book, see below
  }]
}
```

`questions` are the ones the learner answers in writing. Each gets an id (`q1`, `q2`, …) that **stays when
the article is loaded again**: a question whose prompt is unchanged, or that writes its `id` out, keeps it,
and an id once used is never given to another question, even after every question was cleared. A load without `questions` leaves the article's as
they are; `"questions": []` takes them away.

`book` makes the article a **chapter** of that book (a slug), and then `order` is required; `topic` (a line) and `words` (up to 200)
are optional, and none of the three is allowed without `book`. A load that names `book` is the chapter's whole description, so a `topic`
or `words` it leaves out are dropped; a load that does not name it leaves the chapter where it was. The chapter's text is its bodies,
like any article's.

A text meant for the ear carries `"mode": "listen"` and `"listeningQuestions"`: one to twenty `mcq` payloads
(`kind: "mcq"`, `stem`, `options`, `correct`, `explanation`, `categories`, as a published question has, ADR-0014), and the article's
`bodies` hold the text. Each question is filed as an `mcq` item owned by that learner, in their own block `listening-questions` of the skill
(a draft, so not one of the skill's blocks on their pack page). The load is refused — `400` naming the option, or `409` naming the
category and what the skill declares — for a key that names an option the question does not have, a category the skill does not declare, two
questions with one stem, `listeningQuestions` without `mode: "listen"`, or a listening article with none; nothing of the batch is stored.
A re-load that names `listeningQuestions` replaces them: a question with the same stem is the same item (its key replaced, its progress kept),
one it no longer carries is removed with its progress; a load that names neither `mode` nor them leaves them as they are, and `"mode": "read"`
takes them away. Removing the article (`DELETE /coach/v1/reading/:articleId`) or the pack with its history removes the questions too.
**It travels in the archive** (`GET /archive`): the article with its `mode` and `listeningQuestions` (so the file holds the key, as it
holds a learner's own answers), and the progress and attempts on the questions, which `POST /archive/import` files before it applies them.

Returns `{ added, updated, articleIds }` — not the articles, which the caller just sent.

**The learner is named once, for the batch.** Reading is personalized, and an owner field per
article is one typo away from filing somebody else's reading in a learner's library.

**Idempotent by slug**, as publishing a block is idempotent by position: re-loading a slug replaces
that article in place and leaves the learner's read mark and its position in the library alone. That
is how a bad translation gets corrected — load it again, rather than delete and re-add.

Two variants in the same language is a `400`: resolution is by language, so the second could never
be reached and would silently vanish. A pack that does not exist is a `404`.

`source.url` is not decoration. This surface carries material the product did not write, and where a
piece came from travels with it and is shown next to it.

### `POST /coach/v1/submissions/:id/correction`

```jsonc
{
  "items": [{
    "original": "Ik denk dat het is leuk.",
    "corrected": "Ik denk dat het leuk is.",
    "categories": ["woordvolgorde-bijzin"],
    "explanation": "The verb goes last in a subclause."
  }],
  "ratings": { "fluency": 4, "accuracy": 3, "courage": 5 }
}
```

**The caller supplies judgement; the runtime does the arithmetic.** Categories are reported as
occurrences and the service layer moves the counters, applies the status transitions, and decides
what gets re-drilled. A coach cannot write a counter.

Categories are validated against the pack's declared vocabulary — an invented one is a `400`
(`details.unknownCategories`, with `details.declared` listing every id that could have been named),
because it would accumulate its own history and never join anything, and nothing of the correction
is counted. A category is a declared fine category, a family's implied `<family>.other`, or a family
([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §2–§3):

- a **fine id** is one occurrence on the fine category and one on its family, so a family's count is
  the sum of its fine counts plus whatever was recorded on it before the skill declared fine
  categories, and the progress page and every brief, which read families, keep reading families;
- a **family id** on a family that declares fine categories is recorded as `<family>.other`; on a
  family that declares none it counts as itself, exactly as before. The correction as read back
  carries the id it was recorded under;
- the response's `errorLog` lists the families' entries first, then the fine ones, each carrying
  `fine: { familyId }`.

Correcting a submission twice is a `409`. Ratings are advisory and never a persisted consequential score.

### `GET /coach/v1/packs/:packId/unfiled`

Everything recorded under a family's other, oldest first, so a coach can see whether a new fine
category is warranted:

```jsonc
{ "unfiled": [{ "family": "word-order", "category": "word-order.other",
                "original": "…", "corrected": "…", "at": "2026-12-11T10:00:00.000Z" }] }
```

No learner id and no submission id: the list says what was mistaken, not by whom. Unknown pack is a `404`.

### `GET /coach/v1/blocks/:blockId/brief`

The hinge of the design. Assembles the three inputs for authoring the next block:

1. **Evidence** — per-lesson category tallies and ratings, the error log, and the re-drill / retire lists
2. **The ramp** — the next block's level, phase and authoring dials
3. **The goal** — the pack's stated objective

Plus `pack.method`, the pack's declared teaching method — lesson arc, authoring rules and per-topic
sequencing — carried verbatim beside the dials, since the ramp says how hard the next block should be
and the method says how it should be built. Absent when the pack declares none.

Plus `suggestions`: what the runtime believes should drive the next block, before an author's
judgement, and `fromReview` — whatever the last review asked for.

`?learnerId` picks the learner. It can be omitted when exactly one learner has work in the pack;
with more than one it is a `400` listing them, because guessing would produce a brief about the
wrong person. "Work" includes a backfilled error log, not only an enrollment.

A brief is **about a person** — it carries their error log and their lesson record — so it needs
`submission:read-all`, the capability that means "may see work that is not yours". `lesson:read`
would not do: that means "may read published content", and every learner holds it.

### `POST /coach/v1/blocks/:blockId/review`

Body is `{ learnerId, whatWentWell?, topErrors?, wordsToRevise?, skillRatings?, nextBlockBrief }`.

Posting a review **closes the block** on the error log: every category that did not appear in it
earns a clean block, which is what eventually retires a mistake. Clean blocks are derived rather
than accumulated, so posting a review twice is harmless.

## The same surface over MCP

`POST /mcp` is the coach API again, as tools ([ADR-0010](https://maestro.fps4.nl/artifacts/art-mbyk14510q)).
Streamable HTTP, JSON responses, no session. Mounted only when `MCP_RESOURCE_URL` is set.

| Tool | Capability | Same as |
|---|---|---|
| `list_packs` | `lesson:read` | `GET /coach/v1/packs` |
| `get_block` | `lesson:read` | `GET /coach/v1/blocks/:blockId` |
| `get_brief` | `submission:read-all` | `GET /coach/v1/blocks/:blockId/brief` |
| `get_block_review` | `submission:read-all` | `GET /coach/v1/blocks/:blockId/review` |
| `list_learners` | `submission:read-all` | `GET /coach/v1/learners` |
| `list_submissions` | `submission:read-all` | `GET /coach/v1/submissions` |
| `get_submission` | `submission:read-all` | `GET /coach/v1/submissions/:id` |
| `upsert_pack` | `pack:publish` | `POST /coach/v1/packs` |
| `publish_block` | `pack:publish` | `POST /coach/v1/packs/:packId/blocks` |
| `archive_block` | `pack:publish` | `POST /coach/v1/blocks/:blockId/archive` |
| `list_reading` | `submission:read-all` | `GET /coach/v1/packs/:packId/reading` |
| `upsert_reading` | `pack:publish` | `POST /coach/v1/packs/:packId/reading` |
| `remove_reading` | `pack:publish` | `DELETE /coach/v1/reading/:articleId` |
| `list_unfiled` | `submission:read-all` | `GET /coach/v1/packs/:packId/unfiled` |
| `post_correction` | `correction:write` | `POST /coach/v1/submissions/:id/correction` |
| `post_block_review` | `review:write` | `POST /coach/v1/blocks/:blockId/review` |
| `list_term_requests` | `term:suggest` | `GET /coach/v1/term-requests` |
| `suggest_term` | `term:suggest` | `PUT /coach/v1/term-requests/:requestId/suggestion` |
| `list_written_answers` | `queue:work` | `GET /coach/v1/written-answers` |
| `post_written_answer_correction` | `queue:work` | `POST /coach/v1/written-answers/:answerId/correction` |
| `list_drill_requests` | `queue:work` | `GET /coach/v1/drill-requests` |
| `post_drills` | `queue:work` | `POST /coach/v1/drill-requests/:requestId/drills` |
| `list_disputed_drills` | `submission:read-all` | `GET /coach/v1/packs/:packId/disputed-drills` |

Two gates. The endpoint refuses a token holding no coach capability at all, and each tool then checks
its own — `tools/list` shows only what the caller could actually run. There are no learner tools: a
coach credential cannot practise, and a second transport must not become the way around that.

**What comes back as what.** No token or a bad one is an HTTP `401` carrying
`WWW-Authenticate: Bearer resource_metadata=…`, because that is what starts a client's OAuth flow. A
missing capability, invalid arguments or a domain refusal come back as a tool result with
`isError: true` — a model can read those and act on them.

`GET` and `DELETE` on `/mcp` are `405`: nothing streams, and there is no session to end.

## What is deliberately absent

- No endpoint that generates or corrects anything. See ADR-0001.
- No endpoint that sets an error-log counter directly. Counters are derived from corrections; the
  one exception is the backfill CLI, which is a migration tool and says so.
- No user administration. That is identity-service's, and building it here would duplicate the same
  admin surface over the same data.
