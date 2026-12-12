/**
 * What a take may be, and which type the browser records in (ADR-0035 §4 step 1; US-0024).
 *
 * Pure, so the rules the recorder keeps before anything is sent are read and tested apart from the
 * component and from a microphone. The limits and the accepted types are the api's own
 * (`api/src/domain/recordings.ts`). The web image is built from `web/` alone, so the check that the two
 * match runs in the api's tests, which see the whole tree: `api/tests/unit/web-recorder-limits.test.ts`.
 */

/** What one recording may weigh and last; the api refuses more, and the page says so before it asks. */
export const MAX_RECORDING_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 300;

/** Days the audio is kept after its analysis; the notice before the first recording says it. */
export const RETENTION_DAYS = 30;

/** The bit rate asked of the browser: voice needs little, and it keeps five minutes far under ten megabytes. */
export const AUDIO_BITS_PER_SECOND = 64_000;

/** The media types the api accepts, without parameters. */
export const ACCEPTED_MEDIA_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav'] as const;

/**
 * What the recorder is asked for, best first. Chrome and Edge record `audio/webm;codecs=opus`; Firefox
 * records `audio/ogg;codecs=opus` (and webm in recent versions); Safari records `audio/mp4` and, from
 * 18.4, webm as well. All four are types the api takes.
 */
export const PREFERRED_MEDIA_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4',
] as const;

/** The first type from the list the browser says it can record; null when it names none of them. */
export function chooseMediaType(isTypeSupported: ((type: string) => boolean) | undefined): string | null {
  if (typeof isTypeSupported !== 'function') return null;
  for (const type of PREFERRED_MEDIA_TYPES) {
    try {
      if (isTypeSupported(type)) return type;
    } catch {
      // A browser that throws on a type does not support it.
    }
  }
  return null;
}

/** A media type without its parameters, in lower case: `audio/webm;codecs=opus` is `audio/webm`. */
export const baseMediaType = (type: string): string => (type.split(';')[0] ?? '').trim().toLowerCase();

export const isAcceptedMediaType = (type: string): boolean =>
  (ACCEPTED_MEDIA_TYPES as readonly string[]).includes(baseMediaType(type));

export type TakeProblem = 'empty' | 'type' | 'too-large';

/** What is wrong with a finished take, before it is offered for sending. Null when nothing is. */
export function checkTake(take: { mediaType: string; bytes: number }): TakeProblem | null {
  if (take.bytes <= 0) return 'empty';
  if (!isAcceptedMediaType(take.mediaType)) return 'type';
  if (take.bytes > MAX_RECORDING_BYTES) return 'too-large';
  return null;
}

/** The length the api is told: whole seconds, at least one and at most five minutes. */
export function lengthToSend(elapsedMs: number): number {
  return Math.min(MAX_RECORDING_SECONDS, Math.max(1, Math.round(elapsedMs / 1000)));
}

/** Whether recording has run as long as it may. */
export const isAtLimit = (elapsedMs: number): boolean => elapsedMs >= MAX_RECORDING_SECONDS * 1000;

export type MicrophoneRefusal = 'denied' | 'none' | 'busy' | 'other';

/** What a refused `getUserMedia` means, from the error's name. */
export function microphoneRefusal(error: unknown): MicrophoneRefusal {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'none';
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') return 'busy';
  return 'other';
}

/** The query that names which prompt a recording answers. */
export type RecordingPromptRef =
  | { kind: 'lesson'; lessonId: string; sectionId: string }
  | { kind: 'article'; articleId: string; questionId: string }
  /** A task of a practice exam's spoken part: sent to the sitting, which keeps its id (US-0035). */
  | { kind: 'exam'; practiceExamId: string; part: number; taskId: string };

export function uploadPath(prompt: RecordingPromptRef, durationSeconds: number): string {
  if (prompt.kind === 'exam') {
    const search = new URLSearchParams({ taskId: prompt.taskId, durationSeconds: String(durationSeconds) });
    return `/v1/practice-exams/${encodeURIComponent(prompt.practiceExamId)}/parts/${prompt.part}/recordings?${search.toString()}`;
  }
  const search = new URLSearchParams(
    prompt.kind === 'lesson'
      ? { lessonId: prompt.lessonId, sectionId: prompt.sectionId }
      : { articleId: prompt.articleId, questionId: prompt.questionId },
  );
  search.set('durationSeconds', String(durationSeconds));
  return `/v1/recordings?${search.toString()}`;
}
