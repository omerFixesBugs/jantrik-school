import type { IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

// What the browser uses from institute setup, apart from setup.ts (its request schemas) so it
// never loads zod (see dates-schema.ts).

/** `years` later on the calendar (29 Feb → 28 Feb in a non-leap year). */
export function addYears(date: IsoDate, years: number): IsoDate {
  const y = Number(date.slice(0, 4)) + years;
  const rest = date.slice(4);
  // 29 Feb → 28 Feb in a non-leap year.
  if (rest === '-02-29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) return `${y}-02-28`;
  return `${y}${rest}`;
}

/** The year after `year`: "2026" → "2027", "2025-2026" → "2026-2027", dates + 1 year. */
export function suggestNextYear(year: { name: string; startDate: IsoDate; endDate: IsoDate }): {
  name: string;
  startDate: IsoDate;
  endDate: IsoDate;
} {
  const name = toAsciiDigits(year.name.trim());
  const range = /^(\d{4})\s*([-–/])\s*(\d{2}|\d{4})$/.exec(name);
  let next: string;
  if (/^\d{4}$/.test(name)) next = String(Number(name) + 1);
  else if (range) {
    const [, a, sep, b] = range;
    const nb = String(Number(b) + 1).padStart(b!.length, '0');
    next = `${Number(a) + 1}${sep}${nb.slice(-b!.length)}`;
  } else next = `${year.name.trim()} (+1)`;
  return {
    name: next,
    startDate: addYears(year.startDate, 1),
    endDate: addYears(year.endDate, 1),
  };
}

/** The labels an institute can rename (CLAUDE.md: never institute-type checks in code). */
export const LABEL_KEYS = [
  'class_level',
  'section',
  'academic_year',
  'shift',
  'study_group',
  'student',
  'roll',
  // Madrasa pack 1a: "Kitab" in a Qawmi madrasa (a new key: institutes without a row fall back to
  // their type's template label, then to the screen's own word, so there is no backfill).
  'subject',
  // Build program item 1: the department grouping class levels (বিভাগ in a Qawmi madrasa; স্তর
  // where study_group is already বিভাগ). The same fallback, no backfill.
  'department',
  // Build program item 2 (daily lesson evaluation, module LESSON_EVAL): a subject's books, and
  // the four marks' words and their short forms for the grid (lesson-eval.ts has the defaults;
  // the same fallback, no backfill).
  'book',
  'lesson_mark_good',
  'lesson_mark_average',
  'lesson_mark_weak',
  'lesson_mark_absent',
  'lesson_mark_good_short',
  'lesson_mark_average_short',
  'lesson_mark_weak_short',
  'lesson_mark_absent_short',
  // Build program item 10b (the class diary, module DIARY): the two kinds' words (diary.ts has the
  // defaults; the same fallback, no backfill).
  'diary_homework',
  'diary_classwork',
] as const;
export type LabelKey = (typeof LABEL_KEYS)[number];

/** A short form fits a grid cell: at most this many characters. */
export const LABEL_SHORT_MAX = 4;

/** Keys only an institute with this module uses: the labels screen lists them while it is on. */
export const LABEL_KEY_MODULES: Partial<Record<LabelKey, 'LESSON_EVAL' | 'DIARY'>> = {
  book: 'LESSON_EVAL',
  lesson_mark_good: 'LESSON_EVAL',
  lesson_mark_average: 'LESSON_EVAL',
  lesson_mark_weak: 'LESSON_EVAL',
  lesson_mark_absent: 'LESSON_EVAL',
  lesson_mark_good_short: 'LESSON_EVAL',
  lesson_mark_average_short: 'LESSON_EVAL',
  lesson_mark_weak_short: 'LESSON_EVAL',
  lesson_mark_absent_short: 'LESSON_EVAL',
  diary_homework: 'DIARY',
  diary_classwork: 'DIARY',
};

/** What is wrong with a label's word beyond the usual 1–40 characters (a short form's length). */
export function labelKeyProblem(key: LabelKey, value: string): string | null {
  if (key.endsWith('_short') && [...value.trim()].length > LABEL_SHORT_MAX) {
    return `At most ${LABEL_SHORT_MAX} characters`;
  }
  return null;
}
