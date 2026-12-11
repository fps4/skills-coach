---
title: Speaking — read what you said, what was wrong in it, and the reply
surface: (reached from a recording — it has no rail item of its own)
status: built (the page that reads a recording, US-0019; the recorder that makes one, US-0024)
---

# Speaking

| | |
|---|---|
| **Route** | `/recordings/{recordingId}` |
| **Capability** | `speech:record` |
| **Reached from** | a sent recording, which links its page (US-0024) — from the recorder under a lesson's `speak` section or an article's question |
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
`waitsForWeeklyLimit`, `transcript`, `correction` (`items` the mistakes, `slips` apart), `reply` (`text`,
`hasAudio`, and `audioKept` while its audio can be played). The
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
5. **A reply may have no audio.** One posted as text alone (`hasAudio` false: no speech service was set up)
   shows its text and the line "This reply has no audio.", with no player and no error; `GET …/reply/audio`
   is a `404` for it.
6. **A part not there yet says so** — the transcript, the correction and the reply arrive in that order
   and each is shown as it comes.
7. **Slips are marked in words** (`Slip`, and that it is not counted), never by colour alone, and name no category.
8. While an analysis may still arrive the page looks again every thirty seconds; the status line is a live region.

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
  Reply               the reply's text            [▶ Play the reply]   (or: This reply has no audio.)
```

## The recorder (US-0024)

The page that makes a recording is not a page: it is `components/recorder.tsx`, a client component under a
lesson's `speak` section and, under a disclosure ("Answer this by speaking"), under each question of an
article. It answers one prompt, named to the api as `lessonId` + `sectionId` or `articleId` + `questionId`.

```
  ▸ Answer this by speaking                      (an article's question; a lesson's section has it open)
  ┌ Answer by speaking: <the prompt>
  │ Before you record. <what is kept and for how long>   5 minutes, 10 MB   Pronunciation is not judged
  │ [ Record ]
  │ … Recording   0:12 of 5:00   [ Stop recording ]
  │ Your recording   ▶ ———————  Length 0:42 · Size 310 KB · Type audio/webm;codecs=opus
  │ [ Send for analysis ]  [ Discard ]
  │ Sent. Your recording waits for analysis.   [ Open the recording's page ]  [ Record another answer ]
  └
```

1. **The microphone is asked for when Record is pressed**, never on load, and **every track is stopped** when
   recording ends, when the page is left (unmount and `pagehide`), and if the browser hands the microphone over
   after the learner has gone.
2. **Before the first recording** the page says, in words: the audio is kept 30 days after it is analysed and then
   deleted; the transcript and the correction stay; nothing is sent until the learner chooses; nothing is saved in
   the browser; the limits; and that pronunciation is not judged.
3. **The take is heard and can be discarded before anything is sent.** It is held in memory — a blob and an object
   URL for the player — and let go on discard, on send and on leaving. It is never put in `localStorage`, IndexedDB
   or a cache.
4. **The limits are met before the upload** (`lib/recorder.ts`, pinned to the api's `domain/recordings.ts` by its
   test): recording stops by itself at five minutes and says so; a take over 10 MB, empty, or of a type the api does
   not accept is not sent. The browser is asked to record at 64 kbit/s, which keeps five minutes of speech far
   under 10 MB.
5. **The type sent is chosen by `MediaRecorder.isTypeSupported`**, best first: `audio/webm;codecs=opus`, `audio/webm`,
   `audio/ogg;codecs=opus`, `audio/ogg`, `audio/mp4`. Chrome and Edge send webm/opus; Firefox sends ogg/opus (or
   webm in recent versions); Safari sends `audio/mp4` (and webm from 18.4). The body is the audio itself, in that
   type, through the session-cookie proxy, which passes a body on as bytes.
6. **A refusal by the api is said in words and the take stays**, to send again or discard: too long, too large, the
   wrong type, the cap on kept audio (a `400` with the api's own sentence). A recording stored while the learner is
   past the weekly limit says it waits for the limit.
7. **A browser that cannot record, or a denied microphone, is explained**, with how to allow it, and nothing is sent.
8. **Accessible**: every control is a native button with a name; the state and the elapsed time are text (`role="timer"`,
   and a live region that says the state and, every thirty seconds, the time); focus moves to Stop, to the take, to
   Record after a discard and to the sent line, since the button pressed is gone.
9. **After a send** the learner is linked to the recording's page, here, and can record another answer.

Not tried with a real microphone in the tree: the tests stub `MediaRecorder` and `getUserMedia`.

## Deliberate refusals

- **No judgement of pronunciation, and no score of any kind** — it would be a persisted competency
  score about a person (AGENTS.md).
- **No audio in browser storage**, and none fetched before the learner asks.
- **No microphone before Record is pressed**, none left on after, and nothing sent before the learner chooses.
- **No counting of slips**, and no category for one.
- **No pretending the audio is there** once it is deleted: the page says it is gone and why.

## Where the code is

`web/src/app/(app)/recordings/[recordingId]/page.tsx` · `web/src/components/recording-view.tsx` ·
`web/src/components/audio-clip.tsx` · `web/src/components/correction-view.tsx` (`SlipView`) ·
`web/src/lib/recordings.ts` · `web/src/app/api/[...path]/route.ts` (bytes pass through, both ways) ·
`web/src/components/recorder.tsx` · `web/src/lib/recorder.ts` (the limits, the type, the refusals of the microphone) ·
the entry points: `web/src/components/section-view.tsx` (`recorderSlot`, from `lesson-form.tsx`) and `article-questions.tsx`.
