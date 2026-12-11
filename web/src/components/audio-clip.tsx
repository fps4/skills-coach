'use client';

/**
 * A recording's audio, played on request (ADR-0035 §4, §9).
 *
 * The bytes are fetched only when the learner asks to hear them, held in memory as a blob for the life
 * of the component, and let go when it unmounts. They are never put in `localStorage`, IndexedDB or a
 * cache: a voice is not kept in the browser. Fetching rather than pointing an `<audio>` at the route
 * also means a refusal — the audio deleted, the session gone — is said in words instead of a player
 * that silently does not play.
 *
 * Both states have a name a screen reader reads: the button says what it plays, and so does the player.
 *
 * A listening text (US-0026) asks three more of it: its `rate`, which the page's speed control sets and the
 * player keeps through the load; `restart`, a count the page raises to play from the start again (which also
 * loads the audio, when it has not been asked for yet); and no `mediaType` when the type is the one the audio
 * was served with.
 */

import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ApiError, clientBlob, isSessionExpired } from '@/lib/api-client';
import type { Dictionary } from '@/i18n/dictionaries';

type Phase = { name: 'idle' } | { name: 'loading' } | { name: 'failed'; message: string } | { name: 'ready'; url: string };

export function AudioClip({
  path,
  mediaType,
  label,
  dictionary,
  rate = 1,
  restart = 0,
}: {
  /** The proxied route the audio is read from, e.g. `/v1/recordings/<id>/audio`. */
  path: string;
  /** The audio's type; the type it was served with when left out. */
  mediaType?: string;
  /** What the clip is, in words: it names the button and the player. */
  label: string;
  dictionary: Dictionary;
  /** How fast it plays, 1 being as spoken. */
  rate?: number;
  /** Raised by the page to play from the start; the audio is loaded first when it has not been. */
  restart?: number;
}) {
  const t = dictionary.recording;
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const player = useRef<HTMLAudioElement>(null);
  const url = phase.name === 'ready' ? phase.url : null;

  // Let the bytes go with the page.
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  // Start playing once the player is there: the learner pressed play, and this is what they asked for.
  useEffect(() => {
    if (!url) return;
    try {
      const started = player.current?.play?.();
      if (started && typeof started.catch === 'function') started.catch(() => undefined);
    } catch {
      // The browser would not start it on its own; the controls are there.
    }
  }, [url]);

  // The speed holds through the load and through a new source: a browser may reset it when one is set.
  useEffect(() => {
    const element = player.current;
    if (!url || !element) return;
    element.defaultPlaybackRate = rate;
    element.playbackRate = rate;
  }, [url, rate]);

  const load = async (): Promise<void> => {
    setPhase({ name: 'loading' });
    try {
      const blob = await clientBlob(path);
      setPhase({
        name: 'ready',
        url: URL.createObjectURL(new Blob([blob], { type: mediaType ?? (blob.type || 'audio/mpeg') })),
      });
    } catch (cause) {
      setPhase({
        name: 'failed',
        message: isSessionExpired(cause)
          ? dictionary.common.sessionExpired
          : cause instanceof ApiError && cause.status !== 404
            ? cause.message
            : t.audioFailed,
      });
    }
  };

  // From the start again: the page raised `restart`. Not on the first render, and not for the value it began with.
  const seen = useRef(restart);
  useEffect(() => {
    if (restart === seen.current) return;
    seen.current = restart;
    const element = player.current;
    if (!element) {
      if (phase.name === 'idle' || phase.name === 'failed') void load();
      return;
    }
    element.currentTime = 0;
    try {
      const started = element.play?.();
      if (started && typeof started.catch === 'function') started.catch(() => undefined);
    } catch {
      // The browser would not start it on its own; the controls are there.
    }
    // `load` and `phase` are read when `restart` changes, which is the only time this is meant to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restart]);

  if (phase.name === 'ready') {
    return <audio ref={player} controls src={phase.url} aria-label={label} className="w-full" />;
  }

  return (
    <div className="space-y-1.5">
      <Button type="button" variant="outline" onClick={() => void load()} disabled={phase.name === 'loading'}>
        <Play className="h-4 w-4" aria-hidden="true" />
        {label}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">
        {phase.name === 'loading' ? t.loadingAudio : null}
      </p>
      {phase.name === 'failed' ? (
        <p className="text-sm text-destructive" role="alert">
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
