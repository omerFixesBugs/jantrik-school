import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FINANCIAL_YEAR_START_MONTH,
  financialYearOf,
  financialYearSplit,
} from './financial-year.js';
import { formatFinancialYear, formatMonthName } from './format.js';

describe('financialYearOf (the owner, 20 Dec 2026: July–June by default)', () => {
  it('July by default: 30 June closes a year, 1 July opens the next', () => {
    expect(DEFAULT_FINANCIAL_YEAR_START_MONTH).toBe(7);
    expect(financialYearOf('2026-06-30', 7)).toEqual({
      start: '2025-07-01',
      end: '2026-06-30',
      label: '2025–26',
    });
    expect(financialYearOf('2026-07-01', 7)).toEqual({
      start: '2026-07-01',
      end: '2027-06-30',
      label: '2026–27',
    });
    expect(financialYearOf('2026-12-20', 7).label).toBe('2026–27');
    expect(financialYearOf('2027-01-01', 7).label).toBe('2026–27');
  });

  it('29 February: inside its year, and the year that ends on it', () => {
    expect(financialYearOf('2028-02-29', 7)).toEqual({
      start: '2027-07-01',
      end: '2028-06-30',
      label: '2027–28',
    });
    // A year starting in March ends on the last day of February: 29 in a leap year, else 28.
    expect(financialYearOf('2028-02-29', 3)).toEqual({
      start: '2027-03-01',
      end: '2028-02-29',
      label: '2027–28',
    });
    expect(financialYearOf('2028-03-01', 3)).toEqual({
      start: '2028-03-01',
      end: '2029-02-28',
      label: '2028–29',
    });
  });

  it('start month 1 is the calendar year, labelled by its one year', () => {
    expect(financialYearOf('2026-01-01', 1)).toEqual({
      start: '2026-01-01',
      end: '2026-12-31',
      label: '2026',
    });
    expect(financialYearOf('2026-12-31', 1)).toEqual({
      start: '2026-01-01',
      end: '2026-12-31',
      label: '2026',
    });
  });

  it('start month 12: 30 November closes a year, 1 December opens the next', () => {
    expect(financialYearOf('2026-11-30', 12)).toEqual({
      start: '2025-12-01',
      end: '2026-11-30',
      label: '2025–26',
    });
    expect(financialYearOf('2026-12-01', 12)).toEqual({
      start: '2026-12-01',
      end: '2027-11-30',
      label: '2026–27',
    });
  });

  it('the end year in two digits, across a century too', () => {
    expect(financialYearOf('2100-03-01', 7).label).toBe('2099–00');
    expect(financialYearOf('2009-08-01', 7).label).toBe('2009–10');
  });

  it('a start month outside 1–12 or not whole is refused', () => {
    for (const m of [0, 13, 7.5, Number.NaN]) {
      expect(() => financialYearOf('2026-07-01', m), String(m)).toThrow(RangeError);
    }
  });
});

describe('financialYearSplit: the surplus of earlier years and of the year holding the day', () => {
  it('books started in an earlier year: the earlier part ends the day before the year began', () => {
    expect(financialYearSplit('2026-12-20', '2026-03-15', 7)).toEqual({
      year: { start: '2026-07-01', end: '2027-06-30', label: '2026–27' },
      yearFrom: '2026-07-01',
      earlierTo: '2026-06-30',
    });
    // On the year's first day: the day before is the earlier part's last.
    expect(financialYearSplit('2026-07-01', '2026-03-15', 7)).toMatchObject({
      yearFrom: '2026-07-01',
      earlierTo: '2026-06-30',
    });
  });

  it('books started in the middle of the year: no earlier part; the year from the books’ start', () => {
    expect(financialYearSplit('2026-12-20', '2026-09-10', 7)).toEqual({
      year: { start: '2026-07-01', end: '2027-06-30', label: '2026–27' },
      yearFrom: '2026-09-10',
      earlierTo: null,
    });
    // Started on the year's first day: no earlier part either.
    expect(financialYearSplit('2026-12-20', '2026-07-01', 7).earlierTo).toBeNull();
    // A day in the books' first year, read later with another start month.
    expect(financialYearSplit('2026-06-30', '2026-03-15', 7)).toEqual({
      year: { start: '2025-07-01', end: '2026-06-30', label: '2025–26' },
      yearFrom: '2026-03-15',
      earlierTo: null,
    });
    expect(financialYearSplit('2026-12-20', '2026-03-15', 1)).toEqual({
      year: { start: '2026-01-01', end: '2026-12-31', label: '2026' },
      yearFrom: '2026-03-15',
      earlierTo: null,
    });
  });
});

describe('formatFinancialYear: the label through the shared formatters', () => {
  it('Bangla digits in bn, ASCII in en', () => {
    expect(formatFinancialYear('2026–27', 'bn')).toBe('২০২৬–২৭');
    expect(formatFinancialYear('2026–27', 'en')).toBe('2026–27');
    expect(formatFinancialYear('2026', 'bn')).toBe('২০২৬');
    expect(formatFinancialYear(financialYearOf('2100-03-01', 7).label, 'bn')).toBe('২০৯৯–০০');
  });
});

describe('formatMonthName: the start month in the settings', () => {
  it('a month’s name alone, in the UI language', () => {
    expect(formatMonthName(7, 'en')).toBe('July');
    expect(formatMonthName(12, 'en')).toBe('December');
    expect(formatMonthName(7, 'bn')).toBe('জুলাই');
    expect(formatMonthName(12, 'bn')).toBe('ডিসেম্বর');
  });
});
