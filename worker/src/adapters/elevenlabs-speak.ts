/**
 * ElevenLabs' text to speech: `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}`, JSON, the audio as the answer.
 *
 * Read on 2026-12-11: elevenlabs.io/docs/api-reference/text-to-speech/convert, elevenlabs.io/docs/overview/models
 * (the models, their languages and character limits) and elevenlabs.io/pricing/api (the price per 1K characters).
 *
 * Sent: `?output_format=wav_22050`, a body of `text`, `model_id` and, for a model that takes it, `language_code`.
 * WAV, because the api stores it (`audio/wav`) and its header states its own length, so the seconds posted are
 * measured, not estimated; 22.05 kHz because the page says only 44.1 kHz WAV and PCM need the Pro tier. A reply of a
 * minute is under 3 MB at that rate. `language_code` is not sent to `eleven_multilingual_v2`, whose page says it
 * does not support it: that model reads the language from the text. The voice is the operator's choice
 * (`WORKER_SPEECH_VOICE`), as the page makes `voice_id` a path parameter with no default.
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

export const ELEVENLABS_SPEAK_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
export const ELEVENLABS_SPEAK_DEFAULT_MODEL = 'eleven_multilingual_v2';
export const ELEVENLABS_OUTPUT_FORMAT = 'wav_22050';

/** Models whose page says they ignore or refuse `language_code`. */
const READS_LANGUAGE_FROM_TEXT = new Set(['eleven_multilingual_v2', 'eleven_multilingual_v1']);

export class ElevenLabsSpeaker implements Speaker {
  readonly service = 'elevenlabs';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly voiceId: string,
    private readonly price: SpeakPrice,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  async speak(request: SpeakRequest): Promise<SpeakOutcome> {
    const url = `${ELEVENLABS_SPEAK_URL}/${encodeURIComponent(this.voiceId)}?output_format=${ELEVENLABS_OUTPUT_FORMAT}`;
    const sent = await send(
      this.fetchImpl,
      url,
      {
        method: 'POST',
        headers: { 'xi-api-key': this.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: request.text,
          model_id: this.model,
          ...(READS_LANGUAGE_FROM_TEXT.has(this.model) ? {} : { language_code: request.language }),
        }),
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
