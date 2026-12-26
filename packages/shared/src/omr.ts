/**
 * OMR answer sheets (exam tools part 3a, docs/plans/exam-tools.md → 2 → 3a; docs/exams.md → OMR
 * sheets): the codes (ET-3a.1), the score against a set's key (ET-3a.3), reading typed answers and
 * a results CSV (ET-3a.7), and the views. Request schemas: omr-schema.ts.
 */

import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';
import type { MarkCell, MarkSheetStatus } from './exams-api.js';
import type { ExamStatus } from './exams.js';
import { PAPER_SET_CODES, type PaperSetCode } from './question-papers.js';

/** The sets as stored and sent (ET-3a.1): A–D, shown as ক–ঘ (`omrSetLabel`). */
export const OMR_SET_CODES = ['A', 'B', 'C', 'D'] as const;
export type OmrSetCode = (typeof OMR_SET_CODES)[number];

/** The options' labels on the sheet and the screens, 0–3 (the bank's `answer`). */
export const OMR_OPTION_LABELS = ['ক', 'খ', 'গ', 'ঘ'] as const;

/** An answer left blank. */
export const OMR_BLANK = -1;
/** More than one bubble marked: never right (ET-3a.3). */
export const OMR_MULTI = -2;

/** Where a student's answers came from: typed, a CSV, or (3b) the camera. */
export const OMR_SOURCES = ['TYPED', 'CSV', 'CAMERA'] as const;
export type OmrSource = (typeof OMR_SOURCES)[number];

/** Where a key came from: typed, or copied from a locked question paper (ET-3a.9). */
export const OMR_KEY_SOURCES = ['TYPED', 'PAPER'] as const;
export type OmrKeySource = (typeof OMR_KEY_SOURCES)[number];

/** The limits the schemas, the screens and the database CHECKs share. */
export const OMR_LIMITS = {
  /** Questions on a sheet (ET-3). */
  questions: 100,
  /** A results CSV (ET-3a.7): data rows and characters. */
  csvRows: 200,
  csvChars: 30_000,
  /** Students in one confirm. */
  entries: 200,
  partKey: 40,
  /** Blank sheets printed with a section's. */
  blankSheets: 60,
} as const;

/** "A" → "ক". */
export function omrSetLabel(code: OmrSetCode): PaperSetCode {
  return PAPER_SET_CODES[OMR_SET_CODES.indexOf(code)]!;
}

/** A question paper's set (ক–ঘ) as an OMR set (A–D). */
export function omrSetOfPaper(code: PaperSetCode): OmrSetCode {
  return OMR_SET_CODES[PAPER_SET_CODES.indexOf(code)]!;
}

/** An answer as the screens show it: ক–ঘ, "–" for a blank, "*" for more than one. */
export function omrAnswerLabel(answer: number): string {
  if (answer === OMR_MULTI) return '*';
  return OMR_OPTION_LABELS[answer] ?? '–';
}

const LATIN_OPTIONS = ['A', 'B', 'C', 'D'];
const DIGIT_OPTIONS = ['1', '2', '3', '4'];

/** One option from one character: A–D or a–d, ক–ঘ, 1–4 (Bangla digits too). */
function optionOf(ch: string): number | null {
  const c = toAsciiDigits(ch).toUpperCase();
  const i = Math.max(
    LATIN_OPTIONS.indexOf(c),
    DIGIT_OPTIONS.indexOf(c),
    (OMR_OPTION_LABELS as readonly string[]).indexOf(ch),
  );
  return i >= 0 ? i : null;
}

/**
 * One answer as typed or as a CSV cell (ET-3a.7): an option (A–D, ক–ঘ, 1–4), blank ('' or "-"),
 * more than one ("*", or two different options such as "AB" or "ক/খ"); null: not an answer.
 */
