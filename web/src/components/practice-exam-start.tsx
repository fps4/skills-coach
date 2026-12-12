'use client';

/**
 * Where a skill's practice exam is opened: its parts with their times, and the start (US-0035).
 *
 * The parts, their minutes and their pass marks are the skill's own declaration; the page says where the parts
 * were read from and that a pass mark is the skill author's estimate, not the exam's. A sitting under way is shown
 * first, to carry on with or to end. Ending is a deliberate, confirmed act, and the page offers it from the refusal
 * a start gets while a sitting is under way, so a learner is never left with a skill they cannot start again.
 */

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Play } from 'lucide-react';

import { Pill } from './atoms';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiError, clientApi, isSessionExpired } from '@/lib/api-client';
import { endPath, examsPath, listPath, shareText, sittingHref, sittingUnderWay } from '@/lib/practice-exam';
import { formatDate } from '@/lib/text';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ExamSitting, ExamSittingSummary, PracticeExamDeclaration } from '@/lib/types';

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));

export function PracticeExamStart({
  packId,
  declaration,
  sittings: initialSittings,
  dictionary,
}: {
  packId: string;
  declaration: PracticeExamDeclaration;
  /** The learner's own sittings of the skill, newest first. */
  sittings: ExamSittingSummary[];
  dictionary: Dictionary;
}) {
  const t = dictionary.practiceExam;
  const router = useRouter();
  const [sittings, setSittings] = useState(initialSittings);
  const [starting, setStarting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const confirmHeading = useRef<HTMLHeadingElement>(null);

  const underWay = sittingUnderWay(sittings);

  const say = (cause: unknown): string =>
    isSessionExpired(cause)
      ? dictionary.common.sessionExpired
      : cause instanceof ApiError
        ? cause.message
        : dictionary.common.error;

  const reread = async (): Promise<ExamSittingSummary[] | null> => {
    try {
      const { practiceExams } = await clientApi<{ practiceExams: ExamSittingSummary[] }>(listPath(packId));
      setSittings(practiceExams);
      return practiceExams;
    } catch {
      return null;
    }
  };

  const start = async (): Promise<void> => {
    setStarting(true);
    setProblem(null);
    setNotice(null);
    try {
      const { practiceExam } = await clientApi<{ practiceExam: ExamSitting }>(examsPath, { method: 'POST', body: { packId } });
      router.push(sittingHref(practiceExam.practiceExamId, packId));
    } catch (cause) {
      // Refused: the api says why in words. When a sitting is under way the learner is shown it, with the way to end it.
      setProblem(`${t.notStarted} ${say(cause)}`);
      if (cause instanceof ApiError && cause.status === 409) await reread();
      setStarting(false);
    }
  };

  const end = async (id: string): Promise<void> => {
    setEnding(true);
    setProblem(null);
    try {
      await clientApi(endPath(id), { method: 'POST' });
      await reread();
      setConfirmEnd(false);
      setNotice(t.ended);
      // The sitting is over: the learner is taken to the button that starts another.
      window.setTimeout(() => startButton.current?.focus(), 0);
    } catch (cause) {
      setProblem(`${t.endFailed} ${say(cause)}`);
    } finally {
      setEnding(false);
    }
  };

  return (
    <div className="space-y-5">
      <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">{t.advice}</p>

      {underWay ? (
        <Card className="border-primary/40">
          <CardContent className="space-y-3 pt-5">
            <h2 className="text-base font-semibold tracking-tight">{t.underWayTitle}</h2>
            <p className="text-sm text-muted-foreground">{t.underWayHint}</p>
            <p className="text-sm">{fill(t.sittingOn, { date: formatDate(underWay.createdAt) })}</p>
            {confirmEnd ? (
              <div
                role="group"
                aria-labelledby="start-confirm-title"
                className="space-y-3 rounded-lg border border-primary/40 p-4"
              >
                <h3 id="start-confirm-title" ref={confirmHeading} tabIndex={-1} className="text-base font-semibold outline-none">
                  {t.endTitle}
                </h3>
                <p className="text-sm text-muted-foreground">{t.endBody}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={() => void end(underWay.practiceExamId)} disabled={ending}>
                    {ending ? t.ending : t.endYes}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={ending}
                    onClick={() => {
                      setConfirmEnd(false);
                      window.setTimeout(() => endButton.current?.focus(), 0);
                    }}
                  >
                    {t.endNo}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button asChild>
                  <Link href={sittingHref(underWay.practiceExamId, packId)}>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    {t.continue}
                  </Link>
                </Button>
                <Button
                  ref={endButton}
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setConfirmEnd(true);
                    window.setTimeout(() => confirmHeading.current?.focus(), 0);
                  }}
                >
                  {t.end}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="exam-parts-title" className="space-y-3">
        <h2 id="exam-parts-title" className="text-lg font-semibold tracking-tight">
          {t.partsTitle}
        </h2>
        <ol className="space-y-2">
          {declaration.parts.map((part, index) => (
            <li key={index} className="rounded-lg border border-border p-3 text-sm">
              <p className="font-medium">{fill(t.partName, { n: index + 1, kind: t.kinds[part.kind] })}</p>
              <p className="mt-1 text-muted-foreground">
                {fill(t.minutes, { n: part.minutes })} · {fill(t.tasks, { n: part.tasks })} ·{' '}
                {part.passMark !== undefined ? fill(t.estimateMark, { share: shareText(part.passMark) }) : t.noMark}
              </p>
            </li>
          ))}
        </ol>
        <p className="text-sm">{fill(t.source, { source: declaration.source })}</p>
        <p className="text-sm text-muted-foreground">{t.sourceNote}</p>
        <p className="text-sm text-muted-foreground">{t.howItWorks}</p>
      </section>

      <div className="space-y-2">
        <Button ref={startButton} type="button" onClick={() => void start()} disabled={starting || ending || underWay !== null}>
          <Play className="h-4 w-4" aria-hidden="true" />
          {starting ? t.starting : t.start}
        </Button>
        {notice ? (
          <p className="text-sm font-medium" role="status">
            {notice}
          </p>
        ) : null}
        {problem ? (
          <p className="text-sm text-destructive" role="alert">
            {problem}
          </p>
        ) : null}
      </div>

      {sittings.length > 0 ? (
        <section aria-labelledby="exam-sittings-title" className="space-y-2 border-t border-border pt-5">
          <h2 id="exam-sittings-title" className="text-lg font-semibold tracking-tight">
            {t.earlierTitle}
          </h2>
          <ul className="space-y-2">
            {sittings.map((sitting) => (
              <li
                key={sitting.practiceExamId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm"
              >
                <span>
                  {fill(t.sittingOn, { date: formatDate(sitting.createdAt) })}{' '}
                  <Pill>{sitting.finished ? t.sittingFinished : t.sittingUnderWay}</Pill>
                </span>
                <Link
                  href={sittingHref(sitting.practiceExamId, packId)}
                  className="underline underline-offset-2"
                  aria-label={`${t.open}: ${fill(t.sittingOn, { date: formatDate(sitting.createdAt) })}`}
                >
                  {t.open}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
