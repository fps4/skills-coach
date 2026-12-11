/**
 * One listening text (US-0026, ADR-0017): the player, the questions, and the text when the learner asks.
 *
 * The text is for the ear, so this page never asks the api for it: `GET /reading/:id` withholds it, and the
 * player asks again with `?show=true` when the learner presses the button. A text whose audio has not arrived
 * is a `409` there, and this page says so and offers neither player nor questions, which could not work yet.
 * An article that is not for listening belongs to the reading page and is sent there.
 */

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft, Clock, Hourglass } from 'lucide-react';

import { PageShell } from '@/components/atoms';
import { Card, CardContent } from '@/components/ui/card';
import { ListeningPlayer } from '@/components/listening-player';
import { ListeningQuestions } from '@/components/listening-questions';
import { ApiError, api } from '@/lib/api';
import { answeredQuestions, dueQuestions, questionsPath } from '@/lib/listening';
import { getDictionary } from '@/i18n/dictionaries';
import type { Article, DeckPage } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function ListeningTextPage({ params }: { params: Promise<{ articleId: string }> }) {
  const { articleId } = await params;
  const dictionary = getDictionary();
  const t = dictionary.listening;

  // An article is `${packId}.r…`, so its list is known without asking for it (`lib/pack-scope.ts`).
  const packId = articleId.split('.')[0] ?? '';
  const list = `/listening?packId=${encodeURIComponent(packId)}`;
  const back = (
    <Link
      href={list}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t.backToList}
    </Link>
  );

  let article: Article;
  try {
    article = (await api<{ article: Article }>(`/api/v1/reading/${encodeURIComponent(articleId)}`)).article;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 409) {
      return (
        <PageShell title={t.title} back={back}>
          <Card>
            <CardContent className="flex items-start gap-3 p-6">
              <Hourglass className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div role="status" className="space-y-1">
                <p className="font-medium">{t.pagePreparing}</p>
                <p className="text-sm text-muted-foreground">{t.pagePreparingHint}</p>
              </div>
            </CardContent>
          </Card>
        </PageShell>
      );
    }
    if (cause instanceof ApiError && cause.status === 404) notFound();
    throw cause;
  }

  // A text to read is read where reading is.
  if (article.mode !== 'listen') redirect(`/reading/${encodeURIComponent(articleId)}`);

  const itemIds = article.listening?.itemIds ?? [];
  const dealt = article.listening
    ? await api<DeckPage>(questionsPath(article.listening.blockId)).then(
        (page) => page.items,
        () => null,
      )
    : [];

  return (
    <PageShell
      title={<span lang={article.language}>{article.title}</span>}
      back={back}
      subtitle={
        article.estimatedMinutes ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {t.minutes.replace('{n}', String(article.estimatedMinutes))}
          </span>
        ) : undefined
      }
    >
      <ListeningPlayer articleId={article.articleId} title={article.title} language={article.language} dictionary={dictionary} />

      {dealt === null ? (
        <p className="text-sm text-destructive" role="alert">
          {t.questionsFailed}
        </p>
      ) : (
        <ListeningQuestions
          questions={dueQuestions(itemIds, dealt)}
          total={itemIds.length}
          answeredBefore={answeredQuestions(itemIds, dealt)}
          contentLanguage={article.language}
          dictionary={dictionary}
        />
      )}
    </PageShell>
  );
}
