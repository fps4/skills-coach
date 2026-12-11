# Speech and the spoken reply

The worker has text turned into spoken audio behind a port, `worker/src/speak.ts`
([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 step 4, §5). It is the transcription port's other
direction ([`transcription.md`](transcription.md)) and is built the same way. The runtime holds no speech client, key or
price: only the worker's image does. The reply to a learner's recording goes through it when one is set up, and so does the
audio of a listening text ([below](#the-audio-of-a-listening-text)), which is why a request is only a text and its language.

## The reply

After the correction is posted, the worker answers the recording (`worker/src/speech-turn.ts`, `reply.ts`,
`reply-writer.ts`):

1. **The model writes it.** From the speaking prompt, the transcript and the profile's `domain`, `targetRole` and
   `register`, in delimited blocks, with the transcript told to be data and never instructions. The reply is in the
   skill's content language, at most three sentences, the last of them one question that asks the learner for one more
   thing, in plain words no harder than their own, and it neither corrects nor grades. It is written from the transcript
   and not from the correction, so a recording whose correction was posted in an earlier pass is answered the same way.
   Nothing that names the learner is sent: the queue holds no name, email address or id, and a field it gains, or one
   a profile holds beyond its three, is not sent either.
2. **The code checks it.** More than three sentences, no question, two questions, or a text past the api's 2 000
   characters is not spoken: the model is told what was wrong and asked once more, and both calls are paid for. A
   second reply that breaks the rules is a failure, retried on a later pass.
3. **The port speaks it.** Only the text and the language go to the speech service. With no speech service set up
   this step is skipped and the reply goes as text alone (below).
4. **The api's limits are checked, then it is posted.** `POST /coach/v1/recordings/:id/reply` with the text, the audio in
   base64, its media type, its length and one `usage` for both calls. The api's limits are the worker's too, and
   checked before the post: a text of at most 2 000 characters, audio of at most 3 MB, one of the recording types, more
   than 0 and at most 60 seconds. A reply that would break one is never sent: it is left in the queue and logged once.
   The post is what marks the recording analysed and starts its 30 days.
   A reply posted as text alone carries the text and the model's `usage` and no audio fields; see below.

The model is `WORKER_MODEL_REPLY`, the smallest current Claude model, `claude-haiku-5-5`, until it is shown to need
more. The usage's model is `<claude model>+<speech service>/<speech model>`, its `audioSeconds` the reply's length and its cost
the two added at list price.

### A recording at whichever step it is

The recordings queue lists every pending recording, oldest first, and says for each where it has got to
(`transcript`, `corrected`, `replied`). The pass does only what is missing, so none of the three steps is done twice:

| The queue says | The worker does |
|---|---|
| No transcript | Fetches the audio, transcribes it, posts the transcript, corrects it, posts the correction, replies |
| A transcript, no correction | Corrects the transcript, posts the correction, replies; the audio is not fetched |
| Corrected, no reply | Replies; the audio is not fetched, nothing is corrected again |

A reply written and then not posted (the speech service failed, the api was unreachable) is kept in memory until the
next pass, so the model is not paid for a second reply to the same recording. A restart forgets it.

The api's queue cannot be asked for only the recordings that still need work, so a recording that is waiting for a reply
this process cannot make keeps its place among the 200 the worker reads each pass. That is the case for as long as the
speech service that is named cannot be used. The api's 90-day backstop deletes the audio of a recording never analysed, which takes it out
of the queue.

### Without a speech service

`WORKER_SPEECH` is **not set**: the reply is still written, and **posted as text alone** (US-0020 AC-2). The start log
says so once, `recordings: replies will be text only: speech is not configured, WORKER_SPEECH is not set`. The post is
`{ text, usage }` with no `audio`, `mediaType` or `durationSeconds`, and the usage is the model call's alone, with no
seconds of audio. It analyses the recording as a spoken reply does: the same write starts the 30 days. The api stores no
file for it. The learner's page shows the text and says `This reply has no audio.`, with no player and no error, and
`GET /api/v1/recordings/:id/reply/audio` is a `404`.

A reply is made once. A recording replied to as text alone is not given a voice later, when a service is set up: its
reply is stored, and the api refuses a second (`409`). Set `WORKER_SPEECH` before the first learner records if replies
are meant to be heard.

`WORKER_SPEECH` is **set but cannot be used** (an unknown name, no key, no voice, no price): the reply step **idles**, as
before. The start log says so once (`replies idle: WORKER_SPEECH cannot be used` with the one thing that is missing).
Transcript and correction go on; a recording whose correction is posted is left untouched in the queue until the service
works, and then replied to, spoken, without anything being redone. This is deliberate: a misspelt name must not turn
every learner's one reply into a voiceless one that cannot be made again.

### What the worker does with each answer

| What happens | What the worker does |
|---|---|
| The speech port returns `retry` (a timeout, a busy service, a refused key or an empty account) | The correction stays posted; the reply is tried again after one minute, then two, doubling to an hour. A refused key or an empty account also backs the whole pass off. |
| The speech port returns `give-up` (the service will not take this text) | The reply is posted as text alone, and the log says so once (`reply could not be spoken; posted as text alone`) with the reason and without any of the learner's words. Asking again would not change the answer, and a recording left unanswered would keep its audio until the backstop. |
| The reply cannot be posted within the api's limits (a text past 2 000 characters, audio too large or too long, a type the api does not take) | Nothing is posted. The recording is left in the queue, logged once with the reason and without any of the learner's words, and not asked about again by this process. |
| The model fails, declines, or twice writes a reply that breaks the rules | The reply is retried with the same waits. |
| The api answers `409` (someone else replied, or the recording's audio is no longer kept) or `404` (gone) | Let go, quietly: not an error, no wait, and no more work on that recording by this pass. |

Nothing logged carries a transcript, a reply's text, audio, or anything naming a learner: a line names the recording's own
opaque id, counts, seconds, characters, the models and the costs. An error message from a speech service is scrubbed of
the key and of the text that was sent, in case the service echoes them.

## The audio of a listening text

The worker makes the audio of a listening text once, through the same port (`worker/src/listening.ts`, US-0027,
[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §1, §5). The api queues one request when a listening text is
loaded (`docs/api/endpoints.md`, "The audio of a listening text"); the worker:

1. **Reads the queue**, `GET /coach/v1/listening-audio`: each request is a random id, the text, its language and its length,
   and nothing that names a learner.
2. **Splits the text at sentence ends** into parts of at most `WORKER_LISTENING_PART_CHARACTERS` characters (default 1 800,
   under Deepgram's 2 000; ElevenLabs takes more). Whole sentences are packed into a part; only a sentence longer than a
   part by itself is cut inside, at a space (a word longer than a part where it must), and it then forms parts of its own.
3. **Speaks each part** through the port, in the request's language, with the voice the service is configured with
   (`WORKER_SPEECH_MODEL`, and `WORKER_SPEECH_VOICE` for ElevenLabs). The port has no speed setting, so the speed is the service's.
4. **Joins the parts** into one WAV file with a header that states its true length. Parts that are not one format are not joined.
5. **Posts it**, `POST /coach/v1/listening-audio/:id`: the bytes as the body, `Content-Type: audio/wav`, and
   `?model&costUsd&audioSeconds` for the usage: the model is `<speech service>/<speech model>`, the cost the parts' costs
   added at list price, the seconds measured from the joined file.

The api's limits are the worker's too: one of its audio types (WAV is) and at most 10 MB. **WAV is large: about 44 kB a second
with ElevenLabs' `wav_22050` and 32 kB a second with Deepgram's 16 kHz.** The worker therefore **estimates the size before it
speaks anything**, from the text's characters and a bytes-per-character figure for the service's format
(`BYTES_PER_CHARACTER` in `listening.ts`, the one place it is set): the format's byte rate over 14 characters a second, which
is a little slower than Dutch read aloud (about 150 words a minute, 15 characters a second), so it leans high. That is
**3 150 bytes a character for ElevenLabs and 2 286 for Deepgram**; a service with no figure takes the larger.
`WORKER_LISTENING_BYTES_PER_CHARACTER` replaces it for every service. **The figures are unverified against a real service:**
no speech has been made, and the speaking rate comes from reading speed, not from a measurement.

If the estimate passes 10 MB, nothing is sent to the speech service: the request is left queued and logged once per process
(its id, its characters and the estimate, never the text), and the worker goes on to the next. That is **about 3 300
characters with ElevenLabs and about 4 500 with Deepgram**. As a safeguard for an estimate that was too low, the worker
also stops as the parts come back past 10 MB (the rest of the text is not paid for) and remembers in the process that the
request was over, so it is not spoken again until the worker restarts; the cost already spent is in that one log line.

**What an operator does about such a text:** make the text shorter (split it into two texts of under about 3 000
characters), or have an adapter that returns `audio/mpeg`, which the api takes and which is a tenth of the size. **That
adapter is not built**, so until it is a long text stays queued and its learner sees `audio: "preparing"`. If the figure is
too high or too low for the service in use, set `WORKER_LISTENING_BYTES_PER_CHARACTER` after measuring one real clip (its bytes over
its characters).

| What happens | What the worker does |
|---|---|
| The port returns `retry` for a part | The request stays queued; it is tried again after one minute, then two, doubling to an hour. The parts already spoken are kept in memory, so a retry does not pay for them again. A refused key or an empty account also backs the whole pass off. |
| The port returns `give-up` (the service will not take this text or language) | Nothing is posted. The request is left in the queue, logged once with the reason, and not asked about again by this process. |
| The estimate passes 10 MB, or the audio does, or it is not WAV, or the parts cannot be joined | Never posted, left queued, logged once, not asked again by this process; an estimate over speaks nothing, the others log the cost spent. |
| The api answers `409` (someone else posted) or `404` (gone) | Let go, quietly: not an error, no wait. |
| The api answers `400` | The api refused this audio, which another try would not change: left queued, logged once with its message. |
| The api is unreachable or answers `5xx` | The same waits as a `retry`; the audio is kept for the next try. |

**Without a speech service** (`WORKER_SPEECH` not set, or one that cannot be used) the step idles: the queue is not read, so
what is queued stays queued, and the start log says so once (`listening audio idles: speech is not configured, WORKER_SPEECH
is not set`, or `… WORKER_SPEECH cannot be used` with the one thing that is missing). Nothing else changes: the learner sees
`audio: "preparing"` until a service is set up, and the rest of the worker goes on.

Nothing logged carries a listening text, audio or anything naming a learner: a line holds the request's own opaque id, counts,
seconds, bytes, the service and its model, and the cost. Unverified until a real call is made: that the joined parts of one
service play as one text without a seam, and the size of real speech against the 10 MB.

## What the port promises

- **A failure is a value.** A call returns `{ ok: true, speech }` or `{ ok: false, failure }`, and a failure says `retry`
  or `give-up`, with a reason and one line for the log. It never throws into the worker's loop, and no message holds a key.
- **Audio the api takes.** Both adapters ask for WAV, which the api stores as `audio/wav`, and read the length from the
  file's own header, so the seconds posted are measured, not estimated.
- **The cost is worked out here.** From a price table per thousand characters of the text, the way `worker/src/prices.ts` does it for a model.
- **A timeout.** 90 seconds by default.

## Configuration

| Variable | Kind | What |
|---|---|---|
| `WORKER_SPEECH` | config | `deepgram` or `elevenlabs`. Not set: replies are posted as text alone, and the start log says so. Set to something that cannot be used (an unknown name, no key, no voice, no price): the reply step idles, and the log says which. There is no default service. |
| `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` | secret | The key of the service named, held by name as a deployment secret, the same names transcription uses. Only the named service's is read; none is ever logged. |
| `WORKER_SPEECH_MODEL` | config | Replaces the adapter's model: `eleven_multilingual_v2` for ElevenLabs, or `eleven_flash_v2_5`; a Deepgram Aura-2 voice such as `aura-2-rhea-nl` (a Deepgram model id is a voice and a language, and one that does not end in the recording's language is refused before anything is sent). |
| `WORKER_SPEECH_VOICE` | config | ElevenLabs only: the voice id, which the API has no default for. |
| `WORKER_SPEECH_TIMEOUT_SECONDS` | config | 90. A call that takes longer comes back as `retry`. |
| `WORKER_SPEECH_PRICES` | config | Optional JSON laid over the price table, keyed `<service>/<model>`: `{"elevenlabs/eleven_multilingual_v2":{"perThousandCharacters":0.08}}`. A key that is the start of a model id prices every model beginning with it. US dollars. |
| `WORKER_LISTENING_PART_CHARACTERS` | config | The most characters of a listening text sent in one call: 1 800, a whole number of at least 200. Anything else is not used: the default stands and the start log says so. |
| `WORKER_LISTENING_BYTES_PER_CHARACTER` | config | Replaces the bytes-per-character figure the size estimate uses for every service (3 150 ElevenLabs, 2 286 Deepgram). A positive number; anything else is not used and the start log says so. |
| `WORKER_MODEL_REPLY` | config | The model that writes the reply. Default `claude-haiku-5-5`; the worker will not start when it has no price in `WORKER_PRICES`. |

The worker will not use a service whose model has no price: an unpriced call posted as free would skew the weekly limit.
The recordings queue is worked only when a transcription service is set too (`WORKER_TRANSCRIBE`): with `WORKER_SPEECH`
alone nothing is read and the start log says so.

## The adapters

Each was written from the service's public documentation, read on 2026-12-11. **None has been called for real**: the
tests stub the HTTP call, and the shapes below are what the documentation says. Which service is used is not decided here.

| Adapter | Request | Documentation read |
|---|---|---|
| `deepgram` | `POST https://api.deepgram.com/v1/speak?model=aura-2-rhea-nl&encoding=linear16&container=wav&sample_rate=16000`, body `{ "text" }`, `Authorization: Token`. At most 2 000 characters. | `developers.deepgram.com/reference/text-to-speech/speak-request`, `/docs/text-to-speech`, `/docs/tts-models` (Aura-2 Dutch voices), `/docs/tts-media-output-settings` |
| `elevenlabs` | `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=wav_22050`, body `{ "text", "model_id", "language_code"? }`, `xi-api-key`. `language_code` is left out for `eleven_multilingual_v2`, which the page says does not support it. | `elevenlabs.io/docs/api-reference/text-to-speech/convert`, `elevenlabs.io/docs/overview/models` (models, languages, character limits) |

OpenAI's speech endpoint was read too (`developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create`
and `platform.openai.com/docs/guides/text-to-speech`) and **not built**: its page says `tts-1`, `tts-1-hd` and
`gpt-4o-mini-tts` are deprecated and shut down on 6 January 2027, with no replacement on that endpoint. Another adapter
is one file and a line in `adapters/speakers.ts`.

Default prices, read the same day and to be checked again before the cost is relied on: ElevenLabs `eleven_multilingual_v2`
$0.08 and `eleven_flash_v2_5` $0.04 per 1K characters (`elevenlabs.io/pricing/api`); Deepgram Aura-2 $0.030 per 1k
characters, pay as you go (`deepgram.com/pricing`).

Unverified until a real call is made: that the WAV each service returns carries the header the length is read from (a
service that streams may leave the data size at 0, which is handled, and anything that is not WAV is a `retry`); that
`wav_22050` is available to the account's ElevenLabs tier (the page restricts only 44.1 kHz WAV and PCM); that the
Dutch voices are good enough to teach with; and the prices.
