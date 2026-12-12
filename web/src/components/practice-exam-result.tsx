'use client';

/**
 * The result of a practice exam sitting, part by part, as it becomes known (US-0035, US-0036).
 *
 * Worked out by the runtime on every read, never stored, and read again here when the sitting moves on, when
 * the learner comes back to the page or is online again, and every half minute while a correction may still
 * arrive. What it says is deliberately modest:
 *
 * - **A keyed part** shows the share right beside the skill's pass mark, which is the skill author's estimate:
 *   the real exam's pass mark is a scale score whose raw equivalent is not published, so nothing here says
 *   the learner would pass or fail the real exam, and the page says where the estimate comes from.
 * - **A part not taken** says so. It is not a zero.
 * - **A written or spoken part** shows what was handed in and the correction when it has arrived, with the
 *   waiting state in words. It has no pass mark: how it would be judged is not decided.
 * - Every result says it is practice advice to the learner, not an exam result.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock } from 'lucide-react';

import { AudioClip } from './audio-clip';
import { CorrectionView, SlipView } from './correction-view';
import { Pill } from './atoms';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiError, clientApi, isSessionExpired } from '@/lib/api-client';
import { describeCategory } from '@/lib/fine-categories';
import { handInWait, isKeyedKind, recordingPath, resultPath, shareText, submissionPath } from '@/lib/practice-exam';
import { ownAudioPath } from '@/lib/recordings';
import type { Dictionary } from '@/i18n/dictionaries';
import type {
  ExamKeyedPartResult,
  ExamPartResult,
  ExamPromptTaskResult,
  ExamResult as ExamResultData,
  Pack,
  Recording,
} from '@/lib/types';

/** How often a result is read again while a correction may still arrive. */
const LOOK_AGAIN_MS = 30_000;

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));

/** What was handed in, read from the stores that hold it: the words of a written answer, a recording's state. */
type Detail =
  { kind: 'written'; text: string | null; createdAt: string } | { kind: 'spoken'; recording: Recording } | { kind: 'failed' };

interface Props {
  practiceExamId: string;
  /** Changes when the sitting moves on, so the result is read again. */
  refreshToken: string;
  categories: Pack['errorCategories'];
  contentLanguage: string;
  dictionary: Dictionary;
}

