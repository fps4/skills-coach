/**
 * What the adapters share: one request with a timeout, and the answer to a refusal as a value.
 *
 * Nothing here throws to the caller. A key is held by the adapter and goes only into a request header;
 * every message built here is scrubbed of it, in case a service echoes what it was sent.
 */
import { failed, type TranscribeFailure } from '../transcribe.js';

export type Fetch = typeof fetch;

export const DEFAULT_TIMEOUT_MS = 90_000;

/** A refusal as a value: the failure half of a port's outcome, which both the transcription and the speech port share. */
export type Refused = { ok: false; failure: TranscribeFailure };

/**
 * What a message must not carry: the keys, and for a port that sends text, the text sent (a service may echo
 * its input in an error). `what` is what the service was given, for the words of a refusal.
 */
export interface Scope {
  what?: string;
  texts?: string[];
}

const scrub = (text: string, secrets: string[], texts: string[] = []): string =>
  texts
    .filter((sent) => sent.length > 0)
    .reduce(
      (out, sent) => out.split(sent).join('[text]'),
      secrets.filter((secret) => secret.length > 0).reduce((out, secret) => out.split(secret).join('[key]'), text),
    );

export type Sent = { ok: true; response: Response } | { ok: false; outcome: Refused };

/** Send one request. A timeout or a network error is a `retry` outcome, never an exception. */
export async function send(
  fetchImpl: Fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secrets: string[],
  scope: Scope = {},
): Promise<Sent> {
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    if (timedOut) {
      return { ok: false, outcome: failed('retry', 'timeout', `no answer within ${Math.round(timeoutMs / 1000)} s`) };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      outcome: failed('retry', 'network', scrub(`the service could not be reached: ${detail}`, secrets, scope.texts)),
    };
  }
  if (response.ok) return { ok: true, response };
  return { ok: false, outcome: await refusal(response, secrets, scope) };
}

/** A non-2xx answer as an outcome: what to do next follows from the status. */
export async function refusal(response: Response, secrets: string[], scope: Scope = {}): Promise<Refused> {
  let body = '';
  try {
    body = scrub((await response.text()).replace(/\s+/g, ' ').trim().slice(0, 200), secrets, scope.texts);
  } catch {
    // The status says enough.
  }
  const say = (what: string) => `${what} (HTTP ${response.status})${body ? `: ${body}` : ''}`;
  const status = response.status;
  if (status === 429) {
    const header = Number(response.headers.get('retry-after'));
    const wait = Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
    return failed('retry', 'rate-limited', say('the service is limiting requests'), wait);
  }
  if (status === 408 || status === 425 || status >= 500) {
    return failed('retry', status === 408 ? 'timeout' : 'server-error', say('the service failed'));
  }
  if (status === 401 || status === 402 || status === 403) {
    return failed('retry', 'account', say('the service refused the key or the account has no credit'));
  }
  return failed('give-up', 'rejected', say(`the service will not take this ${scope.what ?? 'audio'}`));
}

/** A 2xx answer that is not the shape the documentation gives. */
export const unreadable = (what: string): Refused =>
  failed('retry', 'bad-response', `the answer was not the shape the service documents: ${what}`);

export const unpriced = (service: string, model: string, why: string): Refused =>
  failed('give-up', 'unpriced', `${service}/${model} cost cannot be worked out: ${why}; set WORKER_TRANSCRIBE_PRICES`);

export const secondsOf = (value: number | undefined): number => (value !== undefined && value > 0 ? value : 0);
