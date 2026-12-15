import { describe, expect, it } from 'vitest';
import type { ResultRow, ResultSubjectCell } from './exams-api.js';
import { rowOutcome, summarizeClassResults } from './exams-summary.js';

const A = { id: 'sa', name: 'ক' };
const B = { id: 'sb', name: 'খ' };

const cell = (examSubjectId: string, over: Partial<ResultSubjectCell> = {}): ResultSubjectCell => ({
  examSubjectId,
  optional: false,
  status: 'COMPLETE',
  obtainedH: 6000,
  fullMarks: 100,
  letter: 'A-',
  gradePoint: 3.5,
  passed: true,
  marks: {},
  ...over,
});

let n = 0;
const row = (over: Partial<ResultRow> & { subjects: ResultSubjectCell[] }): ResultRow => {
  n += 1;
  const failedSubjects = over.subjects.filter((s) => !s.passed && !s.optional).length;
  return {
    studentId: `st${n}`,
    studentCode: `C-${n}`,
    nameBn: `ছাত্র ${n}`,
    nameEn: null,
    roll: n,
    section: A,
    totalH: 12000,
    fullMarks: 200,
    percentH: 6000,
    gpaH: null,
    gpaWithoutOptionalH: null,
    letter: null,
    passed: failedSubjects === 0,
    failedSubjects,
    classPosition: null,
    sectionPosition: null,
    complete: over.subjects.every((s) => s.status !== 'INCOMPLETE'),
    ...over,
  };
};

const fail = (examSubjectId: string, over: Partial<ResultSubjectCell> = {}) =>
  cell(examSubjectId, { passed: false, letter: 'F', gradePoint: 0, obtainedH: 2000, ...over });
// As the tabulation gives it in a grade mode: an absent paper carries the fail letter.
const absent = (examSubjectId: string) =>
  cell(examSubjectId, { status: 'ABSENT', passed: false, letter: 'F', obtainedH: 0 });
const missing = (examSubjectId: string) =>
  cell(examSubjectId, { status: 'INCOMPLETE', passed: false, letter: null });

const SUBJECTS = [{ examSubjectId: 'ban' }, { examSubjectId: 'math' }];
const BANDS = ['A+', 'A', 'A-', 'B', 'C', 'D', 'F'];

