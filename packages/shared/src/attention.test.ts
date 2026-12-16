import { describe, expect, it } from 'vitest';
import {
  attentionRows,
  FALLING_DROP_H,
  fallingMarks,
  isLowAttendance,
  type AttentionStudent,
  type FallingInput,
  type FallingMarksReport,
  type LowAttendanceReport,
} from './attention.js';

const result = (
  percentH: number,
  subjects: [string, boolean, boolean?][] = [],
  absentFromAll = false,
): FallingInput => ({
  percentH,
  absentFromAll,
  subjects: subjects.map(([subjectId, passed, optional]) => ({
    subjectId,
    passed,
    optional: optional ?? false,
  })),
});

describe('fallingMarks', () => {
  it('flags a drop of 10 points or more, not 9.99', () => {
    expect(fallingMarks(result(7500), result(6500), false)).toEqual({
      dropH: FALLING_DROP_H,
      newlyFailed: [],
    });
    expect(fallingMarks(result(7500), result(6501), false)).toBeNull();
    expect(fallingMarks(result(6000), result(8000), false)).toBeNull();
  });

  it('flags a subject failed now that was passed before, by subject', () => {
    const before = result(7000, [
      ['bangla', true],
      ['math', true],
      ['science', false],
    ]);
    const now = result(6800, [
      ['bangla', true],
      ['math', false],
      ['science', false],
      ['ict', false],
    ]);
    // science failed both times; ict was not in the previous exam: neither is new.
    expect(fallingMarks(before, now, false)).toEqual({ dropH: null, newlyFailed: ['math'] });
  });

  it('gives both reasons together', () => {
    expect(
      fallingMarks(result(8000, [['math', true]]), result(6000, [['math', false]]), false),
    ).toEqual({ dropH: 2000, newlyFailed: ['math'] });
  });

  it('leaves a failed optional subject out in GPA mode only', () => {
    const before = result(7000, [['agri', true, true]]);
    const now = result(6900, [['agri', false, true]]);
    expect(fallingMarks(before, now, true)).toBeNull();
    expect(fallingMarks(before, now, false)).toEqual({ dropH: null, newlyFailed: ['agri'] });
  });

  it('does not compare an exam the student missed entirely', () => {
    expect(fallingMarks(result(8000), result(0, [['math', false]], true), false)).toBeNull();
    expect(fallingMarks(result(0, [], true), result(5000), false)).toBeNull();
  });
});

describe('isLowAttendance', () => {
  const counts = (present: number, absent: number, late = 0, leave = 0) => ({
    present,
    absent,
    late,
    leave,
  });

  it('is strictly below the threshold', () => {
    expect(isLowAttendance(counts(7, 3), 70, 75, false)).toBe(true);
    expect(isLowAttendance(counts(15, 5), 75, 75, false)).toBe(false);
  });

  it('needs enough counted days', () => {
    expect(isLowAttendance(counts(2, 7), 22.2, 75, false)).toBe(false);
    expect(isLowAttendance(counts(3, 7), 30, 75, false)).toBe(true);
  });

  it('counts leave days only when leave counts as absent', () => {
    expect(isLowAttendance(counts(4, 2, 0, 4), 66.6, 75, false)).toBe(false);
    expect(isLowAttendance(counts(4, 2, 0, 4), 40, 75, true)).toBe(true);
  });

  it('never judges a student with no percentage', () => {
    expect(isLowAttendance(counts(0, 0, 0, 12), null, 75, false)).toBe(false);
  });
});

describe('attentionRows', () => {
  const student = (id: string): AttentionStudent => ({
    id,
    studentCode: id.toUpperCase(),
    nameBn: null,
    nameEn: id,
    roll: 1,
    section: { id: 'sec', name: 'A' },
    classLevel: { id: 'six', nameBn: 'ষষ্ঠ', nameEn: 'Six' },
    guardianPhone: null,
  });
  const counts = { present: 6, late: 0, absent: 6, leave: 0 };
  const low = (...ids: string[]): LowAttendanceReport => ({
    from: '2027-01-01',
    to: '2027-01-30',
    schoolDays: 12,
    thresholdPercent: 75,
    leaveCountsAsAbsent: false,
    students: ids.map((id, i) => ({ ...student(id), counts, percent: 50 + i })),
  });
  const exam = { examId: 'e', examClassId: 'ec', nameBn: 'প', nameEn: 'P' };
  const falling = (...ids: string[]): FallingMarksReport => ({
    classes: [],
    students: ids.map((id) => ({
      ...student(id),
      previous: { ...exam, percentH: 8000 },
      latest: { ...exam, percentH: 6000 },
      dropH: 2000,
      newlyFailed: [],
    })),
  });

  it('merges by student, both reasons first, then each half in its own order', () => {
    const rows = attentionRows(low('a', 'b', 'c'), falling('d', 'b'));
    expect(rows.map((r) => [r.student.id, r.reasons])).toEqual([
      ['b', ['attendance', 'marks']],
      ['a', ['attendance']],
      ['c', ['attendance']],
      ['d', ['marks']],
    ]);
    const b = rows[0]!;
    expect(b.attendance).toEqual({ percent: 51, counts });
    expect(b.marks?.dropH).toBe(2000);
    // The student carries no report fields.
    expect(Object.keys(b.student).sort()).toEqual(Object.keys(student('b')).sort());
  });

  it('takes either half alone', () => {
    expect(attentionRows(undefined, falling('d')).map((r) => r.reasons)).toEqual([['marks']]);
    expect(attentionRows(low('a'), null).map((r) => r.attendance?.percent)).toEqual([50]);
    expect(attentionRows(null, undefined)).toEqual([]);
  });
});
