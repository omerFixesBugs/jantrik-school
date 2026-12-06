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

/** A word as two marks would be told apart by it: Unicode form, spaces and case ignored. */
const sameWord = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

/**
 * The mark words, and the short forms, that equal another mark's in the same language: each mark
 * keeps a word of its own, so colour is never the only difference (DL-3). `values` holds the
 * words in force (the saved ones with the changes over them); a key it lacks is not compared.
 */
export function lessonMarkLabelClashes(
  values: Partial<Record<LabelKey, { bn: string; en: string }>>,
): LabelKey[] {
  const out = new Set<LabelKey>();
  for (const short of [false, true]) {
    for (const lang of ['bn', 'en'] as const) {
      const seen = new Map<string, LabelKey>();
      for (const mark of LESSON_MARKS) {
        const key = lessonMarkLabelKey(mark, short);
        const word = values[key]?.[lang];
        if (word === undefined || sameWord(word) === '') continue;
        const other = seen.get(sameWord(word));
        if (other) {
          out.add(other);
          out.add(key);
        } else seen.set(sameWord(word), key);
      }
    }
  }
  return [...out];
}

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
  /** Every book, inactive ones too: the pickers offer the active ones (an inactive one by link). */
  books: LessonEvalBook[];
}

/** A subject in the sheet's pickers. */
export interface LessonEvalPickerSubject extends LessonEvalSubject {
  /**
   * The section has marks of this subject given before it had books ("no book"): while it has
   * active books they are read only, and the pickers offer them as "no book (earlier)".
   */
  unbookedMarks: boolean;
}

/**
 * GET /lesson-eval/sections: the current year's active sections the caller marks, with their
 * subjects (inactive ones too: the pickers offer the active ones, an inactive one by link).
 */
export interface LessonEvalSectionsResponse {
  today: IsoDate;
  sections: { section: SectionRef; subjects: LessonEvalPickerSubject[] }[];
}

/** Why a sheet is read only (null: it is not; `writable` still holds the days one may mark). */
export type LessonEvalReadOnly =
  /** The section is deactivated. */
  | 'SECTION_INACTIVE'
  | 'SUBJECT_INACTIVE'
  | 'BOOK_INACTIVE'
  /** Marks given before the subject had books: it is marked per book now. */
  | 'BOOK_REQUIRED';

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
  /** The days this person may mark (null: none, always so when the sheet is read only). */
  writable: { from: IsoDate; to: IsoDate } | null;
  readOnly: LessonEvalReadOnly | null;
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
