/**
 * What a take may be, and which type the browser is asked to record in (US-0024, ADR-0035 §4).
 */

import { describe, expect, it } from 'vitest';

import {
  ACCEPTED_MEDIA_TYPES,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_SECONDS,
  RETENTION_DAYS,
  checkTake,
  chooseMediaType,
  isAcceptedMediaType,
  isAtLimit,
  lengthToSend,
  microphoneRefusal,
  PREFERRED_MEDIA_TYPES,
  uploadPath,
} from './recorder';

describe('the limits', () => {
  // The api's own values (`api/src/domain/recordings.ts`). The web image is built from `web/` alone, so
  // this test cannot read the api: `api/tests/unit/web-recorder-limits.test.ts` checks these against it.
  it('are ten megabytes, five minutes and thirty days, and the types are the api’s audio ones', () => {
    expect(MAX_RECORDING_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_RECORDING_SECONDS).toBe(300);
    expect(RETENTION_DAYS).toBe(30);
    expect([...ACCEPTED_MEDIA_TYPES]).toEqual(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav']);
  });

  it('ask the browser only for types the page itself accepts', () => {
    for (const type of PREFERRED_MEDIA_TYPES) expect(isAcceptedMediaType(type)).toBe(true);
  });
});

describe('which type the browser records in', () => {
  it('is webm with opus where the browser can (Chrome)', () => {
    expect(chooseMediaType((type) => type.startsWith('audio/webm') || type.startsWith('audio/ogg'))).toBe(
      'audio/webm;codecs=opus',
    );
  });

  it('is ogg where only ogg is recorded (Firefox before webm)', () => {
    expect(chooseMediaType((type) => type.startsWith('audio/ogg'))).toBe('audio/ogg;codecs=opus');
  });

  it('is mp4 where only mp4 is recorded (Safari)', () => {
    expect(chooseMediaType((type) => type === 'audio/mp4')).toBe('audio/mp4');
  });

  it('is nothing where the browser names none of them, or cannot be asked', () => {
    expect(chooseMediaType(() => false)).toBeNull();
    expect(chooseMediaType(undefined)).toBeNull();
    expect(
      chooseMediaType(() => {
        throw new Error('no');
      }),
    ).toBeNull();
  });
});

describe('a finished take', () => {
  it('is fine when it is a type the api takes, holds audio and is within ten megabytes', () => {
    expect(checkTake({ mediaType: 'audio/webm;codecs=opus', bytes: 1000 })).toBeNull();
    expect(checkTake({ mediaType: 'audio/mp4', bytes: MAX_RECORDING_BYTES })).toBeNull();
  });

  it('is refused when empty, past ten megabytes or of a type the api does not take', () => {
    expect(checkTake({ mediaType: 'audio/webm', bytes: 0 })).toBe('empty');
    expect(checkTake({ mediaType: 'audio/webm', bytes: MAX_RECORDING_BYTES + 1 })).toBe('too-large');
    expect(checkTake({ mediaType: 'video/webm', bytes: 1000 })).toBe('type');
    expect(checkTake({ mediaType: '', bytes: 1000 })).toBe('type');
  });
});

describe('the length', () => {
  it('is sent in whole seconds, at least one and at most five minutes', () => {
    expect(lengthToSend(0)).toBe(1);
    expect(lengthToSend(42_400)).toBe(42);
    expect(lengthToSend(301_000)).toBe(300);
  });

  it('is at its limit from five minutes on', () => {
    expect(isAtLimit(299_999)).toBe(false);
    expect(isAtLimit(300_000)).toBe(true);
  });
});

describe('a refused microphone', () => {
  it('is told apart: denied, none there, busy, or something else', () => {
    expect(microphoneRefusal({ name: 'NotAllowedError' })).toBe('denied');
    expect(microphoneRefusal({ name: 'NotFoundError' })).toBe('none');
    expect(microphoneRefusal({ name: 'NotReadableError' })).toBe('busy');
    expect(microphoneRefusal(new Error('x'))).toBe('other');
    expect(microphoneRefusal(null)).toBe('other');
  });
});

describe('the upload path', () => {
  it('names a lesson’s speaking section and the length', () => {
    expect(uploadPath({ kind: 'lesson', lessonId: 'l 1', sectionId: 's1' }, 42)).toBe(
      '/v1/recordings?lessonId=l+1&sectionId=s1&durationSeconds=42',
    );
  });

  it('names an article’s question and the length', () => {
    expect(uploadPath({ kind: 'article', articleId: 'a1', questionId: 'q1' }, 7)).toBe(
      '/v1/recordings?articleId=a1&questionId=q1&durationSeconds=7',
    );
  });

  it('sends a practice exam’s spoken answer to the sitting, naming the part and the task (US-0035)', () => {
    expect(uploadPath({ kind: 'exam', practiceExamId: 'x 1', part: 4, taskId: 'p4t2' }, 25)).toBe(
      '/v1/practice-exams/x%201/parts/4/recordings?taskId=p4t2&durationSeconds=25',
    );
  });
});