describe('summarizeClassResults', () => {
  it('counts each student once: passed, failed, absent from all, incomplete', () => {
    const rows = [
      row({ subjects: [cell('ban'), cell('math')] }),
      row({ subjects: [cell('ban'), cell('math')] }),
      row({ subjects: [cell('ban'), fail('math')] }),
      row({ subjects: [absent('ban'), absent('math')] }),
      row({ subjects: [cell('ban'), missing('math')] }),
    ];
    expect(rows.map(rowOutcome)).toEqual(['passed', 'passed', 'failed', 'absent', 'incomplete']);
    const s = summarizeClassResults({ mode: 'GPA', subjects: SUBJECTS, bandLetters: BANDS, rows });
    // Pass rate: of those who sat and have a result (2 of 3), the absent and incomplete aside.
    expect(s.total).toEqual({
      candidates: 5,
      absent: 1,
      incomplete: 1,
      passed: 2,
      failed: 1,
      passPercentH: 6666,
    });
  });

  it('absent from one subject is a fail, listed as absent', () => {
    const rows = [row({ subjects: [absent('ban'), cell('math')] })];
    const s = summarizeClassResults({ mode: 'GPA', subjects: SUBJECTS, bandLetters: BANDS, rows });
    expect(s.total.failed).toBe(1);
    expect(s.failing[0]!.failed).toEqual([
      { examSubjectId: 'ban', status: 'ABSENT', obtainedH: 0, fullMarks: 100, letter: 'F' },
    ]);
  });

  it("GPA: a failed 4th subject fails nobody and is not in the student's list", () => {
    const rows = [
      row({ subjects: [cell('ban'), cell('math'), fail('agri', { optional: true })] }),
      row({ subjects: [fail('ban'), cell('math'), fail('agri', { optional: true })] }),
    ];
    const s = summarizeClassResults({
      mode: 'GPA',
      subjects: [...SUBJECTS, { examSubjectId: 'agri' }],
      bandLetters: BANDS,
      rows,
    });
    expect(s.total).toMatchObject({ passed: 1, failed: 1 });
    expect(s.failing).toHaveLength(1);
    expect(s.failing[0]!.failed.map((f) => f.examSubjectId)).toEqual(['ban']);
    // The subject's own pass rate still counts it.
    expect(s.subjects.find((x) => x.examSubjectId === 'agri')).toMatchObject({
      candidates: 2,
      passed: 0,
      failed: 2,
      passPercentH: 0,
    });
  });

  it('DIVISION: a total in the fail band fails with no failed subject', () => {
    const rows = [row({ subjects: [cell('ban'), cell('math')], passed: false, failedSubjects: 0 })];
    const s = summarizeClassResults({
      mode: 'DIVISION',
      subjects: SUBJECTS,
      bandLetters: BANDS,
      rows,
    });
    expect(s.failing).toHaveLength(1);
    expect(s.failing[0]!.failed).toEqual([]);
  });

  it("per subject: who took it, the pass rate and the grade spread in the bands' order", () => {
    const rows = [
      row({ subjects: [cell('ban', { letter: 'A' }), cell('math', { letter: 'A+' })] }),
      row({ subjects: [cell('ban', { letter: 'A+' }), cell('math', { letter: 'X' })] }),
      row({ subjects: [cell('ban', { letter: 'A' }), absent('math')] }),
      row({ subjects: [fail('ban'), missing('math')] }),
    ];
    const s = summarizeClassResults({ mode: 'GPA', subjects: SUBJECTS, bandLetters: BANDS, rows });
    expect(s.subjects).toEqual([
      {
        examSubjectId: 'ban',
        candidates: 4,
        absent: 0,
        incomplete: 0,
        passed: 3,
        failed: 1,
        passPercentH: 7500,
        grades: [
          { letter: 'A+', count: 1 },
          { letter: 'A', count: 2 },
          { letter: 'F', count: 1 },
        ],
      },
      {
        examSubjectId: 'math',
        candidates: 4,
        absent: 1,
        incomplete: 1,
        passed: 2,
        failed: 0,
        passPercentH: 10000,
        // A letter outside the bands comes last.
        grades: [
          { letter: 'A+', count: 1 },
          { letter: 'X', count: 1 },
        ],
      },
    ]);
  });

  it('MARKS mode: no grade spread', () => {
    const rows = [row({ subjects: [cell('ban'), cell('math')] })];
    const s = summarizeClassResults({ mode: 'MARKS', subjects: SUBJECTS, bandLetters: [], rows });
    expect(s.subjects.every((x) => x.grades.length === 0)).toBe(true);
  });

  it('by section, and the fail list in section and roll order', () => {
    const rows = [
      row({ section: B, roll: 1, subjects: [fail('ban'), cell('math')] }),
      row({ section: A, roll: 7, subjects: [cell('ban'), fail('math')] }),
      row({ section: A, roll: 2, subjects: [fail('ban'), fail('math')] }),
      row({ section: B, roll: 3, subjects: [cell('ban'), cell('math')] }),
    ];
    const s = summarizeClassResults({ mode: 'GPA', subjects: SUBJECTS, bandLetters: BANDS, rows });
    expect(s.sections.map((x) => [x.section.name, x.candidates, x.passed, x.failed])).toEqual([
      ['ক', 2, 0, 2],
      ['খ', 2, 1, 1],
    ]);
    expect(s.failing.map((f) => [f.section.name, f.roll])).toEqual([
      ['ক', 2],
      ['ক', 7],
      ['খ', 1],
    ]);
    expect(s.failing[0]!.failed.map((f) => f.examSubjectId)).toEqual(['ban', 'math']);
  });

  it('nobody sat it: no pass rate', () => {
    const s = summarizeClassResults({
      mode: 'GPA',
      subjects: SUBJECTS,
      bandLetters: BANDS,
      rows: [row({ subjects: [absent('ban'), absent('math')] })],
    });
    expect(s.total.passPercentH).toBeNull();
    expect(s.subjects[0]!.passPercentH).toBeNull();
  });
});
