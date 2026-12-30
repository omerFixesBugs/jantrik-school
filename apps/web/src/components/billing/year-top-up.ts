import { formatCount, formatMonth, type IsoDate } from '@jantrik/shared';
import type { Locale } from '@/i18n/config';

/**
 * A yearly plan's month topped up (self-serve step 5a-3, SS-5a3.1), as the owner's /billing
 * (billing.invoiceTopUp) and the platform's invoice dialog (platformBilling.lineYearTopUp) name it:
 * the month, its own average daily active students and the count its year billed, in the page's
 * language: "Students above the yearly count, March 2027: 520 instead of 465".
 */
export const yearTopUpValues = (
  top: { month: IsoDate; students: number; yearStudents: number },
  locale: Locale,
) => ({
  month: formatMonth(top.month.slice(0, 7), locale),
  students: formatCount(top.students, locale),
  year: formatCount(top.yearStudents, locale),
});
