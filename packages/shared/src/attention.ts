import type { AttendanceCounts } from './attendance.js';
import type { IsoDate } from './dates.js';

/*
 * Students needing attention (workload item d): low attendance (the attendance module) and falling
 * marks (the exams module). Each module answers its own half; the dashboard card and
 * /students/attention merge them by student.
 */

/** Attendance is judged over the institute's last this many school days (dates with a register). */
export const ATTENTION_SCHOOL_DAYS = 30;
/** A student needs this many counted days in that window before their percentage is judged. */
export const ATTENTION_MIN_DAYS = 10;
/** The threshold's default and bounds (`attendance_settings.attention_attendance_percent`). */
export const ATTENTION_PERCENT_DEFAULT = 75;
export const ATTENTION_PERCENT_MIN = 1;
export const ATTENTION_PERCENT_MAX = 100;
/** Falling marks: a drop of 10 percentage points or more, in hundredths (SA-1: a constant). */
export const FALLING_DROP_H = 1000;

/** The student as both lists show them (OWNER/ADMIN only: the guardian's phone is included). */
export interface AttentionStudent {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  roll: number | null;
  section: { id: string; name: string };
  classLevel: { id: string; nameBn: string; nameEn: string };
  /** The primary guardian's phone, for a call link; null when none is recorded. */
  guardianPhone: string | null;
}

/** GET /attendance/reports/low-attendance. */
export interface LowAttendanceReport {
  /** The window: the oldest and newest of the last school days; null `from` when there are none. */
  from: IsoDate | null;
  to: IsoDate;
  schoolDays: number;
  thresholdPercent: number;
  leaveCountsAsAbsent: boolean;
  /** Lowest percentage first. */
  students: (AttentionStudent & { counts: AttendanceCounts; percent: number })[];
}

/** GET /exams/reports/falling. */
export interface FallingMarksReport {
  /** Per class: the two published exams compared (classes with fewer than two are left out). */
  classes: {
    classLevel: { id: string; nameBn: string; nameEn: string };
    previous: FallingExamRef;
    latest: FallingExamRef;
  }[];
  /** Biggest drop first, then those with only a new fail. */
  students: (AttentionStudent & {
    previous: FallingExamRef & { percentH: number };
    latest: FallingExamRef & { percentH: number };
    /** previous − latest percentage, in hundredths, when it is at least FALLING_DROP_H; else null. */
    dropH: number | null;
    /** Subjects failed in the latest exam that were passed in the previous one. */
    newlyFailed: { id: string; code: string; nameBn: string; nameEn: string }[];
  })[];
}

export interface FallingExamRef {
  examId: string;
  examClassId: string;
  nameBn: string;
  nameEn: string;
}

/** One student's published result in one exam, as the falling rule needs it. */
export interface FallingInput {
  percentH: number;
  /** Absent from every subject: not compared. */
  absentFromAll: boolean;
  /** Per subject (by subject, not exam subject, so two exams line up). */
  subjects: { subjectId: string; passed: boolean; optional: boolean }[];
}

/**
 * Whether marks fell from `previous` to `latest`: a drop of FALLING_DROP_H or more, or a subject
 * failed now that was passed before (absent counts as failed, as on the tabulation). A subject
 * that only one exam has is not compared. `ignoreOptional`: GPA mode, where a failed 4th subject
 * fails nobody, so it is no new fail either. Null when neither happened, or either exam was
 * missed entirely.
 */
export function fallingMarks(
  previous: FallingInput,
  latest: FallingInput,
  ignoreOptional: boolean,
): { dropH: number | null; newlyFailed: string[] } | null {
  if (previous.absentFromAll || latest.absentFromAll) return null;
  const drop = previous.percentH - latest.percentH;
  const dropH = drop >= FALLING_DROP_H ? drop : null;
  const passedBefore = new Set(previous.subjects.filter((s) => s.passed).map((s) => s.subjectId));
  const newlyFailed = latest.subjects
    .filter((s) => !s.passed && !(ignoreOptional && s.optional) && passedBefore.has(s.subjectId))
    .map((s) => s.subjectId);
  return dropH === null && newlyFailed.length === 0 ? null : { dropH, newlyFailed };
}

/** Low attendance: judged only with enough counted days, and strictly below the threshold. */
export function isLowAttendance(
  counts: AttendanceCounts,
  percent: number | null,
  thresholdPercent: number,
  leaveCountsAsAbsent: boolean,
): percent is number {
  const counted =
    counts.present + counts.late + counts.absent + (leaveCountsAsAbsent ? counts.leave : 0);
  return percent !== null && counted >= ATTENTION_MIN_DAYS && percent < thresholdPercent;
}

export type AttentionReason = 'attendance' | 'marks';

/** One student on the merged list, with whichever of the two reasons apply. */
export interface AttentionRow {
  student: AttentionStudent;
  reasons: AttentionReason[];
  attendance: { percent: number; counts: AttendanceCounts } | null;
  marks: {
    dropH: number | null;
    newlyFailed: FallingMarksReport['students'][number]['newlyFailed'];
    previous: FallingMarksReport['students'][number]['previous'];
    latest: FallingMarksReport['students'][number]['latest'];
  } | null;
}

/**
 * The two halves merged by student, for the dashboard card and /students/attention. Either half
 * may be missing (its module off, or its request not answered yet). Order: both reasons first,
 * then low attendance (lowest first), then falling marks (biggest drop first), each half keeping
 * the order its report gave.
 */
export function attentionRows(
  low: LowAttendanceReport | null | undefined,
  falling: FallingMarksReport | null | undefined,
): AttentionRow[] {
  const rows = new Map<string, AttentionRow>();
  const order: string[] = [];
  const row = (s: AttentionStudent): AttentionRow => {
    let r = rows.get(s.id);
    if (!r) {
      r = { student: s, reasons: [], attendance: null, marks: null };
      rows.set(s.id, r);
      order.push(s.id);
    }
    return r;
  };
  for (const s of low?.students ?? []) {
    const { counts, percent, ...student } = s;
    const r = row(student);
    r.reasons.push('attendance');
    r.attendance = { percent, counts };
  }
  for (const s of falling?.students ?? []) {
    const { previous, latest, dropH, newlyFailed, ...student } = s;
    const r = row(student);
    r.reasons.push('marks');
    r.marks = { dropH, newlyFailed, previous, latest };
  }
  const all = order.map((id) => rows.get(id)!);
  return [
    ...all.filter((r) => r.reasons.length === 2),
    ...all.filter((r) => r.reasons.length === 1),
  ];
}
