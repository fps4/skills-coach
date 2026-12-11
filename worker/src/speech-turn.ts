/**
 * One recording's turn, from wherever it has got to: transcribe it, post the transcript, correct the transcript,
 * post the correction, write a short reply, speak it, post it (ADR-0035 §4 steps 2 to 4, ADR-0036 §9).
 *
 * The queue says where a recording has got to (`transcript`, `corrected`, `replied`), so a pass after a failed one
 * does only what is missing: a recording with its transcript posted is corrected from the transcript the queue hands
 * back, the audio is not fetched or sent again, and one whose correction is posted is only replied to. The turn is the
 * same corrector as for writing, told the text was spoken (`spokenUserMessage`), and the transcript is posted as the
 * service heard it: the corrector corrects, the transcriber does not.
 *
 * The reply step is there when a reply can be made (`canReply`). It is written by the model from the transcript alone
 * (`reply.ts`), spoken through the port when there is one, and posted with the api's reply post, which is what marks
 * the recording analysed. With no speech service set up (`WORKER_SPEECH` unset) the reply is posted as text alone
 * (US-0020 AC-2); so it is when the service gives up on the text (it will not take it, and asking again would not
 * change that), and the report says so. A service that is set but cannot be used is no reply step at all: the turn
 * ends at the correction and a corrected recording is left for when one works, so no reply loses its voice to a typo.
 * A reply's text is kept in memory between a failed speech call and the next pass, so the model is not paid for twice.
 *
 * What goes to the transcription service is the audio, its type and its length; to the model, the prompt, the
 * transcript, the categories and the profile's three fields; to the speech service, the reply's text and its language.
 * Nothing here logs a word of any of them, or a learner.
 */
import { toSpokenCorrection, type QueuedRecording, type SpokenCorrectionPost, type Usage } from './correction.js';
import type { SpokenCorrector } from './corrector.js';
import { buildReplyPost, buildTextReplyPost, type BuiltReply, type ReplyPost } from './reply.js';
import type { ReplyWriter, WrittenReply } from './reply-writer.js';
import type { SpeakFailure, Speaker, Speech } from './speak.js';
import type { TranscribeFailure, Transcriber } from './transcribe.js';

/** What the turn needs of the coach api: the audio, and the three posts. */
export interface SpeechQueue {
  recordingAudio(recordingId: string): Promise<Uint8Array>;
  postTranscript(recordingId: string, post: { text: string; usage?: Usage }): Promise<void>;
  postRecordingCorrection(recordingId: string, correction: SpokenCorrectionPost): Promise<void>;
  postReply(recordingId: string, reply: ReplyPost): Promise<void>;
}

/** The api takes a transcript of at most 20 000 characters (`postTranscriptSchema`). */
const MAX_TRANSCRIPT = 20_000;

/**
 * The model that writes the reply, and the speech service that says it. With no speaker the reply is posted as text
 * alone; with no replier at all there is no reply step.
 */
export interface Replier {
  writer: ReplyWriter;
  speaker?: Speaker;
}

/** What became of the reply step in this pass. Absent from a result when the step was not due or not configured. */
export type ReplyReport =
  | {
      kind: 'posted';
      characters: number;
      /** Zero for a reply posted as text alone. */
      seconds: number;
      /** `service/model`, or null for a reply posted as text alone. */
      speaker: string | null;
      modelCostUsd: number;
      speechCostUsd: number;
      /** Posted with no audio. `notSpoken` says why when a speech service was set up and gave up on the text. */
      textOnly: boolean;
      notSpoken?: SpeakFailure;
    }
  /** The port said `retry`: the caller waits for a later pass. No text, no audio in it. */
  | { kind: 'speech-failed'; failure: SpeakFailure }
  /** What came back is more than the api takes (too long, too large): it is never posted, and not tried again. */
  | { kind: 'unpostable'; problem: string }
  /** The model, the api or the network threw: the caller decides by what it is, as for any step. */
  | { kind: 'error'; error: unknown };

export interface CorrectionReport {
  mistakes: number;
  slips: number;
  refiled: number;
  dropped: number;
  usage: Usage;
}

