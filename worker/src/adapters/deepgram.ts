/**
 * Deepgram's pre-recorded transcription: `POST https://api.deepgram.com/v1/listen`, the audio as the body.
 *
 * Read on 2026-12-11: developers.deepgram.com/reference/speech-to-text/listen-pre-recorded,
 * /docs/punctuation, /docs/smart-format, /docs/filler-words and /docs/models-languages-overview.
 * `nova-3` lists Dutch (`nl`). `punctuate` and `smart_format` default to false and are sent as false so
 * a change of default cannot start tidying. `filler_words` is documented for English only, so it is not
 * sent for Dutch: Deepgram has no verbatim setting for this language, and what it keeps of a
 * learner's fillers and false starts is what the check measures.
 *
 * Sent: `model`, `language=nl`, `punctuate=false`, `smart_format=false` in the query, and the audio.
 */
import { z } from 'zod';
import { baseType, wordsOf, type TranscribeOutcome, type TranscribeRequest, type Transcriber } from '../transcribe.js';
import { transcribeCost, type TranscribePrice } from '../transcribe-prices.js';
import { DEFAULT_TIMEOUT_MS, secondsOf, send, unpriced, unreadable, type Fetch } from './http.js';

export const DEEPGRAM_URL = 'https://api.deepgram.com/v1/listen';
export const DEEPGRAM_DEFAULT_MODEL = 'nova-3';

const answerSchema = z.object({
  metadata: z.object({ duration: z.number().optional() }).optional(),
  results: z.object({
    channels: z
      .array(
        z.object({
          alternatives: z.array(
            z.object({
              transcript: z.string(),
              words: z
                .array(z.object({ word: z.string(), start: z.number().optional(), end: z.number().optional() }))
                .optional(),
            }),
          ),
        }),
      )
      .min(1),
  }),
});

export class DeepgramTranscriber implements Transcriber {
  readonly service = 'deepgram';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly price: TranscribePrice,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  async transcribe(request: TranscribeRequest): Promise<TranscribeOutcome> {
    const query = new URLSearchParams({ model: this.model, language: 'nl', punctuate: 'false', smart_format: 'false' });
    const sent = await send(
      this.fetchImpl,
      `${DEEPGRAM_URL}?${query.toString()}`,
      {
        method: 'POST',
        headers: { Authorization: `Token ${this.apiKey}`, 'Content-Type': baseType(request.contentType) },
        body: request.audio,
      },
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
    if (!parsed.success) return unreadable('no transcript in `results.channels[0].alternatives[0]`');
    const alternative = parsed.data.results.channels[0]?.alternatives[0];
    if (!alternative) return unreadable('no alternative');

    const text = alternative.transcript.trim();
    const words = alternative.words?.length
      ? alternative.words.map((w) => ({
          text: w.word,
          ...(w.start === undefined ? {} : { start: w.start }),
          ...(w.end === undefined ? {} : { end: w.end }),
        }))
      : wordsOf(text);
    const seconds = parsed.data.metadata?.duration ?? secondsOf(request.durationSeconds);
    const costUsd = transcribeCost(this.price, { seconds });
    if (costUsd === undefined) return unpriced(this.service, this.model, 'its price is not per minute');
    return { ok: true, transcript: { text, words, seconds, costUsd, service: this.service, model: this.model } };
  }
}
