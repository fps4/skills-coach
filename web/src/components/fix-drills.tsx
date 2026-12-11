'use client';

/**
 * Today's drills (ADR-0036 §4, §7): the drills that fix a mistake the learner made, one at a time,
 * each answered the way its form asks.
 *
 *   gap      a text input, the sentence above it with its blank
 *   choose   the option list the practice test uses
 *   order    the sentence builder's chunks, as the sentence puzzle has them
 *   rewrite  a text area, the wrong sentence above it
 *
 * The page never judges. It sends what the learner gave to the attempt route and shows the verdict
 * that comes back: right or wrong, the key, the line of why, and only then the next drill. The key is
 * not in the page before that (ADR-0014).
 *
 * Every action has a key, shown on its button, and every field has a label. The verdict is in a live
 * region, so it is read out when it arrives.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Check, Eraser, Flag, Undo2, X } from 'lucide-react';

import { Pill, PageShell } from '@/components/atoms';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import { OptionList } from '@/components/ui/option-list';
import { clientApi, isSessionExpired, query } from '@/lib/api-client';
import {
  FIX_SHORTCUTS,
  canCheck,
  emptyState,
  givenFor,
  keyAction,
  reasonReady,
  roundCounts,
  DISPUTE_REASON_MAX,
  optionVerdict,
  splitAtGap,
  verdictLine,
  type FixAction,
  type FixKeyContext,
} from '@/lib/fix-drills';
import { cn } from '@/lib/utils';
import type { Dictionary } from '@/i18n/dictionaries';
import type { FineCategoryReading, FixAttemptResult, FixForm, Pack, TodaysDrill, TodaysDrillsReading } from '@/lib/types';

interface Props {
  /** Only this skill's drills. Every skill's without it. */
  packId?: string;
  dictionary: Dictionary;
}

/** A word in the bank, tracked by position so a repeated word stays two words. */
interface Chunk {
  key: number;
  text: string;
}

const FORM_LABEL: Record<FixForm, 'formGap' | 'formChoose' | 'formOrder' | 'formRewrite'> = {
  gap: 'formGap',
  choose: 'formChoose',
  order: 'formOrder',
  rewrite: 'formRewrite',
};

function Kbd({ children }: { children: string }) {
  return <kbd className="ml-1 rounded border border-current px-1 font-mono text-[10px] leading-4 opacity-60">{children}</kbd>;
}

