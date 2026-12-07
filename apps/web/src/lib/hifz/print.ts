import { isIsoDate, type HifzWeekStudent, type IsoDate } from '@jantrik/shared';

/** A printout's `date` or `weekOf` parameter: a calendar date, else none (the server's today). */
export const sheetDate = (raw: string | null): IsoDate | undefined =>
  raw && isIsoDate(raw) ? raw : undefined;

/**
 * The day sheet's students: the week's roster (everyone on the register on any day of it) less
 * those who had left by that day, as the day screen lists them (on the register through the day
 * they left).
 */
export const daySheetStudents = (students: HifzWeekStudent[], date: IsoDate): HifzWeekStudent[] =>
  students.filter((s) => s.leftOn === null || s.leftOn >= date);
