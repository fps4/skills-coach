'use client';

/**
 * A learner records a spoken answer, hears it back, and sends it (ADR-0035 §4 step 1; US-0024).
 *
 * A recording is a person's voice, and the component behaves like it:
 *
 * - **The microphone is asked for when the learner presses Record**, never on load, and every track is
 *   stopped when recording ends, when the learner leaves the page, and when the page unmounts.
 * - **Before the first recording** the page says what is kept and for how long, what the limits are
 *   and that nothing is sent until the learner chooses to.
 * - **The take is held in memory** — a blob and an object URL for the player — and let go on discard,
 *   on send and on unmount. It is never put in `localStorage`, IndexedDB or a cache.
 * - **The limits are enforced before the upload**: recording stops by itself at five minutes, and a
 *   take over ten megabytes or of a type the api does not accept is not sent. The type is chosen with
 *   `MediaRecorder.isTypeSupported` (`lib/recorder.ts`): Chrome sends webm/opus, Firefox ogg/opus (or
 *   webm) and Safari mp4.
 * - **A refusal by the api is said in words, with the take still here** to send again or discard.
 *
 * Every control is a native button, so it works by keyboard and has a name; the state and the elapsed
 * time are text, announced through a live region, and never a colour alone.
 */

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Mic, Send, Square, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ApiError, clientUpload, isSessionExpired } from '@/lib/api-client';
import {
  AUDIO_BITS_PER_SECOND,
  MAX_RECORDING_SECONDS,
  checkTake,
  chooseMediaType,
  isAtLimit,
  lengthToSend,
  microphoneRefusal,
  uploadPath,
  type RecordingPromptRef,
} from '@/lib/recorder';
import { formatLength } from '@/lib/recordings';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ExamSitting, Recording } from '@/lib/types';

/** How often the elapsed time is looked at, and how often it is said aloud. */
const TICK_MS = 250;
const ANNOUNCE_EVERY_SECONDS = 30;

type Phase = 'idle' | 'starting' | 'recording' | 'recorded' | 'sending' | 'sent';

interface Take {
  blob: Blob;
  url: string;
  mediaType: string;
  seconds: number;
  /** Over the size the api takes: it is shown and can be discarded, not sent. */
  tooLarge: boolean;
}

interface Problem {
  text: string;
  hint?: string;
}

type Support = 'checking' | 'yes' | 'no';
type FocusTarget = 'record' | 'stop' | 'take' | 'sent';

