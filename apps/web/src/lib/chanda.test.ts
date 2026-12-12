import { describe, expect, it } from 'vitest';
import {
  batchApiPath,
  batchPrintHref,
  chandaStartMonths,
  donationsTabOf,
  monthsAround,
  parseLeafNo,
  previewChanda,
  queryString,
} from './chanda';

describe('donationsTabOf', () => {
  it('puts one receipt under receiving, and the day’s receipts and their printing apart', () => {
    expect(donationsTabOf('/donations/receipts/7f0c2f8e-0000-4000-8000-000000000001')).toBe(
      'receive',
    );
    expect(donationsTabOf('/donations/receive')).toBe('receive');
    expect(donationsTabOf('/donations/receipts')).toBe('receipts');
    expect(donationsTabOf('/donations/receipts/print')).toBe('receipts');
  });

  it('keeps funds, payments and transfers under the overview', () => {
    expect(donationsTabOf('/donations')).toBe('overview');
    expect(donationsTabOf('/donations/funds/abc')).toBe('overview');
    expect(donationsTabOf('/donations/disburse')).toBe('overview');
    expect(donationsTabOf('/donations/transfer')).toBe('overview');
  });

  it('gives chanda, books, the report and the rest their own tabs', () => {
    expect(donationsTabOf('/donations/chanda')).toBe('chanda');
    expect(donationsTabOf('/donations/chanda/new')).toBe('chanda');
    expect(donationsTabOf('/donations/chanda/abc')).toBe('chanda');
    expect(donationsTabOf('/donations/books/abc')).toBe('books');
    expect(donationsTabOf('/donations/report')).toBe('report');
    expect(donationsTabOf('/donations/donors')).toBe('donors');
    expect(donationsTabOf('/donations/closing')).toBe('closing');
    expect(donationsTabOf('/donations/setup')).toBe('setup');
    expect(donationsTabOf('/donations/somewhere')).toBeNull();
  });
});

describe('monthsAround', () => {
  it('runs across a year boundary, oldest first', () => {
    expect(monthsAround('2027-01', 2, 1)).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});

describe('parseLeafNo', () => {
  it('accepts Bangla digits and whole numbers only', () => {
    expect(parseLeafNo('৩৭')).toBe(37);
    expect(parseLeafNo(' 12 ')).toBe(12);
    expect(parseLeafNo('0')).toBeNull();
    expect(parseLeafNo('1.5')).toBeNull();
    expect(parseLeafNo('-3')).toBeNull();
    expect(parseLeafNo('')).toBeNull();
    expect(parseLeafNo('12345678')).toBeNull();
  });
});

describe('previewChanda', () => {
  // ৳500 a month from August, ৳200 already paid for August; the current month is October.
  const pledge = {
    firstMonth: '2026-08',
    lastMonth: null,
    currentMonth: '2026-10',
    terms: [{ version: 1, fromMonth: '2026-08', amountPaisa: 50_000 }],
    months: [
      { month: '2026-08', amountPaisa: 50_000, paidPaisa: 20_000, remainingPaisa: 30_000 },
      { month: '2026-09', amountPaisa: 50_000, paidPaisa: 0, remainingPaisa: 50_000 },
      { month: '2026-10', amountPaisa: 50_000, paidPaisa: 0, remainingPaisa: 50_000 },
    ],
  };

  it('pays the oldest month with something left first, part-paying the last', () => {
    expect(previewChanda(pledge, 60_000, null).months).toEqual([
      { month: '2026-08', amountPaisa: 30_000 },
      { month: '2026-09', amountPaisa: 30_000 },
    ]);
  });

  it('starts at the month the donor names, leaving earlier dues due', () => {
    expect(previewChanda(pledge, 50_000, '2026-10').months).toEqual([
      { month: '2026-10', amountPaisa: 50_000 },
    ]);
  });

  it('says what no month can take', () => {
    // Up to 12 months ahead: Aug's ৳300, then Sep 2026 … Oct 2027 at ৳500 (14 months).
    const spread = previewChanda(pledge, 100_000_000, null);
    expect(spread.maxPaisa).toBe(30_000 + 14 * 50_000);
    expect(spread.leftoverPaisa).toBe(100_000_000 - spread.maxPaisa);
  });

  it('offers only months with something left to start from', () => {
    expect(
      chandaStartMonths({
        months: [
          { month: '2026-08', amountPaisa: 50_000, paidPaisa: 50_000, remainingPaisa: 0 },
          ...pledge.months.slice(1),
        ].map((m) => ({ ...m, payments: [] })),
      }),
    ).toEqual(['2026-09', '2026-10']);
  });
});

describe('batch links', () => {
  it('prints chosen receipts by id, or a day’s with its filters', () => {
    expect(batchPrintHref({ ids: ['a', 'b'] })).toBe('/donations/receipts/print?ids=a%2Cb');
    expect(batchPrintHref({ date: '2026-10-21', collectorId: 'c', recordedById: null })).toBe(
      '/donations/receipts/print?date=2026-10-21&collectorId=c',
    );
  });

  it('never asks for more than 200 receipts at once', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `r${i}`);
    const href = batchPrintHref({ ids });
    expect(new URLSearchParams(href.split('?')[1]).get('ids')!.split(',')).toHaveLength(200);
  });

  it('passes on only what the API reads', () => {
    expect(batchApiPath(new URLSearchParams('ids=a,b&date=2026-10-21'))).toBe(
      '/donations/receipts/batch?ids=a%2Cb',
    );
    expect(batchApiPath(new URLSearchParams('date=2026-10-21&recordedById=u&x=1'))).toBe(
      '/donations/receipts/batch?date=2026-10-21&recordedById=u',
    );
    expect(batchApiPath(new URLSearchParams(''))).toBeNull();
  });

  it('leaves unset values out of a query string', () => {
    expect(queryString({ month: '2026-10', collectorId: '', fundId: null })).toBe('month=2026-10');
  });
});
