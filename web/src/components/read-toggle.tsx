'use client';

/**
 * Marking an article read, and putting it back.
 *
 * Reversible, and deliberately not automatic. A surface that marks an article read when you scroll
 * to the bottom is guessing, and it guesses wrong for exactly the article you opened, skimmed and
 * meant to come back to. Read is a filter the learner controls, not a measurement of them.
 *
 * Marking read ends the visit, so it returns to the library — the queue is the thing you came from
 * and the thing you want next, and the article you just finished has left the default view. Putting
 * it back does not navigate: undoing a mark is something you do in order to stay.
 *
 * On a book's page it is the chapter's "done" (US-0031): the learner stays on the page (`stay`), and a
 * chapter they had set as the one they are on hands that over to the next (`handOver`), so the page
 * that returns has the next chapter current.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { BookOpenCheck, RotateCcw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { clientApi, isSessionExpired } from '@/lib/api-client';
import type { Dictionary } from '@/i18n/dictionaries';

export function ReadToggle({
  articleId,
  readAt,
  library,
  dictionary,
  stay = false,
  handOver,
  subject,
}: {
  articleId: string;
  readAt: string | null;
  /** Where the library lives for this article — the same href the page's back link uses. */
  library: string;
  dictionary: Dictionary;
  /** Do not return to the library once marked read — the page the toggle is on is where the visit goes on. */
  stay?: boolean;
  /**
   * Said by a book's page for the chapter the learner set as current: which chapter is current once
   * this one is read (`null` clears the choice). Only sent when the chapter is marked read.
   */
  handOver?: { packId: string; book: string; articleId: string | null };
  /** What the button is about, for a screen reader when the page has a button of this kind per row. */
  subject?: string;
}) {
  const t = dictionary.reading;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRead = readAt !== null;

  const toggle = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      // No `/api` prefix: `clientApi` adds the base itself, and the route handler behind it is what
      // turns the httpOnly cookie into an Authorization header.
      await clientApi(`/v1/reading/${articleId}/read`, { method: 'POST', body: { read: !isRead } });
      if (!isRead && handOver) {
        await clientApi(`/v1/packs/${encodeURIComponent(handOver.packId)}/books/${encodeURIComponent(handOver.book)}/current`, {
          method: 'PUT',
          body: { articleId: handOver.articleId },
        });
      }
      startTransition(() => {
        // The pages are server components, so the new state comes from the same place the old one
        // did — no second copy of "is this read" to fall out of step with the library's count. The
        // refresh comes first either way: it drops the cached library the push would otherwise land
        // on, which is the copy still showing this article as unread.
        router.refresh();
        if (!isRead && !stay) router.push(library);
      });
    } catch (failure) {
      setError(isSessionExpired(failure) ? dictionary.common.sessionExpired : dictionary.common.error);
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || pending;

  return (
    <div className="space-y-2">
      <Button
        variant={isRead ? 'outline' : 'default'}
        onClick={toggle}
        disabled={busy}
        aria-label={subject ? `${isRead ? t.markUnread : t.markRead}: ${subject}` : undefined}
      >
        {isRead ? <RotateCcw className="h-4 w-4" /> : <BookOpenCheck className="h-4 w-4" />}
        {busy ? t.marking : isRead ? t.markUnread : t.markRead}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
