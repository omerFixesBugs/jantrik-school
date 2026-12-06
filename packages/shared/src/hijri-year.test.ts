import { describe, expect, it } from 'vitest';
import { addDays, type IsoDate } from './dates.js';
import { feePeriods } from './fees.js';
import { HIJRI_FIRST_DAY, HIJRI_LAST_DAY, gregorianOfHijri, hijriDate } from './hijri.js';
import {
  ACADEMIC_YEAR_CALENDARS,
  hijriAcademicYear,
  hijriAcademicYearName,
  hijriAcademicYearOf,
  proposeHijriYear,
} from './hijri-year.js';

// Build program item 1 (docs/plans/qawmi-structure.md, QS-6): a Hijri academic year runs from
// 1 Shawwal of year H to the last day of Shaban of H+1, as Bangladesh sees the moon (the base of
// docs/calendar.md) with the institute's −1/0/+1 day. ICU's Umm al-Qura calendar is the oracle
// here, as in hijri.test.ts; the app never asks ICU at run time.
const icu = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
});
function icuDate(iso: IsoDate) {
  const out = { day: 0, month: 0, year: 0 };
  for (const p of icu.formatToParts(new Date(`${iso}T00:00:00Z`))) {
    if (p.type === 'day' || p.type === 'month' || p.type === 'year') out[p.type] = Number(p.value);
  }
  return out;
}
/** ICU's Gregorian day of an Umm al-Qura date (a scan near a first guess). */
function icuGregorian(day: number, month: number, year: number): IsoDate {
  const guess = addDays('2018-09-11', Math.round(((year - 1440) * 12 + month - 1) * 29.53));
  for (let i = -40; i <= 40; i++) {
    const d = addDays(guess, i);
    const h = icuDate(d);
    if (h.day === day && h.month === month && h.year === year) return d;
  }
  throw new Error('not found');
}
/** Bangladesh shows Umm al-Qura's date of the previous day; the institute moves it by `adjust`. */
const bangladesh = (uaq: IsoDate, adjust: number) => addDays(uaq, 1 - adjust);

describe('the Gregorian day of a Hijri date (gregorianOfHijri)', () => {
  it('is the inverse of hijriDate for every adjustment', () => {
    for (const adjust of [-1, 0, 1]) {
      for (const h of [
        { day: 1, month: 10, year: 1446 },
        { day: 29, month: 8, year: 1447 },
        { day: 30, month: 8, year: 1448 },
        { day: 1, month: 1, year: 1440 },
        { day: 15, month: 12, year: 1480 },
      ]) {
        const g = gregorianOfHijri(h, adjust);
        expect(g, `${JSON.stringify(h)} ${adjust}`).not.toBeNull();
        expect(hijriDate(g!, adjust)).toEqual(h);
      }
    }
  });

  it('Eid ul-Fitr 1446 in Bangladesh was Monday 31 March 2025 (Saudi Arabia: 30 March)', () => {
    expect(gregorianOfHijri({ day: 1, month: 10, year: 1446 }, 0)).toBe('2025-03-31');
    expect(gregorianOfHijri({ day: 1, month: 10, year: 1446 }, 1)).toBe('2025-03-30');
    expect(gregorianOfHijri({ day: 1, month: 10, year: 1446 }, -1)).toBe('2025-04-01');
  });

  it('refuses a day the month does not have, and dates outside the table', () => {
    // Shaban 1447 has 29 days, Shaban 1448 has 30 (Umm al-Qura).
    expect(gregorianOfHijri({ day: 30, month: 8, year: 1447 }, 0)).toBeNull();
    expect(gregorianOfHijri({ day: 30, month: 8, year: 1448 }, 0)).not.toBeNull();
    expect(gregorianOfHijri({ day: 0, month: 1, year: 1446 }, 0)).toBeNull();
    expect(gregorianOfHijri({ day: 1, month: 13, year: 1446 }, 0)).toBeNull();
    expect(gregorianOfHijri({ day: 1, month: 12, year: 1439 }, 0)).toBeNull();
    expect(gregorianOfHijri({ day: 1, month: 1, year: 1481 }, 0)).toBeNull();
    expect(gregorianOfHijri({ day: 1.5, month: 1, year: 1446 }, 0)).toBeNull();
  });

  it('throws for an adjustment other than −1, 0 or 1, as hijriDate does', () => {
    expect(() => gregorianOfHijri({ day: 1, month: 1, year: 1446 }, 2)).toThrow(RangeError);
  });
});

