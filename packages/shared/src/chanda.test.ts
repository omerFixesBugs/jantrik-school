import { describe, expect, it } from 'vitest';
import {
  ADVANCE_MONTHS,
  BOOK_MAX_LEAVES,
  continuationFirstMonth,
  currentAmount,
  defaultFirstMonth,
  duesBetween,
  earlierDues,
  endChangeAsksPast,
  endMonthBounds,
  firstMonthBounds,
  monthAmount,
  monthListBounds,
  monthOfDate,
  monthRange,
  monthsBetween,
  normalizeBookNo,
  pledgeDues,
  pledgeMonths,
  pledgeStatus,
  reportRangeMonths,
  spreadChanda,
  termMonthBounds,
  unusedLeafRanges,
  type PledgeShape,
} from './chanda.js';
import {
  bookIssueSchema,
  bookReturnSchema,
  chandaMonthQuerySchema,
  createPledgeSchema,
  donorReportQuerySchema,
  pledgeTermSchema,
  receiptBookSchema,
} from './chanda-api.js';
import { addMonths } from './format.js';

/** ৳500 a month from October 2026; ৳700 from January 2027; paused March–April; ৳700 again May. */
const pledge: PledgeShape = {
  firstMonth: '2026-10',
  lastMonth: null,
  terms: [
    { version: 1, fromMonth: '2026-10', amountPaisa: 50_000 },
    { version: 2, fromMonth: '2027-01', amountPaisa: 70_000 },
    { version: 3, fromMonth: '2027-03', amountPaisa: null },
    { version: 4, fromMonth: '2027-05', amountPaisa: 70_000 },
  ],
};

const paid = (entries: [string, number][]) => new Map(entries);

describe('months (Asia/Dhaka calendar months, YYYY-MM)', () => {
  it('a date is in its month; months count across a year boundary', () => {
    expect(monthOfDate('2026-12-31')).toBe('2026-12');
    expect(monthsBetween('2026-11', '2027-02')).toBe(3);
    expect(monthsBetween('2027-02', '2026-11')).toBe(-3);
    expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthRange('2027-02', '2026-11')).toEqual([]);
  });

  it('a pledge made mid-month counts that month (DC-5): the form proposes it', () => {
    expect(defaultFirstMonth('2026-12-20')).toBe('2026-12');
    const p: PledgeShape = {
      firstMonth: defaultFirstMonth('2026-12-20'),
      lastMonth: null,
      terms: [{ version: 1, fromMonth: '2026-12', amountPaisa: 30_000 }],
    };
    // On 5 January: December and January are asked (৳300 + ৳300).
    expect(pledgeDues(p, paid([]), monthOfDate('2027-01-05'))).toEqual({
      askedPaisa: 60_000,
      paidPaisa: 0,
      duesPaisa: 60_000,
      aheadPaisa: 0,
      monthsBehind: 2,
    });
  });

  it('the first month: at most 12 months back or ahead; changes from the current month on', () => {
    expect(firstMonthBounds('2026-12')).toEqual({ min: '2025-12', max: '2027-12' });
    // A change is never for a past month, nor before the first month or after the last.
    expect(termMonthBounds(pledge, '2026-12')).toEqual({ min: '2026-12', max: null });
    expect(termMonthBounds({ ...pledge, firstMonth: '2027-02' }, '2026-12').min).toBe('2027-02');
    expect(termMonthBounds({ ...pledge, lastMonth: '2027-06' }, '2026-12').max).toBe('2027-06');
  });

  it('an end: never before a paid month, at most the month before the first (no months)', () => {
    expect(endMonthBounds(pledge, paid([]))).toEqual({ min: '2026-09' });
    expect(endMonthBounds(pledge, paid([['2027-02', 100]]))).toEqual({ min: '2027-02' });
  });
});

