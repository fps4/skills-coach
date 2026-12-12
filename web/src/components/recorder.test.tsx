/**
 * Recording a spoken answer: the microphone, the take, and what is sent (US-0024, ADR-0035 §4 step 1).
 *
 * `MediaRecorder` and `getUserMedia` are stubs, and the take is a few invented bytes: there is no real
 * audio in the tree (ADR-0006), and no microphone was used. The api client is mocked, so what is
 * under test is what the learner sees, what is asked of the browser and what is sent.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Recorder } from './recorder';
import { getDictionary } from '@/i18n/dictionaries';
import type { Recording } from '@/lib/types';

const clientUpload = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientUpload,
  isSessionExpired: (error: unknown) => (error as { status?: number })?.status === 401,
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

import { ApiError } from '@/lib/api-client';

const dictionary = getDictionary();
const t = dictionary.recorder;

/** The stand-in for the browser's recorder: it hands over the bytes it was told to when it stops. */
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static supported: (type: string) => boolean = () => true;
  static bytes = 2048;
  static mimeTypeOverride: string | null = null;
  static isTypeSupported = (type: string): boolean => FakeRecorder.supported(type);

  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    readonly stream: unknown,
    readonly options: { mimeType?: string; audioBitsPerSecond?: number } = {},
  ) {
    this.mimeType = FakeRecorder.mimeTypeOverride ?? options.mimeType ?? '';
    FakeRecorder.instances.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([new Uint8Array(FakeRecorder.bytes)]) });
    this.onstop?.();
  }
}

const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
const stream = { getTracks: () => tracks };
const getUserMedia = vi.fn();
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

const sentRecording = (overrides: Partial<Recording> = {}): Recording => ({
  recordingId: 'r1',
  prompt: { kind: 'article', articleId: 'a1', questionId: 'q1' },
  status: 'pending',
  mediaType: 'audio/webm',
  bytes: 2048,
  durationSeconds: 3,
  createdAt: '2026-01-05T10:00:00.000Z',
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

const show = () =>
  render(
    <Recorder
      prompt={{ kind: 'article', articleId: 'a1', questionId: 'q1' }}
      label="Waarom faalt het?"
      contentLanguage="nl"
      dictionary={dictionary}
    />,
  );

const record = () => screen.getByRole('button', { name: t.record });

/** Press Record and wait until the browser has handed over the microphone. */
async function startRecording(): Promise<void> {
  fireEvent.click(record());
  await screen.findByRole('button', { name: t.stop });
}

/** Press Record, then Stop, and wait for the take to be offered. */
async function takeOne(): Promise<void> {
  await startRecording();
  fireEvent.click(screen.getByRole('button', { name: t.stop }));
  await screen.findByRole('button', { name: t.send });
}

beforeEach(() => {
  FakeRecorder.instances = [];
  FakeRecorder.supported = () => true;
  FakeRecorder.bytes = 2048;
  FakeRecorder.mimeTypeOverride = null;
  tracks.forEach((track) => track.stop.mockClear());
  getUserMedia.mockReset().mockResolvedValue(stream);
  createObjectURL.mockReset().mockReturnValue('blob:take');
  revokeObjectURL.mockReset();
  clientUpload.mockReset().mockResolvedValue({ recording: sentRecording() });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('before anything is recorded', () => {
  it('says what is kept, for how long, the limits and that nothing is sent until chosen — and has not asked for the microphone', async () => {
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));

    expect(screen.getByText(/kept for 30 days after it has been analysed, then deleted/)).toBeTruthy();
    expect(screen.getByText(/What you said, as text, and its correction stay/)).toBeTruthy();
    expect(screen.getByText(/Nothing is sent until you choose to send it/)).toBeTruthy();
    expect(screen.getByText(t.limits)).toBeTruthy();
    expect(screen.getByText(t.pronunciation)).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('names the group by what is being answered, so several recorders on a page are told apart', async () => {
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    expect(screen.getByRole('group', { name: /Answer by speaking: Waarom faalt het\?/ })).toBeTruthy();
  });
});

describe('recording and listening back', () => {
  it('asks for the microphone only when Record is pressed, shows state and elapsed time as text, and moves focus to Stop', async () => {
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    fireEvent.click(record());
    const stop = await screen.findByRole('button', { name: t.stop });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(screen.getByText(t.recordingNow)).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toBe('0:00 of 5:00');
    expect(screen.getByRole('status').textContent).toBe(t.announceStart);
    await waitFor(() => expect(document.activeElement).toBe(stop));
  });

  it('offers the take to play back, send or discard when stopped — and sends nothing', async () => {
    show();
    await takeOne();

    const player = screen.getByLabelText(t.play) as HTMLAudioElement;
    expect(player.tagName).toBe('AUDIO');
    expect(player.getAttribute('src')).toBe('blob:take');
    expect(screen.getByRole('button', { name: t.send })).toBeTruthy();
    expect(screen.getByRole('button', { name: t.discard })).toBeTruthy();
    expect(clientUpload).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(t.takeTitle)));
  });

  it('still moves focus to the take when Stop is pressed the moment the button is drawn, before React has run its effects', async () => {
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    fireEvent.click(record());
    // Press Stop from the DOM's own change callback: the button is on the page, and nothing React
    // schedules for after the paint (the effects of the screen just drawn) has had a turn yet.
    await new Promise<void>((pressed) => {
      const watch = new MutationObserver(() => {
        const stop = screen.queryByRole('button', { name: t.stop });
        if (!stop) return;
        watch.disconnect();
        fireEvent.click(stop);
        pressed();
      });
      watch.observe(document.body, { childList: true, subtree: true });
    });

    await screen.findByRole('button', { name: t.send });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(t.takeTitle)));
  });

  it('stops every track of the microphone when recording ends', async () => {
    show();
    await takeOne();
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
  });

  it('keeps no audio in browser storage', async () => {
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    await screen.findByText(/waits for analysis/);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('discards the take: nothing is sent, the bytes are let go, and Record is back with focus', async () => {
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.discard }));

    await waitFor(() => expect(record()).toBeTruthy());
    expect(clientUpload).not.toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:take');
    expect(screen.queryByLabelText(t.play)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(t.discarded);
    await waitFor(() => expect(document.activeElement).toBe(record()));
  });

  it('records again after a discard', async () => {
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.discard }));
    await waitFor(() => expect(record()).toBeTruthy());
    await takeOne();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });
});

