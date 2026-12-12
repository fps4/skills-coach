# The B2 state exam: parts, timings and pass marks

What the examining body's own description of the Dutch state exam at B2 says about its parts, their
timings, their tasks, how they are marked and what passes. It is written before any practice exam is
built, so that the practice exam, its skill manifest and its result page start from the official
shape rather than from memory ([US-0038](https://maestro.fps4.nl/artifacts/art-e6e42fxtcd), under
[UC-22](https://maestro.fps4.nl/artifacts/art-9rtxdgatyq); it feeds the exam declaration of a skill's
manifest, [ADR-0008](https://maestro.fps4.nl/artifacts/art-t2qgkftbmq)).

> **Status: read by an agent on 2026-12-11, read again by a second agent on 2026-12-12, and not yet
> checked by the architect.** Every figure below was read by a research agent from the sources listed
> next and recorded as read. Nothing was added from memory. A second agent, which had not written this
> page, compared each claim with the same sources the next day: it confirmed the figures and found
> three points to correct, which are marked "second reading" where they stand. Until the architect has checked it against the sources, treat it as a reading, not as
> the exam's rules. Where two sources disagree, or a figure is not stated, that is recorded as a
> disagreement or a gap and not settled here.

The exam is the *Staatsexamen NT2*, **Programma II**, which is the B2 level. Dutch quotations are kept
as quoted; the prose around them is English.

## Sources

All read on **2026-12-11** by an agent. A source's own date, where it shows one, is given.

| Id | Source | Address | Its own date |
|---|---|---|---|
| S1 | Staatsexamens NT2, "Hoe ziet het examen eruit" | <https://www.staatsexamensnt2.nl/voorbereiden/hoe-ziet-het-examen-eruit> | page undated; its instruction films are dated 04-08-2025 |
| S2 | Staatsexamens NT2, "Beoordeling" | <https://www.staatsexamensnt2.nl/examen-doen-en-uitslag/beoordeling> | undated |
| S3 | Staatsexamens NT2, "Uitslag via DUO" | <https://www.staatsexamensnt2.nl/examen-doen-en-uitslag/uitslag-via-duo> | undated |
| S4 | Staatsexamens NT2, "Vragen van kandidaten" | <https://www.staatsexamensnt2.nl/voorbereiden/vragen-van-kandidaten> | undated |
| R26 | Examenreglement 2026 | <https://zoek.officielebekendmakingen.nl/stcrt-2025-22377.html> | Staatscourant 2025, no. 22377 |
| R27 | Examenreglement 2027 | <https://zoek.officielebekendmakingen.nl/stcrt-2026-24802.html> | Staatscourant 2026, no. 24802 |
| P | Examenprogramma from 2024 | <https://zoek.officielebekendmakingen.nl/stcrt-2023-3058.html> | Staatscourant 2023, no. 3058 |

The undated site pages (S1 to S4) describe the exam as the site shows it on the day read. The two
regulations (R26, R27) are the binding text for their year.

`skills/nederlands-b2/skill.yaml` declares these parts as its practice exam and names this guide as its
source; a unit test (`api/tests/unit/skill-nederlands-b2.test.ts`) reads the figures off this page, so a
change to one without the other fails the build.

## The four parts at a glance

Every cell is followed by its source (see the table above) and was read on 2026-12-11.

| Part | Time | Tasks | Kind | Marked by | Pass mark |
|---|---|---|---|---|---|
| **Lezen** (reading) | 100 minutes in 2026 and 2027 [R26, R27, S1] | 6 texts, 36 questions [S1]; the instruction film says "35 of 36" (see [Disagreements](#disagreements)) | Always multiple choice [S1] | Computer, one point per correct answer [S2] | Scale score of at least 500 [S2]; raw-score equivalent not published |
| **Luisteren** (listening) | "maximaal 90 minuten" in 2026 and 2027 [R26, R27] | About 40 tasks on 5 or more listening texts, 1 to 3 of them films [S1] | Multiple choice with three options (the film says three or four), 25 seconds to read, played once [S1] | Computer, one point per correct answer [S2] | Scale score of at least 500 [S2]; raw-score equivalent not published |
| **Schrijven** (writing) | 100 minutes in 2026 and 2027 [R26, R27, S1] | "Zinstaak (7-8 opdrachten)", "Korte schrijftaak (1-2 opdrachten)", "Middellange schrijftaak (1-2 opdrachten)" [S1] | Typed answers | Two trained assessors [S2] | Scale score of at least 500 [S2]; raw-score equivalent not published |
| **Spreken** (speaking) | 2026: "maximaal 30 minuten" [R26]; 2027: "duurt 25 minuten" [R27]; site: "ongeveer 25 minuten" [S1] | 4 short, 8 medium and 1 long speaking task [S1] | Spoken answers into a microphone | Two trained assessors [S2] | Scale score of at least 500 [S2]; raw-score equivalent not published |

## Each part

### Lezen (reading)

- **Time.** "voor Programma II 100 minuten" [R26, R27, S1], the same in 2026 and in 2027.
- **Tasks.** "Bij de 6 teksten moet u 36 vragen beantwoorden. Het zijn altijd multiplechoicevragen" [S1].
  The instruction film on the same page says "35 of 36 meerkeuzevragen" (disagreement, below).
- **How it is taken.** On a computer, with the texts in a paper booklet ("op papier verstrekte
  teksten" [R26]). Only the paper Van Dale Pocketwoordenboek NT2 is allowed [R26, R27 art. 8].
- **Marking.** By computer, one point per correct answer [S2].

### Luisteren (listening)

- **Time.** "maximaal 90 minuten" in 2026 and in 2027 [R26, R27].
- **Tasks.** "ongeveer 40 opdrachten bij 5 of meer luisterteksten", with "1-3 filmpjes" [S1]. Multiple
  choice with three options in the page's text, "drie of vier" in its instruction film (disagreement,
  below; second reading); 25 seconds to read the question; each text is played once [S1].
- **How it is taken.** On a computer with headphones; "mag u geen woordenboek gebruiken" [S1].
- **Marking.** By computer, one point per correct answer [S2].

### Schrijven (writing)

- **Time.** 100 minutes in 2026 and in 2027 [R26, R27, S1].
- **Tasks.** Three kinds, as the site names them [S1]: "Zinstaak (7-8 opdrachten)", "Korte schrijftaak
  (1-2 opdrachten)" and "Middellange schrijftaak (1-2 opdrachten)".
- **How it is taken.** Typed on a QWERTY keyboard, with no spelling check [R26, R27]. The Van Dale
  pocket dictionary is allowed.
- **Marking.** By two trained assessors [S2].

### Spreken (speaking)

- **Time.** 2026: "maximaal 30 minuten" [R26]. 2027: "duurt 25 minuten" [R27]. The site says
  "ongeveer 25 minuten" [S1]. For 2026 the regulation and the site disagree (below).
- **Tasks.** "4 korte spreekopdrachten" (20 seconds each), "8 middellange" (30 seconds each) and
  "1 lange spreekopdracht" ("U spreekt twee minuten", with preparation time) [S1].
- **How it is taken.** Headphones and a microphone connected to the computer; no dictionary [S1].
- **Marking.** By two trained assessors [S2].

## How the exam is marked and what passes

- **Who marks.** Lezen and Luisteren by computer, one point per correct answer; Schrijven and Spreken
  by two trained assessors [S2].
- **The pass mark.** "U moet minimaal een score van 500 halen" [S2]. That is a fixed score on a scale,
  not a share of the questions.
- **How a raw score becomes the scale score.** The raw-score cut-off is set for each exam: "Het
  College ... stelt de cesuur vast ... Deze kan, nadat het examenonderdeel is afgenomen ... eventueel
  bijgesteld worden" [P, section 4]. So the number of correct answers that reaches 500 differs from
  exam to exam, and may be adjusted after the exam has been taken.
- **The scale itself varies.** The candidates' page says the range is "niet voor alle onderdelen en op
  elke examendag hetzelfde"; on average Lezen runs 200 to 700, Luisteren 100 to 800, Spreken 100 to
  800 and Schrijven 250 to 750 [S4].
- **Each part has its own result.** The result of each part is "voldoende" or "onvoldoende" [R26 and
  R27, article 11; second reading], so the score of 500 is reached per part.
- **Parts are taken and passed separately.** The exam is taken "in vier afzonderlijke zittingen" [R26].
  "Als u slaagt voor een onderdeel, dan kunt u een certificaat opvragen" [S3]. The diploma needs all
  four parts. "De certificaten en het diploma zijn onbeperkt geldig" [S3].

## Changes announced between 2026 and 2027

- Spreken's regulated duration goes from "maximaal 30 minuten" (2026) [R26] to "25 minuten" (2027)
  [R27].
- For 2027 the wording "nominale duur" is dropped [R27].
- No new exam format was found announced.

## Disagreements

Recorded as found. None is settled here.

1. **Number of reading questions.** The text of S1 says "36 vragen" for the 6 reading texts; the
   instruction film on the same page says "35 of 36 meerkeuzevragen".
2. **Length of the speaking part in 2026.** R26 says "maximaal 30 minuten"; the site (S1) says
   "ongeveer 25 minuten". For 2027, R27 says "duurt 25 minuten", which agrees with the site.
3. **Number of options in a listening question.** The text of S1 says three; the instruction film on
   the same page says "drie of vier" (second reading).

## Not found, or not read

- **No raw-score cut-off, and no percentage, is published for any part.** The maximum score of an
  exam day cannot be requested either [S4].
- **Preparation time** for the long speaking task, and **word limits** for the writing tasks, are not
  stated in what was read.
- **The task counts** (6 texts and 36 questions, about 40 listening tasks, the writing and speaking
  task counts) appear only on the undated site page S1. That they hold for 2026 and for 2027 is
  inferred, not read.
- **No expiry rule for combining certificates** was found. That none exists is inferred from
  "onbeperkt geldig" [S3].
- **Not read:** wetten.overheid.nl (the *Staatsexamenbesluit Nt2* and the *Regeling
  beoordelingsnormen*); the second reading could not open it either. cvte.nl was read on 2026-12-12 and
  states nothing about the format.
- **Not in this page, and stated by the sources** (second reading): Schrijven and Spreken give one or
  more points per question [S2]; some writing tasks state a number of words and show a word counter
  [S1, instruction film]; what the exam costs and when a result comes are on DUO's pages, which were
  not recorded here.
- **No "informatieboekje"** was found.

## What this means for the Strategy's assumption A4

[A4](https://maestro.fps4.nl/artifacts/art-q155rkd8am) says: the B2 state exam has four parts
(reading, listening, writing, speaking), and its speaking part is recorded answers to prompts, not a
live conversation. As read, it holds: there are four parts, taken in separate sittings and passed
separately [R26, S3], and the speaking part is answered on a computer into a microphone, in
timed tasks of 20 seconds, 30 seconds and two minutes [S1]. The site says so itself: "U praat niet
tegen een persoon." [S1; second reading]. The architect checks this when checking the record.

## What this means for the practice exam (for the architect to decide)

This section is a consequence of what was read, not a decision. It is for whoever builds the practice
exam (US-0036 and US-0035 under [UC-22](https://maestro.fps4.nl/artifacts/art-9rtxdgatyq), and the
manifest of US-0037), and the architect decides what to do with it.

- **A practice exam cannot compute "you would pass".** The real pass mark is a scale score of 500
  [S2]. Its raw-score equivalent is set for each exam, may be adjusted after it, and is not published
  [P section 4, S4]. There is no official number of correct answers or percentage to compare a
  learner's answers against.
- **A part's pass mark in a skill's manifest is therefore the skill author's own estimate.** It is not
  taken from the official description, and the product has to present it as an estimate, never as the
  exam's rule.
- **UC-22's acceptance criteria assume otherwise.** Its AC-1 says the parts, timings and pass marks
  "match that description and name it as their source", and its AC-3 says a finished reading or
  listening part shows "whether it reaches the part's pass mark". The timings and the parts can match
  and name their source. The pass mark cannot match an official figure, because none is published.
  How the use case and the manifest's exam declaration should say this is for the architect to decide.
- **Writing and speaking are marked by two trained assessors** [S2]. Whether a practice exam shows any
  pass or fail for them is already left open in UC-22 (extension 7a); this reading gives it no
  official number to use either.
- **The 2026 and 2027 durations differ for Spreken.** Which year a practice exam follows, and whether
  it follows the regulation or the site's "ongeveer 25 minuten", is open.