export function parseOmrAnswer(text: string): number | null {
  const t = text.trim();
  if (t === '' || t === '-' || t === '–' || t === '.' || t === '_') return OMR_BLANK;
  if (t === '*') return OMR_MULTI;
  const options = new Set<number>();
  for (const ch of Array.from(t.replace(/[\s/+&,;|]/g, ''))) {
    const o = optionOf(ch);
    if (o === null) return null;
    options.add(o);
  }
  if (options.size === 0) return null;
  return options.size === 1 ? [...options][0]! : OMR_MULTI;
}

/**
 * A line of answers typed at once (the screens' quick entry): one character each ("কখগঘ-*", "abcd",
 * "1234"), or separated by spaces or commas when one is "AB". `invalidAt`: the first answer that is
 * none (0-based), else null.
 */
export function parseOmrLine(text: string): { answers: number[]; invalidAt: number | null } {
  const t = text.trim();
  const tokens = /[\s,]/.test(t) ? t.split(/[\s,]+/).filter((x) => x !== '') : Array.from(t);
  const answers: number[] = [];
  let invalidAt: number | null = null;
  tokens.forEach((token, i) => {
    const a = parseOmrAnswer(token);
    if (a === null && invalidAt === null) invalidAt = i;
    answers.push(a ?? OMR_BLANK);
  });
  return { answers, invalidAt };
}

/** Answers as one line the quick entry reads back: "কখ-*". */
export function formatOmrLine(answers: readonly number[]): string {
  return answers.map((a) => (a === OMR_BLANK ? '-' : omrAnswerLabel(a))).join('');
}

export interface OmrScore {
  right: number;
  wrong: number;
  blank: number;
  /** More than one marked (counted apart from wrong, scores 0 like it). */
  multi: number;
  /** The MCQ part's marks in hundredths (exam_marks.score_h). */
  scoreH: number;
}

/**
 * Answers against a set's key (ET-3a.3): each right answer earns the part's full marks shared by
 * the key's questions (30 of 30: one each; 25 of 50: half each); a wrong, blank or doubly marked
 * one earns 0, never less. The total is rounded half up to hundredths. Answers past the key's
 * length are not counted (the API refuses them).
 */
export function scoreOmr(
  answers: readonly number[],
  key: readonly number[],
  fullMarks: number,
): OmrScore {
  let right = 0;
  let wrong = 0;
  let blank = 0;
  let multi = 0;
  key.forEach((k, i) => {
    const a = answers[i] ?? OMR_BLANK;
    if (a === OMR_BLANK) blank++;
    else if (a === OMR_MULTI) multi++;
    else if (a === k) right++;
    else wrong++;
  });
  const scoreH = key.length === 0 ? 0 : Math.round((right * fullMarks * 100) / key.length);
  return { right, wrong, blank, multi, scoreH };
}

/**
 * What a confirm writes over (ET-3a.10), said on the row before it is confirmed. `ABSENT`: the
 * student is marked absent; the confirm keeps it unless the row says to write over it. `TYPED`: a
 * mark these answers did not write (typed on the marks sheet, or changed there after a confirm).
 * Null: no mark, the mark the student's confirmed answers wrote (`written`), or the same mark as
 * the new score (`next`).
 */
export type OmrOverwrite = 'ABSENT' | 'TYPED';

export function omrOverwrite(
  mark: MarkCell | null,
  written: number | null,
  next?: number | null,
): OmrOverwrite | null {
  if (!mark) return null;
  if (mark.absent) return 'ABSENT';
  if (mark.scoreH === null || mark.scoreH === written || mark.scoreH === next) return null;
  return 'TYPED';
}

/**
 * A student's confirmed answers against the marks sheet today (ET-3a.11). `CURRENT`: the mark is
 * the answers' score against today's key. `RESCORE`: the key changed since the confirm and the
 * mark is still what the confirm wrote (`writtenH`): a re-score writes today's (`todayH`).
 * `MARK_CHANGED`: neither (changed on the marks sheet, cleared, or absent): left to the teacher.
 * No key today (`todayH` null): current while the mark is what was written.
 */
export type OmrScanState = 'CURRENT' | 'RESCORE' | 'MARK_CHANGED';