describe('the Hijri academic year (hijriAcademicYear)', () => {
  it('runs from 1 Shawwal H to the last day of Shaban H+1, for every year and adjustment', () => {
    for (let year = 1440; year <= 1479; year++) {
      for (const adjust of [-1, 0, 1]) {
        const y = hijriAcademicYear(year, adjust);
        expect(y, `${year} ${adjust}`).toEqual({
          hijriYear: year,
          startDate: bangladesh(icuGregorian(1, 10, year), adjust),
          endDate: addDays(bangladesh(icuGregorian(1, 9, year + 1), adjust), -1),
        });
        // Ramadan is between two years: the day before is Ramadan H, the day after Ramadan H+1.
        expect(hijriDate(addDays(y!.startDate, -1), adjust)).toMatchObject({ month: 9, year });
        expect(hijriDate(addDays(y!.endDate, 1), adjust)).toEqual({
          day: 1,
          month: 9,
          year: year + 1,
        });
      }
    }
  });

  it('ends on 29 Shaban or 30 Shaban, as the month has', () => {
    // 1446–1447: Shaban 1447 has 29 days; 1447–1448: Shaban 1448 has 30.
    const short = hijriAcademicYear(1446, 0)!;
    const long = hijriAcademicYear(1447, 0)!;
    expect(hijriDate(short.endDate, 0)).toEqual({ day: 29, month: 8, year: 1447 });
    expect(hijriDate(long.endDate, 0)).toEqual({ day: 30, month: 8, year: 1448 });
    expect(long).toEqual({ hijriYear: 1447, startDate: '2026-03-21', endDate: '2027-02-08' });
  });

  it('moves both ends with the institute’s day', () => {
    expect(hijriAcademicYear(1447, -1)).toEqual({
      hijriYear: 1447,
      startDate: '2026-03-22',
      endDate: '2027-02-09',
    });
    expect(hijriAcademicYear(1447, 1)).toEqual({
      hijriYear: 1447,
      startDate: '2026-03-20',
      endDate: '2027-02-07',
    });
  });

  it('is null at the table’s edges: 1439 has no Shawwal, 1480 no next Ramadan', () => {
    expect(hijriAcademicYear(1439, 0)).toBeNull();
    expect(hijriAcademicYear(1440, 0)).not.toBeNull();
    expect(hijriAcademicYear(1479, 1)).not.toBeNull();
    expect(hijriAcademicYear(1479, -1)).not.toBeNull();
    expect(hijriAcademicYear(1480, 0)).toBeNull();
    expect(hijriAcademicYear(1446.5, 0)).toBeNull();
  });
});

describe('the year a day belongs to (hijriAcademicYearOf)', () => {
  it('is the year in progress; in Ramadan, the one about to start', () => {
    // 1 Shawwal 1447 = 21 Mar 2026 in Bangladesh; Ramadan 1447 began on 19 Feb 2026.
    expect(hijriAcademicYearOf('2026-03-21', 0)).toBe(1447);
    expect(hijriAcademicYearOf('2026-03-20', 0)).toBe(1447); // 30 Ramadan 1447
    expect(hijriAcademicYearOf('2026-02-19', 0)).toBe(1447); // 1 Ramadan 1447
    expect(hijriAcademicYearOf('2026-02-18', 0)).toBe(1446); // 29 Shaban 1447
    expect(hijriAcademicYearOf('2026-12-06', 0)).toBe(1447);
  });

  it('is null outside the table', () => {
    expect(hijriAcademicYearOf(addDays(HIJRI_FIRST_DAY, -1), 0)).toBeNull();
    expect(hijriAcademicYearOf(addDays(HIJRI_LAST_DAY, 5), 0)).toBeNull();
  });
});