const sizeLabel = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function stopTracks(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export function Recorder({
  prompt,
  label,
  contentLanguage,
  dictionary,
  onSent,
  lockedReason,
}: {
  /** The speaking prompt the recording answers: a lesson's `speak` section or an article's question. */
  prompt: RecordingPromptRef;
  /** What is being answered, in words: it names the group a screen reader enters. */
  label: string;
  /** The language the label is in, so a screen reader reads it as that. */
  contentLanguage?: string;
  dictionary: Dictionary;
  /** Told when the api has taken the recording; a task of a practice exam hands back the sitting it was sent to. */
  onSent?: (result: { recording: Recording; practiceExam?: ExamSitting }) => void;
  /**
   * Why a recording cannot be started or sent now, in words — a practice exam's part that has closed. A take
   * already made stays here to listen to; nothing more is recorded or sent (US-0035).
   */
  lockedReason?: string;
}) {
  const t = dictionary.recorder;
  const headingId = useId();

  const [support, setSupport] = useState<Support>('checking');
  const [phase, setPhase] = useState<Phase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [sent, setSent] = useState<Recording | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  /** Where focus goes once the next screen is drawn. A new object each time, so asking twice for the same place is heard. */
  const [focusRequest, setFocusRequest] = useState<{ target: FocusTarget } | null>(null);

  const mounted = useRef(false);
  const startToken = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAt = useRef(0);
  const lastAnnounced = useRef(0);
  /** How long the take ran and whether the limit ended it, read by the recorder's stop event. */
  const pending = useRef<{ elapsed: number; atLimit: boolean }>({ elapsed: 0, atLimit: false });

  const recordButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const takeHeading = useRef<HTMLParagraphElement>(null);
  const sentLine = useRef<HTMLParagraphElement>(null);

  // What the browser can do is read after mount, so the server's markup and the browser's agree.
  useEffect(() => {
    const capable =
      typeof window !== 'undefined' &&
      typeof window.MediaRecorder !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function';
    setSupport(capable ? 'yes' : 'no');
  }, []);

  const clearTimer = (): void => {
    if (timer.current !== null) clearInterval(timer.current);
    timer.current = null;
  };

  const releaseMicrophone = (): void => {
    stopTracks(stream.current);
    stream.current = null;
  };

  // The microphone does not outlive the page: not on unmount, not when the tab is left.
  useEffect(() => {
    mounted.current = true;
    const leave = (): void => {
      startToken.current += 1;
      clearTimer();
      const active = recorder.current;
      recorder.current = null;
      if (active) {
        active.onstop = null;
        active.onerror = null;
        active.ondataavailable = null;
        try {
          if (active.state !== 'inactive') active.stop();
        } catch {
          // Already stopped.
        }
      }
      releaseMicrophone();
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      mounted.current = false;
      leave();
    };
  }, []);

  // The take's bytes go with the take: let the player's address go when the take does.
  const takeUrl = take?.url ?? null;
  useEffect(() => {
    if (!takeUrl) return;
    return () => URL.revokeObjectURL(takeUrl);
  }, [takeUrl]);

  // Move focus to where the learner is carried on, since the button they pressed is gone. The place is
  // asked for in state, in the same update that draws the next screen, so the effect that follows it
  // always finds that screen's element. (It was a ref read in an effect keyed on the phase: when the
  // learner pressed Stop before React had run the previous phase's effect, that old effect took the
  // request, found no element yet, and dropped it — and focus stayed on the page's body.)
  useEffect(() => {
    if (!focusRequest) return;
    const { target } = focusRequest;
    const element =
      target === 'record'
        ? recordButton.current
        : target === 'stop'
          ? stopButton.current
          : target === 'take'
            ? takeHeading.current
            : sentLine.current;
    element?.focus();
  }, [focusRequest]);

  const finishTake = (chunks: Blob[], declaredType: string, elapsedMs: number, atLimit: boolean): void => {
    if (!mounted.current) return;
    const mediaType = declaredType || chunks[0]?.type || '';
    const blob = new Blob(chunks, { type: mediaType });
    const problemWith = checkTake({ mediaType, bytes: blob.size });

    if (problemWith === 'empty') {
      setProblem({ text: t.emptyTake });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
      return;
    }
    if (problemWith === 'type') {
      setProblem({ text: t.wrongType.replace('{type}', mediaType || '?') });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
      return;
    }

    const tooLarge = problemWith === 'too-large';
    setTake({ blob, url: URL.createObjectURL(blob), mediaType, seconds: lengthToSend(elapsedMs), tooLarge });
    if (tooLarge) setProblem({ text: t.tooLarge.replace('{size}', sizeLabel(blob.size)) });
    setPhase('recorded');
    const time = formatLength(lengthToSend(elapsedMs));
    // At the limit the learner is told by the notice, which is itself a live region.
    setAnnouncement(atLimit ? '' : t.announceStopped.replace('{time}', time));
    setFocusRequest({ target: 'take' });
  };

  const stop = (atLimit: boolean): void => {
    const active = recorder.current;
    if (!active) return;
    clearTimer();
    const elapsed = Math.min(Date.now() - startedAt.current, MAX_RECORDING_SECONDS * 1000);
    pending.current = { elapsed, atLimit };
    if (atLimit) setNotice(t.stoppedAtLimit);
    try {
      if (active.state !== 'inactive') active.stop();
    } catch {
      // Already stopped; its stop event has run or will.
    }
    // The microphone is let go now, not when the file is made.
    releaseMicrophone();
  };

  const start = async (): Promise<void> => {
    setProblem(null);
    setNotice(null);
    setAnnouncement('');
    setPhase('starting');
    const token = (startToken.current += 1);

    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      if (token !== startToken.current || !mounted.current) return;
      const refusal = microphoneRefusal(cause);
      setProblem({
        text:
          refusal === 'denied'
            ? t.denied
            : refusal === 'none'
              ? t.noMicrophone
              : refusal === 'busy'
                ? t.microphoneBusy
                : t.microphoneOther,
      });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
      return;
    }
    // The learner left, or pressed again, while the browser was asking: the microphone is not kept.
    if (token !== startToken.current || !mounted.current) {
      stopTracks(media);
      return;
    }
    stream.current = media;

    const chosen = chooseMediaType(
      typeof MediaRecorder.isTypeSupported === 'function' ? (type) => MediaRecorder.isTypeSupported(type) : undefined,
    );
    let active: MediaRecorder;
    try {
      active = new MediaRecorder(media, {
        ...(chosen ? { mimeType: chosen } : {}),
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      });
    } catch {
      releaseMicrophone();
      setProblem({ text: t.recorderFailed });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
      return;
    }

    const chunks: Blob[] = [];
    active.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    active.onerror = () => {
      clearTimer();
      recorder.current = null;
      releaseMicrophone();
      if (!mounted.current) return;
      setProblem({ text: t.recorderFailed });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
    };
    active.onstop = () => {
      recorder.current = null;
      releaseMicrophone();
      finishTake(chunks, active.mimeType || chosen || '', pending.current.elapsed, pending.current.atLimit);
    };

    recorder.current = active;
    pending.current = { elapsed: 0, atLimit: false };
    try {
      active.start();
    } catch {
      recorder.current = null;
      releaseMicrophone();
      setProblem({ text: t.recorderFailed });
      setPhase('idle');
      setFocusRequest({ target: 'record' });
      return;
    }

    startedAt.current = Date.now();
    lastAnnounced.current = 0;
    setSeconds(0);
    setAnnouncement(t.announceStart);
    setPhase('recording');
    setFocusRequest({ target: 'stop' });

    timer.current = setInterval(() => {
      const elapsed = Date.now() - startedAt.current;
      const whole = Math.floor(elapsed / 1000);
      setSeconds(Math.min(whole, MAX_RECORDING_SECONDS));
      if (isAtLimit(elapsed)) {
        stop(true);
        return;
      }
      if (whole > 0 && whole % ANNOUNCE_EVERY_SECONDS === 0 && whole !== lastAnnounced.current) {
        lastAnnounced.current = whole;
        setAnnouncement(
          t.announceElapsed.replace('{time}', formatLength(whole)).replace('{max}', formatLength(MAX_RECORDING_SECONDS)),
        );
      }
    }, TICK_MS);
  };

  const discard = (): void => {
    setTake(null);
    setProblem(null);
    setNotice(null);
    setAnnouncement(t.discarded);
    setPhase('idle');
    setFocusRequest({ target: 'record' });
  };

  const send = async (): Promise<void> => {
    if (!take || take.tooLarge) return;
    setProblem(null);
    setPhase('sending');
    try {
      const result = await clientUpload<{ recording: Recording; practiceExam?: ExamSitting }>(
        uploadPath(prompt, take.seconds),
        take.blob,
        take.mediaType,
      );
      onSent?.(result);
      if (!mounted.current) return;
      setTake(null);
      setNotice(null);
      setSent(result.recording);
      setPhase('sent');
      setFocusRequest({ target: 'sent' });
    } catch (cause) {
      if (!mounted.current) return;
      // The take stays: the learner can send it again or discard it.
      if (isSessionExpired(cause)) {
        setProblem({ text: dictionary.common.sessionExpired, hint: t.refusedHint });
      } else if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        setProblem({ text: `${t.refused} ${cause.message}`, hint: t.refusedHint });
      } else {
        setProblem({ text: t.sendFailed });
      }
      setPhase('recorded');
    }
  };

  const another = (): void => {
    setSent(null);
    setProblem(null);
    setAnnouncement('');
    setPhase('idle');
    setFocusRequest({ target: 'record' });
  };

  const max = formatLength(MAX_RECORDING_SECONDS);
  const showPreparation = phase !== 'sent';

  return (
    <div role="group" aria-labelledby={headingId} className="mt-4 space-y-3 rounded-lg border border-border bg-muted/30 p-4">
      <p id={headingId} className="flex items-center gap-2 text-sm font-medium">
        <Mic className="h-4 w-4 text-primary" aria-hidden="true" />
        <span>
          {t.title}
          {label ? ': ' : ''}
          {label ? <span lang={contentLanguage}>{label}</span> : null}
        </span>
      </p>

      {showPreparation ? (
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">{t.keptTitle}.</span> {t.keptNotice}
          </p>
          <p>{t.limits}</p>
          <p>{t.pronunciation}</p>
          {phase === 'idle' ? <p>{t.micWhenPressed}</p> : null}
        </div>
      ) : null}

      {lockedReason ? (
        <p className="text-sm font-medium" role="note">
          {lockedReason}
        </p>
      ) : null}

      {support === 'no' ? (
        <p className="text-sm" role="note">
          {t.unsupported}
        </p>
      ) : null}

      {phase === 'idle' || phase === 'starting' ? (
        <div>
          <Button
            ref={recordButton}
            type="button"
            variant="outline"
            onClick={() => void start()}
            disabled={support !== 'yes' || phase === 'starting' || Boolean(lockedReason)}
          >
            <Mic className="h-4 w-4" aria-hidden="true" />
            {phase === 'starting' ? t.starting : t.record}
          </Button>
        </div>
      ) : null}

      {phase === 'recording' ? (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
              {t.recordingNow}
            </span>
            <span role="timer" aria-label={t.elapsed}>
              {formatLength(seconds)} {t.of} {max}
            </span>
          </p>
          <Button ref={stopButton} type="button" onClick={() => stop(false)}>
            <Square className="h-4 w-4" aria-hidden="true" />
            {t.stop}
          </Button>
        </div>
      ) : null}

      {(phase === 'recorded' || phase === 'sending') && take ? (
        <div className="space-y-3">
          <p ref={takeHeading} tabIndex={-1} className="text-sm font-medium focus:outline-none">
            {t.takeTitle}
          </p>
          <audio controls src={take.url} aria-label={t.play} className="w-full" />
          <p className="text-xs text-muted-foreground">
            {t.takeLength} {formatLength(take.seconds)} · {t.takeSize} {sizeLabel(take.blob.size)} · {t.takeType} {take.mediaType}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => void send()}
              disabled={phase === 'sending' || take.tooLarge || Boolean(lockedReason)}
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {phase === 'sending' ? t.sending : t.send}
            </Button>
            <Button type="button" variant="outline" onClick={discard} disabled={phase === 'sending'}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {t.discard}
            </Button>
          </div>
        </div>
      ) : null}

      {phase === 'sent' && sent ? (
        <div className="space-y-2">
          <p ref={sentLine} tabIndex={-1} className="text-sm font-medium focus:outline-none">
            {t.sentTitle}. {sent.waitsForWeeklyLimit ? t.sentWaitsWeekly : t.sentWaits}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild>
              <Link href={`/recordings/${encodeURIComponent(sent.recordingId)}`}>{t.openRecording}</Link>
            </Button>
            <Button type="button" variant="outline" onClick={another}>
              <Mic className="h-4 w-4" aria-hidden="true" />
              {t.recordAnother}
            </Button>
          </div>
        </div>
      ) : null}

      {problem ? (
        <div className="space-y-1 text-sm" role="alert">
          <p className="text-destructive">{problem.text}</p>
          {problem.hint ? <p className="text-muted-foreground">{problem.hint}</p> : null}
        </div>
      ) : null}

      {/* What the learner who cannot see the screen is told as it happens: the state, and the time at intervals. */}
      <div role="status">
        <p className="sr-only">{announcement}</p>
        {notice ? <p className="text-sm font-medium">{notice}</p> : null}
      </div>
    </div>
  );
}
