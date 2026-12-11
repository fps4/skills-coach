/**
 * What the book page says back when a chapter's words are added or a chapter is made current. The api
 * is mocked: what is under test is the answer in words and the links, not the request.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ChapterWords, MakeCurrentButton } from './book-chapter-actions';
import { getDictionary } from '@/i18n/dictionaries';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));

const clientApi = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({ clientApi, isSessionExpired: () => false }));

const dictionary = getDictionary();

describe('ChapterWords', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('says how many were requested and how many skipped, and links the word requests', async () => {
    clientApi.mockResolvedValue({ requests: [], made: 7, skipped: 3, remaining: 0 });
    render(<ChapterWords articleId="demo.r1.one" title="Chapter one" deckBlockId="demo.b1" dictionary={dictionary} />);
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(screen.getByText('7 words requested.')).toBeTruthy());
    expect(clientApi).toHaveBeenCalledWith('/v1/reading/demo.r1.one/words', { method: 'POST' });
    expect(screen.getByText(/3 skipped/)).toBeTruthy();
    expect(screen.getByRole('link', { name: dictionary.books.wordRequests }).getAttribute('href')).toBe(
      '/flashcards?blockId=demo.b1&view=add',
    );
  });

  it('links the deck the requests went to before the one the page guessed', async () => {
    clientApi.mockResolvedValue({
      requests: [{ requestId: 'r1', blockId: 'demo.b2', term: 'woord' }],
      made: 1,
      skipped: 0,
      remaining: 0,
    });
    render(<ChapterWords articleId="demo.r1.one" title="Chapter one" deckBlockId="demo.b1" dictionary={dictionary} />);
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(screen.getByRole('link')).toBeTruthy());
    expect(screen.getByRole('link').getAttribute('href')).toBe('/flashcards?blockId=demo.b2&view=add');
  });

  it('says the rest can be added next when the call stopped at its limit', async () => {
    clientApi.mockResolvedValue({ requests: [], made: 50, skipped: 0, remaining: 12 });
    render(<ChapterWords articleId="demo.r1.one" title="Chapter one" deckBlockId={null} dictionary={dictionary} />);
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(screen.getByText(/12 more words are left/)).toBeTruthy());
    // With no deck to name, there is no link to a request list that would not be the right one.
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says so when the call fails, and says nothing of words', async () => {
    clientApi.mockRejectedValue(new Error('nope'));
    render(<ChapterWords articleId="demo.r1.one" title="Chapter one" deckBlockId="demo.b1" dictionary={dictionary} />);
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(dictionary.common.error));
    expect(screen.queryByText(/requested/)).toBeNull();
  });
});

describe('MakeCurrentButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clientApi.mockResolvedValue({});
  });
  afterEach(cleanup);

  it('sets the chapter as the one the learner is on and reloads the page', async () => {
    render(<MakeCurrentButton packId="demo" book="a-book" articleId="demo.r1.two" title="Chapter two" dictionary={dictionary} />);
    fireEvent.click(screen.getByRole('button', { name: `${dictionary.books.makeCurrentFor}: Chapter two` }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(clientApi).toHaveBeenCalledWith('/v1/packs/demo/books/a-book/current', {
      method: 'PUT',
      body: { articleId: 'demo.r1.two' },
    });
  });
});