describe("a month's amount (donor_pledge_month_amount)", () => {
  it('the latest version from that month on; 0 when paused, before the first or after the last', () => {
    expect(monthAmount(pledge, '2026-09')).toBe(0);
    expect(monthAmount(pledge, '2026-10')).toBe(50_000);
    expect(monthAmount(pledge, '2026-12')).toBe(50_000);
    expect(monthAmount(pledge, '2027-01')).toBe(70_000);
    expect(monthAmount(pledge, '2027-03')).toBe(0);
    expect(monthAmount(pledge, '2027-04')).toBe(0);
    expect(monthAmount(pledge, '2027-05')).toBe(70_000);
    expect(monthAmount({ ...pledge, lastMonth: '2027-05' }, '2027-06')).toBe(0);
  });

  it('a later change replaces every scheduled one from its month on (the latest version wins)', () => {
    const changed: PledgeShape = {
      ...pledge,
      terms: [...pledge.terms, { version: 5, fromMonth: '2027-02', amountPaisa: 40_000 }],
    };
    expect(monthAmount(changed, '2027-01')).toBe(70_000);
    expect(monthAmount(changed, '2027-02')).toBe(40_000);
    // March's pause and May's ৳700 were scheduled before version 5: version 5 wins from February.
    expect(monthAmount(changed, '2027-03')).toBe(40_000);
    expect(monthAmount(changed, '2027-06')).toBe(40_000);
  });

  it('the amount now, and the one to resume with', () => {
    expect(currentAmount(pledge, '2026-11')).toBe(50_000);
    expect(currentAmount(pledge, '2027-03')).toBe(null);
    // Not started yet: the first month's amount.
    expect(currentAmount(pledge, '2026-08')).toBe(50_000);
  });
});

describe('dues (a reminder figure: asked so far − paid towards it, never below 0)', () => {
  it('an amount change, a pause and the year boundary, on hand-computed numbers', () => {
    // On 15 June 2027: Oct–Dec 2026 3 × ৳500 = ৳1 500; Jan–Feb 2027 2 × ৳700 = ৳1 400; Mar–Apr
    // paused; May–Jun 2 × ৳700 = ৳1 400. Asked ৳4 300. Paid: Oct ৳500, Nov ৳200 (part), Jan ৳700.
    const p = paid([
      ['2026-10', 50_000],
      ['2026-11', 20_000],
      ['2027-01', 70_000],
    ]);
    expect(pledgeDues(pledge, p, '2027-06')).toEqual({
      askedPaisa: 430_000,
      paidPaisa: 140_000,
      duesPaisa: 290_000,
      aheadPaisa: 0,
      monthsBehind: 5,
    });
  });

  it('paid ahead is shown apart, never as negative dues', () => {
    const p = paid([
      ['2026-10', 50_000],
      ['2026-11', 50_000],
      ['2026-12', 50_000],
    ]);
    expect(pledgeDues(pledge, p, '2026-10')).toEqual({
      askedPaisa: 50_000,
      paidPaisa: 50_000,
      duesPaisa: 0,
      aheadPaisa: 100_000,
      monthsBehind: 0,
    });
  });

  it('nothing is asked before the first month; an ended pledge asks nothing after its end', () => {
    expect(pledgeDues(pledge, paid([]), '2026-09').askedPaisa).toBe(0);
    const ended = { ...pledge, lastMonth: '2026-11' };
    expect(pledgeDues(ended, paid([]), '2027-06')).toMatchObject({
      askedPaisa: 100_000,
      duesPaisa: 100_000,
      monthsBehind: 2,
    });
  });

  it("a month's lines: asked, paid, remaining (a paused month asks nothing)", () => {
    expect(pledgeMonths(pledge, paid([['2026-12', 10_000]]), '2026-12', '2027-03')).toEqual([
      { month: '2026-12', amountPaisa: 50_000, paidPaisa: 10_000, remainingPaisa: 40_000 },
      { month: '2027-01', amountPaisa: 70_000, paidPaisa: 0, remainingPaisa: 70_000 },
      { month: '2027-02', amountPaisa: 70_000, paidPaisa: 0, remainingPaisa: 70_000 },
      { month: '2027-03', amountPaisa: 0, paidPaisa: 0, remainingPaisa: 0 },
    ]);
  });
});

