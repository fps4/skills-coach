/**
 * A skill's practice exam, declared in its manifest (US-0037).
 *
 * The shape of an exam is product (ADR-0008) and is declared once in `skill.yaml` and read by the
 * runtime, so nothing about any particular exam is written into the code (ADR-0004). It is ordered
 * parts, each with its kind, its time, its number of tasks and — where an answer key marks it — its
 * pass mark, and the source the parts were read from.
 *
 * This is not a certification's `exam` of objectives and shares: that is a different shape and a
 * different declaration. This one says how a sitting of a practice exam is laid out, and nothing
 * here marks a sitting — a pass mark is a number the runtime will compare a keyed part's score to,
 * advisory like every assessment output in this product.
 *
 * Pure: no I/O. The schema and the manifest linter read the same rules from here.
 */

/** The four kinds of a part: two marked by a key, two marked by a person. */
export const PRACTICE_EXAM_KINDS = ['keyed-reading', 'keyed-listening', 'written', 'spoken'] as const;

export type PracticeExamKind = (typeof PRACTICE_EXAM_KINDS)[number];

/** One part of a practice exam. `passMark` is a share of the tasks, 0 to 1, and only a keyed part has one. */
export interface PracticeExamPart {
  kind: PracticeExamKind;
  minutes: number;
  tasks: number;
  passMark?: number;
}

export interface PracticeExam {
  /** Where the parts were read from, so a reader can check them against it. */
  source: string;
  /** In the order the exam is sat. */
  parts: PracticeExamPart[];
}

/** A keyed part is marked by an answer key — reading and listening — and so has a pass mark. */
export function isKeyed(kind: PracticeExamKind): boolean {
  return kind === 'keyed-reading' || kind === 'keyed-listening';
}

/** One thing wrong with a declared practice exam, where it is, and what to do about it. */
export interface PracticeExamProblem {
  path: (string | number)[];
  message: string;
}

const KINDS_LIST = PRACTICE_EXAM_KINDS.join(', ');
const EXAM_FIELDS: ReadonlySet<string> = new Set(['source', 'parts']);
const PART_FIELDS: ReadonlySet<string> = new Set(['kind', 'minutes', 'tasks', 'passMark']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isKind = (value: unknown): value is PracticeExamKind =>
  typeof value === 'string' && (PRACTICE_EXAM_KINDS as readonly string[]).includes(value);

const show = (value: unknown): string => (typeof value === 'string' ? JSON.stringify(value) : String(value));

/**
 * Every rule a declared practice exam must satisfy, as problems that name the part (by its place in
 * the list, and its kind once that is known) and the field. Takes the raw declaration, so the
 * messages are the ones an author sees whatever is wrong with it; empty when it is sound.
 */
export function practiceExamProblems(declared: unknown): PracticeExamProblem[] {
  if (!isRecord(declared)) {
    return [{ path: [], message: 'practiceExam must be a mapping with a source and parts' }];
  }

  const problems: PracticeExamProblem[] = [];

  for (const key of Object.keys(declared)) {
    if (!EXAM_FIELDS.has(key)) problems.push({ path: [key], message: `"${key}" is not a field of a practice exam` });
  }

  const { source, parts } = declared;
  if (typeof source !== 'string' || source.trim() === '') {
    problems.push({ path: ['source'], message: 'source is required: name where the parts were read from' });
  }

  if (!Array.isArray(parts)) {
    problems.push({ path: ['parts'], message: 'parts must be a list' });
    return problems;
  }
  if (parts.length === 0) {
    problems.push({ path: ['parts'], message: 'a practice exam needs at least one part' });
    return problems;
  }

  parts.forEach((part, index) => problems.push(...partProblems(part, index)));
  return problems;
}

function partProblems(part: unknown, index: number): PracticeExamProblem[] {
  const number = index + 1;
  if (!isRecord(part)) return [{ path: ['parts', index], message: `part ${number}: must be a mapping of fields` }];

  const problems: PracticeExamProblem[] = [];
  const add = (field: string, message: string, label: string): void => {
    problems.push({ path: ['parts', index, field], message: `${label}: ${message}` });
  };

  const { kind } = part;
  if (kind === undefined) {
    add('kind', `kind is required, one of ${KINDS_LIST}`, `part ${number}`);
  } else if (!isKind(kind)) {
    add('kind', `kind ${show(kind)} is not one of ${KINDS_LIST}`, `part ${number}`);
  }
  const label = isKind(kind) ? `part ${number} (${kind})` : `part ${number}`;

  for (const field of ['minutes', 'tasks'] as const) {
    const value = part[field];
    if (value === undefined) {
      add(field, `${field} is required, a whole number above 0`, label);
    } else if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      add(field, `${field} must be a whole number above 0, not ${show(value)}`, label);
    }
  }

  const { passMark } = part;
  if (isKind(kind) && isKeyed(kind)) {
    if (passMark === undefined) {
      add('passMark', 'passMark is required on a keyed part, a number from 0 to 1', label);
    } else if (typeof passMark !== 'number' || !(passMark >= 0 && passMark <= 1)) {
      add('passMark', `passMark must be a number from 0 to 1, not ${show(passMark)}`, label);
    }
  } else if (isKind(kind) && passMark !== undefined) {
    add('passMark', `passMark is not allowed on a ${kind} part, which no key marks`, label);
  }

  for (const key of Object.keys(part)) {
    if (!PART_FIELDS.has(key)) add(key, `"${key}" is not a field of a part`, label);
  }

  return problems;
}
