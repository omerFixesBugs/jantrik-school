import { describe, expect, it } from 'vitest';
import {
  LESSON_EVAL_EDIT_DAYS,
  LESSON_MARK_LABELS,
  LESSON_MARKS,
  emptyLessonTotals,
  lessonEvalDateAccess,
  lessonEvalWritableRange,
  lessonMarkLabelClashes,
  lessonMarkLabelKey,
  lessonMarkTotals,
} from './lesson-eval.js';
import { lessonEvalEntrySchema, lessonEvalSheetQuerySchema } from './lesson-eval-schema.js';
import { LABEL_KEYS, labelKeyProblem } from './setup-values.js';
import { updateLabelsSchema } from './setup.js';
import { formatHijriMonthSpan } from './hijri.js';

const year = { start: '2026-01-01', end: '2026-12-31' };

describe('lesson marks', () => {
  it('has four fixed marks, each with a word and a short form among the label keys', () => {
    expect(LESSON_MARKS).toEqual(['GOOD', 'AVERAGE', 'WEAK', 'ABSENT']);
    for (const m of LESSON_MARKS) {
      expect(LABEL_KEYS).toContain(lessonMarkLabelKey(m));
      expect(LABEL_KEYS).toContain(lessonMarkLabelKey(m, true));
    }
    expect(lessonMarkLabelKey('AVERAGE')).toBe('lesson_mark_average');
    expect(lessonMarkLabelKey('ABSENT', true)).toBe('lesson_mark_absent_short');
    expect(LESSON_MARK_LABELS.lesson_mark_good).toEqual(['ভালো', 'Good']);
    expect(LESSON_MARK_LABELS.lesson_mark_absent).toEqual(['অনুপস্থিত', 'Absent']);
    expect(LESSON_MARK_LABELS.book).toEqual(['বই', 'Book']);
  });

  it('counts each mark and the marked days; cleared cells count nothing', () => {
    expect(lessonMarkTotals([])).toEqual(emptyLessonTotals());
    expect(lessonMarkTotals(['GOOD', 'GOOD', null, 'WEAK', 'ABSENT', 'AVERAGE', 'GOOD'])).toEqual({
      GOOD: 3,
      AVERAGE: 1,
      WEAK: 1,
      ABSENT: 1,
      marked: 6,
    });
  });
});

describe('the dates a person may mark', () => {
  const today = '2026-06-15';
  const teacher = { today, year, isAdmin: false };
  const admin = { today, year, isAdmin: true };

  it('never a future date, for anyone', () => {
    expect(lessonEvalDateAccess('2026-06-16', teacher)).toEqual({
      allowed: false,
      reason: 'FUTURE_DATE',
    });
    expect(lessonEvalDateAccess('2026-06-16', admin)).toEqual({
      allowed: false,
      reason: 'FUTURE_DATE',
    });
  });

  it('teachers: today and the 7 days before; admins any day of the year, as a late edit', () => {
    expect(LESSON_EVAL_EDIT_DAYS).toBe(7);
    expect(lessonEvalDateAccess(today, teacher)).toEqual({ allowed: true, lateEdit: false });
    expect(lessonEvalDateAccess('2026-06-08', teacher)).toEqual({ allowed: true, lateEdit: false });
    expect(lessonEvalDateAccess('2026-06-07', teacher)).toEqual({
      allowed: false,
      reason: 'EDIT_WINDOW_CLOSED',
    });
    expect(lessonEvalDateAccess('2026-06-07', admin)).toEqual({ allowed: true, lateEdit: true });
    expect(lessonEvalDateAccess('2026-01-01', admin)).toEqual({ allowed: true, lateEdit: true });
  });

  it('never outside the academic year', () => {
    const early = { ...teacher, today: '2026-01-03' };
    expect(lessonEvalDateAccess('2025-12-31', early)).toEqual({
      allowed: false,
      reason: 'OUTSIDE_YEAR',
    });
    expect(lessonEvalDateAccess('2025-12-31', { ...admin, today: '2026-01-03' })).toEqual({
      allowed: false,
      reason: 'OUTSIDE_YEAR',
    });
  });

  it('the writable range: clipped to the year and to today', () => {
    expect(lessonEvalWritableRange(teacher)).toEqual({ from: '2026-06-08', to: today });
    expect(lessonEvalWritableRange(admin)).toEqual({ from: '2026-01-01', to: today });
    expect(lessonEvalWritableRange({ ...teacher, today: '2026-01-03' })).toEqual({
      from: '2026-01-01',
      to: '2026-01-03',
    });
    // Before the year starts nothing is writable; after it ends, only its last days (teachers).
    expect(lessonEvalWritableRange({ ...teacher, today: '2025-12-20' })).toBeNull();
    expect(lessonEvalWritableRange({ ...teacher, today: '2027-01-03' })).toEqual({
      from: '2026-12-27',
      to: '2026-12-31',
    });
    expect(lessonEvalWritableRange({ ...teacher, today: '2027-02-01' })).toBeNull();
  });
});

