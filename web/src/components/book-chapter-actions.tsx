'use client';

/**
 * What a learner does to one chapter on a book's page (US-0031): say it is the one they are on, and
 * add its words to the deck. Marking it done is the article's own read toggle.
 *
 * Both are one call and one answer in words. Nothing is guessed on the learner's behalf — the chapter
 * is current because they said so, and the words are requested when they ask.
 */

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ListPlus, MapPin } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { clientApi, isSessionExpired } from '@/lib/api-client';
import { wordsOutcome } from '@/lib/books';
import type { Dictionary } from '@/i18n/dictionaries';
import type { ChapterWordsResult } from '@/lib/types';

export function MakeCurrentButton({
  packId,
  book,
  articleId,
  title,
  dictionary,
}: {
  packId: string;
  book: string;
  articleId: string;
  /** The chapter's title, so a screen reader hears which chapter each button is for. */
  title: string;
  dictionary: Dictionary;
}) {
  const t = dictionary.books;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await clientApi(`/v1/packs/${encodeURIComponent(packId)}/books/${encodeURIComponent(book)}/current`, {
        method: 'PUT',
        body: { articleId },
      });
      // The page is a server component: the new current chapter comes from the api, not from here.
      startTransition(() => router.refresh());
    } catch (failure) {
      setError(isSessionExpired(failure) ? dictionary.common.sessionExpired : dictionary.common.error);
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || pending;
  return (
    <div className="space-y-1">
      <Button variant="outline" size="sm" onClick={choose} disabled={busy} aria-label={`${t.makeCurrentFor}: ${title}`}>
        <MapPin className="h-4 w-4" />
        {busy ? t.settingCurrent : t.makeCurrent}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ChapterWords({
  articleId,
  title,
  deckBlockId,
  dictionary,
}: {
  articleId: string;
  title: string;
  /** The deck to link the word requests to when none was made now, so the answer names none. */
  deckBlockId: string | null;
  dictionary: Dictionary;
}) {
  const t = dictionary.books;
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<ChapterWordsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const add = async (): Promise<void> => {
    setAdding(true);
    setError(null);
    try {
      setResult(await clientApi<ChapterWordsResult>(`/v1/reading/${encodeURIComponent(articleId)}/words`, { method: 'POST' }));
    } catch (failure) {
      setError(isSessionExpired(failure) ? dictionary.common.sessionExpired : dictionary.common.error);
    } finally {
      setAdding(false);
    }
  };

  // The deck the requests went to, as the answer says; with none made, the pack's first deck.
  const blockId = result?.requests[0]?.blockId ?? deckBlockId;
  return (
    <div className="space-y-1">
      <Button variant="outline" size="sm" onClick={add} disabled={adding} aria-label={`${t.addWords}: ${title}`}>
        <ListPlus className="h-4 w-4" />
        {adding ? t.addingWords : t.addWords}
      </Button>
      {/* Announced as it arrives: the answer is the whole point of pressing the button. */}
      <div role="status" aria-live="polite" className="space-y-0.5 text-sm text-muted-foreground">
        {result
          ? wordsOutcome(result, {
              requested: t.wordsRequested,
              requestedOne: t.wordsRequestedOne,
              skipped: t.wordsSkipped,
              skippedOne: t.wordsSkippedOne,
              nothingNew: t.wordsNothingNew,
              more: t.wordsMore,
            }).map((line) => <p key={line}>{line}</p>)
          : null}
        {result && blockId ? (
          <p>
            <Link
              href={`/flashcards?blockId=${encodeURIComponent(blockId)}&view=add`}
              className="text-primary underline underline-offset-2"
            >
              {t.wordRequests}
            </Link>
          </p>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
