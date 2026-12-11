/**
 * One recording's turn so far: transcribe it, post the transcript, correct the transcript, post the
 * correction (ADR-0035 §4 steps 2 and 3, ADR-0036 §9).
 *
 * The queue says where a recording has got to, so a pass after a failed one does only what is missing: a
 * recording with its transcript posted is corrected from the transcript the queue hands back and the audio is
 * not fetched or sent again. The turn is the same corrector as for writing, told the text was spoken
 * (`spokenUserMessage`), and the transcript is posted as the service heard it: the corrector corrects, the
 * transcriber does not.
 *
 * What goes to the transcription service is the audio, its type and its length; to the model, the prompt, the
 * transcript, the categories and the profile's three fields. Nothing here logs a word of either, or a learner.
 * The spoken reply (step 4) is the next story's and is added after the correction, where the turn ends.
 */
import { toSpokenCorrection, type QueuedRecording, type SpokenCorrectionPost, type Usage } from './correction.js';
import type { SpokenCorrector } from './corrector.js';
import type { TranscribeFailure, Transcriber } from './transcribe.js';

/** What the turn needs of the coach api: the audio, and the two posts. */
export interface SpeechQueue {
  recordingAudio(recordingId: string): Promise<Uint8Array>;
  postTranscript(recordingId: string, post: { text: string; usage?: Usage }): Promise<void>;
  postRecordingCorrection(recordingId: string, correction: SpokenCorrectionPost): Promise<void>;
}

/** The api takes a transcript of at most 20 000 characters (`postTranscriptSchema`). */
const MAX_TRANSCRIPT = 20_000;

export type TurnResult =
  | {
      kind: 'corrected';
      /** False when the transcript was already posted and only the correction was missing. */
      transcribed: boolean;
      mistakes: number;
      slips: number;
      refiled: number;
      dropped: number;
      /** Seconds of audio and what the transcription cost; zero when this pass did not transcribe. */
      audioSeconds: number;
      transcriptionCostUsd: number;
      transcription?: { service: string; model: string };
      usage: Usage;
    }
  /** The port said so; `retry` waits for a later pass, `give-up` is left to the caller. No audio, no words in it. */
  | { kind: 'transcription-failed'; failure: TranscribeFailure }
  /** The service heard no speech: there is nothing to post or to correct. */
  | { kind: 'no-speech' };

export class SpeechTurn {
  constructor(
    private readonly queue: SpeechQueue,
    private readonly transcriber: Transcriber,
    private readonly corrector: SpokenCorrector,
  ) {}

  /** A `CoachApiError` or a model failure is thrown to the caller, which waits or lets go by its status. */
  async run(item: QueuedRecording): Promise<TurnResult> {
    let transcript = item.transcript;
    let transcribed = false;
    let audioSeconds = 0;
    let transcriptionCostUsd = 0;
    let transcription: { service: string; model: string } | undefined;

    if (transcript === null) {
      const audio = await this.queue.recordingAudio(item.recordingId);
      const outcome = await this.transcriber.transcribe({
        audio,
        contentType: item.mediaType,
        durationSeconds: item.durationSeconds,
      });
      if (!outcome.ok) return { kind: 'transcription-failed', failure: outcome.failure };

      const heard = outcome.transcript;
      const text = heard.text.trim().slice(0, MAX_TRANSCRIPT);
      if (!text) return { kind: 'no-speech' };

      audioSeconds = heard.seconds;
      transcriptionCostUsd = heard.costUsd;
      transcription = { service: heard.service, model: heard.model };
      await this.queue.postTranscript(item.recordingId, {
        text,
        usage: {
          model: `${heard.service}/${heard.model}`,
          inputTokens: 0,
          outputTokens: 0,
          audioSeconds,
          costUsd: transcriptionCostUsd,
        },
      });
      transcript = text;
      transcribed = true;
    }

    const { correction, usage } = await this.corrector.correctSpoken(item, transcript);
    const built = toSpokenCorrection(correction, item, usage);
    await this.queue.postRecordingCorrection(item.recordingId, built.post);
    // The spoken reply (ADR-0035 §4 step 4) is the next story's: it is made and posted from here.
    return {
      kind: 'corrected',
      transcribed,
      mistakes: built.mistakes,
      slips: built.slips,
      refiled: built.refiled,
      dropped: built.dropped,
      audioSeconds,
      transcriptionCostUsd,
      ...(transcription ? { transcription } : {}),
      usage,
    };
  }
}
