# Transcription

The worker has the recordings' speech turned into text behind a port, `worker/src/transcribe.ts`
([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4, §5). The runtime holds no
transcription client, key or price: only the worker's image does.

## What the port promises

- **Dutch, word for word.** The adapter asks for Dutch and, where the service has a setting for it, for
  the text as spoken: no repair of punctuation, no removal of fillers or false starts. A service that
  tidies a learner's mistake away hides what the correction exists to find.
- **Nothing of the learner goes out.** A request is the audio, its type, and the settings below. No name,
  no email, no learner id; the file is named `recording.<ext>`.
- **A failure is a value.** A call returns `{ ok: true, transcript }` or `{ ok: false, failure }`, and a
  failure says `retry` (a timeout, a busy service, a refused key or an empty account: try later) or
  `give-up` (the service will not take this audio, or the call cannot be priced). It never throws into the
  worker's loop, and no message holds a key.
- **The cost is posted with the answer.** Text, words, seconds of audio and cost, worked out from a price
  table the way `worker/src/prices.ts` does it for a model.

## In the worker's loop

With a service configured, the worker works the recordings queue (`GET /coach/v1/recordings`), one recording at a
time, oldest first, in `worker/src/speech-turn.ts` and `RecordingWorker` ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 steps 2 and 3):

1. It fetches the audio from the runtime and has it transcribed through the port: the audio, its type and its length go
   to the service, nothing else.
2. It posts the transcript as the service heard it, with the seconds of audio and the call's cost
   (`POST …/transcript`, usage model `<service>/<model>`). The transcript is never tidied: the corrector corrects, the
   transcriber does not.
3. It corrects the transcript with the same corrector as for writing, told that the text was spoken. A restart or a
   filler comes back as a *slip*, a wrong word or order as a *mistake* with its fine category, and both are posted
   as the api's correction takes them (`POST …/correction`), with the model's cost. The api counts the mistakes and
   no slip.

A recording whose transcript is already posted is only corrected, from the transcript the queue hands back, so a pass
after a failed one posts nothing twice and sends the service nothing again. One whose correction is posted has only its
spoken reply left, the fourth step ([`speech.md`](speech.md)): with a speech service set up it is replied to, and without
one it stays pending in the queue, untouched, until there is.

| What happens | What the worker does |
|---|---|
| The port returns `retry` (a timeout, a busy service, a refused key or an empty account) | Nothing is posted; the recording stays pending and is tried again after one minute, then two, doubling to an hour, as ADR-0034 set. A refused key or an empty account also backs the whole pass off, as a refused model key does. |
| The port returns `give-up` (the service will not take this audio), or the audio holds no speech | Nothing is posted. The recording is left pending in the queue, logged once with the reason and without any of the learner's words, and not asked about again by this process (a restart asks once more). The api's 90-day backstop then deletes its audio. |
| The api answers `409` (someone posted that step first) or `404` (gone) | Let go, not an error; the first post stands. |
| The model fails or declines | The transcript stays posted; the correction is retried with the same waits. |

Nothing logged carries a transcript, audio, a reply, or anything naming a learner: a line names the recording's own opaque id,
counts, seconds, the model and the cost.

## Configuration

| Variable | Kind | What |
|---|---|---|
| `WORKER_TRANSCRIBE` | config | `openai`, `deepgram` or `elevenlabs`. Not set: the recordings queue idles (it is not read at all), and the start log says once `recordings queue idles: WORKER_TRANSCRIBE is not set`. Set to something that cannot be used (an unknown name, no key, no price): it idles too, and the log says which. |
| `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` | secret | The key of the service named, held by name as a deployment secret. Only the named service's is read; none is ever logged. |
| `WORKER_TRANSCRIBE_MODEL` | config | Replaces the adapter's model: `gpt-transcribe`, `nova-3`, `scribe_v2`. |
| `WORKER_TRANSCRIBE_TIMEOUT_SECONDS` | config | 90. A call that takes longer comes back as `retry`. |
| `WORKER_TRANSCRIBE_PRICES` | config | Optional JSON laid over the price table, keyed `<service>/<model>`: `{"deepgram/nova-3":{"perMinute":0.0043}}`, or for a token-billed model `{"openai/gpt-transcribe":{"audioInputPerMTok":1,"outputPerMTok":5}}`. US dollars. |

