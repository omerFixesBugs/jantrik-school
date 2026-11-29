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

/** The same exam and year (one live testimonial each, P9-P): names compared without case or spaces. */
export function sameBoardExam(
  a: Pick<BoardDetails, 'exam' | 'year'>,
  b: Pick<BoardDetails, 'exam' | 'year'>,
): boolean {
  const key = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  return a.year === b.year && key(a.exam) === key(b.exam);
}
