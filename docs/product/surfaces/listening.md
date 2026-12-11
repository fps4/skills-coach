---
title: Listening — play a text, answer its questions, then show the words
surface: listening
status: built
---

# Listening

| | |
|---|---|
| **Surface key** | `listening` (not declarable: it is there for a skill that has listening texts) |
| **Routes** | `/listening?packId=…` · `/listening/{articleId}` |
| **Capability** | `lesson:read` to open and play · `drill:practice` to answer |
| **Appears when** | the learner has at least one listening text in this skill (`progress.reading.listening > 0`, [ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0)) |
| **Decides** | nothing of its own: it reads the library, the audio and the drills, and answers go through the drills |

The learner's side of UC-20, on [ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03) (the learner's own
library), [ADR-0014](https://maestro.fps4.nl/artifacts/art-xs9jprraf6) (a key graded on the server) and
[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) (the audio is made by the worker, never by the runtime).
The text, its keyed questions and its audio are loaded and made beforehand; this page plays, asks and shows.

## What it is for

A text meant for the ear is for the ear. So the page plays the audio as often as the learner likes, at the speed they
choose, takes their answers to its questions, and shows the written words only when they ask — after listening, to check
what they heard. Showing the text is a deliberate act, not a default and not a side effect of answering.

## Data it needs

- `GET /api/v1/packs/:packId/reading?unread=false` — the library, of which the texts with `mode: "listen"` are listed, each
  with `audio: "preparing" | "ready"` and `estimatedMinutes`. A listening text has no summary there. All of them are
  listed, read or not: a listening text is not a queue to clear.
- `GET /api/v1/reading/:articleId` — the text's title, `listening: { blockId, itemIds }` (its questions) and
  `textWithheld: true`. It is a `409` while the audio has not arrived.
- `GET /api/v1/reading/:articleId/audio` — the bytes, in the type they were posted; read through the web's proxy.
- `GET /api/v1/reading/:articleId?show=true` — the text, asked for when the learner asks to show it.
- `GET /api/v1/drills?blockId=…&kind=mcq&limit=100` — the questions still dealt, with no key; and
  `POST /api/v1/drills/:id/attempts` `{ stage: 1, given: [refs] }` for an answer, which returns the verdict, the key
  (`correctRefs`), the explanation and why each other option is wrong.
- `GET /api/v1/progress` — `reading.listening`, the count that decides whether the tab is there.

## The rules

1. **The list** shows the listening texts of a skill: title, length (`estimatedMinutes`, when the text says) and, for one
   whose audio is ready, how many of its questions are answered. One whose audio is being prepared is marked
   **The audio is being prepared**, is not a link, and shows no count: the api opens neither the text nor its questions
   before the audio exists, so nothing is offered that cannot work.
2. **Answered** (`lib/listening.ts::answeredQuestions`): a question still dealt is answered once it has an attempt; one the
   drills no longer deal has been cleared (two right in a row) and counts as answered — unless the api's page was full,
   when only what was seen counts. The text carries the ids of its questions; the block holds every text's.
3. **The page** opens with the text hidden: the player, a speed control, and a **Show the text** button. Opening a text
   whose audio is being prepared says so and shows neither player nor questions. An article that is not for listening is
   sent to `/reading/{articleId}`.
4. **The player** is the recording page's (`audio-clip.tsx`): the audio is fetched when the learner presses play, held in
   memory only and never put in browser storage. It can be played, paused (the browser's own controls, on the keyboard),
   played from the start again (**Play from the start**, which also loads it if it was not yet asked for) and slowed: 0.5×,
   0.75× or 1×. The speed is said as words (`Speed: 0.75×`), the chosen one is `aria-pressed`, and it holds when the audio
   loads after it was chosen.
5. **The text** is not in the page until the learner presses **Show the text**; the page then asks the api with
   `?show=true` and shows it beside the player (below it on a narrow screen), announces that it is shown and moves focus to
   its heading. **Hide the text** puts it away; showing it again asks for nothing.
6. **Questions** are the learner's own `mcq` drills, asked one at a time. A choice is posted to the drill and graded there;
   the page then says **Right.** or **Not right.** in words, what the learner chose, the key, why, and why the other options
   are wrong, with the options marked by icon as well as border. A wrong answer writes the error log on each category the
   question names, by the drills' own code. After the last the page says how many were right this time and offers to go
   through them again. Which are answered is a live count.
7. **Words, not colour.** Every state — preparing, ready, speed, shown or hidden, right or not — is a word beside its mark.

## The screen

```
Luister · een verhuizing                          4 min
┌ The audio ─────────────────────────┐ ┌ The written text ──────────┐   ← only once asked for
│ [▶ Play the audio: …]              │ │ Ze verhuist naar Utrecht…  │
│ [Play from the start]              │ └────────────────────────────┘
│ Speed: 0.75×   [0.5×][0.75×][1×]   │
│ The text is hidden. Listen first…  │
│ [Show the text]                    │
└────────────────────────────────────┘
Questions                            2 of 3 questions answered
┌ Question 1 of 3 ───────────────────┐
│ Waar verhuist ze naartoe?          │
│ ( ) In Utrecht   ( ) In Delft      │
│ [Check my answer]                  │
└────────────────────────────────────┘
```

## Deliberate refusals

- **It never shows the text unasked**, not after an answer and not on a wrong one: the api does not send it.
- **It judges nothing and generates nothing.** Grading is the drills'; the audio and the questions are made on the far side of
  `/coach/v1`.
- **It does not keep the audio** in `localStorage`, IndexedDB or a cache.
- **It offers nothing for a text being prepared** — no link, no player, no questions.
- **No time-on-page, no listening count, no streak.** Nothing is inferred from how often or how long a text was played.

## Where the code is

`web/src/app/(app)/listening/page.tsx` · `listening/[articleId]/page.tsx` · `components/listening-list.tsx` ·
`components/listening-player.tsx` · `components/listening-questions.tsx` · `components/audio-clip.tsx` (the player) ·
`components/ui/option-list.tsx` · `lib/listening.ts` · the tab in `lib/pack-scope.ts` · `reading.listening` in
`api/src/services/reading.ts`.
