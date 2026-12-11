/**
 * A lesson's speaking section carries the recorder (US-0024, ADR-0035 §4 step 1).
 *
 * The api client is mocked; no microphone is touched. Invented content only (ADR-0006).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import { LessonForm } from './lesson-form';
import { getDictionary } from '@/i18n/dictionaries';
import type { Lesson } from '@/lib/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/api-client', () => ({
  clientApi: vi.fn(),
  clientUpload: vi.fn(),
  isSessionExpired: () => false,
  ApiError: class ApiError extends Error {},
}));

const dictionary = getDictionary();

const lesson = {
  lessonId: 'l1',
  packId: 'p1',
  blockId: 'b1',
  order: 1,
  title: 'Een les',
  sections: [
    { id: 'read', kind: 'text', body: 'Een tekst.' },
    { id: 'talk', kind: 'speak', title: 'Vertel', prompt: 'Vertel over je dag.' },
    { id: 'talk-two', kind: 'speak', prompt: 'Vertel over je week.' },
    { id: 'wr', kind: 'write', prompt: 'Schrijf iets.' },
  ],
} as unknown as Lesson;

describe('a lesson with speaking sections', () => {
  afterEach(cleanup);

  it('puts a recorder under each speak section, named by the section, and under no other', () => {
    render(<LessonForm lesson={lesson} contentLanguage="nl" dictionary={dictionary} existingSubmission={null} />);

    const groups = screen.getAllByRole('group');
    expect(groups).toHaveLength(2);
    expect(within(groups[0] as HTMLElement).getByText('Vertel')).toBeTruthy();
    expect(within(groups[1] as HTMLElement).getByText('Speak aloud')).toBeTruthy();
    expect(screen.getAllByText(/kept for 30 days after it has been analysed/)).toHaveLength(2);
  });

  it('no longer says nothing is listening: a recording that is sent is analysed', () => {
    render(<LessonForm lesson={lesson} contentLanguage="nl" dictionary={dictionary} existingSubmission={null} />);
    expect(screen.queryByText(/Nothing is listening/)).toBeNull();
  });
});
