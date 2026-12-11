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
