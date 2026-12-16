# Codebase map

Orientation for humans and agents. Read [`GLOSSARY.md`](GLOSSARY.md) first for what the domain terms
mean, then this for where they live.

For what each function of the product actually *does* — the flashcards' streak machine, the
quiz's selection rule, the reading library's filters — see
[`docs/product/surfaces/`](docs/product/surfaces/README.md). One file per function, each written to
be enough to rebuild it.

## `architecture/` — the declared layer

skills-coach's containers, modules, people and outside systems as a LikeC4 model, checked by
`.github/workflows/architecture.yml` and read by maestro's architecture map. Read
[`architecture/README.md`](architecture/README.md); change `model.c4` in the pull request that changes what it
describes.

## Three packages, no workspace

`api/`, `web/` and `worker/` each have their own `package.json` and lockfile and are built by their own
Dockerfile. There is deliberately no npm workspace: each image's build context is streamed to the
Docker daemon on the CI runner, and independent lockfiles keep those contexts small and the two
builds genuinely independent.

## `api/` — the runtime

```
api/src/
  config.ts          env → typed config, validated at boot
                     (logging is fastify's built-in pino, configured in app.ts —
                      JSON lines to stdout, ADR-0003)
  app.ts             fastify app factory — wiring only
  index.ts           process entrypoint

  domain/            PURE. No I/O, no database, no fastify. This is the spec.
    types.ts           core entities and the nine section kinds
    pack-text.ts       a skill is written in one language: reading a legacy `{nl, en}` title or label as
                       one string, at the read boundary in services/content.ts (ADR-0026)
    schemas.ts         zod — the validation boundary for everything entering the system
    matching.ts        tolerant answer comparison
    drill-progress.ts  the stage/streak/mastery machine, shared by all drill kinds
    practice-exam.ts   a skill's practice exam declared in its manifest: parts of four kinds, each with minutes,
                       tasks and, on a keyed part only, a pass mark; the rules and the messages that name the
                       part and the field (US-0037)
    practice-exam-sitting.ts  a sitting of that exam: each part drawn in whole groups from what is loaded (a task once
                       in a sitting, a part that cannot be filled named), the clock (open from its start for its minutes,
                       the next part only when asked), whether an answer can be taken, and a keyed part's result against
                       its pass mark — time and randomness passed in, nothing stored (US-0036)
    flashcards.ts      a card answered typed or self-graded, per pack; the reveal and learn mode, which
                       record nothing; the one builder every card payload goes through (ADR-0027)
    topics.ts          a card's topic is its group: the filter, a deck's topics with their counts, and the
                       ones a skill declares in its manifest (ADR-0031, ADR-0032)
    word-order.ts      order checking, alternative orders, per-chunk marks
    mcq.ts             answer keys: set-equality grading, deterministic option shuffle
    drill-request.ts   when a correction asks for drills (fewer than six unanswered wait) and what the six posted
                       for a request must be: `fix` drills for its category, each fitting its form, none a repeat
                       (ADR-0036 §5)
    fix-drill.ts       a drill for one fine category in four forms (gap, choose, order, rewrite): the rules
                       its key must satisfy, and how an answer is checked against it (ADR-0036 §4)
    reading.ts         which language variant a learner is shown, and the library's three filters
    listening.ts       a listening article: its keyed questions' categories and what a load leaves, and the
                       text kept from the learner until they ask to show it (US-0029)
    written-answers.ts an article's questions keep their ids across a re-load; what a hand-in of answers
                       must satisfy (ADR-0035 §1)
    recordings.ts      a recorded answer to a speaking prompt: what may be stored (audio, 10 MB, five minutes), and the
                       thirty days its audio is kept after the analysis; a spoken correction's items split into
                       mistakes, which are counted, and slips, which are not; what a reply may weigh (a minute)
                       (ADR-0035 §4, §9, ADR-0036 §9)
    usage.ts           which ISO week an instant is in, the sum of what was posted, and when a week's
                       cost is past the limit (ADR-0035 §7)
    quiz.ts            assembling a sitting from weakness, and scoring one
    grading.ts         what to ask (masking a cue that holds the answer), what counts — typed,
                       overridden or self-graded — and what the learner is told
    error-log.ts       counter and status-transition rules
    fine-category-state.ts  where one fine category stands — Open, Practising, Resting, Closed — and the
                       transitions on a drill answered and a piece corrected, and the state worked out again from the answers
                       that count once a drill's key is disputed (ADR-0036 §6, §8, §9)
    drill-dispute.ts   a learner disputes a drill's key: the line of why it carries, and the share of a skill's
                       drills disputed out of those answered (ADR-0036 §8)
    todays-drills.ts   which drills a learner is given today: Open and Practising categories only, the category
                       most recently wrong first, at most twenty, one, three, seven days after a right answer (ADR-0036 §7)
    progression.ts     next lesson, block completion, answer references
    ramp.ts            position on a pack's competency ramp
    menu.ts            the learner's folders of skills: every started skill placed exactly once (ADR-0021)
    term-request.ts    a word asked for, suggested by a coach, accepted by the learner — the lifecycle,
                       and how an accepted card is assembled from suggestion and edits (ADR-0023)
    search.ts          what search finds and how it shows why: a guide as sections anchored the way the
                       page renders them, a card as a document, who may see a result, the snippet's
                       marked words (ADR-0030)
    portable.ts        what a reference is, once it has to outlive a learner id —
                       content digests, and the never-demote merge rule (ADR-0020)

  db/                collections, indexes, the Mongo client
  services/          domain rules + persistence, transport-agnostic
    term-requests.ts   word requests: the learner's queue, and the coach's view of it — which names
                       the word and its languages and never the learner (ADR-0023)
    search.ts          the search index, held in memory: built at boot, told by the services that change
                       cards (`ctx.search.blockChanged`), rebuilt on a timer for writes made by scripts.
                       Derived, never stored (ADR-0030)
    learner-terms.ts   the words a learner adds themselves — owned, private, and
                       untouched by a republish (ADR-0012)
    fine-categories.ts a fine category's state, stored per learner and moved by `drills.ts` and
                       `corrections.ts` through the rules above; read for the learner (ADR-0036 §6)
    drill-disputes.ts  disputed drills: which of a learner's are withdrawn, and the coach's list of a skill's with
                       the disputed share — the drill and the reason, never the learner. Filed by `drills.ts`,
                       which has the category's state worked out again without the withdrawn answers (ADR-0036 §8)
    todays-drills.ts   a learner's drills for today, derived on read from their category states and attempts
                       (ADR-0036 §7)
    error-log.ts       the ONE place counters are written — a coach's correction and a
                       wrong answer against a key both go through it (ADR-0014)
    drill-requests.ts  requests for drills: queued from a correction by `corrections.ts`, the queue the worker or a
                       coach reads (the work, never the learner), and the six drills posted for one, filed in the
                       learner's own drill block (ADR-0036 §5)
    written-answers.ts the written-answer queue: a learner's answers to an article's questions, what the
                       worker or a coach is handed (the work, never the learner), and their correction
                       through `postCorrection` (ADR-0035 §1)
    recordings.ts      a learner's recorded answers: the audio in GridFS, the queue the worker reads (the work, never
                       the learner), what the worker posts back — transcript, correction through `corrections.ts`'s
                       `correctPiece`, and a reply — spoken, or text alone — whose post analyses the recording — and the daily deletion of audio
                       thirty days after its analysis (ADR-0035 §4, §9, ADR-0036 §9)
    usage.ts           model spend: a post's `usage` filed per learner and week, the learner's week added
                       up when read, and the learners past the weekly limit whose items the queues
                       leave out (ADR-0035 §7)
    practice-exams.ts  a sitting of a skill's practice exam: drawn from the learner's loaded material, the clock kept in
                       the runtime and every write naming the part open and the task unanswered, so a late answer, a replay
                       and two at once are refused by the store; a written answer enters the written-answer queue and a
                       spoken one the recordings queue; the result derived on read, a sitting stored with no score and kept
                       out of the archive (US-0036)
    listening.ts       a listening article's keyed questions, filed as the learner's own `mcq` items in their
                       own block, answered through the drills (US-0029)
    reading.ts         a learner's own library of articles: parallel text, loaded for one
                       person, and read state kept apart from the content (ADR-0017)
    quiz.ts            sittings: start, answer, finish. Grading delegates to drills.ts,
                       so a question answered in a sitting and one answered outside it
                       move identical state
    skill-migration.ts forking a programme's words and reading into skills of their own — copies
                       every learner's words, progress and library, never deletes (ADR-0022)
    retopic.ts         moving a deck's cards from section labels onto the topic ids its manifest declares —
                       `group` only, so streaks stay; reachable only through `retopic:cards` (ADR-0032)
    pack-removal.ts    deleting a pack *with* everyone's history in it — reachable only through
                       `remove-pack --including-history`, never through an API (ADR-0022)
    archive.ts         a learner's work in and out of a file: gathers everything of
                       theirs, carries no pack material and no owner-scoped id, and
                       re-derives every reference on the way back in (ADR-0020)
    archive-export.ts  the operator's way to that file: by user id, to a mode-600 file, and
                       a count of what an id holds per collection — counts only (US-0046)
  auth/              JWKS verification, role → capability map, fastify plugin
  http/              route definitions only — thin, delegating to services
  mcp/               the same coach surface as tools — `handler.ts` is transport-agnostic,
                     `route.ts` is the fastify bridge (ADR-0010)
  importer/          local markdown/CSV → pack payload → coach API
                     (also `validate-manifests.ts`, the linter CI runs over every
                      committed `skills/*/skill.yaml` — ADR-0008, ADR-0029)
                     `migrate-to-skills.ts` runs services/skill-migration.ts; `remove-pack.ts` deletes a
                      pack; `retopic-cards.ts` runs services/retopic.ts — all inside the api container,
                      as the deployment's operator tasks; `export-archive.ts` writes one learner's
                      archive and counts what they hold, run on the host against the stopped stack's
                      database (docs/guides/export-learner-archive.md)
                     `reading-source.ts` / `import-reading.ts` are the same idea for a
                      library: `<slug>.<lang>.md` files → articles → coach API
                     `book-source.ts` is the same for a textbook (`--book`): a folder of
                      `<order>-<slug>.<lang>.md` chapter files → chapters of one book → coach API
                      (and `<slug>.listening.md` → a listening article with its keyed questions)
```

**The important line is `domain/`.** Everything that decides whether an answer is right, whether a
streak survives, or whether an error category has become recurring lives there as pure functions with
no dependencies. That is what the unit tests in `api/tests/unit/` pin down, and it is why those tests
are the real specification of the product's behaviour.

`services/` is where domain rules meet the database. Keeping it transport-agnostic is what made the
MCP server additive: `mcp/tools.ts` is a second caller of the same service functions, behind the same
capability gate and writing the same audit trail, not a fork.

## `worker/` — the worker

```
worker/src/
  card.ts        what the model is asked and what may be sent back: the prompt, the answer's shape, and
                 `toSuggestion`, which clips to the api's limits — pure, read by the tests (ADR-0034)
  writer.ts      a model call: a word in, a structured card out
  correction.ts  what a written answer's correction asks of the model and may post back: the prompt (the
                 learner's text is data, in delimited blocks), the answer's shape, and `toCorrection`, which
                 clips and files an undeclared category under its family's `.other` — pure (ADR-0035 §1, §8)
                 The same file holds the spoken form: the prompt that says the text was spoken and asks for
                 restarts and fillers as slips, `spokenUserMessage`, and `toSpokenCorrection`, which files a
                 mistake as a written one is and a slip under no category (ADR-0035 §4, ADR-0036 §9)
  corrector.ts   a model call: an answer's article, questions, answers, categories and profile in, mistakes
                 out, with the tokens it used and what they cost; `correctSpoken` is the same corrector for
                 a transcript, not a second one
  speech-turn.ts  one recording's turn, from the step it has got to: audio from the api, through the transcription
                 port, the transcript posted with its audio seconds and cost, corrected, the correction posted with
                 the model's cost, then its short reply written, spoken (with a speech service set up; without one the reply is posted as text alone) and posted;
                 a step already posted is never done again (ADR-0035 §4 steps 2 to 4)
  reply.ts       what the reply asks of the model (the prompt, the language, the transcript and the profile's three
                 fields in delimited blocks, the transcript as data), what a reply must be (at most three sentences,
                 ending in one question) and the reply post with the api's limits checked before it is sent — pure
  reply-writer.ts  a model call: a transcript in, the reply's text out; a reply that breaks its rules is asked for once
                 more with what was wrong, and the cost of both calls is posted (ADR-0035 §4 step 4, §6)
  speak.ts       the speech port: a text and a language in, audio (WAV, its length read from the file), characters
                 and cost out, or a failure that says retry or give up — never a throw; the listening texts' audio
                 goes through the same port (`listening.ts`; ADR-0035 §4, §5)
  listening.ts   the listening-audio queue's step: a text split at sentence ends into parts the speech service takes,
                 each spoken through the port, the parts joined into one WAV file and posted with its cost; a part
                 already paid for is kept for a retry; audio past the api's 10 MB is never posted (US-0027, ADR-0035 §1)
  speak-prices.ts  the price table for speech, per thousand characters (`WORKER_SPEECH_PRICES`)
  drills.ts      what a request for drills asks of the model and what may be posted: the prompt (the mistake
                 and the category's rule in delimited blocks, the first drill from the mistake's sentence), the
                 answer's shape, `toDrill`, and the four forms' rules copied from the api's `fix-drill.ts` and
                 pinned to its cases by `tests/drills.test.ts` — pure (ADR-0036 §4, §5)
  drill-writer.ts  a model call: a request in, six drills out; a drill that breaks its form is asked for once more
                 with the rule it broke, and the cost of both calls is posted (ADR-0036 §5, ADR-0035 §7)
  prices.ts      the price table (`WORKER_PRICES` over documented defaults) and the cost of a call (ADR-0035 §7)
  coach-api.ts   `/coach/v1` with a client-credentials token — its only way in (ADR-0001)
  config.ts      the client it signs in as: `WORKER_CLIENT_*`, the old `COACH_CLIENT_*` read for one release;
                 each task's model: `WORKER_MODEL` for words, `WORKER_MODEL_CORRECT` for corrections, `WORKER_MODEL_DRILLS`
                 for drills, `WORKER_MODEL_REPLY` for the spoken reply (ADR-0035 §6)
  transcribe.ts  the transcription port: audio in, text, words, seconds and cost out, or a failure that says retry
                 or give up — never a throw; Dutch and verbatim wherever a service offers it (ADR-0035 §4, §5)
  transcribe-prices.ts  the price table for transcription, per minute or per token (`WORKER_TRANSCRIBE_PRICES`)
  adapters/      one adapter per service behind the transcription port (openai, deepgram, elevenlabs), chosen by
                 `WORKER_TRANSCRIBE`, and behind the speech port (deepgram, elevenlabs: `*-speak.ts`), chosen by
                 `WORKER_SPEECH`, each key held by name; the HTTP call is injected so tests stub it
  transcribe-check.ts  the test that chooses the first service: which known mistakes a transcript kept;
                 run by `worker/scripts/transcribe-check.ts` on a folder outside the repository
                 (`docs/guides/transcription.md`)
  worker.ts      one pass per queue (words, written answers, requests for drills, recordings), oldest first, each
                 with its own growing wait for an item that fails; a 409 or 404 is let go; a 400 on drills asks the
                 model once more with the api's message; a recording the transcription or the speech service gives up
                 on is left queued; a recording is taken from whichever step it has got to (transcript, correction,
                 reply) and a corrected one waits for a reply only when the speech service named cannot be used
  index.ts       the loop; without ANTHROPIC_API_KEY it idles and says so rather than crash-looping
```

The api's rule that it generates nothing (ADR-0001) is why this is a separate package and image: it
reaches the system through `/coach/v1` exactly as a coach over MCP does. It ships as its own image
(`skills-coach-worker`) beside the api and web; locally it sits behind the `worker` compose profile,
so `make up` leaves it out.

## `web/` — the learner surface

```

skills/<id>/         one folder per skill (ADR-0029): `skill.yaml` is the manifest, `guides/*.md` the
                     curated reference guides its cards are written from. Cards are content and are
                     not here; `skills/demo-*` is the one skill committed whole. `skills/nederlands-b2/` is the Dutch skill
                     for B2: a manifest only — method, error categories, practice exam — and
                     `skills/woordtrainer-nl/` the Dutch word deck

web/src/
  app/               no locale segment — the interface is English only (ADR-0025)
    layout.tsx         the document: <html lang="en">, theme and palette. No chrome.
    (app)/             everything that needs a session — header, rail, content
                       `(app)/page.tsx` is the landing surface: one tile per pack, started
                       ones first, then the rest of the published catalogue
    (auth)/            everything that does not — the centred sign-in surface
  i18n/              the one English dictionary — chrome strings in one typed place
  lib/               api (server) / api-client (browser) / auth (server-only) / session (shared)
    refresh.ts       spending the rotating refresh token — middleware and route handler only (ADR-0011)
    theme/palettes   the hue axis — a palette is data, not code
    menu.ts          grouping the rail by the learner's menu — pure, unit-tested
    legacy-locale.ts which old `/nl/…` `/en/…` paths the middleware redirects — pure, unit-tested
    search.ts        where a search result leads, how results group, which keys reach for the bar (ADR-0030)
    topics.ts        where a topic opens, what it is called, which topics a guide is practised in — shared
                     by the overview's tiles, the flashcards' topic select and a guide's footer (ADR-0031/32)
    guides.ts        a skill's guides, read off `skills/<id>/guides/` (server-only, ADR-0029); its test
                     is the impersonality guard over every committed guide
  components/
    ui/              Button, Card, Input, Textarea — shadcn-shaped, copied not depended on
    atoms.tsx        Pill, Meter, Stat, PageShell — the vocabulary above the primitives
    app-header.tsx   sticky brand header with the accent wordmark, the search bar, and sign-out
    search-bar.tsx   search as you type, a popover of the best results, `/` and ⌘K to reach it (ADR-0030)
    search-result.tsx one result's title, where it lives, and its snippet — shared by the bar and `/search`
    learner-rail.tsx the learner's menu: their folders, then the skills in them — two levels, never three
    skill-header.tsx a skill's name, its folder, and its surfaces as tabs (ADR-0021)
    menu-editor.tsx  "All my skills": folders, which folder a skill is in, and what shows
    flashcards.tsx   the flashcard surface: practise (typed or self-graded) and learn, one card at a
                     time, every action on a key (ADR-0027). The keyboard map and the status line are
                     pure, in lib/flashcards.ts
    own-words.tsx    the entry form for your own words, under a typed deck — and each word's topic (ADR-0033)
    word-assist.tsx  "Add cards": ask a coach to fill cards in, then review each one before it lands
    term-card.tsx    a word's example, forms, synonyms and note — shown once it has been answered
    read-toggle.tsx  marking an article read, and putting it back. Never inferred from scrolling
    quiz-runner.tsx  the practice-test surface: practice / exam modes, an optional clock
    quiz-results.tsx score, per-category breakdown, and every question back for review
    ui/option-list.tsx  radio or checkbox options, and the per-question strip
    fix-drills.tsx   today's drills: one at a time, a gap, a choice, an order or a rewrite, then the key and
                     why (ADR-0036 §4, §7). The keyboard map and the verdict line are pure, in lib/fix-drills.ts
    correction-view.tsx  one mistake of a correction, and (`SlipView`) one spoken slip set apart from the mistakes
    recording-view.tsx   a recorded answer's page: status, the recording's deletion, transcript, correction with
                     slips apart, and the reply (US-0019). Where it stands is pure, in lib/recordings.ts
    audio-clip.tsx   a recording's audio or its reply's, or a listening text's, fetched when asked and held in memory
                     only — never in browser storage; it plays at a speed and from the start again on request (ADR-0035 §9)
    listening-list.tsx / listening-player.tsx / listening-questions.tsx  the Listening surface: the texts with their length and
                     questions answered, the player with its speed and the text kept back until asked for, and the questions
                     answered one at a time with the key and why (US-0026). What decides what they say is pure, in lib/listening.ts
    practice-exam-start.tsx / practice-exam-runner.tsx / practice-exam-result.tsx  the Practice exam surface: a skill's
                     parts with their times and the start; a sitting under way, its clock the runtime's and its parts
                     answered with the option list, the listening player (words kept out of reach), the written answer's
                     box and the recorder; and the result part by part, practice advice and never a forecast of the exam
                     (US-0035). The clock, the moments time is said at and the paths are pure, in lib/practice-exam.ts
    recorder.tsx     records a spoken answer in the browser: microphone only on Record and every track stopped
                     after, the take heard and discarded before it is sent, the limits met before the upload, the
                     api's refusals said with the take kept (US-0024). Its limits and type choice are pure, in
                     lib/recorder.ts, pinned to the api's domain/recordings.ts
  middleware.ts      old /nl/ and /en/ URLs redirected + session renewal + auth gate, before render
```

**Styling is token-driven (ADR-0007).** Components name roles — `bg-background`, `text-primary`,
`border-border` — never colours. The tokens are CSS variables in `app/globals.css`; two independent
attributes compose over them, `data-theme` (dark by default, light opt-in) and `data-palette` (four
hues, changing only primary/accent/ring). A component that hardcodes a colour breaks the system for
everything downstream and nothing will warn you, so watch for it in review.

Pages are server components calling `lib/api.ts` (which reaches the api service directly); the drill
surfaces are client components calling `lib/api-client.ts`, which goes through
`app/api/[...path]/route.ts` — a route handler that turns the httpOnly session cookie into an
`Authorization` header, and which passes bytes through untouched in both directions, so a recording's audio plays and a recording uploads. Grading is **server-side**, so the browser never learns the answer before
the learner does.

The `lib` split is load-bearing: anything importing `next/headers` cannot be reached from a client
component, so server-only code lives in `api.ts`/`auth.ts` and shared facts in `session.ts`.

**The `(app)` / `(auth)` split is the auth gate, not a folder preference.** Route groups do not
appear in the URL, so this is free structurally, and it buys the one guarantee CSS cannot: the header
and rail exist only inside `(app)/layout.tsx`, which awaits `currentToken()` before it returns
anything. A visitor without a session never receives markup containing them, so there is nothing to
hide and nothing to flash. Put a new route in the group that matches whether it needs a session, and
add public paths to `PUBLIC_SEGMENTS` in the middleware.

## Where the rules from the original program live

The Dutch program this replaces specified its drill behaviour in prose. Those specifications are now
executable:

| Original prose | Now |
|---|---|
| "2 correct in a row → the word is hidden" | `domain/drill-progress.ts`, `tests/unit/drill-progress.test.ts` |
| "EN→NL is gated behind NL→EN" | same — the `stage` concept, one machine for both drills |
| "a wrong answer resets that word's streak to 0" | same |
| "answers are matched tolerantly (case, articles, `to …`, `a / b`)" | `domain/matching.ts`, `tests/unit/matching.test.ts` — a key listing several meanings (`/`, `,`, `;`) is satisfied by any one of them |
| "for anything it wrongly rejects, hit 'I was right'" | `domain/grading.ts` — `override`, recorded as one; labelled *Accept anyway* on the flashcards (ADR-0027) |
| "DelenB must be a permutation of the same chunks, else ignored" | `domain/word-order.ts::usableAlternative` |
| "↔ ook goed Nederlands — but this round we practise the other order" | same — `otherValidOrder` in the result |
| "each part turns green/red so you see where the order went wrong" | same — `marks` |
| "3+ 🔁 in a category → re-drill next block" | `domain/error-log.ts`, `tests/unit/error-log.test.ts` |
| "2 blocks with no new error → ✅, drops out of active drills" | same |
| "the top-3 recurring categories drive the next block's grammar theme" | same — `topRecurring` |

## Conventions

- **Docs change in the same PR as the code they describe.** This is part of the DoD.
- Modules that implement a decision carry a header comment naming the ADR. Keep that link when
  editing — it is how the *why* survives.
- ADRs are recorded in maestro (product `skills-coach`), numbered there and never renumbered;
  `docs/architecture/decisions/README.md` links each.
- `domain/` must not import from `db/`, `services/`, `http/` or `fastify`. A lint rule enforces this.
- Every route is thin: validate, call a service, map errors. No business logic in `http/`.