describe('what the year dialog proposes (proposeHijriYear)', () => {
  it('with no year before it: the year in progress, or in Ramadan the coming one', () => {
    expect(proposeHijriYear({ today: '2026-12-06' }, 0)).toEqual(hijriAcademicYear(1447, 0));
    expect(proposeHijriYear({ today: '2026-03-01' }, 0)).toEqual(hijriAcademicYear(1447, 0));
    expect(proposeHijriYear({ today: '2026-02-10' }, 0)).toEqual(hijriAcademicYear(1446, 0));
  });

  it('after a Hijri year: the next one, even when its end was moved a few days', () => {
    const y1446 = hijriAcademicYear(1446, 0)!;
    const y1447 = hijriAcademicYear(1447, 0)!;
    expect(proposeHijriYear({ after: y1446 }, 0)).toEqual(y1447);
    for (const shift of [-3, -1, 1, 3, 29]) {
      const after = { ...y1446, endDate: addDays(y1446.endDate, shift) };
      expect(proposeHijriYear({ after }, 0), String(shift)).toEqual(y1447);
    }
    // The institute's day applies to the proposal.
    expect(proposeHijriYear({ after: y1446 }, 1)).toEqual(hijriAcademicYear(1447, 1));
  });

  it('after a Gregorian year (January–December): the Hijri year starting nearest its end', () => {
    // 1 Jan 2027: 1 Shawwal 1448 (Mar 2027) is nearer than 1 Shawwal 1447 (Mar 2026).
    expect(
      proposeHijriYear({ after: { startDate: '2026-01-01', endDate: '2026-12-31' } }, 0),
    ).toEqual(hijriAcademicYear(1448, 0));
  });

  it('nothing outside the table', () => {
    expect(proposeHijriYear({ today: '2017-01-01' }, 0)).toBeNull();
    expect(proposeHijriYear({ today: '2060-01-01' }, 0)).toBeNull();
    expect(
      proposeHijriYear({ after: { startDate: '2057-01-01', endDate: '2058-02-01' } }, 0),
    ).toBeNull();
  });
});

describe('the proposed name (hijriAcademicYearName)', () => {
  // Stored as every year's name: ASCII digits whatever the screen (screens show Bangla digits in
  // bn), and the era in the institute's own language, so one year has one name (QS-7).
  it('reads as the years and the era of the institute’s language, in ASCII digits', () => {
    expect(hijriAcademicYearName(1447, 'bn')).toBe('1447–1448 হিজরি');
    expect(hijriAcademicYearName(1447, 'en')).toBe('1447–1448 AH');
  });
});

describe('a Hijri year and the fees (unchanged, QS-9)', () => {
  it('monthly dues stay by Gregorian month: a partial first and last month', () => {
    const year = hijriAcademicYear(1447, 0)!;
    const periods = feePeriods({ frequency: 'MONTHLY', dueDay: 10, dueOffsetDays: 0 }, year, []);
    expect(periods.map((p) => p.key)).toEqual([
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
    expect(periods[0]).toMatchObject({ periodStart: '2026-03-21', dueDate: '2026-03-21' });
    expect(periods.at(-1)).toMatchObject({ periodStart: '2027-02-01', periodEnd: '2027-02-08' });
  });
});

describe('the calendars', () => {
  it('are Gregorian and Hijri', () => {
    expect(ACADEMIC_YEAR_CALENDARS).toEqual(['GREGORIAN', 'HIJRI']);
  });
});