describe('which type is recorded', () => {
  it('is webm with opus where the browser can (Chrome)', async () => {
    show();
    await takeOne();
    expect(FakeRecorder.instances[0]?.options.mimeType).toBe('audio/webm;codecs=opus');
    expect(FakeRecorder.instances[0]?.options.audioBitsPerSecond).toBe(64_000);
  });

  it('is mp4 where only mp4 is recorded (Safari), and that is what is sent', async () => {
    FakeRecorder.supported = (type) => type === 'audio/mp4';
    show();
    await takeOne();
    expect(FakeRecorder.instances[0]?.options.mimeType).toBe('audio/mp4');

    fireEvent.click(screen.getByRole('button', { name: t.send }));
    await screen.findByText(/waits for analysis/);
    expect(clientUpload.mock.calls[0]?.[2]).toBe('audio/mp4');
  });

  it('is not offered for sending when the browser records in a type the api does not take', async () => {
    FakeRecorder.mimeTypeOverride = 'video/x-unknown';
    show();
    await startRecording();
    fireEvent.click(screen.getByRole('button', { name: t.stop }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/cannot be accepted \(video\/x-unknown\)/);
    expect(screen.queryByRole('button', { name: t.send })).toBeNull();
    expect(clientUpload).not.toHaveBeenCalled();
    expect(record()).toBeTruthy();
  });
});

describe('sending', () => {
  it('sends the take in its own type with the prompt and its length, then says it waits and links the recording’s page', async () => {
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));

    await screen.findByText(/waits for analysis/);
    expect(clientUpload).toHaveBeenCalledTimes(1);
    const [path, body, type] = clientUpload.mock.calls[0] as [string, Blob, string];
    expect(path).toMatch(/^\/v1\/recordings\?articleId=a1&questionId=q1&durationSeconds=\d+$/);
    expect(body.size).toBe(2048);
    expect(type).toBe('audio/webm;codecs=opus');

    const link = screen.getByRole('link', { name: t.openRecording });
    expect(link.getAttribute('href')).toBe('/recordings/r1');
    expect(screen.getByText(/waits for analysis/).textContent).toContain(t.sentWaits);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(/waits for analysis/)));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:take');
  });

  it('names a lesson’s speaking section when that is the prompt', async () => {
    render(
      <Recorder prompt={{ kind: 'lesson', lessonId: 'l1', sectionId: 's-speak' }} label="Speak aloud" dictionary={dictionary} />,
    );
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    await screen.findByRole('link', { name: t.openRecording });
    expect(clientUpload.mock.calls[0]?.[0]).toMatch(/^\/v1\/recordings\?lessonId=l1&sectionId=s-speak&durationSeconds=\d+$/);
  });

  it('sends a practice exam’s answer to its sitting and hands the sitting back to the page that asked (US-0035)', async () => {
    const onSent = vi.fn();
    const sitting = { practiceExamId: 'x1' };
    clientUpload.mockResolvedValue({ recording: sentRecording(), practiceExam: sitting });
    render(
      <Recorder
        prompt={{ kind: 'exam', practiceExamId: 'x1', part: 4, taskId: 'p4t1' }}
        label="Vertel over je werk"
        contentLanguage="nl"
        dictionary={dictionary}
        onSent={onSent}
      />,
    );
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));

    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(clientUpload.mock.calls[0]?.[0]).toMatch(
      /^\/v1\/practice-exams\/x1\/parts\/4\/recordings\?taskId=p4t1&durationSeconds=\d+$/,
    );
    expect(onSent.mock.calls[0]?.[0]).toMatchObject({ recording: { recordingId: 'r1' }, practiceExam: sitting });
  });

  it('does not record or send while it is locked, says why, and keeps a take already made to listen to (US-0035)', async () => {
    const view = render(
      <Recorder
        prompt={{ kind: 'exam', practiceExamId: 'x1', part: 4, taskId: 'p4t1' }}
        label="Vertel over je werk"
        dictionary={dictionary}
      />,
    );
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    await takeOne();

    view.rerender(
      <Recorder
        prompt={{ kind: 'exam', practiceExamId: 'x1', part: 4, taskId: 'p4t1' }}
        label="Vertel over je werk"
        dictionary={dictionary}
        lockedReason="This part is closed."
      />,
    );

    expect(screen.getByText('This part is closed.')).toBeTruthy();
    expect(screen.getByRole('button', { name: t.send })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText(t.play)).toBeTruthy();
    expect(clientUpload).not.toHaveBeenCalled();
  });

  it('says it waits for the weekly limit when the api says so', async () => {
    clientUpload.mockResolvedValue({ recording: sentRecording({ waitsForWeeklyLimit: true }) });
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    expect((await screen.findByText(/reached its limit/)).textContent).toContain(t.sentWaitsWeekly);
    expect(screen.getByRole('link', { name: t.openRecording })).toBeTruthy();
  });

  it('can record another answer after one is sent', async () => {
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    await screen.findByRole('link', { name: t.openRecording });
    fireEvent.click(screen.getByRole('button', { name: t.recordAnother }));
    await waitFor(() => expect(record()).toBeTruthy());
  });

  it.each([
    ['too long', 'a recording lasts more than 0 and at most 300 seconds'],
    ['too large', 'a recording is at most 10 MB'],
    ['the wrong type', 'a recording is one of audio/webm, audio/ogg'],
    [
      'the cap on kept audio',
      'you hold 100 recordings with their audio kept, which is the most (100); a recording’s audio is deleted 30 days after it is analysed, then you can record more',
    ],
  ])('says in words that the api refused it as %s, and keeps the take to send again or discard', async (_name, message) => {
    clientUpload.mockRejectedValueOnce(new ApiError(400, 'invalid_request', message));
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(alert.textContent).toContain(t.refusedHint);
    expect(screen.getByLabelText(t.play)).toBeTruthy();
    expect(revokeObjectURL).not.toHaveBeenCalled();

    // Sent again, it goes.
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    await screen.findByRole('link', { name: t.openRecording });
    expect(clientUpload).toHaveBeenCalledTimes(2);
  });

  it('keeps the take and says so when the send fails for another reason', async () => {
    clientUpload.mockRejectedValueOnce(new Error('network'));
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(t.sendFailed);
    expect(screen.getByRole('button', { name: t.discard })).toBeTruthy();
    expect(screen.getByRole('button', { name: t.send }).hasAttribute('disabled')).toBe(false);
  });

  it('says the session has expired when it has, with the take still there', async () => {
    clientUpload.mockRejectedValueOnce(new ApiError(401, 'unauthenticated', 'sign in again'));
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(dictionary.common.sessionExpired);
    expect(screen.getByLabelText(t.play)).toBeTruthy();
  });

  it('does not send twice while it is sending', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    clientUpload.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    show();
    await takeOne();
    fireEvent.click(screen.getByRole('button', { name: t.send }));
    const sending = await screen.findByRole('button', { name: t.sending });
    expect(sending.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: t.discard }).hasAttribute('disabled')).toBe(true);
    await act(async () => resolve({ recording: sentRecording() }));
    await screen.findByRole('link', { name: t.openRecording });
    expect(clientUpload).toHaveBeenCalledTimes(1);
  });
});

