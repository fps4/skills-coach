/**
 * ElevenLabs' speech to text (Scribe): `POST https://api.elevenlabs.io/v1/speech-to-text`, multipart.
 *
 * Read on 2026-12-11: elevenlabs.io/docs/api-reference/speech-to-text/convert and
 * elevenlabs.io/docs/capabilities/speech-to-text. Scribe v2 and v3 have a `no_verbatim` setting, which
 * removes filler words and false starts when true; it is sent as false, the verbatim side, so a change of
 * default cannot start tidying. `tag_audio_events` defaults to true and would put "(laughter)" in the
 * transcript, so it is sent as false. Dutch is `language_code=nld` (ISO 639-3; 639-1 is also accepted).
 *
 * Sent: `model_id`, `file`, `language_code=nld`, `no_verbatim=false`, `tag_audio_events=false`,
 * `diarize=false`, `timestamps_granularity=word`. The service does not state the length of the audio in
 * its answer, so the seconds are the recording's own, else the end of the last word.
 */
import { z } from 'zod';
import {
  baseType,
  fileNameFor,
  wordsOf,
  type TranscribedWord,
  type TranscribeOutcome,
  type TranscribeRequest,
  type Transcriber,
} from '../transcribe.js';
import { transcribeCost, type TranscribePrice } from '../transcribe-prices.js';
import { DEFAULT_TIMEOUT_MS, secondsOf, send, unpriced, unreadable, type Fetch } from './http.js';

export const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1/speech-to-text';
export const ELEVENLABS_DEFAULT_MODEL = 'scribe_v2';

const answerSchema = z.object({
  text: z.string(),
  words: z
    .array(
      z.object({
        text: z.string(),
        start: z.number().optional(),
        end: z.number().optional(),
        type: z.string().optional(),
      }),
    )
    .optional(),
});

export class ElevenLabsTranscriber implements Transcriber {
  readonly service = 'elevenlabs';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly price: TranscribePrice,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  async transcribe(request: TranscribeRequest): Promise<TranscribeOutcome> {
    const form = new FormData();
    form.append('model_id', this.model);
    form.append(
      'file',
      new Blob([request.audio], { type: baseType(request.contentType) }),
      fileNameFor(request.contentType),
    );
    form.append('language_code', 'nld');
    form.append('no_verbatim', 'false');
    form.append('tag_audio_events', 'false');
    form.append('diarize', 'false');
    form.append('timestamps_granularity', 'word');

    const sent = await send(
      this.fetchImpl,
      ELEVENLABS_URL,
      { method: 'POST', headers: { 'xi-api-key': this.apiKey }, body: form },
      this.timeoutMs,
      [this.apiKey],
    );
    if (!sent.ok) return sent.outcome;

    let body: unknown;
    try {
      body = await sent.response.json();
    } catch {
      return unreadable('not JSON');
    }
    const parsed = answerSchema.safeParse(body);
    if (!parsed.success) return unreadable('no `text`');

    const text = parsed.data.text.trim();
    // A word is a `word`; spacing and audio events are not.
    const spoken = (parsed.data.words ?? []).filter((w) => w.type === undefined || w.type === 'word');
    const words: TranscribedWord[] = spoken.length
      ? spoken.map((w) => ({
          text: w.text,
          ...(w.start === undefined ? {} : { start: w.start }),
          ...(w.end === undefined ? {} : { end: w.end }),
        }))
      : wordsOf(text);
    const lastEnd = Math.max(0, ...spoken.map((w) => w.end ?? 0));
    const seconds = request.durationSeconds !== undefined ? secondsOf(request.durationSeconds) : lastEnd;
    const costUsd = transcribeCost(this.price, { seconds });
    if (costUsd === undefined) return unpriced(this.service, this.model, 'its price is not per minute');
    return { ok: true, transcript: { text, words, seconds, costUsd, service: this.service, model: this.model } };
  }
}
