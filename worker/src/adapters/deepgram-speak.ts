/**
 * Deepgram's text to speech: `POST https://api.deepgram.com/v1/speak`, JSON, the audio as the answer.
 *
 * Read on 2026-12-11: developers.deepgram.com/reference/text-to-speech/speak-request, /docs/text-to-speech
 * (the input limit of 2000 characters for Aura-2), /docs/tts-models (Aura-2 has Dutch voices, `aura-2-<voice>-nl`),
 * /docs/tts-media-output-settings (the encodings, containers and sample rates that go together) and
 * deepgram.com/pricing (Aura-2 per 1k characters).
 *
 * Sent: `?model=aura-2-rhea-nl&encoding=linear16&container=wav&sample_rate=16000`, a body of `{ "text" }` and
 * `Authorization: Token`. Linear16 in a WAV container, because the api stores `audio/wav` and the header states
 * the clip's own length, so the seconds posted are measured; 16 kHz keeps a reply of a minute under 2 MB. The
 * voice and the language are one thing in Deepgram, the model's id: a request for a language the model's id does
 * not end with is refused here as `give-up` and never sent, so a Dutch reply is never spoken by an English voice.
 * `mip_opt_out` is left as the service has it.
 */
import { speakCost, type SpeakPrice } from '../speak-prices.js';
import {
  postedSeconds,
  speakFailed,
  wavSeconds,
  type SpeakOutcome,
  type SpeakRequest,
  type Speaker,
} from '../speak.js';
import { DEFAULT_TIMEOUT_MS, send, type Fetch } from './http.js';

export const DEEPGRAM_SPEAK_URL = 'https://api.deepgram.com/v1/speak';
/** A Dutch Aura-2 voice from the page's list of them; it is the adapter's default and not a choice by quality. */
export const DEEPGRAM_SPEAK_DEFAULT_MODEL = 'aura-2-rhea-nl';
/** The page's limit for Aura-2 and Aura-1. */
export const DEEPGRAM_MAX_CHARACTERS = 2000;

export class DeepgramSpeaker implements Speaker {
  readonly service = 'deepgram';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly price: SpeakPrice,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  async speak(request: SpeakRequest): Promise<SpeakOutcome> {
    if (!this.model.endsWith(`-${request.language}`)) {
      return speakFailed(
        'give-up',
        'rejected',
        `the voice ${this.model} does not speak "${request.language}"; set WORKER_SPEECH_MODEL to a voice that does`,
      );
    }
    if (request.text.length > DEEPGRAM_MAX_CHARACTERS) {
      return speakFailed('give-up', 'rejected', `the text is over the service's ${DEEPGRAM_MAX_CHARACTERS} characters`);
    }

    const query = new URLSearchParams({
      model: this.model,
      encoding: 'linear16',
      container: 'wav',
      sample_rate: '16000',
    });
    const sent = await send(
      this.fetchImpl,
      `${DEEPGRAM_SPEAK_URL}?${query.toString()}`,
      {
        method: 'POST',
        headers: { authorization: `Token ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: request.text }),
      },
      this.timeoutMs,
      [this.apiKey],
      { what: 'text', texts: [request.text] },
    );
    if (!sent.ok) return sent.outcome;

    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await sent.response.arrayBuffer());
    } catch {
      return speakFailed('retry', 'bad-response', 'the audio could not be read from the answer');
    }
    const seconds = wavSeconds(audio);
    if (seconds === undefined) {
      return speakFailed('retry', 'bad-response', 'the answer was not the WAV audio the service documents');
    }
    const characters = request.text.length;
    return {
      ok: true,
      speech: {
        audio,
        mediaType: 'audio/wav',
        durationSeconds: postedSeconds(seconds),
        characters,
        costUsd: speakCost(this.price, characters),
        service: this.service,
        model: this.model,
      },
    };
  }
}
