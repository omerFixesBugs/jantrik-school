import type { PersonRef, SectionRef } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';
import type { LabelKey } from './setup-values.js';

/**
 * Daily lesson evaluation (build program item 2, docs/lesson-evaluation.md): one mark per student,
 * subject, book (or none) and day. The rules the API and the screens share.
 */

/** The four marks, in the order they are offered and totalled. */
export const LESSON_MARKS = ['GOOD', 'AVERAGE', 'WEAK', 'ABSENT'] as const;
export type LessonMark = (typeof LESSON_MARKS)[number];

/** Teachers write today and this many days before (DL-5); OWNER/ADMIN any day of the year. */
export const LESSON_EVAL_EDIT_DAYS = 7;

/** A book's names: Bangla required, English and Arabic optional. */
export const LESSON_BOOK_NAME_MAX = 80;

/** The label key of a mark's word (`lesson_mark_good`) or of its short form (`…_short`). */
export const lessonMarkLabelKey = (mark: LessonMark, short = false): LabelKey =>
  `lesson_mark_${mark.toLowerCase()}${short ? '_short' : ''}` as LabelKey;

/**
 * The words every institute type starts with ([bn, en]): the template labels (templates.ts), the
 * labels screen's fallback for a key added after the institute was made, and the screens' last
 * fallback. Renamed on the labels screen.
 */
export const LESSON_MARK_LABELS = {
  book: ['বই', 'Book'],
  lesson_mark_good: ['ভালো', 'Good'],
  lesson_mark_average: ['মোটামুটি', 'Average'],
  lesson_mark_weak: ['দুর্বল', 'Weak'],
  lesson_mark_absent: ['অনুপস্থিত', 'Absent'],
  lesson_mark_good_short: ['ভা', 'G'],
  lesson_mark_average_short: ['মো', 'Av'],
  lesson_mark_weak_short: ['দু', 'W'],
  lesson_mark_absent_short: ['অ', 'Ab'],
} as const satisfies Partial<Record<LabelKey, readonly [bn: string, en: string]>>;

export interface LessonMarkTotals {
  GOOD: number;
  AVERAGE: number;
  WEAK: number;
  ABSENT: number;
  /** Days with any mark. */
  marked: number;
}

export const emptyLessonTotals = (): LessonMarkTotals => ({
  GOOD: 0,
  AVERAGE: 0,
  WEAK: 0,
  ABSENT: 0,
  marked: 0,
});

/** Each mark's count and the days marked (a cleared day counts nothing). */
export function lessonMarkTotals(marks: Iterable<LessonMark | null>): LessonMarkTotals {
  const t = emptyLessonTotals();
  for (const m of marks) {
    if (!m) continue;
    t[m] += 1;
    t.marked += 1;
  }
  return t;
}

export interface LessonEvalDateRules {
  /** The institute's today (never the device's). */
  today: IsoDate;
  /** The section's academic year. */
  year: { start: IsoDate; end: IsoDate };
  isAdmin: boolean;
}

export type LessonEvalDateAccess =
  | { allowed: true; lateEdit: boolean }
  | { allowed: false; reason: 'FUTURE_DATE' | 'OUTSIDE_YEAR' | 'EDIT_WINDOW_CLOSED' };

/**
 * Whether a day may be marked: never a future day (anyone), never outside the year; teachers today
 * and the {@link LESSON_EVAL_EDIT_DAYS} days before; OWNER/ADMIN any earlier day (a late edit).
 */
export function lessonEvalDateAccess(date: IsoDate, r: LessonEvalDateRules): LessonEvalDateAccess {
  if (date > r.today) return { allowed: false, reason: 'FUTURE_DATE' };
  if (date < r.year.start || date > r.year.end) return { allowed: false, reason: 'OUTSIDE_YEAR' };
  if (date >= addDays(r.today, -LESSON_EVAL_EDIT_DAYS)) return { allowed: true, lateEdit: false };
  return r.isAdmin
    ? { allowed: true, lateEdit: true }
    : { allowed: false, reason: 'EDIT_WINDOW_CLOSED' };
}