export function omrScanState(
  mark: MarkCell | null,
  writtenH: number,
  todayH: number | null,
): OmrScanState {
  const h = mark && !mark.absent ? mark.scoreH : null;
  if (h === null) return 'MARK_CHANGED';
  if (h === (todayH ?? writtenH)) return 'CURRENT';
  return h === writtenH ? 'RESCORE' : 'MARK_CHANGED';
}

// ─────────────────────────── The results CSV ───────────────────────────

/**
 * CSV text → rows of cells (RFC 4180: quoted cells with doubled quotes and line breaks; a UTF-8 BOM
 * dropped; CRLF, LF or CR). The separator is the first line's most used of comma, semicolon and
 * tab (Excel saves with semicolons in some locales). Rows with no text are left out, with their
 * line numbers kept on the others.
 */
export function parseCsvRows(text: string): { line: number; cells: string[] }[] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r\n|\n|\r/, 1)[0] ?? '';
  const outside = firstLine.replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t'].map((d) => [d, outside.split(d).length - 1] as const);
  const sep = counts.reduce((best, c) => (c[1] > best[1] ? c : best), counts[0]!)[0];
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: rowLine, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n' || (ch === '\r' && src[i + 1] !== '\n')) line++;
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === sep) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}

/** A problem with the whole file (nothing can be read until it is fixed). */
export type OmrFileProblemCode =
  | 'EMPTY'
  /** No roll and no student code column. */
  | 'NO_ID_COLUMN'
  | 'NO_SET_COLUMN'
  | 'NO_QUESTIONS'
  /** The question columns are not q1, q2 … qN without a gap (`count`: the first missing). */
  | 'QUESTION_GAP'
  /** More than OMR_LIMITS.questions question columns. */
  | 'TOO_MANY_QUESTIONS'
  /** More than OMR_LIMITS.csvRows students. */
  | 'TOO_MANY_ROWS'
  /** A column named twice (`column`). */
  | 'DUPLICATE_COLUMN';

export interface OmrFileProblem {
  code: OmrFileProblemCode;
  column?: string;
  count?: number;
  max?: number;
}

/** A problem with one row, in words on the screen. */
export type OmrRowProblemCode =
  /** Neither a roll nor a student code. */
  | 'NO_STUDENT_ID'
  | 'BAD_ROLL'
  /** No student of this section's sheet has that roll or code. */
  | 'UNKNOWN_STUDENT'
  /** The roll and the code name two different students. */
  | 'ROLL_CODE_MISMATCH'
  /** The same student on another row (`line`). */
  | 'DUPLICATE_STUDENT'
  | 'NO_SET'
  /** Not ক–ঘ, A–D or 1–4 (`text`). */
  | 'BAD_SET'
  /** The set has no key yet. */
  | 'NO_KEY_FOR_SET'
  /** A cell that is no answer (`question`, `text`). */
  | 'BAD_ANSWER'
  /** The file has fewer questions (`count`) than the set's key (`needed`). */
  | 'MISSING_ANSWERS'
  /** Answers past the set's key's questions (`count`: how many, `needed`: the key's). */
  | 'TOO_MANY_ANSWERS';

export interface OmrRowProblem {
  code: OmrRowProblemCode;
  question?: number;
  text?: string;
  count?: number;
  needed?: number;
  line?: number;
}

/** A row as the file has it, before it is matched with the section's students. */
export interface OmrCsvRow {
  /** The row's line in the file (the header is line 1 when it is the first). */
  line: number;
  roll: string | null;
  code: string | null;
  set: string | null;
  setCode: OmrSetCode | null;
  /** One per question column; a cell that is no answer reads as blank, with a problem. */
  answers: number[];
  problems: OmrRowProblem[];
}

export interface OmrCsvRead {
  problems: OmrFileProblem[];
  /** How many question columns (q1 … qN). */
  questionCount: number;
  rows: OmrCsvRow[];
}