describe('spreading a payment (DC-9: the oldest month with something left first)', () => {
  it('two months at once, from the oldest', () => {
    expect(spreadChanda(pledge, paid([]), 100_000, '2026-11')).toEqual({
      months: [
        { month: '2026-10', amountPaisa: 50_000 },
        { month: '2026-11', amountPaisa: 50_000 },
      ],
      leftoverPaisa: 0,
      maxPaisa: 50_000 * 3 + 70_000 * 2 + 70_000 * 7,
    });
  });

  it('a part payment fills the rest of a part-paid month first, then leaves the next part-paid', () => {
    const p = paid([['2026-10', 20_000]]);
    expect(spreadChanda(pledge, p, 50_000, '2026-11').months).toEqual([
      { month: '2026-10', amountPaisa: 30_000 },
      { month: '2026-11', amountPaisa: 20_000 },
    ]);
  });

  it('an advance runs into later months across the year boundary, skipping the pause', () => {
    const p = paid([
      ['2026-10', 50_000],
      ['2026-11', 50_000],
    ]);
    // On 20 December 2026, ৳2 600: Dec ৳500, Jan ৳700, Feb ৳700, (Mar, Apr paused), May ৳700.
    expect(spreadChanda(pledge, p, 260_000, '2026-12').months).toEqual([
      { month: '2026-12', amountPaisa: 50_000 },
      { month: '2027-01', amountPaisa: 70_000 },
      { month: '2027-02', amountPaisa: 70_000 },
      { month: '2027-05', amountPaisa: 70_000 },
    ]);
  });

  it(`at most ${ADVANCE_MONTHS} months ahead, and never past the end: the rest is left over`, () => {
    const short: PledgeShape = {
      firstMonth: '2026-10',
      lastMonth: '2026-12',
      terms: [{ version: 1, fromMonth: '2026-10', amountPaisa: 50_000 }],
    };
    expect(spreadChanda(short, paid([]), 200_000, '2026-10')).toEqual({
      months: [
        { month: '2026-10', amountPaisa: 50_000 },
        { month: '2026-11', amountPaisa: 50_000 },
        { month: '2026-12', amountPaisa: 50_000 },
      ],
      leftoverPaisa: 50_000,
      maxPaisa: 150_000,
    });
    const open: PledgeShape = { ...short, lastMonth: null };
    const far = spreadChanda(open, paid([]), 10_000_000, '2026-10');
    expect(far.months.at(-1)!.month).toBe('2027-10');
    expect(far.maxPaisa).toBe(50_000 * (ADVANCE_MONTHS + 1));
  });

  it('from a month the donor names: earlier dues stay, later months are filled from it', () => {
    const p = paid([['2026-10', 50_000]]);
    // November is still due; the donor pays for December and January.
    expect(spreadChanda(pledge, p, 120_000, '2026-12', '2026-12')).toEqual({
      months: [
        { month: '2026-12', amountPaisa: 50_000 },
        { month: '2027-01', amountPaisa: 70_000 },
      ],
      leftoverPaisa: 0,
      // Dec, Jan, Feb, then May…Dec 2027 (the horizon: 12 months after December 2026).
      maxPaisa: 50_000 + 70_000 * 2 + 70_000 * 8,
    });
    // A month before the first is the first.
    expect(spreadChanda(pledge, paid([]), 50_000, '2026-12', '2026-01').months).toEqual([
      { month: '2026-10', amountPaisa: 50_000 },
    ]);
  });

  it('a pledge not started yet takes its first months in advance', () => {
    const later: PledgeShape = {
      firstMonth: '2027-02',
      lastMonth: null,
      terms: [{ version: 1, fromMonth: '2027-02', amountPaisa: 50_000 }],
    };
    expect(spreadChanda(later, paid([]), 50_000, '2026-12').months).toEqual([
      { month: '2027-02', amountPaisa: 50_000 },
    ]);
  });
});

describe("a pledge's status", () => {
  it('active, paused, ended, not started', () => {
    expect(pledgeStatus(pledge, '2026-12')).toBe('ACTIVE');
    expect(pledgeStatus(pledge, '2027-03')).toBe('PAUSED');
    expect(pledgeStatus(pledge, '2026-09')).toBe('NOT_STARTED');
    expect(pledgeStatus({ ...pledge, lastMonth: '2027-01' }, '2027-02')).toBe('ENDED');
    // Ending this month: still active this month.
    expect(pledgeStatus({ ...pledge, lastMonth: '2027-02' }, '2027-02')).toBe('ACTIVE');
    // Ended before it began (a mistake): ended.
    expect(pledgeStatus({ ...pledge, lastMonth: '2026-09' }, '2026-09')).toBe('ENDED');
  });
});

describe('receipt books', () => {
  it('a book number: ASCII capitals, digits and hyphens; Bangla digits accepted', () => {
    expect(normalizeBookNo(' b-১২ ')).toBe('B-12');
    expect(normalizeBookNo('12')).toBe('12');
    expect(normalizeBookNo('-12')).toBeNull();
    expect(normalizeBookNo('বই ১২')).toBeNull();
    expect(normalizeBookNo('A'.repeat(21))).toBeNull();
  });

  it('unused leaves as ranges', () => {
    expect(unusedLeafRanges(1, 10, [3, 4, 7, 1])).toEqual([
      [2, 2],
      [5, 6],
      [8, 10],
    ]);
    expect(unusedLeafRanges(51, 55, [])).toEqual([[51, 55]]);
    expect(unusedLeafRanges(1, 3, [1, 2, 3])).toEqual([]);
  });

  it(`a book holds 1 to ${BOOK_MAX_LEAVES} leaves`, () => {
    const ok = receiptBookSchema.safeParse({ bookNo: 'b-7', firstLeaf: 301, lastLeaf: 400 });
    expect(ok.success && ok.data.bookNo).toBe('B-7');
    expect(receiptBookSchema.safeParse({ bookNo: '7', firstLeaf: 5, lastLeaf: 4 }).success).toBe(
      false,
    );
    expect(
      receiptBookSchema.safeParse({ bookNo: '7', firstLeaf: 1, lastLeaf: BOOK_MAX_LEAVES + 1 })
        .success,
    ).toBe(false);
  });
});

