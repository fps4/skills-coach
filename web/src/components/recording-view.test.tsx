/**
 * A recording's page: transcript, correction with slips apart, the reply, the players, and what it
 * says when the audio is gone or the analysis is late (US-0019, ADR-0035 §4, §9, §11).
 *
 * The api client is mocked: under test is what the learner sees and what is asked for, not the
 * transport. There is no real audio in the tree: a stub stands in for the bytes. Invented content only
 * (ADR-0006).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { RecordingView } from './recording-view';
import { getDictionary } from '@/i18n/dictionaries';
import type { Pack, Recording } from '@/lib/types';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));

const clientBlob = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientBlob,
  isSessionExpired: () => false,
  ApiError: class ApiError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

const dictionary = getDictionary();
const MADE = '2026-01-05T10:00:00.000Z';
const MINUTE = 60 * 1000;
const at = (minutes: number) => new Date(MADE).getTime() + minutes * MINUTE;

const categories: Pack['errorCategories'] = [
  {
    id: 'word-order',
    label: 'Word order',
    fine: [{ id: 'word-order.verb-last', name: 'Verb last after a conjunction', rule: 'After omdat the verb goes last.' }],
  },
];

const pending = (overrides: Partial<Recording> = {}): Recording => ({
  recordingId: 'r1',
  prompt: { kind: 'article', articleId: 'a1', questionId: 'q1' },
  status: 'pending',
  mediaType: 'audio/webm',
  bytes: 1000,
  durationSeconds: 42,
  createdAt: MADE,
  analysedAt: null,
  audioKept: true,
  keptUntil: '2026-04-05T10:00:00.000Z',
  audioDeletedAt: null,
  waitsForWeeklyLimit: false,
  transcript: null,
  correction: null,
  reply: null,
  ...overrides,
});

const analysed = (overrides: Partial<Recording> = {}): Recording =>
  pending({
    status: 'analysed',
    analysedAt: '2026-01-05T10:03:00.000Z',
    keptUntil: '2026-02-04T10:03:00.000Z',
    transcript: { text: 'Ik denk dat omdat het regent, ik blijf thuis.', at: MADE },
    correction: {
      correctionId: 'c1',
      items: [
        {
          original: 'omdat het regent, ik blijf thuis',
          corrected: 'omdat het regent, blijf ik thuis',
          categories: ['word-order.verb-last'],
          explanation: 'The verb comes second in the main clause.',
        },
      ],
      slips: [{ original: 'ik denk dat, eh, ik denk dat', explanation: 'A restart.' }],
      categoryTally: { 'word-order.verb-last': 1 },
      at: MADE,
    },
    reply: {
      text: 'Goed gedaan. Wat doe je als het niet regent?',
      hasAudio: true,
      mediaType: 'audio/mpeg',
      durationSeconds: 6,
      at: MADE,
      audioKept: true,
    },
    ...overrides,
  });

function show(recording: Recording, renderedAt = at(4)) {
  return render(
    <RecordingView
      recording={recording}
      promptText="Vertel wat je doet als het regent."
      categories={categories}
      contentLanguage="nl"
      renderedAt={renderedAt}
      dictionary={dictionary}
    />,
  );
}

describe('RecordingView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom has no media playback and no object URLs; the bytes are a stub.
    URL.createObjectURL = vi.fn(() => 'blob:stub');
    URL.revokeObjectURL = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    clientBlob.mockResolvedValue(new Blob(['stub'], { type: 'audio/webm' }));
  });
  afterEach(cleanup);

  it('shows the transcript, the correction, the reply and the prompt', () => {
    show(analysed());
    expect(screen.getByText('Vertel wat je doet als het regent.')).toBeTruthy();
    expect(screen.getByText('Ik denk dat omdat het regent, ik blijf thuis.')).toBeTruthy();
    expect(screen.getByText('omdat het regent, blijf ik thuis')).toBeTruthy();
    expect(screen.getByText('Goed gedaan. Wat doe je als het niet regent?')).toBeTruthy();
    expect(screen.getByText('Analysed.')).toBeTruthy();
  });

  it('names a mistake by its fine category and rule, and marks the words with their language', () => {
    show(analysed());
    expect(screen.getByText('Verb last after a conjunction')).toBeTruthy();
    expect(screen.getByText(/After omdat the verb goes last/)).toBeTruthy();
    expect(screen.getByText('omdat het regent, blijf ik thuis').getAttribute('lang')).toBe('nl');
  });

  it('sets a slip apart from the mistakes, in words, with no category', () => {
    show(analysed());
    const slips = screen.getByRole('region', { name: 'Slips' });
    expect(within(slips).getByText('ik denk dat, eh, ik denk dat')).toBeTruthy();
    expect(within(slips).getByText('Slip')).toBeTruthy();
    expect(within(slips).getByText('A slip is not a mistake, and it is not counted.')).toBeTruthy();
    expect(within(slips).queryByText('Verb last after a conjunction')).toBeNull();

    const mistakes = screen.getByRole('region', { name: 'Mistakes' });
    expect(within(mistakes).queryByText('ik denk dat, eh, ik denk dat')).toBeNull();
  });

  it('has no slips section when nothing was a slip, and says when nothing was a mistake', () => {
    const base = analysed();
    show({ ...base, correction: { ...base.correction!, items: [], slips: [] } });
    expect(screen.queryByRole('region', { name: 'Slips' })).toBeNull();
    expect(screen.getByText('No mistakes found in what you said.')).toBeTruthy();
  });

  it('says pronunciation is not judged on every recording, analysed or not', () => {
    const first = show(analysed());
    expect(screen.getByText(/Pronunciation is not judged/)).toBeTruthy();
    first.unmount();
    show(pending());
    expect(screen.getByText(/Pronunciation is not judged/)).toBeTruthy();
  });

  it('plays the recording and the reply only when asked, from their own routes', async () => {
    show(analysed());
    expect(clientBlob).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Play your recording' }));
    await waitFor(() => expect(clientBlob).toHaveBeenCalledWith('/v1/recordings/r1/audio'));
    const player = await screen.findByLabelText('Play your recording');
    expect(player).toBeInstanceOf(HTMLAudioElement);
    expect(player.getAttribute('src')).toBe('blob:stub');

    fireEvent.click(screen.getByRole('button', { name: 'Play the reply' }));
    await waitFor(() => expect(clientBlob).toHaveBeenCalledWith('/v1/recordings/r1/reply/audio'));
    expect(await screen.findByLabelText('Play the reply')).toBeInstanceOf(HTMLAudioElement);
  });

  it('keeps no audio in browser storage', async () => {
    show(analysed());
    fireEvent.click(screen.getByRole('button', { name: 'Play your recording' }));
    await screen.findByLabelText('Play your recording');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('says in words when the audio could not be loaded, and lets the learner try again', async () => {
    clientBlob.mockRejectedValueOnce(new Error('network'));
    show(analysed());
    fireEvent.click(screen.getByRole('button', { name: 'Play your recording' }));
    expect((await screen.findByRole('alert')).textContent).toBe(dictionary.recording.audioFailed);

    fireEvent.click(screen.getByRole('button', { name: 'Play your recording' }));
    expect(await screen.findByLabelText('Play your recording')).toBeInstanceOf(HTMLAudioElement);
  });

  it('says when the recording will be deleted while it is kept', () => {
    show(analysed());
    expect(screen.getByText(/is kept until 4 Feb 2026, then deleted/)).toBeTruthy();
  });

  it('replaces the player with a line saying it was deleted after thirty days, and keeps the text', () => {
    show(
      analysed({
        audioKept: false,
        keptUntil: null,
        audioDeletedAt: '2026-02-04T10:03:00.000Z',
        reply: {
          text: 'Goed gedaan.',
          hasAudio: true,
          mediaType: 'audio/mpeg',
          durationSeconds: 6,
          at: MADE,
          audioKept: false,
        },
      }),
    );
    expect(screen.getByText(/deleted thirty days after it was analysed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play your recording' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Play the reply' })).toBeNull();
    expect(screen.getByText('Goed gedaan.')).toBeTruthy();
    expect(screen.getByText(/reply’s audio was deleted with your recording/)).toBeTruthy();
    expect(screen.getByText('Ik denk dat omdat het regent, ik blijf thuis.')).toBeTruthy();
  });

  it('shows a reply posted as text alone without a player and without an error', () => {
    show(
      analysed({
        reply: {
          text: 'Goed gedaan. Wat doe je als het niet regent?',
          hasAudio: false,
          mediaType: null,
          durationSeconds: null,
          at: MADE,
          audioKept: false,
        },
      }),
    );
    expect(screen.getByText('Goed gedaan. Wat doe je als het niet regent?')).toBeTruthy();
    expect(screen.getByText('This reply has no audio.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play the reply' })).toBeNull();
    expect(screen.queryByText(/reply’s audio was deleted/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The recording's own player is still there: only the reply has no audio.
    expect(screen.getByRole('button', { name: 'Play your recording' })).toBeTruthy();
  });

  it('says what it is waiting for while pending for under ten minutes, and offers the recording', () => {
    show(pending(), at(2));
    const status = screen.getByText('Waiting for analysis.');
    expect(status).toBeTruthy();
    expect(screen.queryByText('The analysis is late.')).toBeNull();
    expect(screen.getByText('The transcript is not here yet.')).toBeTruthy();
    expect(screen.getByText('The correction is not here yet.')).toBeTruthy();
    expect(screen.getByText('The reply is not here yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play your recording' })).toBeTruthy();
  });

  it('says the analysis is late after ten minutes, and that the recording stays queued', () => {
    show(pending(), at(10));
    expect(screen.getByText('The analysis is late.')).toBeTruthy();
    expect(screen.getByText(/stays queued/)).toBeTruthy();
  });

  it('says a recording held back waits for the weekly limit, not that it is late', () => {
    show(pending({ waitsForWeeklyLimit: true }), at(45));
    expect(screen.getByText('Waiting for the weekly limit.')).toBeTruthy();
    expect(screen.queryByText('The analysis is late.')).toBeNull();
  });

  it('shows what has come while the rest is still on its way', () => {
    show(pending({ transcript: { text: 'Ik blijf thuis.', at: MADE } }), at(2));
    expect(screen.getByText('Ik blijf thuis.')).toBeTruthy();
    expect(screen.getByText('The correction is not here yet.')).toBeTruthy();
  });

  it('keeps the status in a live region and does not rely on colour for it', () => {
    show(pending(), at(2));
    const live = screen.getAllByRole('status').find((node) => node.textContent?.includes('Waiting for analysis.'));
    expect(live).toBeTruthy();
    expect(live!.textContent).toContain('Status:');
  });

  it('looks again every half minute while the analysis is awaited, and not once it is done', () => {
    vi.useFakeTimers();
    try {
      const waiting = show(pending(), at(2));
      vi.advanceTimersByTime(30_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      waiting.unmount();

      refresh.mockClear();
      show(analysed());
      vi.advanceTimersByTime(90_000);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
