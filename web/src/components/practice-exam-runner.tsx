'use client';

/**
 * A sitting of a practice exam: the parts in order, each against the runtime's clock (US-0035, ADR-0035 §1, §4).
 *
 * **The clock is the runtime's.** The page is handed the time the runtime read the sitting at and the deadline of
 * the part under way, and counts down from them with the offset between its own clock and the runtime's. It reads the
 * sitting again when the learner comes back to the page, when it is online again and when the count reaches zero, and
 * it never decides on its own that an answer is in time or that a part is closed: an answer is sent and the api says
 * whether it was taken, and a part is closed when the runtime says so. A reload therefore shows the same part with the
 * same time left. The api's refusal of a late answer is shown in words, and what the learner chose, typed or recorded
 * stays where it is.
 *
 * **Leaving the page does not end a sitting.** Ending one is a deliberate act, asked for and confirmed, as is finishing
 * a part before its time. The next part starts only when the learner presses the button for it.
 *
 * **Time is said at sensible moments**, not every second: when a part opens and at ten, five, two and one minutes and at
 * thirty and ten seconds, in a polite live region. A warning in words (with an icon) shows in the last five minutes, and
 * what the clock says is text, never a colour alone.
 *
 * **Focus** goes to a part's heading when it opens, to the notice when it closes, to a task's status line once the task
 * is answered, and back to the button a confirmation was opened from when it is put away.
 *
 * Each part reuses what the other surfaces made: `OptionList` for a keyed question, `ListeningPlayer` (with the text
 * kept out of reach) for a listening text, the written answer's box as an article's questions have it, and `Recorder`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Flag, Send } from 'lucide-react';

import { ListeningPlayer } from './listening-player';
import { PracticeExamResult } from './practice-exam-result';
import { Recorder } from './recorder';
import { Pill } from './atoms';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Textarea } from '@/components/ui/input';
import { OptionList } from '@/components/ui/option-list';
import { ApiError, clientApi, isSessionExpired } from '@/lib/api-client';
import {
  announcementMoment,
  answerPath,
  draftKey,
  endPath,
  examPath,
  finishPartPath,
  formatClock,
  groupByText,
  isKeyedKind,
  isKeyedTask,
  isPromptTask,
  isWarning,
  nextPartPath,
  offsetOf,
  secondsRemaining,
  timeInWords,
} from '@/lib/practice-exam';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ExamKeyedTask, ExamPart, ExamPromptTask, ExamSitting, Pack } from '@/lib/types';

/** How long a draft is held back before it is written to this browser, and how often a part that ran out is asked about. */
const DRAFT_DELAY_MS = 400;
const ASK_AGAIN_MS = 3000;

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));

type Confirm = null | 'finish' | 'end';
type FocusRequest =
  | { to: 'part' }
  | { to: 'closed' }
  | { to: 'task'; taskId: string }
  | { to: 'confirm' }
  | { to: 'finish-button' }
  | { to: 'end-button' }
  | { to: 'result' };

interface Props {
  /** The sitting as the server read it. */
  initial: ExamSitting;
  categories: Pack['errorCategories'];
  /** The language of the skill: what is asked and answered is in it. */
  contentLanguage: string;
  dictionary: Dictionary;
}