describe('request schemas', () => {
  it('a pledge: an existing or a new donor, months as YYYY-MM, the last not before the first', () => {
    const base = {
      fundId: '0192f2a0-0000-7000-8000-000000000001',
      amountPaisa: 50_000,
      firstMonth: '2026-10',
      clientRequestId: '0192f2a0-0000-7000-8000-000000000002',
    };
    expect(
      createPledgeSchema.safeParse({ ...base, newDonor: { name: 'হাজী সাহেব' } }).success,
    ).toBe(true);
    expect(createPledgeSchema.safeParse(base).success).toBe(false);
    expect(
      createPledgeSchema.safeParse({
        ...base,
        newDonor: { name: 'হাজী সাহেব' },
        lastMonth: '2026-09',
      }).success,
    ).toBe(false);
    expect(
      createPledgeSchema.safeParse({ ...base, newDonor: { name: 'x' }, firstMonth: '2026-13' })
        .success,
    ).toBe(false);
  });

  it('a term: an amount from a month, a pause or a resume', () => {
    const id = '0192f2a0-0000-7000-8000-000000000003';
    expect(
      pledgeTermSchema.safeParse({
        kind: 'AMOUNT',
        fromMonth: '2027-01',
        amountPaisa: 70_000,
        clientRequestId: id,
      }).success,
    ).toBe(true);
    expect(
      pledgeTermSchema.safeParse({ kind: 'PAUSE', fromMonth: '2027-01', clientRequestId: id })
        .success,
    ).toBe(true);
    expect(
      pledgeTermSchema.safeParse({ kind: 'AMOUNT', fromMonth: '2027-01', clientRequestId: id })
        .success,
    ).toBe(false);
    expect(
      pledgeTermSchema.safeParse({
        kind: 'PAUSE',
        fromMonth: '2027-01',
        amountPaisa: 1,
        clientRequestId: id,
      }).success,
    ).toBe(false);
  });

  it('a report covers at most 12 months; a month list names its month', () => {
    expect(reportRangeMonths('2026-01', '2026-12')).toBe(12);
    expect(donorReportQuerySchema.safeParse({ from: '2026-01', to: '2026-12' }).success).toBe(true);
    expect(donorReportQuerySchema.safeParse({ from: '2026-01', to: '2027-01' }).success).toBe(
      false,
    );
    expect(donorReportQuerySchema.safeParse({ from: '2026-05', to: '2026-04' }).success).toBe(
      false,
    );
    expect(chandaMonthQuerySchema.safeParse({ month: '2026-10' }).success).toBe(true);
    expect(chandaMonthQuerySchema.safeParse({ month: '2026-10-01' }).success).toBe(false);
  });
});