export type TurnResult =
  | {
      kind: 'progressed';
      /** False when the transcript was already posted. */
      transcribed: boolean;
      /** Absent when the correction was already posted. */
      correction?: CorrectionReport;
      reply?: ReplyReport;
      /** Seconds of audio and what the transcription cost; zero when this pass did not transcribe. */
      audioSeconds: number;
      transcriptionCostUsd: number;
      transcription?: { service: string; model: string };
    }
  /** The port said so; `retry` waits for a later pass, `give-up` is left to the caller. No audio, no words in it. */
  | { kind: 'transcription-failed'; failure: TranscribeFailure }
  /** The service heard no speech: there is nothing to post or to correct. */
  | { kind: 'no-speech' };

export class SpeechTurn {
  /** Replies written and not yet posted, by recording: a failed speech call does not cost a second model call. */
  private readonly written = new Map<string, WrittenReply>();

  constructor(
    private readonly queue: SpeechQueue,
    private readonly transcriber: Transcriber,
    private readonly corrector: SpokenCorrector,
    private readonly replier?: Replier,
  ) {}

  /** True when a reply can be made, spoken or as text alone, so a recording that is only waiting for it has work to do. */
  get canReply(): boolean {
    return this.replier !== undefined;
  }

  /**
   * A `CoachApiError` or a model failure of the transcript or the correction is thrown to the caller, which waits or
   * lets go by its status. The reply step never throws: what becomes of it is `reply` in the result, so the
   * correction posted before it in the same pass is still reported.
   */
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

    let correction: CorrectionReport | undefined;
    if (!item.corrected) {
      const corrected = await this.corrector.correctSpoken(item, transcript);
      const built = toSpokenCorrection(corrected.correction, item, corrected.usage);
      await this.queue.postRecordingCorrection(item.recordingId, built.post);
      correction = {
        mistakes: built.mistakes,
        slips: built.slips,
        refiled: built.refiled,
        dropped: built.dropped,
        usage: corrected.usage,
      };
    }

    const reply = this.replier && !item.replied ? await this.reply(this.replier, item, transcript) : undefined;
    return {
      kind: 'progressed',
      transcribed,
      ...(correction ? { correction } : {}),
      ...(reply ? { reply } : {}),
      audioSeconds,
      transcriptionCostUsd,
      ...(transcription ? { transcription } : {}),
    };
  }

  /** Forget a recording's unposted reply: it is posted, or it will not be. */
  forget(recordingId: string): void {
    this.written.delete(recordingId);
  }

  private async reply(replier: Replier, item: QueuedRecording, transcript: string): Promise<ReplyReport> {
    const id = item.recordingId;
    try {
      const written = this.written.get(id) ?? (await replier.writer.write(item, transcript));
      this.written.set(id, written);

      let spoken: Speech | undefined;
      let notSpoken: SpeakFailure | undefined;
      if (replier.speaker) {
        const outcome = await replier.speaker.speak({ text: written.text, language: item.contentLanguage });
        if (outcome.ok) {
          spoken = outcome.speech;
        } else if (outcome.failure.kind === 'retry') {
          return { kind: 'speech-failed', failure: outcome.failure };
        } else {
          // The service will not take this text, and asking again would not change that: the reply goes as text.
          notSpoken = outcome.failure;
        }
      }
      const built: BuiltReply = spoken
        ? buildReplyPost(written.text, spoken, written.usage)
        : buildTextReplyPost(written.text, written.usage);
      if (!built.ok) {
        this.written.delete(id);
        return { kind: 'unpostable', problem: built.problem };
      }
      await this.queue.postReply(id, built.post);
      this.written.delete(id);
      return {
        kind: 'posted',
        characters: spoken?.characters ?? written.text.length,
        seconds: spoken?.durationSeconds ?? 0,
        speaker: spoken ? `${spoken.service}/${spoken.model}` : null,
        modelCostUsd: written.usage.costUsd,
        speechCostUsd: spoken?.costUsd ?? 0,
        textOnly: !spoken,
        ...(notSpoken ? { notSpoken } : {}),
      };
    } catch (error) {
      return { kind: 'error', error };
    }
  }
}