describe('request schemas', () => {
  const entry = {
    sectionId: '0190a4b2-0000-7000-8000-000000000001',
    subjectId: '0190a4b2-0000-7000-8000-000000000002',
    bookId: null,
    studentId: '0190a4b2-0000-7000-8000-000000000003',
    date: '2026-06-15',
    mark: 'GOOD',
    submissionId: '0190a4b2-0000-7000-8000-000000000004',
    baseVersion: null,
  };

  it('takes a mark or null (a clear), a book or null, and the version it started from', () => {
    expect(lessonEvalEntrySchema.parse(entry)).toEqual(entry);
    expect(lessonEvalEntrySchema.parse({ ...entry, mark: null, baseVersion: 2 }).mark).toBeNull();
    expect(lessonEvalEntrySchema.parse({ ...entry, bookId: undefined }).bookId).toBeNull();
    expect(lessonEvalEntrySchema.safeParse({ ...entry, mark: 'FAIR' }).success).toBe(false);
    expect(lessonEvalEntrySchema.safeParse({ ...entry, baseVersion: 0 }).success).toBe(false);
    expect(lessonEvalEntrySchema.safeParse({ ...entry, date: '2026-6-15' }).success).toBe(false);
  });

  it('a sheet is a section, a subject, an optional book and a month', () => {
    const q = { sectionId: entry.sectionId, subjectId: entry.subjectId, month: '2026-06' };
    expect(lessonEvalSheetQuerySchema.parse(q)).toEqual({ ...q, bookId: null });
    expect(lessonEvalSheetQuerySchema.safeParse({ ...q, month: '2026-13' }).success).toBe(false);
  });
});

describe('the mark words on the labels screen', () => {
  it('short forms are at most 4 characters; the words up to 40 as every label', () => {
    expect(labelKeyProblem('lesson_mark_good_short', 'ভালো')).toBeNull();
    expect(labelKeyProblem('lesson_mark_good_short', 'অনুপস্থিত')).not.toBeNull();
    expect(labelKeyProblem('lesson_mark_good', 'অনুপস্থিত')).toBeNull();
    const ok = updateLabelsSchema.safeParse({
      labels: [{ key: 'lesson_mark_weak_short', bn: 'দু', en: 'W' }],
    });
    expect(ok.success).toBe(true);
    const long = updateLabelsSchema.safeParse({
      labels: [{ key: 'lesson_mark_weak_short', bn: 'দুর্বল', en: 'W' }],
    });
    expect(long.success).toBe(false);
  });
});

describe('the Hijri months of a month', () => {
  it('names the one or two Hijri months a Gregorian month spans', () => {
    // 1 Jun 2026 is 15 Dhul Hijjah 1447 and 30 Jun 2026 15 Muharram 1448 (Bangladesh, ±0).
    expect(formatHijriMonthSpan('2026-06', 0, 'en')).toBe('Zilhaj 1447 – Muharram 1448 AH');
    expect(formatHijriMonthSpan('2026-06', 0, 'bn')).toBe('জিলহজ ১৪৪৭ – মুহাররম ১৪৪৮ হিজরি');
    expect(formatHijriMonthSpan('2030-01', 0, 'en')).toMatch(/AH$/);
    expect(formatHijriMonthSpan('2000-01', 0, 'en')).toBeNull();
  });
});

describe('the mark words stay apart', () => {
  const defaults = Object.fromEntries(
    Object.entries(LESSON_MARK_LABELS).map(([k, [bn, en]]) => [k, { bn, en }]),
  );

  it('the default words and short forms are all different', () => {
    expect(lessonMarkLabelClashes(defaults)).toEqual([]);
  });

  it('two marks with one word or one short form (spaces, case, Unicode form ignored) clash', () => {
    expect(
      lessonMarkLabelClashes({
        ...defaults,
        lesson_mark_weak_short: { bn: ' ভা ', en: 'W' },
      }).sort(),
    ).toEqual(['lesson_mark_good_short', 'lesson_mark_weak_short']);
    expect(
      lessonMarkLabelClashes({
        ...defaults,
        lesson_mark_average: { bn: 'মোটামুটি', en: 'good' },
      }).sort(),
    ).toEqual(['lesson_mark_average', 'lesson_mark_good']);
    // মো typed as its two parts (ে + া) is the same short form as মো.
    expect(
      lessonMarkLabelClashes({
        ...defaults,
        lesson_mark_weak_short: { bn: 'মো', en: 'W' },
      }).sort(),
    ).toEqual(['lesson_mark_average_short', 'lesson_mark_weak_short']);
    // A word may equal another mark's short form: the grid shows short forms only.
    expect(
      lessonMarkLabelClashes({ ...defaults, lesson_mark_absent: { bn: 'ভা', en: 'Ab' } }),
    ).toEqual([]);
    // Keys not given are not compared.
    expect(lessonMarkLabelClashes({ lesson_mark_good: { bn: 'ক', en: 'k' } })).toEqual([]);
  });
});