export function PracticeExamRunner({ initial, categories, contentLanguage, dictionary }: Props) {
  const t = dictionary.practiceExam;
  const sittingId = initial.practiceExamId;

  const [sitting, setSitting] = useState<ExamSitting>(initial);
  // The page's own clock is read after mount, so the server's markup and the browser's agree.
  const [offsetMs, setOffsetMs] = useState(0);
  const [pageNow, setPageNow] = useState<number | null>(null);
  const [reachable, setReachable] = useState(true);
  const [expiredSession, setExpiredSession] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [taskBusy, setTaskBusy] = useState<Record<string, boolean>>({});
  const [taskProblems, setTaskProblems] = useState<Record<string, string>>({});
  const draftsRead = useRef(false);

  const latestNow = useRef(new Date(initial.now).getTime());
  const inflight = useRef<Promise<void> | null>(null);
  const focusRequest = useRef<FocusRequest | null>(null);
  const partHeading = useRef<HTMLHeadingElement>(null);
  const closedNotice = useRef<HTMLParagraphElement>(null);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const finishButton = useRef<HTMLButtonElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const resultHeading = useRef<HTMLDivElement>(null);
  const statusLines = useRef(new Map<string, HTMLParagraphElement>());
  const lastRemaining = useRef<number | null>(null);
  const previousOpen = useRef<number | null>(initial.current);

  const say = useCallback(
    (cause: unknown): string => {
      if (isSessionExpired(cause)) return t.sessionExpired;
      return cause instanceof ApiError ? cause.message : dictionary.common.error;
    },
    [dictionary.common.error, t.sessionExpired],
  );

  // --- the runtime's reading ------------------------------------------------

  /** Take a reading of the sitting, unless an older one arrives after a newer: the runtime's clock says which is later. */
  const apply = useCallback((read: ExamSitting): void => {
    const readAt = new Date(read.now).getTime();
    if (readAt < latestNow.current) return;
    latestNow.current = readAt;
    const local = Date.now();
    setOffsetMs(offsetOf(read.now, local));
    setPageNow(local);
    setSitting(read);
  }, []);

  const refresh = useCallback((): Promise<void> => {
    if (inflight.current) return inflight.current;
    const run = (async (): Promise<void> => {
      try {
        const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(examPath(sittingId));
        apply(practiceExam);
        setReachable(true);
      } catch (cause) {
        if (isSessionExpired(cause)) setExpiredSession(true);
        else setReachable(false);
      } finally {
        inflight.current = null;
      }
    })();
    inflight.current = run;
    return run;
  }, [apply, sittingId]);

  // The page's own clock starts counting once it is in the browser.
  useEffect(() => {
    const local = Date.now();
    setOffsetMs(offsetOf(initial.now, local));
    setPageNow(local);
  }, [initial.now]);

  // The learner comes back to the page, or is online again: the runtime is asked, the clock is not trusted.
  useEffect(() => {
    const again = (): void => {
      if (document.visibilityState !== 'hidden') void refresh();
    };
    window.addEventListener('focus', again);
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [refresh]);

  const open = sitting.parts.find((part) => part.status === 'open') ?? null;
  const openNumber = open?.part ?? null;
  const remaining = open ? (pageNow === null ? open.secondsLeft : secondsRemaining(open.deadline, pageNow, offsetMs)) : 0;
  const total = open ? open.minutes * 60 : 0;

  // Counting down: once a second while a part is under way.
  useEffect(() => {
    if (openNumber === null) return;
    const handle = window.setInterval(() => setPageNow(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, [openNumber]);

  // The count has reached zero: the runtime is asked whether the part is closed, and again until it says.
  const ranOut = openNumber !== null && pageNow !== null && remaining === 0;
  useEffect(() => {
    if (!ranOut) return;
    setAnnouncement(t.timeShownUp);
    void refresh();
    const handle = window.setInterval(() => void refresh(), ASK_AGAIN_MS);
    return () => window.clearInterval(handle);
  }, [ranOut, openNumber, refresh, t.timeShownUp]);

  // A part opens: say which, and how long it has.
  useEffect(() => {
    lastRemaining.current = null;
    if (openNumber === null) return;
    const part = sitting.parts[openNumber - 1];
    if (!part) return;
    setAnnouncement(
      fill(t.announceOpen, {
        n: openNumber,
        kind: t.kinds[part.kind],
        time: timeInWords(part.secondsLeft, dictionary.time),
      }),
    );
    // Said when the part opens, not each time the sitting is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNumber]);

  // Time left, said at a few moments and never every second.
  useEffect(() => {
    if (openNumber === null) return;
    const moment = announcementMoment(lastRemaining.current, remaining, total);
    lastRemaining.current = remaining;
    if (moment !== null) setAnnouncement(fill(t.announceLeft, { time: timeInWords(moment, dictionary.time) }));
  }, [remaining, openNumber, total, t.announceLeft, dictionary.time]);

  // A part that was open and the runtime now says is closed: the learner is told, and taken to it.
  useEffect(() => {
    const was = previousOpen.current;
    previousOpen.current = openNumber;
    if (was !== null && openNumber !== was && sitting.parts[was - 1]?.status === 'closed') {
      setAnnouncement(fill(t.closedNotice, { n: was }));
      setConfirm(null);
      focusRequest.current = { to: 'closed' };
    }
  }, [openNumber, sitting.parts, t.closedNotice]);

  // --- drafts: nothing typed is lost ---------------------------------------

  // What was typed and not handed in is read back from this browser, once.
  useEffect(() => {
    if (draftsRead.current) return;
    draftsRead.current = true;
    const restored: Record<string, string> = {};
    for (const part of initial.parts) {
      for (const task of part.tasks ?? []) {
        if (!isPromptTask(task) || part.kind !== 'written' || task.answered) continue;
        try {
          const stored = window.localStorage.getItem(draftKey(sittingId, task.taskId));
          if (stored) restored[task.taskId] = stored;
        } catch {
          // Storage blocked: the words are still in the box while the page is open.
        }
      }
    }
    if (Object.keys(restored).length > 0) setTexts((current) => ({ ...restored, ...current }));
  }, [initial.parts, sittingId]);

  useEffect(() => {
    if (!draftsRead.current) return;
    const handle = window.setTimeout(() => {
      for (const [taskId, text] of Object.entries(texts)) {
        try {
          if (text) window.localStorage.setItem(draftKey(sittingId, taskId), text);
          else window.localStorage.removeItem(draftKey(sittingId, taskId));
        } catch {
          // Storage full or blocked: the draft is a convenience, not the answer.
        }
      }
    }, DRAFT_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [texts, sittingId]);

  // --- focus ----------------------------------------------------------------

  useEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const element =
      request.to === 'part'
        ? partHeading.current
        : request.to === 'closed'
          ? (closedNotice.current ?? partHeading.current)
          : request.to === 'task'
            ? statusLines.current.get(request.taskId)
            : request.to === 'confirm'
              ? confirmHeading.current
              : request.to === 'finish-button'
                ? finishButton.current
                : request.to === 'end-button'
                  ? endButton.current
                  : resultHeading.current;
    // A task's status line is there on the render that follows its answer; if it is not, the request lapses
    // rather than taking focus later from wherever the learner has gone.
    if (!element) {
      if (request.to === 'task') focusRequest.current = null;
      return;
    }
    focusRequest.current = null;
    element.focus();
  });

  // --- what the learner does ------------------------------------------------

  const startNext = async (): Promise<void> => {
    setBusy('start');
    setProblem(null);
    try {
      const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(nextPartPath(sittingId), { method: 'POST' });
      apply(practiceExam);
      focusRequest.current = { to: 'part' };
    } catch (cause) {
      setProblem(`${t.startPartFailed} ${say(cause)}`);
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const finishPart = async (part: number): Promise<void> => {
    setBusy('finish');
    setProblem(null);
    try {
      const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(finishPartPath(sittingId, part), {
        method: 'POST',
      });
      setConfirm(null);
      apply(practiceExam);
      focusRequest.current = { to: 'closed' };
    } catch (cause) {
      setProblem(`${t.finishFailed} ${say(cause)}`);
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const endSitting = async (): Promise<void> => {
    setBusy('end');
    setProblem(null);
    try {
      const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(endPath(sittingId), { method: 'POST' });
      setConfirm(null);
      apply(practiceExam);
      setAnnouncement(t.ended);
      focusRequest.current = { to: 'result' };
    } catch (cause) {
      setProblem(`${t.endFailed} ${say(cause)}`);
    } finally {
      setBusy(null);
    }
  };

  const toggleChoice = (task: ExamKeyedTask, ref: string): void => {
    setChoices((current) => {
      const before = current[task.taskId] ?? task.chosen ?? [];
      const next = task.multiple ? (before.includes(ref) ? before.filter((entry) => entry !== ref) : [...before, ref]) : [ref];
      return { ...current, [task.taskId]: next };
    });
  };

  /** Send one answer. The api says whether it is taken; on a refusal what the learner chose or typed stays. */
  const send = async (part: ExamPart, task: ExamKeyedTask | ExamPromptTask): Promise<void> => {
    const keyed = isKeyedTask(task);
    const body = keyed
      ? { taskId: task.taskId, chosen: choices[task.taskId] ?? [] }
      : { taskId: task.taskId, text: (texts[task.taskId] ?? '').trim() };
    setTaskBusy((current) => ({ ...current, [task.taskId]: true }));
    setTaskProblems((current) => {
      const { [task.taskId]: _gone, ...rest } = current;
      return rest;
    });
    try {
      const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(answerPath(sittingId, part.part), {
        method: 'POST',
        body,
      });
      if (!keyed) {
        try {
          window.localStorage.removeItem(draftKey(sittingId, task.taskId));
        } catch {
          // Nothing to clear.
        }
        // Handed in: it is the runtime's now, and must not be written back to the browser as a draft.
        setTexts(({ [task.taskId]: _handedIn, ...rest }) => rest);
      }
      apply(practiceExam);
      focusRequest.current = { to: 'task', taskId: task.taskId };
    } catch (cause) {
      setTaskProblems((current) => ({ ...current, [task.taskId]: `${t.notAccepted} ${say(cause)}` }));
      // The refusal may be because the part has closed, or the task was answered: the runtime is asked which.
      if (cause instanceof ApiError) void refresh();
    } finally {
      setTaskBusy((current) => ({ ...current, [task.taskId]: false }));
    }
  };

  const onRecorded = (practiceExam: ExamSitting | undefined, taskId: string): void => {
    if (practiceExam) apply(practiceExam);
    else void refresh();
    focusRequest.current = { to: 'task', taskId };
  };

  // --- what is shown ---------------------------------------------------------

  const started = sitting.parts.filter((part) => part.startedAt !== null);
  const shown = open ?? started[started.length - 1] ?? null;
  const next = sitting.next !== null ? (sitting.parts[sitting.next - 1] ?? null) : null;
  const warning = open !== null && isWarning(remaining, total);
  const progressed = sitting.parts.some((part) => part.status !== 'not-started');
  const resultToken = sitting.parts
    .map((part) => `${part.status}:${(part.tasks ?? []).filter((task) => task.answered).length}`)
    .join('|');

  const registerStatus = (taskId: string) => (element: HTMLParagraphElement | null) => {
    if (element) statusLines.current.set(taskId, element);
    else statusLines.current.delete(taskId);
  };

  return (
    <div className="space-y-5">
      <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">{t.advice}</p>

      {expiredSession ? (
        <p className="text-sm text-destructive" role="alert">
          {t.sessionExpired}
        </p>
      ) : null}

      <nav aria-label={t.partsLabel}>
        <ol className="grid gap-2 sm:grid-cols-2">
          {sitting.parts.map((part) => (
            <li
              key={part.part}
              aria-current={part.status === 'open' ? 'step' : undefined}
              className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm"
            >
              <span className="font-medium">{fill(t.partName, { n: part.part, kind: t.kinds[part.kind] })}</span>
              <span className="flex items-center gap-2 text-muted-foreground">
                <span>{fill(t.minutes, { n: part.minutes })}</span>
                <Pill tone={part.status === 'open' ? 'primary' : 'muted'}>{t.status[part.status]}</Pill>
              </span>
            </li>
          ))}
        </ol>
      </nav>

      {/* What is said aloud: the state of a part and the time left at a few moments, never every second. */}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {!reachable ? (
        <p className="text-sm font-medium" role="note">
          {t.clockStale}
        </p>
      ) : null}

      {shown ? (
        <section aria-labelledby={`part-${shown.part}-title`} className="space-y-4">
          <h2
            id={`part-${shown.part}-title`}
            ref={partHeading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            {fill(t.partName, { n: shown.part, kind: t.kinds[shown.kind] })}
          </h2>

          {open ? (
            <div className="sticky top-0 z-10 space-y-1 rounded-lg border border-border bg-background px-4 py-3">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span id="exam-clock-label" className="text-sm text-muted-foreground">
                  {t.timeLeft}
                </span>
                <span
                  role="timer"
                  aria-labelledby="exam-clock-label"
                  className="text-2xl font-semibold tabular-nums tracking-tight"
                >
                  {formatClock(remaining)}
                </span>
              </p>
              {warning ? (
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  {t.warning}
                </p>
              ) : null}
              {ranOut ? <p className="text-sm text-muted-foreground">{t.checking}</p> : null}
            </div>
          ) : (
            <div className="space-y-1">
              <p ref={closedNotice} tabIndex={-1} className="flex items-center gap-1.5 text-sm font-medium outline-none">
                <Flag className="h-4 w-4" aria-hidden="true" />
                {fill(t.closedNotice, { n: shown.part })}
              </p>
              <p className="text-sm text-muted-foreground">{t.closedHint}</p>
            </div>
          )}

          {open ? <p className="text-sm text-muted-foreground">{t.onceOnly}</p> : null}

          <PartTasks
            sittingId={sittingId}
            part={shown}
            locked={shown.status !== 'open'}
            choices={choices}
            texts={texts}
            taskBusy={taskBusy}
            taskProblems={taskProblems}
            contentLanguage={contentLanguage}
            dictionary={dictionary}
            registerStatus={registerStatus}
            onToggle={toggleChoice}
            onText={(taskId, value) => setTexts((current) => ({ ...current, [taskId]: value }))}
            onSend={(task) => void send(shown, task)}
            onRecorded={onRecorded}
          />

          {open ? (
            confirm === 'finish' ? (
              <ConfirmBox
                title={fill(t.finishPartTitle, { n: open.part })}
                body={t.finishPartBody}
                yes={t.finishYes}
                no={t.finishNo}
                busy={busy === 'finish'}
                headingRef={confirmHeading}
                onYes={() => void finishPart(open.part)}
                onNo={() => {
                  setConfirm(null);
                  focusRequest.current = { to: 'finish-button' };
                }}
              />
            ) : (
              <Button
                ref={finishButton}
                type="button"
                variant="outline"
                onClick={() => {
                  setConfirm('finish');
                  focusRequest.current = { to: 'confirm' };
                }}
              >
                <Flag className="h-4 w-4" aria-hidden="true" />
                {t.finishPart}
              </Button>
            )
          ) : null}
        </section>
      ) : null}

      {!open && next ? (
        <Card>
          <CardContent className="space-y-3 pt-5">
            <p className="text-sm text-muted-foreground">{t.startPartHint}</p>
            <Button type="button" onClick={() => void startNext()} disabled={busy === 'start'}>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              {busy === 'start' ? t.startingPart : fill(t.startPart, { n: next.part, kind: t.kinds[next.kind] })}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {!open && !next ? (
        <p className="text-sm font-medium" role="status">
          {sitting.finished ? t.allClosed : t.nothingMore}
        </p>
      ) : null}

      {problem ? (
        <p className="text-sm text-destructive" role="alert">
          {problem}
        </p>
      ) : null}

      {!sitting.finished ? (
        confirm === 'end' ? (
          <ConfirmBox
            title={t.endTitle}
            body={t.endBody}
            yes={t.endYes}
            no={t.endNo}
            busy={busy === 'end'}
            headingRef={confirmHeading}
            onYes={() => void endSitting()}
            onNo={() => {
              setConfirm(null);
              focusRequest.current = { to: 'end-button' };
            }}
          />
        ) : (
          <div>
            <Button
              ref={endButton}
              type="button"
              variant="outline"
              onClick={() => {
                setConfirm('end');
                focusRequest.current = { to: 'confirm' };
              }}
            >
              {t.end}
            </Button>
          </div>
        )
      ) : null}

      {progressed ? (
        <div ref={resultHeading} tabIndex={-1} className="outline-none">
          <PracticeExamResult
            practiceExamId={sittingId}
            refreshToken={resultToken}
            categories={categories}
            contentLanguage={contentLanguage}
            dictionary={dictionary}
          />
        </div>
      ) : null}
    </div>
  );
}

/** A question put to the learner before something that cannot be undone, with its answer in two plain buttons. */
function ConfirmBox({
  title,
  body,
  yes,
  no,
  busy,
  headingRef,
  onYes,
  onNo,
}: {
  title: string;
  body: string;
  yes: string;
  no: string;
  busy: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <div role="group" aria-labelledby="exam-confirm-title" className="space-y-3 rounded-lg border border-primary/40 p-4">
      <h3 id="exam-confirm-title" ref={headingRef} tabIndex={-1} className="text-base font-semibold outline-none">
        {title}
      </h3>
      <p className="text-sm text-muted-foreground">{body}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onYes} disabled={busy}>
          {yes}
        </Button>
        <Button type="button" variant="outline" onClick={onNo} disabled={busy}>
          {no}
        </Button>
      </div>
    </div>
  );
}

interface TasksProps {
  sittingId: string;
  part: ExamPart;
  /** The part is not open: nothing more is taken in it, and what the learner chose or typed stays in view. */
  locked: boolean;
  choices: Record<string, string[]>;
  texts: Record<string, string>;
  taskBusy: Record<string, boolean>;
  taskProblems: Record<string, string>;
  contentLanguage: string;
  dictionary: Dictionary;
  registerStatus: (taskId: string) => (element: HTMLParagraphElement | null) => void;
  onToggle: (task: ExamKeyedTask, ref: string) => void;
  onText: (taskId: string, value: string) => void;
  onSend: (task: ExamKeyedTask | ExamPromptTask) => void;
  onRecorded: (practiceExam: ExamSitting | undefined, taskId: string) => void;
}

function PartTasks(props: TasksProps) {
  const { part, dictionary } = props;
  const t = dictionary.practiceExam;
  const tasks = part.tasks ?? [];

  if (isKeyedKind(part.kind)) {
    const keyedTasks = tasks.filter(isKeyedTask);
    const numberOf = new Map(keyedTasks.map((task, index) => [task.taskId, index + 1]));
    const groups = part.kind === 'keyed-listening' ? groupByText(keyedTasks) : [{ articleId: null, tasks: keyedTasks }];
    return (
      <div className="space-y-5">
        {groups.map((group, groupIndex) => (
          <div key={group.tasks[0]?.taskId ?? groupIndex} className="space-y-3">
            {group.articleId && !props.locked ? (
              <ListeningPlayer
                articleId={group.articleId}
                title={fill(t.listeningText, { n: groupIndex + 1 })}
                language={props.contentLanguage}
                dictionary={dictionary}
                allowText={false}
              />
            ) : null}
            {group.tasks.map((task) => (
              <KeyedTaskCard
                key={task.taskId}
                task={task}
                number={numberOf.get(task.taskId) ?? 0}
                total={keyedTasks.length}
                {...props}
              />
            ))}
          </div>
        ))}
      </div>
    );
  }

  const promptTasks = tasks.filter(isPromptTask);
  return (
    <div className="space-y-4">
      {promptTasks.map((task, index) =>
        part.kind === 'written' ? (
          <WrittenTaskCard key={task.taskId} task={task} number={index + 1} total={promptTasks.length} {...props} />
        ) : (
          <SpokenTaskCard key={task.taskId} task={task} number={index + 1} total={promptTasks.length} {...props} />
        ),
      )}
    </div>
  );
}

function KeyedTaskCard({
  task,
  number,
  total,
  sittingId: _sittingId,
  locked,
  choices,
  taskBusy,
  taskProblems,
  contentLanguage,
  dictionary,
  registerStatus,
  onToggle,
  onSend,
}: TasksProps & { task: ExamKeyedTask; number: number; total: number }) {
  const t = dictionary.practiceExam;
  const chosen = task.answered ? (task.chosen ?? []) : (choices[task.taskId] ?? []);
  const busy = taskBusy[task.taskId] === true;
  const problem = taskProblems[task.taskId];
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <h3 className="text-sm font-medium text-muted-foreground">{fill(t.question, { n: number, total })}</h3>
        <p className="max-w-prose font-medium leading-relaxed" lang={contentLanguage}>
          {task.stem}
        </p>
        <OptionList
          name={`exam-${task.taskId}`}
          options={task.options}
          chosen={chosen}
          multiple={task.multiple}
          disabled={task.answered || locked || busy}
          legend={`${fill(t.question, { n: number, total })}. ${task.multiple ? fill(t.chooseN, { n: task.choose }) : t.chooseOne}`}
          lang={contentLanguage}
          onToggle={(ref) => onToggle(task, ref)}
        />
        {task.answered ? (
          <p
            ref={registerStatus(task.taskId)}
            tabIndex={-1}
            role="status"
            className="flex items-center gap-1.5 text-sm font-medium outline-none"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {t.answeredKeyed}
          </p>
        ) : locked ? (
          <p className="text-sm text-muted-foreground">{t.closedUnanswered}</p>
        ) : (
          <Button type="button" onClick={() => onSend(task)} disabled={busy || chosen.length === 0}>
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy ? t.sending : t.sendAnswer}
          </Button>
        )}
        {problem ? (
          <div className="space-y-1" role="alert">
            <p className="text-sm text-destructive">{problem}</p>
            <p className="text-sm text-muted-foreground">{t.keptNotAccepted}</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function WrittenTaskCard({
  task,
  number,
  total,
  locked,
  texts,
  taskBusy,
  taskProblems,
  contentLanguage,
  dictionary,
  registerStatus,
  onText,
  onSend,
}: TasksProps & { task: ExamPromptTask; number: number; total: number }) {
  const t = dictionary.practiceExam;
  const busy = taskBusy[task.taskId] === true;
  const problem = taskProblems[task.taskId];
  const text = texts[task.taskId] ?? '';
  const fieldId = `exam-answer-${task.taskId}`;
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <p className="text-xs text-muted-foreground">{fill(t.task, { n: number, total })}</p>
        <label htmlFor={fieldId} className="block text-sm font-medium" lang={contentLanguage}>
          {task.prompt}
        </label>
        {task.minWords ? (
          <p id={`${fieldId}-hint`} className="text-xs text-muted-foreground">
            {fill(dictionary.reading.minWords, { n: task.minWords })}
          </p>
        ) : null}
        {task.answered ? (
          <p
            ref={registerStatus(task.taskId)}
            tabIndex={-1}
            role="status"
            className="flex items-center gap-1.5 text-sm font-medium outline-none"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {t.answeredWritten}
          </p>
        ) : (
          <>
            <Textarea
              id={fieldId}
              rows={6}
              lang={contentLanguage}
              aria-describedby={task.minWords ? `${fieldId}-hint` : undefined}
              value={text}
              readOnly={locked}
              onChange={(event) => onText(task.taskId, event.target.value)}
            />
            {locked ? (
              <p className="text-sm text-muted-foreground">
                {t.closedUnanswered}
                {text ? ` ${t.keptNotAccepted}` : ''}
              </p>
            ) : (
              <Button type="button" onClick={() => onSend(task)} disabled={busy || text.trim().length === 0}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {busy ? t.sending : t.handIn}
              </Button>
            )}
          </>
        )}
        {problem ? (
          <div className="space-y-1" role="alert">
            <p className="text-sm text-destructive">{problem}</p>
            <p className="text-sm text-muted-foreground">{t.keptNotAccepted}</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SpokenTaskCard({
  task,
  number,
  total,
  sittingId,
  part,
  locked,
  contentLanguage,
  dictionary,
  registerStatus,
  onRecorded,
}: TasksProps & { task: ExamPromptTask; number: number; total: number }) {
  const t = dictionary.practiceExam;
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <p className="text-xs text-muted-foreground">{fill(t.task, { n: number, total })}</p>
        <p className="font-medium" lang={contentLanguage}>
          {task.prompt}
        </p>
        {task.answered ? (
          <p
            ref={registerStatus(task.taskId)}
            tabIndex={-1}
            role="status"
            className="flex items-center gap-1.5 text-sm font-medium outline-none"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {t.answeredSpoken}
          </p>
        ) : (
          <Recorder
            prompt={{ kind: 'exam', practiceExamId: sittingId, part: part.part, taskId: task.taskId }}
            label={task.prompt}
            contentLanguage={contentLanguage}
            dictionary={dictionary}
            lockedReason={locked ? t.spokenClosed : undefined}
            onSent={(result) => onRecorded(result.practiceExam, task.taskId)}
          />
        )}
      </CardContent>
    </Card>
  );
}
