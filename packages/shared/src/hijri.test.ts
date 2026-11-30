import { describe, expect, it } from 'vitest';
import { calendarSettingsSchema } from './calendar-schema.js';
import { addDays, todayIn } from './dates.js';
import {
  BANGLADESH_HIJRI_OFFSET,
  formatHijriDate,
  HIJRI_FIRST_DAY,
  HIJRI_LAST_DAY,
  HIJRI_MONTHS,
  hijriDate,
  ummAlQuraDate,
} from './hijri.js';

// MP-24: the table must say what ICU's Umm al-Qura calendar says, for every day it covers. ICU is
// only the reference here; the app never asks ICU at run time (phones ship their own ICUs).
const icu = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
});
function icuDate(iso: string) {
  const out = { day: 0, month: 0, year: 0 };
  for (const p of icu.formatToParts(new Date(`${iso}T00:00:00Z`))) {
    if (p.type === 'day' || p.type === 'month' || p.type === 'year') out[p.type] = Number(p.value);
  }
  return out;
}

describe('the Umm al-Qura table (MP-24)', () => {
  it('matches ICU for every day of the table', () => {
    const wrong: string[] = [];
    let days = 0;
    for (let d = HIJRI_FIRST_DAY; d <= HIJRI_LAST_DAY; d = addDays(d, 1)) {
      const ours = ummAlQuraDate(d);
      const theirs = icuDate(d);
      if (JSON.stringify(ours) !== JSON.stringify(theirs)) wrong.push(d);
      days += 1;
    }
    expect(wrong).toEqual([]);
    // 1440–1480 AH: 41 years of 354 or 355 days.
    expect(days).toBeGreaterThan(41 * 354 - 1);
    expect(days).toBeLessThan(41 * 355 + 1);
  });

  it('starts on 1 Muharram 1440 and ends on the last day of Zilhaj 1480', () => {
    expect(HIJRI_FIRST_DAY).toBe('2018-09-11');
    expect(ummAlQuraDate(HIJRI_FIRST_DAY)).toEqual({ day: 1, month: 1, year: 1440 });
    const last = ummAlQuraDate(HIJRI_LAST_DAY)!;
    expect([last.month, last.year]).toEqual([12, 1480]);
    expect(icuDate(addDays(HIJRI_LAST_DAY, 1))).toEqual({ day: 1, month: 1, year: 1481 });
  });

  it('shows nothing outside the table (never a guess)', () => {
    expect(ummAlQuraDate(addDays(HIJRI_FIRST_DAY, -1))).toBeNull();
    expect(ummAlQuraDate(addDays(HIJRI_LAST_DAY, 1))).toBeNull();
    expect(ummAlQuraDate('2000-01-01')).toBeNull();
    expect(ummAlQuraDate('2100-01-01')).toBeNull();
    // The Bangladesh base looks one day back: the table's first day shows nothing.
    expect(hijriDate(HIJRI_FIRST_DAY, 0)).toBeNull();
    expect(hijriDate(addDays(HIJRI_FIRST_DAY, 1), 0)).toEqual({ day: 1, month: 1, year: 1440 });
    expect(hijriDate(addDays(HIJRI_LAST_DAY, 1), 0)).toEqual(ummAlQuraDate(HIJRI_LAST_DAY));
    expect(hijriDate(addDays(HIJRI_LAST_DAY, 1), 1)).toBeNull();
  });

  it('is not a calendar date → nothing', () => {
    expect(ummAlQuraDate('2026-02-30')).toBeNull();
    expect(hijriDate('29/11/2026', 0)).toBeNull();
    expect(formatHijriDate('', 0, 'bn')).toBeNull();
  });

  it('reaches at least ten years past today (extend it with scripts/gen-hijri-table.mjs)', () => {
    const tenYears = `${Number(todayIn('UTC', new Date()).slice(0, 4)) + 10}-12-31`;
    expect(HIJRI_LAST_DAY >= tenYears).toBe(true);
  });
});

