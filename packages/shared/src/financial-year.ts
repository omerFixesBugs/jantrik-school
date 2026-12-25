/**
 * The books' financial year (phase 2 item 7c, the owner's decision of 20 Dec 2026: the balance
 * sheet splits the surplus by financial year, July–June by default). A year starts on the 1st of
 * its start month (1–12, `accounts_settings.financial_year_start_month`) and ends the day before
 * the next one starts. Pure: no clock, no time zone; days are calendar days (`IsoDate`).
 */
import { addDays, type IsoDate } from './dates.js';

/** July: the July–June year (the owner, 20 Dec 2026). */
export const DEFAULT_FINANCIAL_YEAR_START_MONTH = 7;

export interface FinancialYear {
  start: IsoDate;
  end: IsoDate;
  /**
   * ASCII, for the formatters (`formatFinancialYear`): "2026–27" (en dash, the end year in two
   * digits); start month 1 is the calendar year, "2026".
   */
  label: string;
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** The financial year holding `day` when years start on the 1st of `startMonth` (1–12). */
export function financialYearOf(day: IsoDate, startMonth: number): FinancialYear {
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    throw new RangeError(`A financial year starts in a month from 1 to 12, not ${startMonth}`);
  }
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const startYear = month >= startMonth ? year : year - 1;
  const start = `${pad(startYear, 4)}-${pad(startMonth, 2)}-01`;
  const end = addDays(`${pad(startYear + 1, 4)}-${pad(startMonth, 2)}-01`, -1);
  const label =
    startMonth === 1 ? String(startYear) : `${startYear}–${pad((startYear + 1) % 100, 2)}`;
  return { start, end, label };
}

/**
 * The balance sheet's two surplus lines on `asOf`: the financial year holding it; the year's part
 * from its start, or from the books' start if that is later (`yearFrom`); the earlier years' part
 * from the books' start to the day before the year began (`earlierTo`), or none (null) when the
 * books started in this year.
 */
export function financialYearSplit(
  asOf: IsoDate,
  booksStartDate: IsoDate,
  startMonth: number,
): { year: FinancialYear; yearFrom: IsoDate; earlierTo: IsoDate | null } {
  const year = financialYearOf(asOf, startMonth);
  const earlier = booksStartDate < year.start;
  return {
    year,
    yearFrom: earlier ? year.start : booksStartDate,
    earlierTo: earlier ? addDays(year.start, -1) : null,
  };
}
