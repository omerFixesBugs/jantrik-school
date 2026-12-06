/**
 * The Hijri academic year (build program item 1, docs/calendar.md → The Hijri academic year):
 * an institute whose academic year follows the Hijri calendar (a Qawmi madrasa: Shawwal to
 * Shaban, Ramadan the holiday between two years) gets its new years proposed as 1 Shawwal of
 * year H to the last day of Shaban of H+1, as Bangladesh sees the moon (hijri.ts) with the
 * institute's −1/0/+1 day. Only a proposal: the office edits both dates when the moon is sighted
 * otherwise, and every stored date stays Gregorian.
 */
import { addDays, type IsoDate } from './dates.js';
import type { UiLocale } from './format.js';
import { HIJRI_ERA, gregorianOfHijri, hijriDate } from './hijri.js';

/** How an institute's new academic years are proposed (setup → calendar). */
export const ACADEMIC_YEAR_CALENDARS = ['GREGORIAN', 'HIJRI'] as const;
export type AcademicYearCalendar = (typeof ACADEMIC_YEAR_CALENDARS)[number];

const SHAWWAL = 10;
const RAMADAN = 9;
const DAY_MS = 86_400_000;

export interface HijriAcademicYear {
  /** H: the year runs from 1 Shawwal H to the last day of Shaban H+1. */
  hijriYear: number;
  startDate: IsoDate;
  endDate: IsoDate;
}

/**
 * 1 Shawwal H to the last day of Shaban H+1 (29 or 30 Shaban, as the month has), in Gregorian
 * dates with the institute's adjustment. Null outside the table (H from 1440 to 1479).
 */
export function hijriAcademicYear(hijriYear: number, adjustDays: number): HijriAcademicYear | null {
  if (!Number.isInteger(hijriYear)) return null;
  const startDate = gregorianOfHijri({ day: 1, month: SHAWWAL, year: hijriYear }, adjustDays);
  const nextRamadan = gregorianOfHijri({ day: 1, month: RAMADAN, year: hijriYear + 1 }, adjustDays);
  if (!startDate || !nextRamadan) return null;
  return { hijriYear, startDate, endDate: addDays(nextRamadan, -1) };
}

/**
 * The Hijri academic year a day belongs to: the one in progress (Shawwal to Shaban), or in
 * Ramadan the one about to start. Null outside the table.
 */
export function hijriAcademicYearOf(date: IsoDate, adjustDays: number): number | null {
  const h = hijriDate(date, adjustDays);
  if (!h) return null;
  return h.month >= RAMADAN ? h.year : h.year - 1;
}

const dayNumber = (d: IsoDate) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/**
 * The year the year dialog proposes in a HIJRI institute:
 * - `after` a year (the next year, the new-year wizard): the Hijri year whose 1 Shawwal is nearest
 *   the day after that year ends, so an end moved a few days for the moon still gives the next
 *   year, and a Gregorian year (January–December) is followed by the Hijri year starting nearest
 *   its end;
 * - `today` (a year with none before it): the year in progress, or in Ramadan the coming one.
 * Null outside the table: the dialog then proposes nothing.
 */
export function proposeHijriYear(
  input: { after: { startDate: IsoDate; endDate: IsoDate } } | { today: IsoDate },
  adjustDays: number,
): HijriAcademicYear | null {
  if ('today' in input) {
    const year = hijriAcademicYearOf(input.today, adjustDays);
    return year === null ? null : hijriAcademicYear(year, adjustDays);
  }
  const next = addDays(input.after.endDate, 1);
  const around = hijriDate(next, adjustDays)?.year;
  if (around === undefined) return null;
  // The nearest 1 Shawwal first, then its year: a year the table cannot end gives nothing,
  // never the year before it instead.
  let best: { year: number; distance: number } | null = null;
  for (const year of [around - 1, around, around + 1]) {
    const start = gregorianOfHijri({ day: 1, month: SHAWWAL, year }, adjustDays);
    if (!start) continue;
    const distance = Math.abs(dayNumber(start) - dayNumber(next));
    if (!best || distance < best.distance) best = { year, distance };
  }
  return best ? hijriAcademicYear(best.year, adjustDays) : null;
}

/**
 * The proposed name, stored as every year's name is: ASCII digits whatever the screen (a screen in
 * Bangla shows them in Bangla digits), and the era in the institute's own language, so a year has
 * one name: "1447–1448 হিজরি" (bn) / "1447–1448 AH" (en) (QS-7).
 */
export function hijriAcademicYearName(hijriYear: number, instituteLocale: UiLocale): string {
  return `${hijriYear}–${hijriYear + 1} ${HIJRI_ERA[instituteLocale]}`;
}
