---
title: Practice exam — sit the parts in order against the runtime's clock, and read how each went
surface: practice-exam
status: built
---

# Practice exam

| | |
|---|---|
| **Surface key** | `practice-exam` (not declarable: it is there for a skill that declares a practice exam) |
| **Routes** | `/practice-exam?packId=…` · `/practice-exam/{sittingId}?packId=…` |
| **Capability** | `drill:practice` to start, answer and read · `submission:write` for a written answer · `speech:record` for a spoken one |
| **Appears when** | the skill's manifest declares a `practiceExam` (`pack.practiceExam.parts.length > 0`, [ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0)) |
| **Decides** | nothing of its own: the runtime keeps the clock, takes or refuses each answer and works out the result |

The learner's side of UC-22 ([US-0035](https://maestro.fps4.nl/artifacts/art-6m1ztdrfxj)), on
[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §1 and §4 and
[ADR-0014](https://maestro.fps4.nl/artifacts/art-xs9jprraf6). The sitting's routes are US-0036's
(`docs/api/endpoints.md`, `/practice-exams`); the declaration is US-0037's. This page is built from what the other
surfaces made: the option list, the listening player, the written answer's box, the recorder and the correction view.

## What it is for

To sit a skill's exam in the shape its author declared: its parts in order, each against a clock, then to read how each
part went. It is **practice advice to the learner**, never an exam result. The B2 state exam's own pass mark is a scale
score whose raw equivalent is not published ([the guide](../../guides/b2-state-exam.md)), so a part's pass mark here is
the skill author's estimate, and nothing on the page says or implies the learner would pass or fail the real exam.

## Data it needs

- `GET /api/v1/packs/:packId` — `practiceExam` (`source`, `parts[]` with `kind`, `minutes`, `tasks`, and `passMark` on a keyed
  part only) and the skill's `errorCategories`, for naming a correction's categories.
- `GET /api/v1/practice-exams?packId=` — the learner's own sittings, each with `finished` and where each part stands.
- `POST /api/v1/practice-exams` `{ packId }` — start. `409` names a part that cannot be filled, or the sitting under way.
- `GET /api/v1/practice-exams/:id` — the sitting: each part's `status`, `deadline`, `secondsLeft`, the tasks of the parts
  started (never a key), `current`, `next`, `finished`, and `now`, the runtime's own clock when it was read.
- `POST …/parts/next` · `POST …/parts/:part/answers` · `POST …/parts/:part/recordings` · `POST …/parts/:part/finish` ·
  `POST …/end` · `GET …/result`, as `docs/api/endpoints.md` gives them.
- `GET /api/v1/submissions/:id` and `GET /api/v1/recordings/:id` — what a written or spoken answer was, for the result.
- `GET /api/v1/reading/:articleId/audio` — a listening text's audio, through the player.

## The rules

1. **The clock is the runtime's.** The page keeps the offset between the runtime's `now` and its own clock at the moment it
   last heard, and counts down to the `deadline` the runtime gave (`lib/practice-exam.ts`, `offsetOf`, `secondsRemaining`).
   It asks the runtime again when the learner comes back (focus, visible), when the connection returns (`online`), and when
   the count reaches zero (then every three seconds until the runtime says). It never decides by itself that a part is closed
   or that an answer is in time: a part is closed when the runtime says so, and an answer is sent and the api says whether
   it was taken. A reload shows the same part with the same time left, because the server reads the sitting.
2. **A refusal is shown in words and nothing is lost.** The api's message for a late or repeated answer is shown beside the
   task, and the sitting is read again to learn how the part stands. What was chosen stays selected; what was typed stays in
   the box and, until it is handed in, in this browser (`sc.draft.exam.<sitting>.<task>`), so a reload or a failed call
   loses nothing; a recording already made stays here to listen to. After the part closes, an unanswered task is shown as
   such and takes nothing more.
3. **Leaving the page does not end a sitting.** The clock runs on in the runtime. Ending one is deliberate: **End this
   sitting** asks, says what it does, and only then sends `POST …/end`. The page offers it on the sitting's page throughout
   and on the start page, including from the refusal a start gets while a sitting is under way (the page then reads the list
   again to name that sitting, with *Carry on* and *End*). Finishing a part early is asked the same way. The next part starts
   only when the learner presses its button.
4. **Time is said at sensible moments**, in a polite live region: when a part opens, and at ten, five, two and one minutes and
   thirty and ten seconds (`announcementMoment`; a moment is said only if the part was longer than it, and when the page was
   away across several, the latest). Never every second. In the last five minutes (a quarter of a short part) a warning shows
   in words with an icon. The clock itself is text.
5. **A task is answered once.** A keyed question is answered with the option list and **Send answer** (nothing is sent by
   choosing); a written one by **Hand in**; a spoken one by the recorder, which sends to the sitting
   (`/v1/practice-exams/:id/parts/:part/recordings`). A listening part plays each text through the listening player with the
   control that shows the words left out; its questions come under it.
6. **Results** (`practice-exam-result.tsx`), part by part, read again when the sitting moves on, on focus and when online,
   and every half minute while a correction may arrive:
   - a **keyed** part shows *Right: 7 of 12 (58%)*, how many were answered, the share **beside the skill author's estimate of
     the mark** and whether the part reaches that pass mark — worded as the estimate's, with where it comes from (the skill's
     practice-exam declaration, whose parts and times follow `source`) and the runtime's own note that the exam's mark is a
     scale score not published as right answers. The questions can be reviewed with the learner's answer, the key and why.
   - a part **not taken** says *Not taken*, and that it is not a zero; a part not started says it has no result yet.
   - a **written or spoken** part shows what was handed in (the words; the recording to play, with its transcript) and the
     correction when it has arrived, by the correction view, with spoken slips set apart; its waiting state is in words
     (waiting, late after ten minutes, held for the weekly limit). It shows no pass mark and says how it is not yet judged
     pass or fail.
   - every result says it is practice advice, not an exam result.
7. **Words, not colour.** Every state is a word beside its mark; the time is announced, not only shown.
8. **Focus** goes to a part's heading when it opens, to the notice when it closes, to a task's status line once its answer
   is taken, into a confirmation when it opens and back to its button when it is put away.

## The screen

```
Practice advice… (not an exam result)
[ Part 1: Reading · 100 minutes · Under way ] [ Part 2: Listening · 90 minutes · Not started ] …
Part 1: Reading
┌ Time left in this part   1:23:45 ┐   ⚠ This part's time is running out.   (sticky)
Question 1 of 12 …  ( ) … ( ) …    [Send answer]
…
[Finish this part now]   → "Finish part 1 now?" [Yes] [No]
[End this sitting]       → "End the sitting?" [Yes] [No]
Result, part by part
 Part 1: Reading · Closed — Right: 7 of 12 (58%) · estimate 60% · Reaches the skill's pass mark: no
 Part 2: Listening · Not taken — not a zero
 Part 3: Writing — what you handed in · waiting for a correction / the correction
```

## Deliberate refusals

- **It never says the learner would pass or fail the exam**, and a part's pass mark is never called the exam's.
- **It does not judge a written or spoken part pass or fail**, nor show pronunciation as judged.
- **It never extends or restarts a part, and never decides a part is closed**; the runtime does.
- **It stores nothing about the learner's score**: the result is read from the runtime each time.
- **No time-on-page, no streak, no "you were slow".**
- **It offers nothing it cannot take**: a closed part's controls are gone or locked, and say why.
- **It does not know in advance whether enough is loaded to fill a part**: the runtime says so when the start is refused, and
  the page shows its message. (Knowing earlier would need an api read this story does not add.)

## Where the code is

`web/src/app/(app)/practice-exam/page.tsx` · `practice-exam/[sittingId]/page.tsx` · `components/practice-exam-start.tsx` ·
`components/practice-exam-runner.tsx` · `components/practice-exam-result.tsx` · `components/listening-player.tsx`
(`allowText`) · `components/recorder.tsx` (`prompt.kind: 'exam'`, `onSent`, `lockedReason`) · `components/ui/option-list.tsx`
(`name`) · `lib/practice-exam.ts` · the tab in `lib/pack-scope.ts`.
