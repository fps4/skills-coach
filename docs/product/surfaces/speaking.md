---
title: Speaking — read what you said, what was wrong in it, and the reply
surface: (reached from a recording — it has no rail item of its own)
status: built (the page that reads a recording; the page that records one is US-0024)
---

# Speaking

| | |
|---|---|
| **Route** | `/recordings/{recordingId}` |
| **Capability** | `speech:record` |
| **Reached from** | a sent recording, which links its page (US-0024) |
| **Decides** | nothing: it reads `recordings`, and the `corrections` filed through them |

The learner's side of [ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 and §9: a
spoken answer is turned into text, the text is corrected like a written answer, and a short spoken
reply comes back. The page shows all of it in one place, and plays the two recordings while they are kept.

## What it is for

Speaking is practised for the words and the grammar, so the page reads the answer as text and
**says on every recording that pronunciation is not judged**. A spoken correction also has to tell a
*mistake* from a *slip*: a restart or a filler is part of speaking, so it is shown apart, in words, and
counted nowhere ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §9).

## Data it needs

`GET /api/v1/recordings/:recordingId` — `status`, `createdAt`, `audioKept`, `keptUntil`,
`waitsForWeeklyLimit`, `transcript`, `correction` (`items` the mistakes, `slips` apart), `reply`. The
prompt's words come from the lesson's `speak` section or the article's question it names, and the
fine categories' names and rules from the pack — each is optional: when the lesson, article or pack is
gone the page still shows what was said and what came back. The audio is **not** in the payload.

## The rules

1. **Where it stands** is one of four, in `lib/recordings.ts::recordingState`: `analysed` (the reply is
   posted); `weekly-limit` (pending, and the week's model spend is past its limit — said as that, not as late);
   `late` (pending for ten minutes or more); `waiting`. A late recording stays queued, and says so.
2. **Pronunciation is not judged** is said on every recording, analysed or not.
3. **The recording and the reply are played on request.** Nothing is fetched until the learner presses
   play; the bytes are held in memory for the life of the page and are never put in `localStorage`,
   IndexedDB or a cache. Both go through the session-cookie proxy, which passes bytes through.
4. **While the audio is kept** the page says when it will be deleted (`keptUntil`, 30 days after the analysis).
   **Once it is deleted** the players are replaced by a line saying so — thirty days after the analysis,
   or, for one never analysed, before it was; the transcript, correction and the reply's text stay.
5. **A part not there yet says so** — the transcript, the correction and the reply arrive in that order
   and each is shown as it comes.
6. **Slips are marked in words** (`Slip`, and that it is not counted), never by colour alone, and name no category.
7. While an analysis may still arrive the page looks again every thirty seconds; the status line is a live region.

## The screen

```
  ← Back to the article
  Your spoken answer
  [ Pronunciation is not judged. … ]

  ┌ Analysed.   (or: Waiting for analysis. / The analysis is late. / Waiting for the weekly limit.)
  │ The prompt · Recorded 5 Jan 2026 · Length 0:42
  Your recording      [▶ Play your recording]   kept until 4 Feb 2026, then deleted
  What you said       the transcript
  Correction          Mistakes: each with its fine category and rule (the writing correction view)
                      Slips:    each set apart, labelled "Slip", not counted
  Reply               the reply's text            [▶ Play the reply]
```

## Deliberate refusals

- **No judgement of pronunciation, and no score of any kind** — it would be a persisted competency
  score about a person (AGENTS.md).
- **No audio in browser storage**, and none fetched before the learner asks.
- **No counting of slips**, and no category for one.
- **No pretending the audio is there** once it is deleted: the page says it is gone and why.

## Where the code is

`web/src/app/(app)/recordings/[recordingId]/page.tsx` · `web/src/components/recording-view.tsx` ·
`web/src/components/audio-clip.tsx` · `web/src/components/correction-view.tsx` (`SlipView`) ·
`web/src/lib/recordings.ts` · `web/src/app/api/[...path]/route.ts` (bytes pass through).