describe('the Bangladesh date (MP-25) and the institute adjustment', () => {
  it("is Umm al-Qura's date of the previous day", () => {
    expect(BANGLADESH_HIJRI_OFFSET).toBe(-1);
    for (const d of ['2019-05-06', '2026-11-29', '2040-07-15']) {
      expect(hijriDate(d, 0)).toEqual(ummAlQuraDate(addDays(d, -1)));
    }
    // 29 Nov 2026: 19 Jumadas Sani 1448 in Saudi Arabia, the 18th in Bangladesh.
    expect(ummAlQuraDate('2026-11-29')).toEqual({ day: 19, month: 6, year: 1448 });
    expect(hijriDate('2026-11-29', 0)).toEqual({ day: 18, month: 6, year: 1448 });
  });

  // Bangladesh's announced first days, a day after Saudi Arabia's (verify with the Islamic
  // Foundation's announcements before relying on the rule).
  it.each([
    ['2023-03-24', { day: 1, month: 9, year: 1444 }], // 1 Ramadan
    ['2023-04-22', { day: 1, month: 10, year: 1444 }], // Eid ul-Fitr
    ['2023-06-29', { day: 10, month: 12, year: 1444 }], // Eid ul-Adha
    ['2024-03-12', { day: 1, month: 9, year: 1445 }],
    ['2024-04-11', { day: 1, month: 10, year: 1445 }],
    ['2024-06-17', { day: 10, month: 12, year: 1445 }],
    ['2025-03-02', { day: 1, month: 9, year: 1446 }],
    ['2025-03-31', { day: 1, month: 10, year: 1446 }],
    ['2025-06-07', { day: 10, month: 12, year: 1446 }],
  ])('%s in Bangladesh', (iso, expected) => {
    expect(hijriDate(iso, 0)).toEqual(expected);
  });

  it('moves by exactly one day either way, across a month end', () => {
    // 2 March 2025 is 1 Ramadan 1446 in Bangladesh; Shaban 1446 had 29 days (Umm al-Qura).
    expect(hijriDate('2025-03-02', 0)).toEqual({ day: 1, month: 9, year: 1446 });
    expect(hijriDate('2025-03-02', -1)).toEqual({ day: 29, month: 8, year: 1446 });
    expect(hijriDate('2025-03-02', 1)).toEqual({ day: 2, month: 9, year: 1446 });
    expect(hijriDate('2025-03-01', 1)).toEqual({ day: 1, month: 9, year: 1446 });
  });

  it('moves across a year end', () => {
    // 1 Muharram 1448 (Umm al-Qura) is 16 June 2026; Zilhaj 1447 had 29 days.
    expect(ummAlQuraDate('2026-06-16')).toEqual({ day: 1, month: 1, year: 1448 });
    expect(hijriDate('2026-06-17', 0)).toEqual({ day: 1, month: 1, year: 1448 });
    expect(hijriDate('2026-06-17', -1)).toEqual({ day: 29, month: 12, year: 1447 });
    expect(hijriDate('2026-06-16', 1)).toEqual({ day: 1, month: 1, year: 1448 });
  });

  it('accepts only −1, 0 and +1', () => {
    for (const bad of [2, -2, 0.5, Number.NaN, 30]) {
      expect(() => hijriDate('2026-11-29', bad)).toThrow(RangeError);
    }
  });
});

describe('formatHijriDate', () => {
  it('Bangla digits and names in bn, the era word', () => {
    expect(formatHijriDate('2026-11-29', 0, 'bn')).toBe('১৮ জমাদিউস সানি ১৪৪৮ হিজরি');
    expect(formatHijriDate('2026-11-29', 1, 'bn')).toBe('১৯ জমাদিউস সানি ১৪৪৮ হিজরি');
    expect(formatHijriDate('2025-03-02', 0, 'bn')).toBe('১ রমজান ১৪৪৬ হিজরি');
  });

  it('English in en', () => {
    expect(formatHijriDate('2026-11-29', 0, 'en')).toBe('18 Jamadius Sani 1448 AH');
    expect(formatHijriDate('2025-06-07', 0, 'en')).toBe('10 Zilhaj 1446 AH');
  });

  it('nothing outside the table', () => {
    expect(formatHijriDate('2017-01-01', 0, 'bn')).toBeNull();
  });

  it('has twelve month names in every language', () => {
    for (const names of Object.values(HIJRI_MONTHS)) {
      expect(names).toHaveLength(12);
      expect(new Set(names).size).toBe(12);
    }
    expect(HIJRI_MONTHS.bn[8]).toBe('রমজান');
    expect(HIJRI_MONTHS.ar[8]).toBe('رمضان');
  });
});

describe('calendarSettingsSchema (PUT /setup/calendar)', () => {
  it('takes a switch and −1, 0 or +1 only', () => {
    for (const hijriAdjustDays of [-1, 0, 1]) {
      expect(calendarSettingsSchema.parse({ showHijri: true, hijriAdjustDays })).toEqual({
        showHijri: true,
        hijriAdjustDays,
      });
    }
    for (const bad of [
      { showHijri: true, hijriAdjustDays: 2 },
      { showHijri: true, hijriAdjustDays: -2 },
      { showHijri: true, hijriAdjustDays: '1' },
      { showHijri: true, hijriAdjustDays: 0.5 },
      { showHijri: 'yes', hijriAdjustDays: 0 },
      { showHijri: true },
      { hijriAdjustDays: 0 },
    ]) {
      expect(calendarSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
