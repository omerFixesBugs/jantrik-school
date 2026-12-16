/**
 * A class's pass/fail summary and fail list (docs/plans/phase1-workload.md, item c), from the
 * tabulation's rows (live before publish, the snapshot after): no grading is done here, only
 * counting what the results already say. Pure: the API reads the rows, this counts.
 */
import type { CodedRef, ResultRow } from './exams-api.js';
import type { ExamResultMode } from './exams.js';

/** How a class or section did. `passPercentH`: passed of those who sat it, in hundredths. */
export interface ResultCounts {
  /** Students on the exam's roster. */
  candidates: number;
  /** Absent from every subject. */
  absent: number;
  /** A mark still to come (before publish only). */
  incomplete: number;
  passed: number;
  failed: number;
  /** passed / (passed + failed), cut to hundredths of a percent; null when nobody sat it. */
  passPercentH: number | null;
}

export interface SubjectResultCounts {
  examSubjectId: string;
  /** Students who take the subject (a 4th subject: those who chose it). */
  candidates: number;
  absent: number;
  incomplete: number;
  passed: number;
  failed: number;
  passPercentH: number | null;
  /** GPA and DIVISION modes: how many got each letter, in the bands' order; empty in MARKS. */
  grades: { letter: string; count: number }[];
}

export interface FailedSubject {
  examSubjectId: string;
  status: 'COMPLETE' | 'ABSENT';
  obtainedH: number;
  fullMarks: number;
  letter: string | null;
}

export interface FailingStudent {
  studentId: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  roll: number | null;
  section: { id: string; name: string };
  totalH: number;
  fullMarks: number;
  /** The subjects that failed them (absent counts as failed); empty when only the total did. */
  failed: FailedSubject[];
}

export interface ClassResultsSummary {
  total: ResultCounts;
  sections: ({ section: { id: string; name: string } } & ResultCounts)[];
  subjects: SubjectResultCounts[];
  failing: FailingStudent[];
}

/** GET /exams/:id/results-summary: every class of the exam (or the one asked for). */
export interface ExamResultsSummary {
  exam: { id: string; nameBn: string; nameEn: string; resultMode: ExamResultMode };
  classes: ({
    examClassId: string;
    classLevel: CodedRef;
    /** PREVIEW: not published yet, so marks can still change (the screen says "provisional"). */
    source: 'PREVIEW' | 'PUBLISHED';
    /** Published, but marks changed since: republish to bring them in. */
    stale: boolean;
    subjectNames: { examSubjectId: string; subject: CodedRef }[];
  } & ClassResultsSummary)[];
}

type Outcome = 'absent' | 'incomplete' | 'passed' | 'failed';

/** Absent from the whole exam: every subject marked absent. */
const absentFromAll = (row: ResultRow) =>
  row.subjects.length > 0 && row.subjects.every((s) => s.status === 'ABSENT');

export function rowOutcome(row: ResultRow): Outcome {
  if (absentFromAll(row)) return 'absent';
  if (!row.complete) return 'incomplete';
  return row.passed ? 'passed' : 'failed';
}

const percentH = (passed: number, failed: number) =>
  passed + failed === 0 ? null : Math.floor((passed * 10000) / (passed + failed));

function counts(rows: ResultRow[]): ResultCounts {
  const c = { candidates: rows.length, absent: 0, incomplete: 0, passed: 0, failed: 0 };
  for (const row of rows) c[rowOutcome(row)] += 1;
  return { ...c, passPercentH: percentH(c.passed, c.failed) };
}

/**
 * The class's summary. `subjects`: the exam's subjects in their order; `bandLetters`: the grading
 * bands' letters, best first (the grade spread follows them; letters not in it come last).
 * A failed 4th subject fails nobody in GPA mode, so it is left out of a student's failed subjects
 * (it still counts in that subject's own pass rate).
 */
export function summarizeClassResults(input: {
  mode: ExamResultMode;
  subjects: { examSubjectId: string }[];
  bandLetters: string[];
  rows: ResultRow[];
}): ClassResultsSummary {
  const { mode, rows } = input;
  const bySection = new Map<string, { section: ResultRow['section']; rows: ResultRow[] }>();
  for (const row of rows) {
    const entry = bySection.get(row.section.id) ?? { section: row.section, rows: [] };
    entry.rows.push(row);
    bySection.set(row.section.id, entry);
  }
  const sections = [...bySection.values()]
    .sort((a, b) => a.section.name.localeCompare(b.section.name, 'bn'))
    .map((s) => ({ section: s.section, ...counts(s.rows) }));

  const subjects = input.subjects.map(({ examSubjectId }) => {
    const cells = rows.flatMap((r) => r.subjects.filter((s) => s.examSubjectId === examSubjectId));
    const c = { candidates: cells.length, absent: 0, incomplete: 0, passed: 0, failed: 0 };
    const letters = new Map<string, number>();
    for (const cell of cells) {
      if (cell.status === 'ABSENT') c.absent += 1;
      else if (cell.status === 'INCOMPLETE') c.incomplete += 1;
      else {
        c[cell.passed ? 'passed' : 'failed'] += 1;
        if (mode !== 'MARKS' && cell.letter) {
          letters.set(cell.letter, (letters.get(cell.letter) ?? 0) + 1);
        }
      }
    }
    const order = (letter: string) => {
      const i = input.bandLetters.indexOf(letter);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    const grades = [...letters.entries()]
      .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
      .map(([letter, count]) => ({ letter, count }));
    return { examSubjectId, ...c, passPercentH: percentH(c.passed, c.failed), grades };
  });

  const failing = rows
    .filter((r) => rowOutcome(r) === 'failed')
    .map((r) => ({
      studentId: r.studentId,
      studentCode: r.studentCode,
      nameBn: r.nameBn,
      nameEn: r.nameEn,
      roll: r.roll,
      section: r.section,
      totalH: r.totalH,
      fullMarks: r.fullMarks,
      failed: r.subjects
        .filter((s) => !s.passed && s.status !== 'INCOMPLETE' && !(mode === 'GPA' && s.optional))
        .map((s) => ({
          examSubjectId: s.examSubjectId,
          status: s.status as 'COMPLETE' | 'ABSENT',
          obtainedH: s.obtainedH,
          fullMarks: s.fullMarks,
          letter: s.letter,
        })),
    }))
    .sort(
      (a, b) =>
        a.section.name.localeCompare(b.section.name, 'bn') ||
        (a.roll ?? Number.MAX_SAFE_INTEGER) - (b.roll ?? Number.MAX_SAFE_INTEGER) ||
        a.studentCode.localeCompare(b.studentCode),
    );

  return { total: counts(rows), sections, subjects, failing };
}
