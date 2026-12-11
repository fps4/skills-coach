'use client';

/**
 * The questions of a listening text, answered one at a time, the key and why after each (US-0026, AC-3).
 *
 * They are the learner's own `mcq` drills, so an answer is posted to `/drills/:id/attempts` and graded
 * there by the key: the page learns which option is right only after the learner has committed to one
 * (ADR-0014), and a wrong answer is written to the error log by the code that writes it for any keyed
 * answer. What the page decides is what to say, and it says it in words — right or not right, what was
 * chosen and what the key is — beside the marks on the options, never by colour alone.
 *
 * What it is handed is what the drills still deal; a question cleared (two right in a row) is not dealt
 * again, and counts as answered (`lib/listening.ts`). The count is a live region, so a change is read out.
 */

import { useState } from 'react';
import { ArrowRight, Check, RotateCcw, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { OptionList, QuestionStrip, type OptionState, type QuestionMark } from '@/components/ui/option-list';
import { ApiError, clientApi, isSessionExpired } from '@/lib/api-client';
import { questionsLine } from '@/lib/listening';
import type { Dictionary } from '@/i18n/dictionaries';
import type { DueItem, McqAttemptResult } from '@/lib/types';

interface Props {
  /** The questions the drills still deal, in the order the text carries them. */
  questions: DueItem[];
  /** Every question the text carries. */
  total: number;
  /** The ids of those answered before this visit. */
  answeredBefore: string[];
  /** The language the text and its questions are in. */
  contentLanguage: string;
  dictionary: Dictionary;
}

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));

