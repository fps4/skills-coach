/**
 * The worker's own sign-in settings (ADR-0035 §10).
 *
 * The worker signs in as its own client, `skills-coach-worker`, with the `worker` role. Until the
 * realm has that client, an operator still runs it with the coach client's values, so the old
 * `COACH_CLIENT_*` names are read for one release when the `WORKER_CLIENT_*` ones are not set.
 * Pure over the environment it is handed, so a test can read it without touching `process.env`.
 */

export const DEFAULT_CLIENT_ID = 'skills-coach-worker';

export interface WorkerClient {
  clientId: string;
  /** Undefined when neither name is set; the caller says so rather than failing. */
  clientSecret: string | undefined;
  /** True when the id came from the old `COACH_CLIENT_ID` name, so the log can say it is deprecated. */
  usedLegacyName: boolean;
}

const read = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name]?.trim() || undefined;

export function workerClient(env: NodeJS.ProcessEnv): WorkerClient {
  const id = read(env, 'WORKER_CLIENT_ID');
  const legacyId = read(env, 'COACH_CLIENT_ID');
  const secret = read(env, 'WORKER_CLIENT_SECRET');
  const legacySecret = read(env, 'COACH_CLIENT_SECRET');
  return {
    clientId: id ?? legacyId ?? DEFAULT_CLIENT_ID,
    clientSecret: secret ?? legacySecret,
    usedLegacyName:
      (id === undefined && legacyId !== undefined) || (secret === undefined && legacySecret !== undefined),
  };
}

/** The word card's default model, set when the card was the only task (ADR-0034). */
export const DEFAULT_WORD_MODEL = 'claude-opus-5-5';
/** The smallest current Claude model: where correction starts, until the task is shown to need more (ADR-0035 §6). */
export const DEFAULT_CORRECT_MODEL = 'claude-haiku-5-5';

/** Drill writing starts on the smallest current Claude model too (ADR-0035 §6, ADR-0036 §5). */
export const DEFAULT_DRILLS_MODEL = 'claude-haiku-5-5';

/** The spoken reply starts on the smallest current Claude model as well (ADR-0035 §6). */
export const DEFAULT_REPLY_MODEL = 'claude-haiku-5-5';

export interface TaskModels {
  /** `WORKER_MODEL`: filling in a word. */
  words: string;
  /** `WORKER_MODEL_CORRECT`: correcting a written answer. */
  corrections: string;
  /** `WORKER_MODEL_DRILLS`: writing the six drills of a request. */
  drills: string;
  /** `WORKER_MODEL_REPLY`: writing the short spoken reply to a recording. */
  replies: string;
}

/** Each task names its model; changing one never changes the other. */
export function taskModels(env: NodeJS.ProcessEnv): TaskModels {
  return {
    words: read(env, 'WORKER_MODEL') ?? DEFAULT_WORD_MODEL,
    corrections: read(env, 'WORKER_MODEL_CORRECT') ?? DEFAULT_CORRECT_MODEL,
    drills: read(env, 'WORKER_MODEL_DRILLS') ?? DEFAULT_DRILLS_MODEL,
    replies: read(env, 'WORKER_MODEL_REPLY') ?? DEFAULT_REPLY_MODEL,
  };
}