/** The days a person may mark, as a range (null: none). */
export function lessonEvalWritableRange(
  r: LessonEvalDateRules,
): { from: IsoDate; to: IsoDate } | null {
  const to = r.today < r.year.end ? r.today : r.year.end;
  const window = r.isAdmin ? r.year.start : addDays(r.today, -LESSON_EVAL_EDIT_DAYS);
  const from = window > r.year.start ? window : r.year.start;
  return from <= to ? { from, to } : null;
}

// ─────────────────────────── API shapes ───────────────────────────

export interface LessonEvalBook {
  id: string;
  subjectId: string;
  nameBn: string;
  nameEn: string | null;
  nameAr: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface LessonEvalSubject {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
  isActive: boolean;
  /** Active books only in the pickers; every book on the setup screen. */
  books: LessonEvalBook[];
}

/** GET /lesson-eval/sections: the current year's sections the caller marks, with their subjects. */
export interface LessonEvalSectionsResponse {
  today: IsoDate;
  sections: { section: SectionRef; subjects: LessonEvalSubject[] }[];
}

export interface LessonEvalStudent {
  id: string;
  roll: number | null;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
}

export interface LessonEvalEntryView {
  id: string;
  studentId: string;
  date: IsoDate;
  /** Null: cleared. */
  mark: LessonMark | null;
  version: number;
  submissionId: string;
  savedBy: PersonRef;
  updatedAt: string;
}

/** GET /lesson-eval/sheet: one section, subject (and book) and month. */
export interface LessonEvalSheet {
  today: IsoDate;
  month: string;
  dates: IsoDate[];
  section: SectionRef;
  subject: Omit<LessonEvalSubject, 'books'>;
  book: LessonEvalBook | null;
  year: { start: IsoDate; end: IsoDate };
  /** The days this person may mark (null: none); also false when the subject or book is inactive. */
  writable: { from: IsoDate; to: IsoDate } | null;
  students: LessonEvalStudent[];
  /** The month's rows, cleared ones included (their version matters). */
  entries: LessonEvalEntryView[];
  /** Each student's totals in the academic year for this subject (and book). */
  yearTotals: Record<string, LessonMarkTotals>;
  /** For the print: the section's class teacher and the institute's name and head's title. */
  classTeacher: { name: string; nameBn: string | null } | null;
  institute: {
    nameBn: string | null;
    nameEn: string | null;
    name: string;
    headTitleBn: string | null;
    headTitleEn: string | null;
  };
}

/** PUT /lesson-eval/entries. */
export interface LessonEvalEntryResponse {
  today: IsoDate;
  /** Null only for a clear of a day never marked: nothing was saved. */
  entry: LessonEvalEntryView | null;
  /** A retry answered from the row: nothing changed. */
  replayed: boolean;
}

/** GET /lesson-eval/books?classLevelId=: the class's subjects with every book (setup). */
export interface LessonEvalBooksResponse {
  subjects: LessonEvalSubject[];
}

/** GET /me/children/:id/lesson-eval?month=: a guardian's child, read only. */
export interface ChildLessonEval {
  today: IsoDate;
  month: string;
  dates: IsoDate[];
  /** The child's section this year (null: none). */
  section: SectionRef | null;
  year: { start: IsoDate; end: IsoDate } | null;
  /** Per subject (and book) with any mark this year. */
  subjects: {
    subject: Omit<LessonEvalSubject, 'books' | 'isActive'>;
    book: Pick<LessonEvalBook, 'id' | 'nameBn' | 'nameEn' | 'nameAr'> | null;
    marks: { date: IsoDate; mark: LessonMark }[];
    month: LessonMarkTotals;
    year: LessonMarkTotals;
  }[];
  monthTotals: LessonMarkTotals;
  yearTotals: LessonMarkTotals;
}