export function ListeningQuestions({ questions, total, answeredBefore, contentLanguage, dictionary }: Props) {
  const t = dictionary.listening;

  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<string[]>([]);
  const [result, setResult] = useState<McqAttemptResult | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, boolean>>({});
  const [answered, setAnswered] = useState<string[]>(answeredBefore);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const countLine = questionsLine({ many: t.answered, one: t.answeredOne }, answered.length, total);
  const count = (
    <p role="status" className="text-sm text-muted-foreground">
      {countLine}
    </p>
  );

  if (questions.length === 0) {
    return (
      <section aria-labelledby="listening-questions-title" className="space-y-3 border-t border-border pt-5">
        <h2 id="listening-questions-title" className="text-lg font-semibold tracking-tight">
          {t.questionsTitle}
        </h2>
        {count}
        <p className="text-sm">{total > 0 && answered.length >= total ? t.allCleared : t.noQuestions}</p>
      </section>
    );
  }

  const current = questions[index];
  const prompt = current?.prompt.kind === 'mcq' ? current.prompt : null;

  const marks: QuestionMark[] = questions.map((question) => {
    const verdict = verdicts[question.drillItemId];
    return verdict === undefined ? undefined : verdict ? 'correct' : 'wrong';
  });

  const toggle = (ref: string): void => {
    if (!prompt || result) return;
    setChosen((previous) =>
      prompt.multiple ? (previous.includes(ref) ? previous.filter((entry) => entry !== ref) : [...previous, ref]) : [ref],
    );
  };

  const check = async (): Promise<void> => {
    if (!current || !prompt || chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await clientApi<McqAttemptResult>(`/v1/drills/${encodeURIComponent(current.drillItemId)}/attempts`, {
        method: 'POST',
        body: { stage: 1, given: chosen },
      });
      setResult(outcome);
      setVerdicts((previous) => ({ ...previous, [current.drillItemId]: outcome.correct }));
      setAnswered((previous) => (previous.includes(current.drillItemId) ? previous : [...previous, current.drillItemId]));
    } catch (cause) {
      setError(
        isSessionExpired(cause)
          ? dictionary.common.sessionExpired
          : cause instanceof ApiError
            ? cause.message
            : dictionary.common.error,
      );
    } finally {
      setBusy(false);
    }
  };

  const advance = (): void => {
    setResult(null);
    setChosen([]);
    setError(null);
    if (index + 1 >= questions.length) setFinished(true);
    else setIndex(index + 1);
  };

  const again = (): void => {
    setVerdicts({});
    setFinished(false);
    setIndex(0);
    setResult(null);
    setChosen([]);
  };

  const stateFor = (ref: string): OptionState => {
    if (!result) return undefined;
    const isKey = result.correctRefs.includes(ref);
    const picked = chosen.includes(ref);
    if (isKey && picked) return 'correct';
    if (isKey) return 'missed';
    if (picked) return 'wrong';
    return undefined;
  };

  const textOf = (ref: string): string => prompt?.options.find((option) => option.ref === ref)?.text ?? ref;

  if (finished) {
    const right = Object.values(verdicts).filter(Boolean).length;
    const asked = Object.keys(verdicts).length;
    return (
      <section aria-labelledby="listening-questions-title" className="space-y-3 border-t border-border pt-5">
        <h2 id="listening-questions-title" className="text-lg font-semibold tracking-tight">
          {t.questionsTitle}
        </h2>
        {count}
        <div role="status" className="space-y-1">
          <p className="font-medium">{t.doneTitle}</p>
          <p className="text-sm text-muted-foreground">
            {fill(asked === 1 ? t.doneScoreOne : t.doneScore, { right, total: asked })}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={again}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          {t.again}
        </Button>
      </section>
    );
  }

  if (!current || !prompt) return null;

  const last = index + 1 >= questions.length;

  return (
    <section aria-labelledby="listening-questions-title" className="space-y-4 border-t border-border pt-5">
      <div>
        <h2 id="listening-questions-title" className="text-lg font-semibold tracking-tight">
          {t.questionsTitle}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.questionsHint}</p>
      </div>
      {count}

      <Card>
        <CardContent className="space-y-3 pt-5">
          <QuestionStrip marks={marks} current={index} label={fill(t.questionOf, { n: index + 1, total: questions.length })} />
          <h3 className="text-sm font-medium text-muted-foreground">
            {fill(t.questionOf, { n: index + 1, total: questions.length })}
          </h3>
          <p className="max-w-prose font-medium leading-relaxed" lang={contentLanguage}>
            {prompt.prompt}
          </p>

          <OptionList
            options={prompt.options}
            chosen={chosen}
            multiple={prompt.multiple}
            disabled={result !== null || busy}
            legend={prompt.multiple ? fill(t.chooseN, { n: prompt.choose }) : t.chooseOne}
            lang={contentLanguage}
            stateFor={stateFor}
            onToggle={toggle}
          />

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          {result ? (
            <div className="mt-5 space-y-3 border-t border-border pt-4">
              <div role="status" className="space-y-1.5">
                {result.correct ? (
                  <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {t.right}
                  </p>
                ) : (
                  <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                    <X className="h-4 w-4" aria-hidden="true" />
                    {t.wrong}
                  </p>
                )}
                <p className="text-sm" lang={contentLanguage}>
                  <span className="text-muted-foreground">{t.yourAnswer}: </span>
                  {chosen.map(textOf).join(' · ')}
                </p>
                <p className="text-sm" lang={contentLanguage}>
                  <span className="text-muted-foreground">{t.theKey}: </span>
                  {result.correctRefs.map(textOf).join(' · ')}
                </p>
              </div>

              {result.explanation ? (
                <div>
                  <p className="text-xs text-muted-foreground">{t.why}</p>
                  <p className="max-w-prose leading-relaxed" lang={contentLanguage}>
                    {result.explanation}
                  </p>
                </div>
              ) : null}

              {result.distractors?.length ? (
                <div>
                  <p className="text-xs text-muted-foreground">{t.whyWrong}</p>
                  <ul className="mt-1 space-y-1 text-sm text-muted-foreground" lang={contentLanguage}>
                    {result.distractors.map((entry) => (
                      <li key={entry.ref}>{entry.why}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {result.sourceRefs?.length ? (
                <p className="text-xs text-muted-foreground">
                  {t.sources}:{' '}
                  {result.sourceRefs.map((href, position) => (
                    <span key={href}>
                      {position > 0 ? ' · ' : ''}
                      {/^https?:\/\//.test(href) ? (
                        <a href={href} target="_blank" rel="noreferrer noopener" className="underline hover:text-foreground">
                          {href.replace(/^https?:\/\//, '').slice(0, 60)}
                        </a>
                      ) : (
                        href
                      )}
                    </span>
                  ))}
                </p>
              ) : null}

              <Button type="button" onClick={advance} autoFocus>
                {last ? t.finishQuestions : t.nextQuestion} <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <Button type="button" onClick={() => void check()} disabled={busy || chosen.length === 0}>
              {busy ? t.checking : t.check}
            </Button>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
