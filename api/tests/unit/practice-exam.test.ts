/**
 * A skill's practice exam, declared in its manifest as ordered parts (US-0037, ADR-0008, ADR-0004).
 *
 * Pinned here: a part is one of four kinds; every part has its minutes and its number of tasks; a
 * keyed part (reading or listening, the ones with an answer key) has a pass mark between 0 and 1,
 * and a written or spoken part — marked by a person, not a key — may not carry one; and each message
 * says which part and which field. A manifest with no practice exam is accepted as before.
 *
 * Every figure here is invented (ADR-0006); none of it describes a real exam.
 */

import { describe, expect, it } from 'vitest';
import { PRACTICE_EXAM_KINDS, isKeyed, practiceExamProblems } from '../../src/domain/practice-exam.js';
import { packManifestSchema } from '../../src/domain/schemas.js';

const reading = { kind: 'keyed-reading', minutes: 30, tasks: 12, passMark: 0.6 };
const listening = { kind: 'keyed-listening', minutes: 20, tasks: 8, passMark: 0.5 };
const written = { kind: 'written', minutes: 45, tasks: 2 };
const spoken = { kind: 'spoken', minutes: 10, tasks: 3 };
const exam = (parts: unknown, source: unknown = 'invented for the tests') => ({ source, parts });

describe('the kinds of a part', () => {
  it('are keyed reading, keyed listening, written and spoken', () => {
    expect([...PRACTICE_EXAM_KINDS]).toEqual(['keyed-reading', 'keyed-listening', 'written', 'spoken']);
  });

  it('call reading and listening keyed, and written and spoken not', () => {
    expect(PRACTICE_EXAM_KINDS.filter(isKeyed)).toEqual(['keyed-reading', 'keyed-listening']);
  });
});

