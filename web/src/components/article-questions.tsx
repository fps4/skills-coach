'use client';

/**
 * The questions under an article, the learner's answers to them, and what became of them
 * (ADR-0035 §1, §11).
 *
 * Two halves in one place so the learner answers where they read and reads the correction there too.
 * The form keeps a draft in `localStorage`, per article: losing a paragraph of carefully written Dutch
 * to a stray reload is the kind of thing that stops someone coming back tomorrow. Below it, every
 * hand-in the learner has made, each saying where it stands — waiting, late, held for the weekly
 * limit, corrected, or corrected with nothing to change (`handInState`, which is where the rule
 * lives). While any hand-in still waits the page looks again every half minute, so the correction
 * shows up without a reload; the status line is a live region, so a change is announced.
 *
 * The clock the page reasons with starts as the server's, so the first render on the server and in
 * the browser agree, and ticks on after that.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronRight, Clock, Send } from 'lucide-react';

import { CorrectionView } from './correction-view';
import { Recorder } from './recorder';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Textarea } from '@/components/ui/input';
import { ApiError, clientApi, isSessionExpired } from '@/lib/api-client';
import { formatDate } from '@/lib/text';
import { handInState, isAwaiting, type HandInState } from '@/lib/written-answers';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ArticleQuestion, HandIn, Pack } from '@/lib/types';

/** How often the page asks the clock, and the server, whether a correction has come. */
const LOOK_AGAIN_MS = 30_000;

interface Props {
  articleId: string;
  questions: ArticleQuestion[];
  handIns: HandIn[];
  /** The skill's error families and the fine categories under them; empty until something is corrected. */
  categories: Pack['errorCategories'];
  /** The language the text is in, and the answers are written in. */
  contentLanguage: string;
  /** The server's clock when it rendered the page, in epoch milliseconds. */
  renderedAt: number;
  dictionary: Dictionary;
}

/**
 * A question can also be answered by speaking: the recorder is under a disclosure, so the page asks
 * for nothing and says nothing of a microphone until the learner opens it (US-0024).
 */