/** A header as a key: trimmed, lower case, ASCII digits, no spaces, dots, dashes or underscores. */
const headerKey = (h: string) =>
  toAsciiDigits(h)
    .toLowerCase()
    .replace(/[\s._\-#:]/g, '');
const ROLL_HEADERS = new Set(['roll', 'rollno', 'rollnumber', 'রোল', 'রোলনং', 'রোলনম্বর']);
const CODE_HEADERS = new Set([
  'code',
  'studentcode',
  'studentid',
  'কোড',
  'শিক্ষার্থীরকোড',
  'শিক্ষার্থীকোড',
  'স্টুডেন্টকোড',
]);
const SET_HEADERS = new Set(['set', 'setcode', 'সেট', 'সেটকোড']);
const QUESTION_HEADER = /^(?:q|প্রশ্ন|প্র)?(\d{1,3})$/u;

/** A set as typed: one of A–D, ক–ঘ, 1–4 (Bangla digits too); null: none of them. */
export function parseOmrSet(text: string): OmrSetCode | null {
  const chars = Array.from(text.trim());
  const o = chars.length === 1 ? optionOf(chars[0]!) : null;
  return o === null ? null : OMR_SET_CODES[o]!;
}

/**
 * A results CSV (ET-3a.7): a header row (roll and/or student code, set, q1 … qN; other columns such
 * as a name are ignored), then one row per student. Read alone, with no student or key: the
 * problems of the file and of each row's cells. `checkOmrRows` matches the rows.
 */
export function readOmrCsv(text: string): OmrCsvRead {
  const all = parseCsvRows(text);
  const empty: OmrCsvRead = { problems: [{ code: 'EMPTY' }], questionCount: 0, rows: [] };
  if (all.length === 0) return empty;
  const [header, ...data] = all;
  const problems: OmrFileProblem[] = [];
  let roll = -1;
  let code = -1;
  let set = -1;
  const questions = new Map<number, number>();
  const seen = new Set<string>();
  header!.cells.forEach((raw, col) => {
    const k = headerKey(raw);
    if (k === '') return;
    const q = QUESTION_HEADER.exec(k);
    const name = q ? `q${Number(q[1])}` : k;
    const known = ROLL_HEADERS.has(k) || CODE_HEADERS.has(k) || SET_HEADERS.has(k) || q;
    if (known && seen.has(name)) {
      problems.push({ code: 'DUPLICATE_COLUMN', column: raw.trim() });
      return;
    }
    seen.add(name);
    if (ROLL_HEADERS.has(k)) roll = col;
    else if (CODE_HEADERS.has(k)) code = col;
    else if (SET_HEADERS.has(k)) set = col;
    else if (q) questions.set(Number(q[1]), col);
  });
  if (roll < 0 && code < 0) problems.push({ code: 'NO_ID_COLUMN' });
  if (set < 0) problems.push({ code: 'NO_SET_COLUMN' });
  const count = questions.size;
  if (count === 0) problems.push({ code: 'NO_QUESTIONS' });
  else if (count > OMR_LIMITS.questions) {
    problems.push({ code: 'TOO_MANY_QUESTIONS', count, max: OMR_LIMITS.questions });
  } else {
    for (let n = 1; n <= count; n++) {
      if (!questions.has(n)) {
        problems.push({ code: 'QUESTION_GAP', count: n });
        break;
      }
    }
  }
  if (data.length > OMR_LIMITS.csvRows) {
    problems.push({ code: 'TOO_MANY_ROWS', count: data.length, max: OMR_LIMITS.csvRows });
  }
  if (problems.length > 0) return { problems, questionCount: count, rows: [] };

  const cellAt = (cells: string[], col: number) => (col < 0 ? '' : (cells[col] ?? '').trim());
  const rows = data.map(({ line, cells }): OmrCsvRow => {
    const rowProblems: OmrRowProblem[] = [];
    const rollText = toAsciiDigits(cellAt(cells, roll));
    const codeText = toAsciiDigits(cellAt(cells, code)).toUpperCase();
    const setText = cellAt(cells, set);
    if (rollText === '' && codeText === '') rowProblems.push({ code: 'NO_STUDENT_ID' });
    else if (rollText !== '' && !/^\d{1,6}$/.test(rollText)) {
      rowProblems.push({ code: 'BAD_ROLL', text: rollText });
    }
    const setCode = setText === '' ? null : parseOmrSet(setText);
    if (setText === '') rowProblems.push({ code: 'NO_SET' });
    else if (setCode === null) rowProblems.push({ code: 'BAD_SET', text: setText });
    const answers: number[] = [];
    for (let n = 1; n <= count; n++) {
      const text = cellAt(cells, questions.get(n)!);
      const a = parseOmrAnswer(text);
      if (a === null) rowProblems.push({ code: 'BAD_ANSWER', question: n, text });
      answers.push(a ?? OMR_BLANK);
    }
    return {
      line,
      roll: rollText || null,
      code: codeText || null,
      set: setText || null,
      setCode,
      answers,
      problems: rowProblems,
    };
  });
  return { problems: [], questionCount: count, rows };
}

/** A student of the section's sheet, as the rows are matched against. */
export interface OmrStudentRef {
  studentId: string;
  studentCode: string;
  roll: number | null;
  nameBn: string | null;
  nameEn: string | null;
}

/** A row of the preview: the file's row matched with its student, its key and its score. */
export interface OmrPreviewRow {
  line: number;
  given: { roll: string | null; code: string | null; set: string | null };
  student: OmrStudentRef | null;
  setCode: OmrSetCode | null;
  /** The answers to the set's key's questions (what a confirm sends). */
  answers: number[];
  /** Null while a problem stops it. */
  score: OmrScore | null;
  /** The student's MCQ part's mark today. */
  mark: MarkCell | null;
  /** The student already has confirmed answers that this replaces. */
  replaces: boolean;
  /** What the confirm writes over, said on the row (ET-3a.10; `omrOverwrite`). */
  overwrites: OmrOverwrite | null;
  problems: OmrRowProblem[];
}

/**
 * Matches each row with a student of the section's sheet (by roll, by student code, or both, which
 * must agree), its set's key and its score; adds the row problems that need them.
 */
export function checkOmrRows(
  read: OmrCsvRead,
  ctx: {
    students: readonly OmrStudentRef[];
    keys: ReadonlyMap<OmrSetCode, readonly number[]>;
    fullMarks: number;
    marks?: ReadonlyMap<string, MarkCell>;
    /** The students' confirmed answers: the MCQ mark each confirm wrote (hundredths). */
    scans?: ReadonlyMap<string, number>;
  },
): OmrPreviewRow[] {
  const byRoll = new Map<number, OmrStudentRef>();
  for (const s of ctx.students) if (s.roll !== null) byRoll.set(s.roll, s);
  const byCode = new Map(ctx.students.map((s) => [s.studentCode.toUpperCase(), s]));
  const firstLine = new Map<string, number>();
  return read.rows.map((row) => {
    const problems = [...row.problems];
    let student: OmrStudentRef | null = null;
    const badId = problems.some((p) => p.code === 'NO_STUDENT_ID' || p.code === 'BAD_ROLL');
    if (!badId) {
      const r = row.roll !== null ? (byRoll.get(Number(row.roll)) ?? null) : null;
      const c = row.code !== null ? (byCode.get(row.code) ?? null) : null;
      if ((row.roll !== null && !r) || (row.code !== null && !c)) {
        problems.push({ code: 'UNKNOWN_STUDENT' });
      } else if (r && c && r.studentId !== c.studentId) {
        problems.push({ code: 'ROLL_CODE_MISMATCH' });
      } else {
        student = r ?? c;
      }
    }
    if (student) {
      const earlier = firstLine.get(student.studentId);
      if (earlier !== undefined) problems.push({ code: 'DUPLICATE_STUDENT', line: earlier });
      else firstLine.set(student.studentId, row.line);
    }
    const key = row.setCode ? ctx.keys.get(row.setCode) : undefined;
    if (row.setCode && !key) problems.push({ code: 'NO_KEY_FOR_SET' });
    let answers = row.answers;
    if (key) {
      if (row.answers.length < key.length) {
        problems.push({ code: 'MISSING_ANSWERS', count: row.answers.length, needed: key.length });
      }
      const extra = row.answers.slice(key.length).filter((a) => a !== OMR_BLANK).length;
      if (extra > 0) problems.push({ code: 'TOO_MANY_ANSWERS', count: extra, needed: key.length });
      answers = row.answers.slice(0, key.length);
    }
    const score = problems.length === 0 && key ? scoreOmr(answers, key, ctx.fullMarks) : null;
    const mark = student ? (ctx.marks?.get(student.studentId) ?? null) : null;
    const written = student ? (ctx.scans?.get(student.studentId) ?? null) : null;
    return {
      line: row.line,
      given: { roll: row.roll, code: row.code, set: row.set },
      student,
      setCode: row.setCode,
      answers,
      score,
      mark,
      replaces: written !== null,
      overwrites: omrOverwrite(mark, written, score?.scoreH ?? null),
      problems,
    };
  });
}

// ─────────────────────────── Views ───────────────────────────

/** A set's key. */
export interface OmrKeyView {
  setCode: OmrSetCode;
  questionCount: number;
  /** One option (0–3) per question. */
  answers: number[];
  source: OmrKeySource;
  updatedAt: string;
  updatedBy: PersonRef | null;
}

/** An MCQ part of the exam subject, with its keys (ET-3a.2). */
export interface OmrPartView {
  key: string;
  nameBn: string;
  nameEn: string;
  fullMarks: number;
  keys: OmrKeyView[];
  /** The sets with confirmed answers, and how many marks a key change left to re-score. */
  used: OmrKeyUse[];
}

/** A set's key in use (ET-3a.11). */
export interface OmrKeyUse {
  setCode: OmrSetCode;
  /** Students of every section with confirmed answers of this set. */
  confirmed: number;
  /** Of them, marks the confirm wrote that today's key scores otherwise: a re-score rewrites them. */
  rescore: number;
}

/** A locked question paper of the exam subject whose sets can fill a part's keys (ET-3a.9). */
export interface OmrPaperRef {
  id: string;
  title: string;
  /** Its MCQ parts (a key is filled for one of them). */
  mcqParts: string[];
  sets: OmrSetCode[];
  mcqCount: number;
  version: number;
}

/** A section whose results the caller may enter (the marks sheet's rule, ET-3a.5). */
export interface OmrSectionRef {
  id: string;
  name: string;
  /** Students of the section who sit the subject. */
  students: number;
  sheetStatus: MarkSheetStatus;
}

/** GET /exams/:id/subjects/:examSubjectId/omr. */
export interface OmrSubjectView {
  examSubject: {
    id: string;
    exam: {
      id: string;
      nameBn: string;
      nameEn: string;
      status: ExamStatus;
      startsOn: IsoDate;
      endsOn: IsoDate;
    };
    classLevel: { id: string; nameBn: string; nameEn: string };
    subject: { id: string; code: string; nameBn: string; nameEn: string };
  };
  /**
   * Its parts of kind MCQ; none: its marks have no MCQ part and nothing is written. Without
   * `can.seeKeys` each part's `keys` is empty (the results screen has the sets from the results).
   */
  parts: OmrPartView[];
  /** The locked papers that can fill a key; empty without `can.seeKeys`. */
  papers: OmrPaperRef[];
  sections: OmrSectionRef[];
  can: {
    /**
     * The keys and the papers (ET-3a.5): OWNER/ADMIN, or a teacher of the subject in an active
     * section of the exam's class and year (the question papers' rule).
     */
    seeKeys: boolean;
    /** `seeKeys`, and the exam is not archived. */
    editKeys: boolean;
    /** `seeKeys`, and the exam is open: results scored against the keys (typed or a CSV). */
    results: boolean;
    /** The exam is open (its roster is taken): the sheets' print. */
    print: boolean;
  };
}

/** A student's confirmed answers. */
export interface OmrScanView {
  setCode: OmrSetCode;
  answers: number[];
  source: OmrSource;
  confirmedAt: string | null;
  enteredBy: PersonRef | null;
  /** Scored against the set's key today (null: the set has no key now). */
  score: OmrScore | null;
  /** The MCQ mark the confirm wrote (hundredths). */
  writtenH: number;
  /** The mark on the sheet against the answers and today's key (`omrScanState`). */
  state: OmrScanState;
}

/** A key as a preview or a confirm used it: a confirm refuses a key changed since (409 KEY_CHANGED). */
export interface OmrKeyStamp {
  setCode: OmrSetCode;
  updatedAt: string;
}

/** A set's key without its answers: what the results screens need (send the stamp back). */
export interface OmrKeyInfo extends OmrKeyStamp {
  questionCount: number;
}

/** The keys' stamps as a confirm sends them. */
export const omrStamps = (keys: readonly OmrKeyStamp[]): OmrKeyStamp[] =>
  keys.map(({ setCode, updatedAt }) => ({ setCode, updatedAt }));

/** GET /exams/:id/subjects/:examSubjectId/omr/results?sectionId=&part=. */
export interface OmrResultsView {
  section: { id: string; name: string };
  part: { key: string; nameBn: string; nameEn: string; fullMarks: number };
  sheet: { id: string | null; status: MarkSheetStatus; version: number };
  students: (OmrStudentRef & { mark: MarkCell | null; scan: OmrScanView | null })[];
  keys: OmrKeyInfo[];
}

/** POST …/omr/results/preview: the file read and matched; nothing is saved. */
export interface OmrCsvPreview {
  questionCount: number;
  problems: OmrFileProblem[];
  rows: OmrPreviewRow[];
  /** The keys the scores used; the confirm sends their stamps back (`omrStamps`). */
  keys: OmrKeyInfo[];
  limits: { rows: number; characters: number };
}

/** POST …/omr/results/confirm. */
export interface OmrConfirmResult {
  /**
   * A retry of the last confirm (its answer was lost): saved before, nothing written again. Its
   * counts are not known again, so `results` is empty and the counts are 0: the screen says
   * "already saved".
   */
  replayed: boolean;
  /** `keptAbsent`: the student is absent and the entry did not say to write over it (ET-3a.10). */
  results: { studentId: string; scoreH: number; changed: boolean; keptAbsent: boolean }[];
  /** Students whose MCQ mark changed. */
  marksChanged: number;
  /** Students kept absent: nothing written for them, their answers not kept. */
  keptAbsent: number;
  sheet: { id: string; status: MarkSheetStatus; version: number };
}

/** A student's MCQ mark as it is now: the 409 MARKS_CHANGED body's `marks` (ET-3a.10). */
export interface OmrMarkNow {
  studentId: string;
  mark: MarkCell | null;
}

/** POST …/omr/keys/rescore (ET-3a.11): a set's confirmed answers scored again with today's key. */
export interface OmrRescoreResult {
  /** A retry of the same re-score: nothing written again. */
  replayed: boolean;
  /** Marks rewritten with today's key. */
  marksChanged: number;
  /** Sheets submitted or locked: nothing written there (the office returns them first). */
  refused: { sectionId: string; name: string; status: MarkSheetStatus; count: number }[];
  /** Marks changed on the marks sheet since the confirm (or absent): left as they are. */
  kept: number;
  /** Marks in sections that are not the caller's (a teacher re-scores their own). */
  notYours: number;
}

/** A section whose sheet holds marks of a key: the 409 KEY_IN_USE body's `sections`. */
export interface OmrKeyInUse {
  id: string;
  name: string;
  status: MarkSheetStatus;
}

/** GET …/omr/print?sectionId=: what the sheets print besides the part and its questions. */
export interface OmrPrintView {
  institute: {
    nameBn: string | null;
    nameEn: string | null;
    addressBn: string | null;
    addressEn: string | null;
    eiin: string | null;
    logoFileId: string | null;
  };
  exam: { nameBn: string; nameEn: string; academicYear: string };
  classLevel: { nameBn: string; nameEn: string };
  section: { id: string; name: string };
  subject: { code: string; nameBn: string; nameEn: string };
  students: (OmrStudentRef & { candidateId: string })[];
}