describe('the limits, before anything is uploaded', () => {
  it('does not send a take over ten megabytes, and says why', async () => {
    FakeRecorder.bytes = 10 * 1024 * 1024 + 1;
    show();
    await takeOne();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/10\.0 MB, which is over the 10 MB limit/);
    expect(screen.getByRole('button', { name: t.send }).hasAttribute('disabled')).toBe(true);
    expect(clientUpload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: t.discard }));
    await waitFor(() => expect(record()).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says there was nothing recorded when the take holds no audio', async () => {
    FakeRecorder.bytes = 0;
    show();
    await startRecording();
    fireEvent.click(screen.getByRole('button', { name: t.stop }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(t.emptyTake);
    expect(record()).toBeTruthy();
  });

  it('stops by itself at five minutes, says so, and stops the microphone', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    show();
    await act(async () => {});
    fireEvent.click(record());
    await act(async () => {});
    expect(screen.getByRole('button', { name: t.stop })).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(299_000);
    });
    expect(screen.getByRole('timer').textContent).toBe('4:59 of 5:00');
    expect(screen.queryByRole('button', { name: t.send })).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByRole('button', { name: t.send })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(t.stoppedAtLimit);
    expect(screen.getByText(/Length 5:00/)).toBeTruthy();
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.instances[0]?.state).toBe('inactive');
  });

  it('announces the elapsed time every thirty seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    show();
    await act(async () => {});
    fireEvent.click(record());
    await act(async () => {});

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole('status').textContent).toBe('Recording, 0:30 of 5:00.');
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole('status').textContent).toBe('Recording, 1:00 of 5:00.');
    expect(screen.getByRole('timer').textContent).toBe('1:00 of 5:00');
  });
});