function SpokenAnswer({
  articleId,
  question,
  contentLanguage,
  dictionary,
}: {
  articleId: string;
  question: ArticleQuestion;
  contentLanguage: string;
  dictionary: Dictionary;
}) {
  const [open, setOpen] = useState(false);
  const panelId = `speak-${question.id}`;
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        {open ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
        {dictionary.recorder.entry}
      </button>
      <div id={panelId}>
        {open ? (
          <Recorder
            prompt={{ kind: 'article', articleId, questionId: question.id }}
            label={question.prompt}
            contentLanguage={contentLanguage}
            dictionary={dictionary}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ArticleQuestions({ articleId, questions, handIns, categories, contentLanguage, renderedAt, dictionary }: Props) {
  const t = dictionary.reading;
  const router = useRouter();
  const draftKey = useMemo(() => `sc.draft.article.${articleId}`, [articleId]);

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(renderedAt);
  const restored = useRef(false);

  // Restore a draft on mount only — after that the component owns the state.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(draftKey);
      if (stored) setAnswers(JSON.parse(stored) as Record<string, string>);
    } catch {
      // A corrupt draft is not worth surfacing; the learner simply starts fresh.
    }
    restored.current = true;
  }, [draftKey]);

  useEffect(() => {
    // Saving before the draft was read back would overwrite it with nothing.
    if (!restored.current) return;
    const handle = window.setTimeout(() => {
      try {
        window.localStorage.setItem(draftKey, JSON.stringify(answers));
      } catch {
        // Storage full or blocked: the draft is a convenience, not the answer.
      }
    }, 400);
    return () => window.clearTimeout(handle);
  }, [answers, draftKey]);

  const awaiting = handIns.some(isAwaiting);
  useEffect(() => {
    if (!awaiting) return;
    const handle = window.setInterval(() => {
      setNow(Date.now());
      router.refresh();
    }, LOOK_AGAIN_MS);
    return () => window.clearInterval(handle);
  }, [awaiting, router]);

  const submit = async (): Promise<void> => {
    const given = questions
      .map((question) => ({ questionId: question.id, text: (answers[question.id] ?? '').trim() }))
      .filter((answer) => answer.text.length > 0);

    if (given.length === 0) {
      setError(t.nothingToHandIn);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await clientApi(`/v1/reading/${articleId}/answers`, { method: 'POST', body: { answers: given } });
      window.localStorage.removeItem(draftKey);
      setAnswers({});
      router.refresh();
    } catch (cause) {
      setError(
        isSessionExpired(cause)
          ? dictionary.common.sessionExpired
          : cause instanceof ApiError
            ? cause.message
            : dictionary.common.error,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const promptOf = (ref: string): string => questions.find((question) => question.id === ref)?.prompt ?? ref;

  const statusText = (state: HandInState): { title: string; hint?: string } => {
    switch (state) {
      case 'waiting':
        return { title: t.waiting, hint: t.waitingHint };
      case 'late':
        return { title: t.late, hint: t.lateHint };
      case 'weekly-limit':
        return { title: t.weeklyLimit, hint: t.weeklyLimitHint };
      case 'clean':
        return { title: t.clean };
      case 'corrected':
        return { title: t.corrected };
    }
  };

  return (
    <section aria-labelledby="questions-title" className="space-y-4 border-t border-border pt-5">
      <div>
        <h2 id="questions-title" className="text-lg font-semibold tracking-tight">
          {t.questionsTitle}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.questionsHint}</p>
      </div>

      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {questions.map((question) => (
          <div key={question.id}>
            <label htmlFor={`answer-${question.id}`} className="block text-sm font-medium" lang={contentLanguage}>
              {question.prompt}
            </label>
            {question.minWords ? (
              <p id={`hint-${question.id}`} className="mt-0.5 text-xs text-muted-foreground">
                {t.minWords.replace('{n}', String(question.minWords))}
              </p>
            ) : null}
            <Textarea
              id={`answer-${question.id}`}
              className="mt-2"
              rows={4}
              lang={contentLanguage}
              aria-describedby={question.minWords ? `hint-${question.id}` : undefined}
              value={answers[question.id] ?? ''}
              onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}
            />
            <SpokenAnswer articleId={articleId} question={question} contentLanguage={contentLanguage} dictionary={dictionary} />
          </div>
        ))}

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <Button type="submit" disabled={submitting}>
          <Send className="h-4 w-4" />
          {submitting ? t.handingIn : t.handIn}
        </Button>
      </form>

      {handIns.length > 0 ? (
        <div className="space-y-3 pt-2">
          <h3 className="text-base font-semibold tracking-tight">{t.handedInTitle}</h3>
          {handIns.map((handIn) => {
            const state = handInState(handIn, now);
            const status = statusText(state);
            const { submission, correction } = handIn;
            return (
              <Card key={submission.submissionId} className={correction ? undefined : 'border-primary/40'}>
                <CardContent className="space-y-4 pt-5">
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t.handedInOn} {formatDate(submission.createdAt)}
                    </p>
                    <div role="status" className="mt-1">
                      <p
                        className={
                          state === 'clean'
                            ? 'flex items-center gap-1.5 text-sm font-medium text-success'
                            : 'flex items-center gap-1.5 text-sm font-medium text-primary'
                        }
                      >
                        {correction ? null : <Clock className="h-4 w-4" aria-hidden="true" />}
                        {status.title}
                      </p>
                      {status.hint ? <p className="mt-1 text-sm text-muted-foreground">{status.hint}</p> : null}
                    </div>
                  </div>

                  <dl className="space-y-3">
                    {submission.answers.map((answer) => (
                      <div key={answer.ref}>
                        <dt className="text-sm text-muted-foreground" lang={contentLanguage}>
                          {promptOf(answer.ref)}
                        </dt>
                        <dd className="mt-1 whitespace-pre-wrap text-sm" lang={contentLanguage}>
                          {answer.text}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {correction && correction.items.length > 0 ? (
                    <ul className="space-y-5 border-t border-border pt-4">
                      {correction.items.map((item, index) => (
                        <li key={index} className="border-b border-border/60 pb-4 last:border-0 last:pb-0">
                          <CorrectionView
                            item={item}
                            categories={categories}
                            contentLanguage={contentLanguage}
                            dictionary={dictionary}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {correction?.note ? (
                    <p className="border-t border-border pt-4 text-sm">
                      <span className="font-medium">{t.note}: </span>
                      {correction.note}
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