export function PracticeExamResult({ practiceExamId, refreshToken, categories, contentLanguage, dictionary }: Props) {
  const t = dictionary.practiceExam;
  const [result, setResult] = useState<ExamResultData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [now, setNow] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const corrected = useRef<Record<number, number>>({});
  const handled = useRef(new Set<string>());
  const latest = useRef(0);

  const say = useCallback(
    (cause: unknown): string =>
      isSessionExpired(cause) ? t.sessionExpired : cause instanceof ApiError ? cause.message : dictionary.common.error,
    [dictionary.common.error, t.sessionExpired],
  );

  const load = useCallback(async (): Promise<void> => {
    const ticket = (latest.current += 1);
    try {
      const { result: read } = await clientApi<{ result: ExamResultData }>(resultPath(practiceExamId));
      if (ticket !== latest.current) return;
      setResult(read);
      setProblem(null);
      setNow(Date.now());

      // Say it once when a correction has come that was not there before; the first reading says nothing.
      const arrived: number[] = [];
      for (const part of read.parts) {
        const count = part.prompts?.corrected ?? 0;
        const before = corrected.current[part.part];
        if (before !== undefined && count > before) arrived.push(part.part);
        corrected.current[part.part] = count;
      }
      if (arrived.length > 0) setAnnouncement(fill(t.correctionArrived, { n: arrived.join(', ') }));

      // What was handed in: a written answer's words never change, so they are read once; a recording is
      // read again until it is analysed, for its transcript.
      const wanted = read.parts.flatMap((part) => part.prompts?.tasks ?? []);
      await Promise.all(
        wanted.map(async (task) => {
          const id = task.submissionId ?? task.recordingId;
          if (!id) return;
          const spoken = task.recordingId !== undefined;
          if (!spoken && handled.current.has(id)) return;
          try {
            if (spoken) {
              const { recording } = await clientApi<{ recording: Recording }>(recordingPath(id));
              if (ticket !== latest.current) return;
              setDetails((current) => ({ ...current, [id]: { kind: 'spoken', recording } }));
            } else {
              const log = await clientApi<{
                submission: { answers: { ref: string; text: string }[]; createdAt: string };
              }>(submissionPath(id));
              if (ticket !== latest.current) return;
              handled.current.add(id);
              setDetails((current) => ({
                ...current,
                [id]: {
                  kind: 'written',
                  text: log.submission.answers.find((answer) => answer.ref === task.questionId)?.text ?? null,
                  createdAt: log.submission.createdAt,
                },
              }));
            }
          } catch {
            if (ticket !== latest.current) return;
            setDetails((current) => (current[id] ? current : { ...current, [id]: { kind: 'failed' } }));
          }
        }),
      );
    } catch (cause) {
      if (ticket !== latest.current) return;
      setProblem(say(cause));
    }
  }, [practiceExamId, say, t.correctionArrived]);

  // Read when the sitting moves on (its token changes) and when the page first shows.
  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  // Back to the page, or online again: read it again.
  useEffect(() => {
    const again = (): void => {
      if (document.visibilityState !== 'hidden') void load();
    };
    window.addEventListener('focus', again);
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  // A correction may still arrive: look again, and let the lateness be worked out against the time now.
  const awaiting = useMemo(
    () =>
      result?.parts.some(
        (part) => part.status !== 'not-started' && part.status !== 'not-taken' && part.prompts && part.prompts.waiting > 0,
      ) ?? false,
    [result],
  );
  useEffect(() => {
    if (!awaiting) return;
    const handle = window.setInterval(() => void load(), LOOK_AGAIN_MS);
    return () => window.clearInterval(handle);
  }, [awaiting, load]);

  return (
    <section aria-labelledby="exam-result-title" className="space-y-4 border-t border-border pt-5">
      <div>
        <h2 id="exam-result-title" className="text-lg font-semibold tracking-tight">
          {t.resultTitle}
        </h2>
        <p className="mt-1 text-sm font-medium">{t.resultAdvice}</p>
        {result ? (
          <div className="mt-1 space-y-1 text-sm text-muted-foreground">
            <p>{fill(t.resultWhere, { source: result.source })}</p>
            <p>{result.passMarkNote}</p>
          </div>
        ) : null}
      </div>

      <div role="status" className="text-sm text-muted-foreground">
        {!result && !problem ? t.loadingResult : null}
        {announcement ? <span className="font-medium text-foreground">{announcement}</span> : null}
      </div>

      {problem ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm text-destructive">
            {t.resultFailed} {problem}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
            {t.reload}
          </Button>
        </div>
      ) : null}

      {result ? (
        <ol className="space-y-4">
          {result.parts.map((part) => (
            <li key={part.part}>
              <PartResultView
                part={part}
                categories={categories}
                contentLanguage={contentLanguage}
                details={details}
                now={now}
                dictionary={dictionary}
              />
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function PartResultView({
  part,
  categories,
  contentLanguage,
  details,
  now,
  dictionary,
}: {
  part: ExamPartResult;
  categories: Pack['errorCategories'];
  contentLanguage: string;
  details: Record<string, Detail>;
  now: number | null;
  dictionary: Dictionary;
}) {
  const t = dictionary.practiceExam;
  const titleId = `result-part-${part.part}`;
  const title = fill(t.partName, { n: part.part, kind: t.kinds[part.kind] });
  const keyed = isKeyedKind(part.kind);

  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={titleId} className="text-base font-semibold tracking-tight">
            {title}
          </h3>
          <Pill tone={part.status === 'open' ? 'primary' : 'muted'}>{t.status[part.status]}</Pill>
        </div>

        {part.status === 'not-started' ? <p className="text-sm text-muted-foreground">{t.resultNotStarted}</p> : null}
        {part.status === 'not-taken' ? <p className="text-sm">{t.resultNotTaken}</p> : null}
        {keyed && part.status === 'open' ? <p className="text-sm text-muted-foreground">{t.resultUnderWay}</p> : null}

        {part.keyed ? <KeyedResult keyed={part.keyed} contentLanguage={contentLanguage} dictionary={dictionary} /> : null}

        {part.prompts ? (
          <PromptsResult
            part={part}
            categories={categories}
            contentLanguage={contentLanguage}
            details={details}
            now={now}
            dictionary={dictionary}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

function KeyedResult({
  keyed,
  contentLanguage,
  dictionary,
}: {
  keyed: ExamKeyedPartResult;
  contentLanguage: string;
  dictionary: Dictionary;
}) {
  const t = dictionary.practiceExam;
  const textOf = (task: ExamKeyedPartResult['tasks'][number], ref: string): string =>
    task.options.find((option) => option.ref === ref)?.text ?? ref;

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="text-base font-medium">
          {fill(t.right, { correct: keyed.correct, asked: keyed.asked, share: shareText(keyed.share) })}
        </p>
        <p className="text-sm text-muted-foreground">{fill(t.answeredOf, { answered: keyed.answered, asked: keyed.asked })}</p>
        <p className="text-sm">{fill(t.estimate, { mark: shareText(keyed.passMark) })}</p>
        <p className="text-sm font-medium">{keyed.reachesPassMark ? t.reaches : t.below}</p>
        <p className="text-sm text-muted-foreground">{t.againstEstimate}</p>
      </div>

      <details className="rounded-lg border border-border">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{t.review}</summary>
        <ol className="space-y-4 px-3 pb-3 pt-1">
          {keyed.tasks.map((task, index) => (
            <li key={task.taskId} className="space-y-1 border-b border-border/60 pb-3 text-sm last:border-0 last:pb-0">
              <p className="text-xs text-muted-foreground">{fill(t.question, { n: index + 1, total: keyed.tasks.length })}</p>
              <p className="font-medium" lang={contentLanguage}>
                {task.stem}
              </p>
              <p lang={contentLanguage}>
                <span className="text-muted-foreground">{t.youChose}: </span>
                {task.answered && task.chosen.length > 0
                  ? task.chosen.map((ref) => textOf(task, ref)).join(' · ')
                  : t.notAnswered}
              </p>
              <p lang={contentLanguage}>
                <span className="text-muted-foreground">{t.theKey}: </span>
                {task.correctRefs.map((ref) => textOf(task, ref)).join(' · ')}
              </p>
              {task.explanation ? (
                <p className="text-muted-foreground">
                  <span className="font-medium text-foreground">{t.why}: </span>
                  {task.explanation}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function PromptsResult({
  part,
  categories,
  contentLanguage,
  details,
  now,
  dictionary,
}: {
  part: ExamPartResult;
  categories: Pack['errorCategories'];
  contentLanguage: string;
  details: Record<string, Detail>;
  now: number | null;
  dictionary: Dictionary;
}) {
  const t = dictionary.practiceExam;
  const prompts = part.prompts;
  if (!prompts) return null;
  const handedIn = prompts.tasks.length - prompts.unanswered;
  const mistakes = Object.entries(prompts.mistakesByCategory).sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-4">
      <p className="text-sm">
        {fill(t.promptSummary, {
          handedIn,
          total: prompts.tasks.length,
          corrected: prompts.corrected,
          waiting: prompts.waiting,
        })}
      </p>
      <p className="text-sm text-muted-foreground">{t.notJudged}</p>
      {part.kind === 'spoken' ? <p className="text-sm text-muted-foreground">{dictionary.recorder.pronunciation}</p> : null}

      <ol className="space-y-4">
        {prompts.tasks.map((task, index) => (
          <li key={task.taskId} className="space-y-3 border-t border-border pt-3">
            <PromptTask
              task={task}
              index={index}
              total={prompts.tasks.length}
              spoken={part.kind === 'spoken'}
              categories={categories}
              contentLanguage={contentLanguage}
              detail={details[task.submissionId ?? task.recordingId ?? '']}
              now={now}
              dictionary={dictionary}
            />
          </li>
        ))}
      </ol>

      {mistakes.length > 0 ? (
        <div>
          <h4 className="text-sm font-semibold">{t.mistakesByCategory}</h4>
          <ul className="mt-1 space-y-1 text-sm">
            {mistakes.map(([id, count]) => (
              <li key={id}>
                <span className="font-medium">{describeCategory(categories, id).name}</span>: {count}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function PromptTask({
  task,
  index,
  total,
  spoken,
  categories,
  contentLanguage,
  detail,
  now,
  dictionary,
}: {
  task: ExamPromptTaskResult;
  index: number;
  total: number;
  spoken: boolean;
  categories: Pack['errorCategories'];
  contentLanguage: string;
  detail: Detail | undefined;
  now: number | null;
  dictionary: Dictionary;
}) {
  const t = dictionary.practiceExam;
  const waitText = dictionary.reading;
  const recording = detail?.kind === 'spoken' ? detail.recording : null;
  const createdAt = detail?.kind === 'written' ? detail.createdAt : (recording?.createdAt ?? null);
  const waiting = task.status === 'waiting' ? handInWait(createdAt, now ?? 0, task.waitsForWeeklyLimit) : null;
  const status =
    waiting === 'weekly-limit'
      ? { title: waitText.weeklyLimit, hint: waitText.weeklyLimitHint }
      : waiting === 'late'
        ? { title: waitText.late, hint: waitText.lateHint }
        : waiting === 'waiting'
          ? { title: waitText.waiting, hint: waitText.waitingHint }
          : null;
  const correction = task.correction;

  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs text-muted-foreground">{fill(t.task, { n: index + 1, total })}</p>
        <p className="font-medium" lang={contentLanguage}>
          {task.prompt}
        </p>
      </div>

      {task.status === 'unanswered' ? <p className="text-sm text-muted-foreground">{t.notAnswered}</p> : null}

      {task.status !== 'unanswered' ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">{spoken ? t.yourRecording : t.handedIn}</h4>
          {!spoken && detail?.kind === 'written' && detail.text ? (
            <p className="whitespace-pre-wrap rounded-md bg-muted/40 p-3 text-sm" lang={contentLanguage}>
              {detail.text}
            </p>
          ) : null}
          {spoken && task.recordingId && recording?.audioKept ? (
            <AudioClip
              path={ownAudioPath(task.recordingId)}
              mediaType={recording.mediaType}
              label={`${t.yourRecording}: ${fill(t.task, { n: index + 1, total })}`}
              dictionary={dictionary}
            />
          ) : null}
          {spoken && recording?.transcript ? (
            <div>
              <p className="text-xs text-muted-foreground">{t.transcript}</p>
              <p className="whitespace-pre-wrap text-sm" lang={contentLanguage}>
                {recording.transcript.text}
              </p>
            </div>
          ) : null}
          {detail?.kind === 'failed' ? <p className="text-sm text-muted-foreground">{t.detailFailed}</p> : null}
        </div>
      ) : null}

      {status ? (
        <div role="status" className="rounded-md border border-primary/40 p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-primary">
            <Clock className="h-4 w-4" aria-hidden="true" />
            {status.title}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{status.hint}</p>
        </div>
      ) : null}

      {correction ? (
        <div className="space-y-4">
          <h4 className="text-sm font-semibold">{t.correctionTitle}</h4>
          {correction.items.length === 0 ? (
            <p className="text-sm text-success">{t.noMistakes}</p>
          ) : (
            <ul className="space-y-5">
              {correction.items.map((item, itemIndex) => (
                <li key={itemIndex} className="border-b border-border/60 pb-4 last:border-0 last:pb-0">
                  <CorrectionView item={item} categories={categories} contentLanguage={contentLanguage} dictionary={dictionary} />
                </li>
              ))}
            </ul>
          )}
          {correction.slips && correction.slips.length > 0 ? (
            <ul className="space-y-3">
              {correction.slips.map((slip, slipIndex) => (
                <li key={slipIndex}>
                  <SlipView slip={slip} contentLanguage={contentLanguage} dictionary={dictionary} />
                </li>
              ))}
            </ul>
          ) : null}
          {correction.note ? (
            <p className="text-sm">
              <span className="font-medium">{dictionary.reading.note}: </span>
              {correction.note}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