describe('a browser that cannot or will not record', () => {
  it('explains a denied microphone, and how to allow it, with nothing sent and Record still there', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    fireEvent.click(record());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('set Microphone to Allow');
    expect(alert.textContent).toContain('Nothing has been recorded or sent');
    expect(clientUpload).not.toHaveBeenCalled();
    expect(FakeRecorder.instances).toHaveLength(0);
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));

    // Allowed afterwards, it records.
    await startRecording();
  });

  it.each([
    ['NotFoundError', /No microphone was found/],
    ['NotReadableError', /another program may be using it/],
    ['SomethingElse', /could not be started\. Try again/],
  ])('says what went wrong when the microphone fails with %s', async (name, expected) => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('x'), { name }));
    show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    fireEvent.click(record());
    expect((await screen.findByRole('alert')).textContent).toMatch(expected);
  });

  it('explains a browser without recording support instead of leaving a dead button', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    show();

    await screen.findByText(/cannot record audio/);
    expect(screen.getByText(/secure connection/)).toBeTruthy();
    expect(record().hasAttribute('disabled')).toBe(true);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('explains a page with no microphone interface at all', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    show();
    await screen.findByText(/cannot record audio/);
  });

  it('says the recording stopped unexpectedly if the recorder fails, and sends nothing', async () => {
    show();
    await startRecording();
    act(() => FakeRecorder.instances[0]?.onerror?.());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(t.recorderFailed);
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(clientUpload).not.toHaveBeenCalled();
    expect(record()).toBeTruthy();
  });
});

describe('leaving the page', () => {
  it('stops every track of the microphone when the page goes while recording', async () => {
    const view = show();
    await startRecording();
    expect(tracks[0]?.stop).not.toHaveBeenCalled();

    view.unmount();
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.instances[0]?.state).toBe('inactive');
  });

  it('stops the microphone when the tab is left', async () => {
    show();
    await startRecording();
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
  });

  it('stops a microphone that was handed over after the page had gone', async () => {
    let grant: (value: unknown) => void = () => undefined;
    getUserMedia.mockReturnValueOnce(new Promise((done) => (grant = done)));
    const view = show();
    await waitFor(() => expect(record().hasAttribute('disabled')).toBe(false));
    fireEvent.click(record());
    view.unmount();

    await act(async () => grant(stream));
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.instances).toHaveLength(0);
  });

  it('lets the take’s bytes go when the page goes', async () => {
    const view = show();
    await takeOne();
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:take');
  });
});