export function FixDrills({ packId, dictionary }: Props) {
  const t = dictionary.fixDrills;

  const [reading, setReading] = useState<TodaysDrillsReading | null>(null);
  const [index, setIndex] = useState(0);
  const [languages, setLanguages] = useState<Record<string, string>>({});
  const [needingWork, setNeedingWork] = useState(0);
  const [answeredNow, setAnsweredNow] = useState(0);
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const known = useRef<Set<string>>(new Set());

  const fail = useCallback(
    (cause: unknown): void => {
      if (isSessionExpired(cause)) setExpired(true);
      else setError(dictionary.common.error);
    },
    [dictionary.common.error],
  );

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setExpired(false);
    try {
      const next = await clientApi<TodaysDrillsReading>(`/v1/drills/today${query({ packId })}`);

      // `lang` on the learner's sentences wants the skill's language; a skill not yet known is asked once.
      const unknown = [...new Set(next.items.map((item) => item.category.packId))].filter((id) => !known.current.has(id));
      const fetched = await Promise.all(
        unknown.map(async (id) => {
          known.current.add(id);
          try {
            return [id, (await clientApi<{ pack: Pack }>(`/v1/packs/${encodeURIComponent(id)}`)).pack.contentLanguage] as const;
          } catch {
            return null;
          }
        }),
      );
      if (fetched.length > 0) {
        setLanguages((previous) => ({
          ...previous,
          ...Object.fromEntries(fetched.filter((entry): entry is readonly [string, string] => entry !== null)),
        }));
      }

      // Only an empty page needs to know whether drills are coming.
      if (next.items.length === 0) {
        try {
          const { categories } = await clientApi<{ categories: FineCategoryReading[] }>(
            `/v1/error-log/categories${query({ packId })}`,
          );
          setNeedingWork(categories.filter((entry) => entry.status === 'open' || entry.status === 'practising').length);
        } catch (cause) {
          if (isSessionExpired(cause)) throw cause;
          setNeedingWork(0);
        }
      }

      setReading(next);
      setWithdrawn(new Set());
      setIndex(0);
    } catch (cause) {
      fail(cause);
    } finally {
      setLoading(false);
    }
  }, [packId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = reading?.items ?? [];
  const current: TodaysDrill | undefined = items[index];

  const advance = (): void => {
    if (index + 1 < items.length) setIndex((value) => value + 1);
    else void load();
  };

  const empty = emptyState({ answeredNow, categoriesNeedingWork: needingWork });

  return (
    <PageShell tab title={t.title} subtitle={t.intro}>
      {expired ? (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="text-sm text-destructive">{dictionary.common.sessionExpired}</p>
          <Button
            size="sm"
            onClick={() => {
              const here = window.location.pathname + window.location.search;
              window.location.assign(`/login?next=${encodeURIComponent(here)}`);
            }}
          >
            {dictionary.common.signInAgain}
          </Button>
        </div>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="text-sm text-muted-foreground">{dictionary.common.loading}</p>
      ) : reading && current ? (
        <Card>
          <CardContent className="pt-5">
            <DrillCard
              // A new drill is a new card: its own answer, its own verdict.
              key={current.drillItemId}
              drill={current}
              {...roundCounts({
                listed: items.length,
                index,
                withdrawn: withdrawn.size,
                shownWithdrawn: withdrawn.has(current.drillItemId),
              })}
              more={Math.max(0, reading.due - items.length)}
              contentLanguage={languages[current.category.packId]}
              dictionary={dictionary}
              onAnswered={() => setAnsweredNow((value) => value + 1)}
              // Out of the round at once: the count follows, and the page moves on when the learner does.
              onWithdrawn={() => setWithdrawn((previous) => new Set(previous).add(current.drillItemId))}
              onNext={advance}
              onFail={fail}
            />
          </CardContent>
        </Card>
      ) : reading ? (
        <Card>
          <CardContent className="pt-5" role="status">
            {empty === 'finished' ? (
              <>
                <p className="text-sm font-medium">{t.finishedTitle}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t.finished}</p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium">{t.emptyTitle}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {empty === 'on-their-way'
                    ? needingWork === 1
                      ? t.emptyOnTheirWayOne
                      : t.emptyOnTheirWay.replace('{n}', String(needingWork))
                    : t.emptyNoneComing}
                </p>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}
    </PageShell>
  );
}

interface CardProps {
  drill: TodaysDrill;
  position: number;
  total: number;
  left: number;
  /** How many more were due than the page offers. */
  more: number;
  contentLanguage?: string;
  dictionary: Dictionary;
  onAnswered: () => void;
  onWithdrawn: () => void;
  onNext: () => void;
  onFail: (cause: unknown) => void;
}

function DrillCard({
  drill,
  position,
  total,
  left,
  more,
  contentLanguage,
  dictionary,
  onAnswered,
  onWithdrawn,
  onNext,
  onFail,
}: CardProps) {
  const t = dictionary.fixDrills;
  const { prompt } = drill;
  const form = prompt.form;
  const ids = useId();
  const promptId = `${ids}-prompt`;

  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [bank, setBank] = useState<Chunk[]>(() => (prompt.bank ?? []).map((word, key) => ({ key, text: word })));
  const [built, setBuilt] = useState<Chunk[]>([]);
  const [result, setResult] = useState<FixAttemptResult | null>(null);
  const [sending, setSending] = useState(false);
  // Marking the key wrong: the form, what is typed in it (kept when a call fails), and where it stands.
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState('');
  const [disputeSending, setDisputeSending] = useState(false);
  const [disputeFailed, setDisputeFailed] = useState(false);
  const [withdrawnHere, setWithdrawnHere] = useState(false);
  const reasonRef = useRef<HTMLInputElement>(null);
  const disputeButtonRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  // The learner lands in the box when there is one.
  useEffect(() => {
    (fieldRef.current ?? areaRef.current)?.focus();
  }, []);

  const options = prompt.options ?? [];
  const answer = { text, chosen, built: built.map((chunk) => chunk.text) };
  const ready = canCheck(form, answer);

  const check = async (): Promise<void> => {
    if (result || sending || !ready) return;
    setSending(true);
    try {
      const outcome = await clientApi<FixAttemptResult>(`/v1/drills/${drill.drillItemId}/attempts`, {
        method: 'POST',
        body: { stage: drill.stage, given: givenFor(form, answer) },
      });
      setResult(outcome);
      onAnswered();
    } catch (cause) {
      onFail(cause);
    } finally {
      setSending(false);
    }
  };

  const openDispute = (): void => {
    if (!result || withdrawnHere) return;
    setDisputing(true);
    setDisputeFailed(false);
  };

  const closeDispute = (): void => {
    setDisputing(false);
    setDisputeFailed(false);
    // Back to the button that opened it, so the keyboard does not lose its place.
    requestAnimationFrame(() => disputeButtonRef.current?.focus());
  };

  const dispute = async (): Promise<void> => {
    if (!result || disputeSending || !reasonReady(reason)) return;
    setDisputeSending(true);
    setDisputeFailed(false);
    try {
      await clientApi(`/v1/drills/${drill.drillItemId}/dispute`, { method: 'POST', body: { reason: reason.trim() } });
      setWithdrawnHere(true);
      setDisputing(false);
      onWithdrawn();
      // The outcome is announced in the live region; focus goes to the way on.
      requestAnimationFrame(() => nextRef.current?.focus());
    } catch (cause) {
      // Nothing typed is lost: the form stays open with its reason, and says so.
      if (isSessionExpired(cause)) onFail(cause);
      setDisputeFailed(true);
    } finally {
      setDisputeSending(false);
    }
  };

  const onReasonKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDispute();
      return;
    }
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void dispute();
  };

  useEffect(() => {
    if (disputing) reasonRef.current?.focus();
  }, [disputing]);

  const take = (chunk: Chunk): void => {
    if (result) return;
    setBank((chunks) => chunks.filter((entry) => entry.key !== chunk.key));
    setBuilt((chunks) => [...chunks, chunk]);
  };

  const putBack = (chunk: Chunk): void => {
    if (result) return;
    setBuilt((chunks) => chunks.filter((entry) => entry.key !== chunk.key));
    setBank((chunks) => [...chunks, chunk].sort((a, b) => a.key - b.key));
  };

  const undo = (): void => {
    const last = built[built.length - 1];
    if (last) putBack(last);
  };

  const clear = (): void => {
    if (result) return;
    setBank((prompt.bank ?? []).map((word, key) => ({ key, text: word })));
    setBuilt([]);
  };

  // --- the keyboard ---------------------------------------------------------

  const context: FixKeyContext = {
    form,
    phase: result ? 'graded' : 'answering',
    canCheck: ready,
    choices: form === 'order' ? bank.length : options.length,
    built: built.length,
    canDispute: result !== null && !withdrawnHere && !disputing,
  };

  const perform = (action: FixAction): void => {
    switch (action.type) {
      case 'check':
        return void check();
      case 'next':
        return onNext();
      case 'dispute':
        return openDispute();
      case 'undo':
        return undo();
      case 'clear':
        return clear();
      case 'pick': {
        if (form === 'order') {
          const chunk = bank[action.index];
          if (chunk) take(chunk);
        } else {
          const option = options[action.index];
          if (option !== undefined) setChosen(option);
        }
      }
    }
  };

  // Read through a ref, so the listener is bound once per card and still sees this render's state.
  const latest = useRef({ context, perform });
  latest.current = { context, perform };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = keyAction(event, latest.current.context);
      if (!action) return;
      event.preventDefault();
      latest.current.perform(action);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // A text box submits on Enter itself; the document listener leaves typing alone.
  const onFieldKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void check();
  };

  // --- render ---------------------------------------------------------------

  const gap = form === 'gap' ? splitAtGap(prompt.prompt) : null;
  const line = result ? verdictLine(result) : null;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <span className="tabular-nums">{t.position.replace('{n}', String(position)).replace('{total}', String(total))}</span>
          {' · '}
          <span className="tabular-nums">{left === 0 ? t.lastOne : t.left.replace('{n}', String(left))}</span>
          {more > 0 ? (
            <>
              {' · '}
              <span className="tabular-nums">{t.moreDue.replace('{n}', String(more))}</span>
            </>
          ) : null}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Pill>{t[FORM_LABEL[form]]}</Pill>
        </div>
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        {t.category}: {drill.category.name}
      </p>

      {form === 'rewrite' ? (
        <>
          <p className="mt-4 text-xs text-muted-foreground">{t.rewriteWrong}</p>
          <p id={promptId} className="mt-1 text-lg font-medium" lang={contentLanguage}>
            {prompt.prompt}
          </p>
        </>
      ) : form === 'order' ? (
        <>
          <p className="mt-4 text-xs text-muted-foreground">{t.orderPrompt}</p>
          <p id={promptId} className="mt-1 text-lg font-medium">
            {prompt.prompt}
          </p>
        </>
      ) : (
        <p id={promptId} className="mt-4 text-lg font-medium" lang={contentLanguage}>
          {gap ? (
            <>
              {gap.before}
              <span aria-hidden className="mx-1 inline-block min-w-12 border-b-2 border-foreground align-baseline">
                &nbsp;
              </span>
              <span className="sr-only">{t.blank}</span>
              {gap.after}
            </>
          ) : (
            prompt.prompt
          )}
        </p>
      )}

      {form === 'gap' ? (
        <div className="mt-4">
          <label htmlFor={`${ids}-gap`} className="text-xs text-muted-foreground">
            {t.gapLabel}
          </label>
          <Input
            id={`${ids}-gap`}
            ref={fieldRef}
            className="mt-1 text-base"
            lang={contentLanguage}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={text}
            readOnly={result !== null}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onFieldKeyDown}
            aria-describedby={promptId}
            aria-keyshortcuts="Enter"
          />
        </div>
      ) : null}

      {form === 'rewrite' ? (
        <div className="mt-4">
          <label htmlFor={`${ids}-rewrite`} className="text-xs text-muted-foreground">
            {t.rewriteLabel}
          </label>
          <Textarea
            id={`${ids}-rewrite`}
            ref={areaRef}
            className="mt-1 text-base"
            lang={contentLanguage}
            rows={2}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={text}
            readOnly={result !== null}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onFieldKeyDown}
            aria-describedby={promptId}
            aria-keyshortcuts="Enter"
          />
        </div>
      ) : null}

      {form === 'choose' ? (
        <OptionList
          options={options.map((option) => ({ ref: option, text: option }))}
          chosen={chosen === null ? [] : [chosen]}
          multiple={false}
          disabled={result !== null}
          legend={`${t.chooseLegend}: ${prompt.prompt}`}
          lang={contentLanguage}
          stateFor={result ? (option) => optionVerdict(option, result.expected, chosen) : undefined}
          onToggle={setChosen}
        />
      ) : null}

      {form === 'order' ? (
        <>
          <p className="mt-5 text-xs text-muted-foreground" id={`${ids}-built`}>
            {t.yourOrder}
          </p>
          <div
            role="group"
            aria-labelledby={`${ids}-built`}
            className="mt-2 flex min-h-14 flex-wrap items-start gap-2 rounded-md border border-dashed border-border p-2"
          >
            {built.length === 0 ? (
              <span className="px-1 py-1 text-sm text-muted-foreground">{t.tapWords}</span>
            ) : (
              built.map((chunk, position) => {
                const mark = result?.marks?.[position];
                return (
                  <button
                    key={chunk.key}
                    type="button"
                    lang={contentLanguage}
                    disabled={result !== null}
                    onClick={() => putBack(chunk)}
                    title={t.putBack.replace('{word}', chunk.text)}
                    className={cn(
                      'rounded-md border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      mark === undefined
                        ? 'border-border bg-background enabled:hover:bg-muted'
                        : mark
                          ? 'border-success/50 bg-success/10 text-success'
                          : 'border-destructive/50 bg-destructive/10 text-destructive',
                    )}
                  >
                    {chunk.text}
                    {mark !== undefined ? <span aria-hidden>{mark ? ' ✓' : ' ✗'}</span> : null}
                  </button>
                );
              })
            )}
          </div>

          {bank.length > 0 ? (
            <div role="group" aria-label={t.wordsLegend} className="mt-4 flex flex-wrap gap-2">
              {bank.map((chunk, position) => (
                <button
                  key={chunk.key}
                  type="button"
                  lang={contentLanguage}
                  disabled={result !== null}
                  onClick={() => take(chunk)}
                  title={t.pickWord.replace('{word}', chunk.text)}
                  aria-keyshortcuts={position < 9 ? String(position + 1) : undefined}
                  className="rounded-md border border-border px-3 py-1.5 text-sm transition-colors enabled:hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                >
                  {chunk.text}
                  {position < 9 ? <Kbd>{String(position + 1)}</Kbd> : null}
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {!result ? (
        <>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button onClick={() => void check()} disabled={!ready || sending} aria-keyshortcuts="Enter">
              {dictionary.fixDrills.check}
              <Kbd>{FIX_SHORTCUTS.check.badge}</Kbd>
            </Button>
            {form === 'order' ? (
              <>
                <Button variant="outline" onClick={undo} disabled={built.length === 0} aria-keyshortcuts="Backspace U">
                  <Undo2 className="h-4 w-4" /> {t.undo}
                  <Kbd>{FIX_SHORTCUTS.undo.badge}</Kbd>
                </Button>
                <Button variant="ghost" onClick={clear} disabled={built.length === 0} aria-keyshortcuts="C">
                  <Eraser className="h-4 w-4" /> {t.clear}
                  <Kbd>{FIX_SHORTCUTS.clear.badge}</Kbd>
                </Button>
              </>
            ) : null}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {t.keys}: {t.keysEnter}
            {form === 'choose' || form === 'order' ? ` · ${t.keysPick}` : ''}
            {form === 'order' ? ` · ${t.keysUndo} · ${t.keysClear}` : ''}
          </p>
        </>
      ) : null}

      {/* Always in the page, so that what lands in it is read out: the verdict, the key, the why. */}
      <div role="status" aria-live="polite" className={result ? 'mt-5 space-y-3 border-t border-border pt-4' : undefined}>
        {result && line ? (
          <>
            {line.kind === 'right' ? (
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <Check className="h-4 w-4" aria-hidden />
                {t.right}
              </p>
            ) : (
              <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                <X className="h-4 w-4" aria-hidden />
                {line.kind === 'wrong-order'
                  ? t.wrongOrder.replace('{n}', String(line.inPlace)).replace('{total}', String(line.total))
                  : t.wrong}
              </p>
            )}

            <div>
              <p className="text-xs text-muted-foreground">{t.theKey}</p>
              <p className="text-base" lang={contentLanguage}>
                {result.expected}
              </p>
            </div>

            {!result.correct && result.acceptedAlso?.length ? (
              <p className="text-sm text-muted-foreground">
                {t.alsoAccepted}: <span lang={contentLanguage}>{result.acceptedAlso.join(' · ')}</span>
              </p>
            ) : null}

            {result.explanation ? (
              <div>
                <p className="text-xs text-muted-foreground">{t.why}</p>
                <p className="text-sm">{result.explanation}</p>
              </div>
            ) : null}

            {result.source ? (
              <div className="text-sm text-muted-foreground">
                <p className="text-xs">{t.fromYourWriting}</p>
                <p>
                  {t.wasWritten}: <span lang={contentLanguage}>{result.source.original}</span>
                </p>
                <p>
                  {t.shouldBe}: <span lang={contentLanguage}>{result.source.corrected}</span>
                </p>
              </div>
            ) : null}

            {withdrawnHere ? <p className="text-sm font-medium">{t.withdrawn}</p> : null}
          </>
        ) : null}
      </div>

      {result && disputing ? (
        <div className="mt-4 space-y-2 rounded-md border border-border p-3">
          <label htmlFor={`${ids}-reason`} className="text-sm font-medium">
            {t.disputeLabel}
          </label>
          <Input
            id={`${ids}-reason`}
            ref={reasonRef}
            value={reason}
            maxLength={DISPUTE_REASON_MAX}
            autoComplete="off"
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={onReasonKeyDown}
            aria-describedby={`${ids}-reason-hint${disputeFailed ? ` ${ids}-reason-error` : ''}`}
            aria-invalid={disputeFailed || undefined}
          />
          <p id={`${ids}-reason-hint`} className="text-xs text-muted-foreground">
            {t.disputeHint}
          </p>
          {disputeFailed ? (
            <p id={`${ids}-reason-error`} className="text-sm text-destructive" role="alert">
              {t.disputeFailed}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void dispute()} disabled={!reasonReady(reason) || disputeSending} aria-keyshortcuts="Enter">
              {disputeSending ? t.disputeWorking : t.disputeSubmit}
            </Button>
            <Button variant="ghost" onClick={closeDispute} aria-keyshortcuts="Escape">
              {t.disputeCancel}
            </Button>
          </div>
        </div>
      ) : null}

      {result ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button ref={nextRef} onClick={onNext} autoFocus aria-keyshortcuts="N Enter">
            {t.next} <ArrowRight className="h-4 w-4" />
            <Kbd>{FIX_SHORTCUTS.next.badge}</Kbd>
          </Button>
          {!withdrawnHere ? (
            <Button ref={disputeButtonRef} variant="ghost" onClick={openDispute} aria-expanded={disputing} aria-keyshortcuts="D">
              <Flag className="h-4 w-4" /> {t.dispute}
              <Kbd>{FIX_SHORTCUTS.dispute.badge}</Kbd>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