The worker will not use a service whose model has no price: an unpriced call posted as free would skew
the weekly limit. `openai/gpt-transcribe` has no default price, because its price could not be read from
OpenAI's public pages when this was written; set it in `WORKER_TRANSCRIBE_PRICES` before choosing it.

## The adapters

Each was written from the service's public documentation, read on 2026-12-11. **None has been called
for real**: the tests stub the HTTP call, and the shapes below are what the documentation says.

| Adapter | Request | Verbatim, as far as the service offers it | Documentation read |
|---|---|---|---|
| `openai` | `POST https://api.openai.com/v1/audio/transcriptions`, multipart: `model`, `file`, `language=nl`, `prompt`, `response_format=json` | No setting. The guide says a `prompt` can preserve "punctuation, capitalization, and filler words", so the prompt is Dutch and asks for what was said, mistakes included | `platform.openai.com/docs/api-reference/audio/createTranscription`, `platform.openai.com/docs/guides/speech-to-text` |
| `deepgram` | `POST https://api.deepgram.com/v1/listen?model=nova-3&language=nl&punctuate=false&smart_format=false`, the audio as the body, `Authorization: Token` | `punctuate` and `smart_format` sent as false. `filler_words` is documented for English only, so Dutch has no verbatim setting | `developers.deepgram.com/reference/speech-to-text/listen-pre-recorded`, `/docs/punctuation`, `/docs/smart-format`, `/docs/filler-words`, `/docs/models-languages-overview` |
| `elevenlabs` | `POST https://api.elevenlabs.io/v1/speech-to-text`, multipart: `model_id`, `file`, `language_code=nld`, `no_verbatim=false`, `tag_audio_events=false`, `diarize=false`, `timestamps_granularity=word`, `xi-api-key` | `no_verbatim=false` is the verbatim side; audio events such as "(laughter)" are switched off | `elevenlabs.io/docs/api-reference/speech-to-text/convert`, `elevenlabs.io/docs/capabilities/speech-to-text` |

Default prices, read the same day and to be checked again before the cost is relied on: Deepgram Nova-3
monolingual, pre-recorded, pay as you go, $0.0043 a minute (`deepgram.com/pricing`); ElevenLabs Scribe v2 and
v3, $0.20 an hour (`elevenlabs.io/pricing/api`).

## Choosing the first service

Which service is used is not decided here. ADR-0035 §5 chooses it by one test: on ten recordings with
known mistakes, the transcript keeps at least eight. `worker/scripts/transcribe-check.ts` runs that test on
a folder the operator names, outside the repository, and prints a table.

A folder holds each recording with its known mistakes beside it:

```text
01-voltooid-deelwoord.webm
01-voltooid-deelwoord.mistakes.json     ["ik heb gisteren gegaan"]
```

The list holds each wrong phrase as it was spoken. Recordings may be `.webm`, `.ogg`, `.mp4`, `.m4a`,
`.mp3` or `.wav`. Run it from `worker/`, with the key of each candidate to try in the environment:

```sh
cd worker
DEEPGRAM_API_KEY=… ELEVENLABS_API_KEY=… OPENAI_API_KEY=… \
WORKER_TRANSCRIBE_PRICES='{"openai/gpt-transcribe":{"audioInputPerMTok":1,"outputPerMTok":5}}' \
  npx tsx scripts/transcribe-check.ts /path/to/ten-recordings [--service deepgram,elevenlabs]
```

A candidate with no key is named and skipped. For each it prints, per recording, how many of the known
mistakes the transcript kept and which it lost, then the score: the recordings that kept every known
mistake, of ten, against the bar of eight, and what the run cost. A mistake counts as kept when its words
are found whole and in order in the transcript, compared without capitals or punctuation. Nothing is
written to disk, and the recordings go to each service whose key is set, so use the ten made for the test
and no learner's. Public repository: no recording and no transcript is committed.

### Result

**Not run.** The check has not been run on real recordings, so no service has been tried, scored or
chosen, and `WORKER_TRANSCRIBE` is not set anywhere. When the architect has run it, the table below is
filled in with each candidate, its score out of ten and the one chosen, which kept at least eight; and if
no candidate does, ADR-0035's "what would reopen it" is met and the decision is revisited.

| Candidate | Model | Score (of 10) | Cost of the run | Chosen |
|---|---|---|---|---|
| `openai` | `gpt-transcribe` | not run | | |
| `deepgram` | `nova-3` | not run | | |
| `elevenlabs` | `scribe_v2` | not run | | |