describe('review round 1 of #88 (DC-21 onward)', () => {
  /** The month-by-month sums the arithmetic must equal (the old way: one line per month). */
  const byLines = (p: PledgeShape, paidMap: Map<string, number>, from: string, to: string) => {
    const lines = pledgeMonths(p, paidMap, from, to);
    return {
      askedPaisa: lines.reduce((s, l) => s + l.amountPaisa, 0),
      paidPaisa: lines.reduce((s, l) => s + l.paidPaisa, 0),
      duesPaisa: lines.reduce((s, l) => s + l.remainingPaisa, 0),
      monthsBehind: lines.filter((l) => l.remainingPaisa > 0).length,
    };
  };

  it('dues are arithmetic per version, equal to the month-by-month sums (DC-21)', () => {
    const paidMap = paid([
      ['2026-10', 50_000],
      ['2026-11', 20_000],
      ['2027-01', 70_000],
      ['2027-05', 10_000],
    ]);
    const ended: PledgeShape = { ...pledge, lastMonth: '2027-06' };
    for (const p of [pledge, ended]) {
      for (const [from, to] of [
        ['2026-10', '2027-08'],
        ['2026-01', '2026-12'],
        ['2027-02', '2027-04'],
        ['2027-04', '2027-03'],
        ['2026-10', '2036-10'],
      ] as const) {
        expect(duesBetween(p, paidMap, from, to)).toEqual(byLines(p, paidMap, from, to));
      }
    }
    // Random pledges and payments: still equal.
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    for (let run = 0; run < 200; run++) {
      const first = addMonths('2025-01', rand(24));
      const terms = [{ version: 1, fromMonth: first, amountPaisa: 1 + rand(5) * 10_000 }];
      for (let v = 2; v <= 1 + rand(5); v++) {
        terms.push({
          version: v,
          fromMonth: addMonths(first, rand(30)),
          amountPaisa: rand(3) === 0 ? null : 1 + rand(5) * 10_000,
        } as never);
      }
      const p: PledgeShape = {
        firstMonth: first,
        lastMonth: rand(2) === 0 ? null : addMonths(first, rand(36) - 1),
        terms,
      };
      const m = new Map<string, number>();
      for (let i = 0; i < rand(8); i++) {
        const month = addMonths(first, rand(36));
        const ask = monthAmount(p, month);
        if (ask > 0) m.set(month, 1 + rand(ask));
      }
      const from = addMonths(first, rand(20) - 6);
      const to = addMonths(from, rand(40) - 3);
      expect(duesBetween(p, m, from, to)).toEqual(byLines(p, m, from, to));
    }
  });

  it("the month's list: 24 months back to 12 ahead; earlier dues never count months not yet due", () => {
    expect(monthListBounds('2026-12')).toEqual({ min: '2024-12', max: '2027-12' });
    const paidMap = paid([['2026-10', 50_000]]);
    // In December 2026, for March 2027: October paid, November and December due; nothing after.
    expect(earlierDues(pledge, paidMap, '2027-03', '2026-12')).toBe(100_000);
    // For the current month: the months before it.
    expect(earlierDues(pledge, paidMap, '2026-12', '2026-12')).toBe(50_000);
    // For a past month: the months before that one.
    expect(earlierDues(pledge, paidMap, '2026-11', '2026-12')).toBe(0);
    // A month far ahead costs no more than a near one (no line per month).
    expect(earlierDues(pledge, paidMap, '2099-12', '2026-12')).toBe(100_000);
  });

  it('an end moves later only when no past month would start asking (DC-22)', () => {
    // Ended March 2026, in December: opening it again would ask April–November.
    expect(endChangeAsksPast('2026-03', null, '2026-12')).toBe(true);
    expect(endChangeAsksPast('2026-03', '2026-12', '2026-12')).toBe(true);
    // Ending earlier, or moving an end that is still ahead: fine.
    expect(endChangeAsksPast('2026-03', '2026-02', '2026-12')).toBe(false);
    expect(endChangeAsksPast('2027-03', null, '2026-12')).toBe(false);
    expect(endChangeAsksPast(null, '2027-03', '2026-12')).toBe(false);
    // Ended last month: opening it again continues from this month, nothing missed.
    expect(endChangeAsksPast('2026-11', null, '2026-12')).toBe(false);
    expect(endChangeAsksPast('2026-10', '2026-11', '2026-12')).toBe(true);
  });

  it('a pledge ended by mistake continues as a new one from the month after its end (DC-31)', () => {
    // Ended with June by mistake in December: the new pledge asks from July.
    expect(continuationFirstMonth('2026-06', '2026-12')).toBe('2026-07');
    // Never more than 12 months back (DC-6).
    expect(continuationFirstMonth('2025-01', '2026-12')).toBe('2025-12');
    expect(continuationFirstMonth('2025-11', '2026-12')).toBe('2025-12');
    expect(continuationFirstMonth('2026-11', '2026-12')).toBe('2026-12');
  });

  it('months are 2000–2099; book issues and returns carry a request id (DC-21, DC-23)', () => {
    expect(chandaMonthQuerySchema.safeParse({ month: '9999-12' }).success).toBe(false);
    expect(chandaMonthQuerySchema.safeParse({ month: '1999-12' }).success).toBe(false);
    expect(chandaMonthQuerySchema.safeParse({ month: '2099-12' }).success).toBe(true);
    const id = '0190f0c2-6d3e-7a3b-8c1d-2e4f5a6b7c8d';
    expect(bookIssueSchema.safeParse({ collectorId: id }).success).toBe(false);
    expect(bookIssueSchema.safeParse({ collectorId: id, clientRequestId: id }).success).toBe(true);
    expect(bookReturnSchema.safeParse({}).success).toBe(false);
    expect(bookReturnSchema.safeParse({ clientRequestId: id }).success).toBe(true);
  });
});
