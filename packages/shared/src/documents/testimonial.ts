// Testimonials (sprint 1 P9b, docs/documents.md → Testimonials; decision P9-P): the board exam
// details typed at issue and kept in the snapshot, the GPA's form. No zod here: the web imports
// these; the request schemas are in leaving-schema.ts.

import { toAsciiDigits } from '../digits.js';
import { formatGpa } from '../exams.js';
import type { UiLocale } from '../format.js';

/** The public exam a testimonial speaks of, as typed at issue (identifiers in ASCII). */
export interface BoardDetails {
  /** The exam's name: "মাধ্যমিক স্কুল সার্টিফিকেট (এসএসসি)", "Dakhil". */
  exam: string;
  /** The board: "ঢাকা", "Bangladesh Madrasah Education Board". */
  board: string;
  roll: string;
  registrationNo: string;
  /** The session as typed, ASCII digits: "2024-2025". */
  session: string;
  year: number;
  /** GPA in hundredths (5.00 → 500), or null when the result is words. */
  gpaH: number | null;
  /** The result in words (a division, "Passed"), when there is no GPA. */
  resultText: string | null;
}

/** What a testimonial records besides the student's data: the snapshot's `testimonial`. */
export interface TestimonialDetails {
  board: BoardDetails;
  conduct: string;
  remarks: string | null;
}

/** The highest GPA a board gives (SSC, HSC, Dakhil, Alim: 5.00). */
export const GPA_MAX_H = 500;

/**
 * A typed GPA in hundredths: "৫.০০", "5", "4.5", "3.83" (Bangla digits accepted); null when it is
 * not a GPA from 0.00 to 5.00 with at most two decimals.
 */
export function parseGpa(input: string): number | null {
  const v = toAsciiDigits(input).trim();
  const m = /^(\d)(?:\.(\d{1,2}))?$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return h <= GPA_MAX_H ? h : null;
}

/** A board GPA as it prints: two decimals, in the template's digits ("৫.০০" / "5.00"). */
export function formatBoardGpa(gpaH: number, locale: UiLocale): string {
  return formatGpa(gpaH, 2, locale);
}

/** The word before a GPA on the paper. */
export const GPA_WORD = { bn: 'জিপিএ', en: 'GPA' } as const;

/** The result as it prints: "জিপিএ ৫.০০" / "GPA 5.00", else the result in words. */
export function boardResultText(board: BoardDetails, locale: UiLocale): string | null {
  if (board.gpaH !== null) return `${GPA_WORD[locale]} ${formatBoardGpa(board.gpaH, locale)}`;
  return board.resultText;
}

/** Bangla abbreviations of the public exams, as their Latin letters (examKey). */
const EXAM_ALIASES: [RegExp, string][] = [
  [/এসএসসি/g, 'ssc'],
  [/এইচএসসি/g, 'hsc'],
  [/জেএসসি/g, 'jsc'],
  [/জেডিসি/g, 'jdc'],
  [/পিইসি/g, 'pec'],
];

/** An exam's name as compared: no case, spaces or punctuation; S.S.C., SSC and এসএসসি alike. */
export function examKey(exam: string): string {
  let key = exam.normalize('NFC').toLowerCase();
  for (const [re, latin] of EXAM_ALIASES) key = key.replace(re, latin);
  return key.replace(/[\s.,()\-_/]+/g, '');
}

type ExamOfYear = Pick<BoardDetails, 'exam' | 'year'> & { registrationNo?: string | null };

/**
 * The same exam and year (one live testimonial each, P9-P): the names alike however written, or
 * the same registration number in that year (a candidate's registration is one exam's; review
 * round 1 of #57).
 */
export function sameBoardExam(a: ExamOfYear, b: ExamOfYear): boolean {
  if (a.year !== b.year) return false;
  if (examKey(a.exam) === examKey(b.exam)) return true;
  return !!a.registrationNo && a.registrationNo === b.registrationNo;
}

/** At most this many students in one batch of testimonials (workload item 3). */
export const TESTIMONIAL_BATCH_MAX = 100;

/**
 * A board roll or registration number as the API stores it (ASCII, no spaces, upper case), or
 * null when it cannot be one: 1 to `max` characters of digits and letters, `/` and `-` inside
 * (the same rule as the request schema's, for the batch grid's own check).
 */
export function boardIdentifier(input: string, max: number): string | null {
  const v = toAsciiDigits(input).replace(/\s+/g, '').toUpperCase();
  return v.length >= 1 && v.length <= max && /^[0-9A-Z][0-9A-Z/-]*$/.test(v) ? v : null;
}

/** The board roll's and registration number's longest form (boardDetailsSchema). */
export const BOARD_ROLL_MAX = 20;
export const BOARD_REGISTRATION_MAX = 30;
