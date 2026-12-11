---
title: Progress and the menu — where a learner is, and how they get anywhere
surface: (progress is no longer a declarable surface — ADR-0018, ADR-0021)
status: built
---

# Progress and the menu

| | |
|---|---|
| **Routes** | `/` (landing) · `/skills` · `/progress?packId=…` · `/packs/{packId}` · `/blocks/{blockId}` |
| **Capability** | `progress:read` |
| **Decides** | nothing. Every number here is **derived on read** |

This is the artifact the program this replaces maintained by hand across three markdown files. Here
it is derived from what actually happened, so it cannot fall out of date — and there is nothing
stored that could disagree with the events it came from.

## The rail: folders of skills

```
Home                      /                          the landing page
MY MENU                   (organise → /skills)
▾ Dutch                   a folder the learner made
    Woordtrainer          /progress?packId=…         a skill — opens on its overview
    Lezen · nieuws
  SAP · Networking        a skill outside any folder
All my skills +3 hidden   /skills                    everything started, hidden ones included
Your data                 /archive
```

Rules ([ADR-0021](https://maestro.fps4.nl/artifacts/art-qvnk9275y0), which
supersedes ADR-0018):

- **Two levels: a folder, then skills.** Folders, their names and order, which folder a skill is in
  and whether it shows are all the learner's — stored as `menu` on the learner, never on a pack.
  Whether a folder is open is a per-browser preference (`localStorage`), and the folder holding the
  skill on screen is always open.
- **Only started skills.** Starting a new one is the landing page's job.
- **Hidden is not gone.** A hidden skill leaves the rail and is counted beside "All my skills", where
  it can be switched back on with its progress intact.
- **Nothing is ever lost.** `normalizeMenu` places every started skill exactly once, on read and on
  write — see the API doc for `/me/menu`.

## A skill's page: overview, then tabs

A skill's surfaces are no longer rail items. `SkillHeader` — rendered by the shell above whatever page
is open — shows the folder the skill is filed in, its name, and a row of tabs:

```
Nederlands ›
Woordtrainer
[Overview] [Lessons] [Reading] [Word trainer] [Sentence puzzle] [Practice test]
```

`Overzicht` is `/progress?packId=…`, the page ADR-0018 had a pack land on. The rest are the surfaces
the skill offers and has. A tab is highlighted by route (`activeTab` in `lib/pack-scope.ts`), because
most surfaces open on more than one page — lessons covers the block list, a block and a lesson.

`progress` stays in the API's `surfaces` enum, because packs published against
[ADR-0009](https://maestro.fps4.nl/artifacts/art-p6bqf3xb15) name it and
rejecting it would fail their next publish over chrome that moved. The viewer ignores the key.

A skill the learner has **just** opened for the first time has no header until the next render:
opening the skill is what enrols them, and the shell fetched its list before that.

## When a surface appears

Three questions, asked in `web/src/lib/pack-scope.ts` **and nowhere else**
([ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0)):

| Question | Source | Decides |
|---|---|---|
| Does the manifest **offer** it? | `presentation.surfaces`, or all of them | the item exists |
| Does the pack **have** any? | pack-wide material counts | the item exists |
| Can it be opened **now**? | the learner's current block | link, or greyed out |

The first two are conjunctive and decide **presence**: an item the pack has no material for is
*absent*, not disabled. The third decides **affordance**: there is material, there is simply nothing
to open at this moment.

Each surface answers the first two as data, in the registry entry that already carries its icon,
label and destination:

```ts
quiz: {
  icon: ListChecks,
  labelKey: 'quiz',
  has: ({ quiz }) => quiz > 0,                                     // does this pack do this?
  href: ({ currentBlockId }) => currentBlockId ? … : null, // where does it open now?
}
```

**Presence is a property of the pack, not of where the learner is standing in it.** The counts are
pack-wide for that reason: gating presence on the current block would make items appear and vanish
as someone moves between blocks. A block not yet seeded greys its drill out; it does not remove it.

Consequently a manifest's `surfaces` list is **purely an opt-out**. It can hide a surface the pack
has material for; it can no longer conjure one it does not.

**Adding a surface** is therefore one registry entry answering two questions, plus a count in the
material payload if it needs a new one. No new endpoint — the shell reads the progress call it was
already making — and no branch anywhere on which pack it is.

## What progress reports

`GET /api/v1/progress?packId=…` returns, all derived:

```jsonc
{
  "pack": { … },                          // the manifest
  "currentBlock": { … } | null,
  "blockProgress": { … } | null,
  "blocks": [{ "block": …, "progress": … }],
  "decks": {                              // pack-wide deck summaries, one per drill kind
    "terms":     { "total": 120, "stage1Cleared": 45, "stage2Unlocked": 30, "mastered": 15, "inProgress": 105 },
    "wordOrder": { … },
    "quiz":      { … },
    "topics":    [{ "id": "1 · Basics", "title": "1 · Basics", "summary": { … } }, …]
  },
  "reading": { "total": 12, "unread": 9 },
  "quiz": { "byCategory": [ … ], "sessions": 4, "score": { … } },
  "errorLog": { "entries": [ … ], "redrill": [ … ], "retire": [ … ], "top": [ … ], "fine": [ … ] }
}
```

Without `packId` it returns `{ packs: [...] }` — the same shape per enrolled pack, which is what the
landing tiles read.

### Topics on the overview

`decks.topics` is the deck the Flashcards tab opens — the current block's — sorted by topic
([ADR-0031](https://maestro.fps4.nl/artifacts/art-x96hvpj8sa)): the same list
`GET /drills` returns beside the cards, so a tile and the page it opens agree. It is empty when that
deck's cards have no topic, and the overview then shows no *Topics* card.

When it is not, the overview shows one tile per topic, in that order: the topic's name, which opens
practice on just that topic; its one-line description, when the skill declares it; a bar and
`mastered/total`; *Learn*, which opens the topic with its answers showing; and a link to each guide
the topic is practised from ([ADR-0032](https://maestro.fps4.nl/artifacts/art-wv9jymw50p)). Tiles are not ranked or recoloured by how well a topic is going — the bar is the only
signal, and it is advisory like every count here.

### The week's model cost

The overview shows one more card, *Model use this week* (`WeekUsageCard`,
[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §7), from `GET /api/v1/me/usage` — the
learner's own week of model spend, added up when read like every number here. It is the learner's, not
the skill's: the same figures show on every skill's overview.

- **Cost and limit.** The week's cost at list price, and the weekly limit beside it with a bar and
  `$cost of $limit`. The bar only fills towards a limit that exists.
- **Past the limit.** `overLimit` adds a note: you are past this week's limit, and new corrections,
  drills and replies wait until the week turns — said as a date, the Monday 00:00 UTC the week ends on
  (`to`), with its zone. Nothing is lost; the work is let through when the week turns.
- **No limit configured.** `limitUsd` is `null`: the cost shows, and there is no limit stat, no bar and
  no note.
- **Unreadable.** If the usage call fails the card is left out and the rest of the page is unaffected;
  a cost is never guessed.

It reports spend, never a judgement: no ranking, no comparison with other learners, no "heavy user".

### Which block is "current"

In order: the enrollment's `currentBlockId`, else the first block that is not complete, else the
first block, else none. Blocks are listed **scoped to the learner**, so a pack whose blocks are all
written for individuals reports no blocks to anyone else and renders as an empty pack
([ADR-0015](https://maestro.fps4.nl/artifacts/art-brx6m1sth4)).

### Block completion

A block is complete when **every lesson has been corrected**. Pending submissions do not count: the
work is not done until the feedback exists, because the feedback is what the next block is written
from. `nextLessonOrder` is the first lesson neither corrected nor pending — so a lesson waiting on a
coach neither blocks the learner nor gets offered again.

## The error log — the memory that makes adaptation possible

The runtime, not the coach, owns these counters
([ADR-0001](https://maestro.fps4.nl/artifacts/art-k1rxg0twaw)). A correction supplies
**judgement** — which category a mistake belongs to. Everything derived from it is **arithmetic**.

The three rules, as the source program stated them:

> 3+ keer 🔁 in een categorie → die structuur komt terug als drill in het volgende blok.
> 2 blokken geen nieuwe fout in een categorie → status wordt ✅ en valt uit de actieve drills.
> De top-3 terugkerende categorieën sturen het grammatica-thema van het volgende blok.

### Status is derived, never stored

```
cleanBlocks ≥ 2                  → mastered
cleanBlocks ≥ 1                  → improving
count ≥ 3                        → recurring
otherwise                        → new
```

**Clean blocks dominate the count.** A category seen ten times but absent for two blocks is
`mastered`, because recency is what says whether a learner still makes the mistake. Status can never
disagree with the counters because it is not stored beside them.

### Occurrences and clean blocks

- Recording an occurrence resets `cleanBlocks` to **0** — which is how a mastered category drops back
  into the active set the moment it reappears.
- `cleanBlocks` is **derived** — the distance between the last occurrence and the furthest block
  closed — rather than accumulated. That makes closing a block **idempotent and order-independent**,
  which matters because a block review can be posted more than once.
- At most **8 examples** are kept per category: enough to recognise the pattern, not a full history.
  The oldest go first, because they stop being representative as a learner changes.

### The three derived lists

| List | Contents | Order |
|---|---|---|
| `redrill` | `recurring` categories — what the next block must drill again | count desc, then name |
| `retire` | `mastered` categories — what may drop out of active drilling | name |
| `top` | `recurring` **and** `improving`, capped at 3 — what drives the next block's focus | count desc, then name |

`top` includes `improving` deliberately: a category on the way out is still the right thing to
reinforce, and a focus list that only ever named entrenched problems would drop a learner's near-wins
the moment they stopped being wrong.

### Fine categories sit under their family

The families stay: the table above is the same, and each family's count still includes every fine
category under it ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §3). Under each family
row come the learner's fine categories in that family (`errorLog.fine`, the rows `GET /error-log/categories`
gives), declared ones first and the family's implied *other* last. A category nothing has named is not
listed.

| Column | A fine category's row |
|---|---|
| Category | its name and its rule, the skill's own words as written |
| Example | the skill's declared wrong-and-right example, when it has one |
| Times, Last seen | how often it was named, and when last, from the error log's own entry for it |
| Status | its **state** — Open, Practising, Resting or Closed — as a word in a pill, with how far it has come beneath |

How far it has come is read against the skill's own `closing` numbers, never fixed ones:

- **Open**: "Practice is waiting".
- **Practising**: "3 of 5 right in a row, on 2 of 3 days".
- **Resting**: "1 of 2 clean pieces of 80 words or more".
- **Closed**: "No longer coming back".

The pill's colour only helps the eye: every state is said in words, so none is shown by colour alone.

A family's implied *other* with occurrences reads as **"Not yet filed under a fine category"**, with its
count and last seen and no state of its own: it is where mistakes wait for a coach to file them
([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §3), not a kind of mistake to practise.

The state is advisory like every status here: it says where a mistake stands, nothing about the person.

### Quiz accuracy sits beside it

Per-category accuracy across every sitting in the pack, **advisory** and derived on read. This is
what the progress page shows next to the error log and what the brief carries to whoever writes the
next block — the same numbers, so the learner and the author are looking at one thing.

## Deliberate refusals

- **Nothing here is stored.** No score, no status, no ranking, no "level". A stored judgement about a
  person can drift from the evidence it came from, and this system keeps evidence.
- **No dates in any of it.** Progression is position; the error log counts blocks, not weeks.
- **No cross-pack comparison.** Comparing two programs side by side means opening each. Nothing asked
  for the comparison, and the landing tiles carry the per-pack headline it was mostly used for.
- **No engagement metrics.** No time-on-page, no session length, no streak-of-days.

## Where the code is

| | |
|---|---|
| Error-log rules | `api/src/domain/error-log.ts` |
| Fine category states | `api/src/domain/fine-category-state.ts`, `api/src/services/fine-categories.ts` |
| Position and completion | `api/src/domain/progression.ts` |
| Ramp position | `api/src/domain/ramp.ts` |
| Assembly | `api/src/services/progress.ts` |
| Surface registry (the one place) | `web/src/lib/pack-scope.ts` |
| Menu | `web/src/components/learner-rail.tsx`, `web/src/lib/menu.ts`, `api/src/domain/menu.ts` |
| Skill tabs | `web/src/components/skill-header.tsx`, `skillTabs` in `web/src/lib/pack-scope.ts` |
| Organise page | `web/src/app/(app)/skills/page.tsx`, `web/src/components/menu-editor.tsx` |
| Fine category rows | `web/src/components/fine-category-rows.tsx`, `web/src/lib/fine-progress.ts` |
| Week's model cost | `web/src/components/week-usage.tsx`, `web/src/lib/usage.ts`, `GET /api/v1/me/usage` |
| Screens | `web/src/app/(app)/page.tsx`, `progress/page.tsx`, `packs/[packId]/page.tsx`, `blocks/[blockId]/page.tsx` |
