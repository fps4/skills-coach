/**
 * The worker's only way into Skills Coach: `/coach/v1`, with the worker client's token (ADR-0001, ADR-0034, ADR-0035 §10).
 *
 * The token comes from the realm's client-credentials grant and is held until shortly before it
 * expires. A 401 drops it, so a rotated secret or a revoked token heals on the next cycle.
 */
import type { QueuedTermRequest, TermSuggestion } from './card.js';
import type {
  CorrectionPost,
  QueuedRecording,
  QueuedWrittenAnswer,
  SpokenCorrectionPost,
  Usage,
} from './correction.js';
import type { DrillsPost, QueuedDrillRequest } from './drills.js';
import type { ListeningAudioPost, QueuedListeningAudio } from './listening.js';
import type { ReplyPost } from './reply.js';

export interface CoachApiConfig {
  apiUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
}

/** A body that is bytes, sent as they are with their own type, where the others are JSON. */
class RawBody {
  constructor(
    readonly bytes: Uint8Array,
    readonly mediaType: string,
  ) {}
}

export class CoachApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** What the api said was wrong, for a `400`: the rule a worker can be told. Never a secret or a learner. */
    readonly detail?: string,
  ) {
    super(message);
  }
}

export class CoachApi {
  private token: { value: string; expiresAt: number } | undefined;

  constructor(
    private readonly config: CoachApiConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async listRequested(limit: number): Promise<QueuedTermRequest[]> {
    const body = (await this.call('GET', `/coach/v1/term-requests?status=requested&limit=${limit}`)) as {
      requests: QueuedTermRequest[];
    };
    return body.requests;
  }

  async suggest(requestId: string, suggestion: TermSuggestion): Promise<void> {
    await this.call('PUT', `/coach/v1/term-requests/${encodeURIComponent(requestId)}/suggestion`, suggestion);
  }

  /** The written answers waiting for a correction, oldest first: the work, never the learner. */
  async listWrittenAnswers(limit: number): Promise<QueuedWrittenAnswer[]> {
    const body = (await this.call('GET', `/coach/v1/written-answers?status=pending&limit=${limit}`)) as {
      writtenAnswers: QueuedWrittenAnswer[];
    };
    return body.writtenAnswers;
  }

  /** A second correction is a 409 and the first stands; the caller lets that one go. */
  async postCorrection(answerId: string, correction: CorrectionPost): Promise<void> {
    await this.call('POST', `/coach/v1/written-answers/${encodeURIComponent(answerId)}/correction`, correction);
  }

  /** The requests for drills waiting, oldest first: the category, the mistake and the working world, never the learner. */
  async listDrillRequests(limit: number): Promise<QueuedDrillRequest[]> {
    const body = (await this.call('GET', `/coach/v1/drill-requests?status=requested&limit=${limit}`)) as {
      drillRequests: QueuedDrillRequest[];
    };
    return body.drillRequests;
  }

  /** Six drills answer a request. A drill that breaks a rule is a `400` naming it; a second answer is a `409`. */
  async postDrills(requestId: string, post: DrillsPost): Promise<void> {
    await this.call('POST', `/coach/v1/drill-requests/${encodeURIComponent(requestId)}/drills`, post);
  }

  /** The recordings waiting, oldest first: the work, never the learner. Each says how far it has got. */
  async listRecordings(limit: number): Promise<QueuedRecording[]> {
    const body = (await this.call('GET', `/coach/v1/recordings?status=pending&limit=${limit}`)) as {
      recordings: QueuedRecording[];
    };
    return body.recordings;
  }

  /** The audio of one queued recording, in the type it was sent. A 404 once the runtime has deleted it. */
  async recordingAudio(recordingId: string): Promise<Uint8Array> {
    const response = await this.send(
      'GET',
      `/coach/v1/recordings/${encodeURIComponent(recordingId)}/audio`,
      undefined,
      60_000,
    );
    return new Uint8Array(await response.arrayBuffer());
  }

  /** What was said, word for word, with what the transcription cost. A second is a `409` and the first stands. */
  async postTranscript(recordingId: string, post: { text: string; usage?: Usage }): Promise<void> {
    await this.call('POST', `/coach/v1/recordings/${encodeURIComponent(recordingId)}/transcript`, post);
  }

  /** The correction of the transcript, its slips marked apart. `409` if there is no transcript yet, or one is already posted. */
  async postRecordingCorrection(recordingId: string, correction: SpokenCorrectionPost): Promise<void> {
    await this.call('POST', `/coach/v1/recordings/${encodeURIComponent(recordingId)}/correction`, correction);
  }

  /**
   * The short spoken reply, its audio in base64 in the JSON: a body of a few MB, so a longer wait than a post of
   * text. It analyses the recording. `409` if another worker replied first, or the recording's audio is no longer
   * kept; `404` if it is gone: the caller lets either go.
   */
  async postReply(recordingId: string, reply: ReplyPost): Promise<void> {
    const response = await this.send(
      'POST',
      `/coach/v1/recordings/${encodeURIComponent(recordingId)}/reply`,
      reply,
      60_000,
    );
    await response.text();
  }

  /** The listening texts waiting for their audio, oldest first: the words and their language, never the learner. */
  async listListeningAudio(limit: number): Promise<QueuedListeningAudio[]> {
    const body = (await this.call('GET', `/coach/v1/listening-audio?limit=${limit}`)) as {
      requests: QueuedListeningAudio[];
    };
    return body.requests;
  }

  /** The audio as the body, in its own type, with its cost in the query. `409` once another has posted: the caller lets it go. */
  async postListeningAudio(requestId: string, post: ListeningAudioPost): Promise<void> {
    const { model, costUsd, audioSeconds } = post.usage;
    const query = new URLSearchParams({ model, costUsd: String(costUsd), audioSeconds: String(audioSeconds) });
    const path = `/coach/v1/listening-audio/${encodeURIComponent(requestId)}?${query.toString()}`;
    const response = await this.send('POST', path, new RawBody(post.audio, post.mediaType), 60_000);
    await response.text();
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    return (await this.send(method, path, body)).json();
  }

  private async send(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<Response> {
    const token = await this.accessToken();
    const response = await fetch(new URL(path, this.config.apiUrl), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined
          ? {}
          : { 'content-type': body instanceof RawBody ? body.mediaType : 'application/json' }),
      },
      ...(body === undefined
        ? {}
        : { body: body instanceof RawBody ? (body.bytes as unknown as ArrayBuffer) : JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) this.token = undefined;
    if (!response.ok) {
      throw new CoachApiError(
        response.status,
        `${method} ${path.split('?')[0]} → ${response.status}`,
        response.status === 400 ? await refusalOf(response) : undefined,
      );
    }
    return response;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now()) return this.token.value;

    const response = await fetch(this.config.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new CoachApiError(response.status, `token request → ${response.status}`);

    const body = (await response.json()) as { access_token?: string; accessToken?: string; expires_in?: number };
    const value = body.access_token ?? body.accessToken;
    if (!value) throw new CoachApiError(response.status, 'token response carried no access token');
    // A minute's margin, so a token never expires between being read and being sent.
    const lifetime = Math.max((body.expires_in ?? 300) - 60, 30);
    this.token = { value, expiresAt: this.now() + lifetime * 1000 };
    return value;
  }
}

/** The message of an api error body, `{ error: { message } }`, cut short; undefined when there is none. */
async function refusalOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown; details?: unknown } };
    const message = typeof body.error?.message === 'string' ? body.error.message : undefined;
    return message?.slice(0, 1000);
  } catch {
    return undefined;
  }
}