describe('practiceExamProblems', () => {
  it('finds nothing in an exam of the four kinds, in any order', () => {
    expect(practiceExamProblems(exam([spoken, reading, written, listening]))).toEqual([]);
  });

  it('asks for at least one part', () => {
    expect(practiceExamProblems(exam([]))).toEqual([
      { path: ['parts'], message: 'a practice exam needs at least one part' },
    ]);
  });

  it('asks for the source the parts were read from', () => {
    expect(practiceExamProblems({ parts: [reading] })).toEqual([
      { path: ['source'], message: 'source is required: name where the parts were read from' },
    ]);
    expect(practiceExamProblems(exam([reading], '   '))).toHaveLength(1);
  });

  it('names the part and the field when a kind is missing or unknown', () => {
    expect(practiceExamProblems(exam([reading, { minutes: 5, tasks: 1 }]))).toEqual([
      {
        path: ['parts', 1, 'kind'],
        message: 'part 2: kind is required, one of keyed-reading, keyed-listening, written, spoken',
      },
    ]);
    expect(practiceExamProblems(exam([{ ...written, kind: 'oral' }]))[0]?.message).toBe(
      'part 1: kind "oral" is not one of keyed-reading, keyed-listening, written, spoken',
    );
  });

  it('asks every part for minutes and tasks, as whole numbers above zero', () => {
    expect(practiceExamProblems(exam([{ kind: 'written' }]))).toEqual([
      { path: ['parts', 0, 'minutes'], message: 'part 1 (written): minutes is required, a whole number above 0' },
      { path: ['parts', 0, 'tasks'], message: 'part 1 (written): tasks is required, a whole number above 0' },
    ]);
    expect(practiceExamProblems(exam([{ ...written, minutes: 0 }]))[0]?.message).toBe(
      'part 1 (written): minutes must be a whole number above 0, not 0',
    );
    expect(practiceExamProblems(exam([{ ...written, tasks: 2.5 }]))[0]?.message).toBe(
      'part 1 (written): tasks must be a whole number above 0, not 2.5',
    );
    expect(practiceExamProblems(exam([{ ...written, minutes: '45' }]))[0]?.message).toBe(
      'part 1 (written): minutes must be a whole number above 0, not "45"',
    );
  });

  it('asks a keyed part for a pass mark', () => {
    const { passMark: _passMark, ...unmarked } = listening;
    expect(practiceExamProblems(exam([written, unmarked]))).toEqual([
      {
        path: ['parts', 1, 'passMark'],
        message: 'part 2 (keyed-listening): passMark is required on a keyed part, a number from 0 to 1',
      },
    ]);
  });

  it('keeps a pass mark between 0 and 1, both allowed', () => {
    expect(
      practiceExamProblems(
        exam([
          { ...reading, passMark: 0 },
          { ...reading, passMark: 1 },
        ]),
      ),
    ).toEqual([]);
    expect(practiceExamProblems(exam([{ ...reading, passMark: 60 }]))[0]?.message).toBe(
      'part 1 (keyed-reading): passMark must be a number from 0 to 1, not 60',
    );
    expect(practiceExamProblems(exam([{ ...reading, passMark: -0.1 }]))).toHaveLength(1);
    expect(practiceExamProblems(exam([{ ...reading, passMark: '0.6' }]))).toHaveLength(1);
  });

  it('refuses a pass mark on a written or a spoken part, which a person marks', () => {
    expect(
      practiceExamProblems(
        exam([
          { ...written, passMark: 0.5 },
          { ...spoken, passMark: 0.5 },
        ]),
      ),
    ).toEqual([
      {
        path: ['parts', 0, 'passMark'],
        message: 'part 1 (written): passMark is not allowed on a written part, which no key marks',
      },
      {
        path: ['parts', 1, 'passMark'],
        message: 'part 2 (spoken): passMark is not allowed on a spoken part, which no key marks',
      },
    ]);
  });

  it('refuses a field it does not know, naming the part', () => {
    expect(practiceExamProblems(exam([{ ...reading, minuts: 5 }]))).toEqual([
      { path: ['parts', 0, 'minuts'], message: 'part 1 (keyed-reading): "minuts" is not a field of a part' },
    ]);
    expect(practiceExamProblems({ ...exam([reading]), pasmark: 1 })).toEqual([
      { path: ['pasmark'], message: '"pasmark" is not a field of a practice exam' },
    ]);
  });

  it('refuses a part that is not an object, and an exam that is not one', () => {
    expect(practiceExamProblems(exam(['reading']))[0]?.message).toBe('part 1: must be a mapping of fields');
    expect(practiceExamProblems('reading, writing')).toEqual([
      { path: [], message: 'practiceExam must be a mapping with a source and parts' },
    ]);
    expect(practiceExamProblems(exam({ kind: 'written' }))[0]?.message).toBe('parts must be a list');
  });

  it('reports every problem in one pass', () => {
    expect(practiceExamProblems(exam([{ kind: 'written', passMark: 2 }, { kind: 'keyed-reading' }]))).toHaveLength(6);
  });
});

describe('the manifest', () => {
  const base = {
    packId: 'test-pack',
    title: 'Test pack',
    contentLanguage: 'nl',
    translationLanguage: 'en',
    skill: 'conversation',
    framework: { id: 'cefr', levels: ['B1.1'] },
    errorCategories: [{ id: 'word-order' }],
  };

  it('accepts a manifest with no practice exam, and adds none', () => {
    const parsed = packManifestSchema.parse(base);
    expect(parsed).not.toHaveProperty('practiceExam');
  });

  it('carries a practice exam through in the order its parts were declared', () => {
    const parsed = packManifestSchema.parse({ ...base, practiceExam: exam([spoken, reading, written]) });
    expect(parsed.practiceExam).toEqual({
      source: 'invented for the tests',
      parts: [spoken, reading, written],
    });
  });

  it('refuses a manifest whose practice exam breaks a rule, with the part and the field in the issue', () => {
    const result = packManifestSchema.safeParse({
      ...base,
      practiceExam: exam([reading, { ...written, passMark: 0.5 }]),
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      [
        'practiceExam.parts.1.passMark',
        'part 2 (written): passMark is not allowed on a written part, which no key marks',
      ],
    ]);
  });
});
