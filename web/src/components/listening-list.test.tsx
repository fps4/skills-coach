/**
 * The listening list: ready texts with their length and how many questions are answered, the ones being
 * prepared marked as that and not openable, and what it says with nothing to list (US-0026, AC-1).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import { ListeningList, type ListeningEntry } from './listening-list';
import { getDictionary } from '@/i18n/dictionaries';
import type { ArticleSummary } from '@/lib/types';

const dictionary = getDictionary();

const text = (articleId: string, extra: Partial<ArticleSummary> = {}): ArticleSummary => ({
  articleId,
  packId: 'demo',
  slug: articleId,
  labels: [],
  addedAt: '2026-01-05T10:00:00.000Z',
  readAt: null,
  language: 'nl',
  title: `Luister ${articleId}`,
  inRequestedLanguage: true,
  languages: ['nl'],
  mode: 'listen',
  audio: 'ready',
  ...extra,
});

describe('ListeningList', () => {
  afterEach(cleanup);

  it('lists a ready text with its length and how many of its questions are answered, as a way in', () => {
    const entries: ListeningEntry[] = [
      { article: text('demo.r1', { estimatedMinutes: 4 }), questions: { total: 3, answered: 2 } },
    ];
    render(<ListeningList entries={entries} dictionary={dictionary} />);

    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('/listening/demo.r1');
    expect(within(link).getByRole('heading', { name: 'Luister demo.r1' })).toBeTruthy();
    expect(within(link).getByText('4 min')).toBeTruthy();
    expect(within(link).getByText('2 of 3 questions answered')).toBeTruthy();
    expect(within(link).getByText(dictionary.listening.ready)).toBeTruthy();
  });

  it('marks a text being prepared in words, and offers nothing that cannot work yet', () => {
    render(
      <ListeningList
        entries={[{ article: text('demo.r2', { audio: 'preparing', estimatedMinutes: 6 }) }]}
        dictionary={dictionary}
      />,
    );

    expect(screen.getByText(dictionary.listening.preparing)).toBeTruthy();
    expect(screen.getByText(dictionary.listening.preparingHint)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    // Its questions wait for the audio too, so there is no count to show.
    expect(screen.queryByText(/questions? answered/)).toBeNull();
  });

  it('shows no summary or text of a listening text: only its title is the list’s to say', () => {
    render(<ListeningList entries={[{ article: text('demo.r3') }]} dictionary={dictionary} />);
    expect(screen.getByRole('heading', { name: 'Luister demo.r3' })).toBeTruthy();
    expect(screen.getByRole('link').textContent).not.toMatch(/answered/);
  });

  it('says there is nothing yet when there are no texts', () => {
    render(<ListeningList entries={[]} dictionary={dictionary} />);
    expect(screen.getByText(dictionary.listening.empty)).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('reads a single question in the singular', () => {
    render(
      <ListeningList entries={[{ article: text('demo.r4'), questions: { total: 1, answered: 0 } }]} dictionary={dictionary} />,
    );
    expect(screen.getByText('0 of 1 question answered')).toBeTruthy();
  });
});
