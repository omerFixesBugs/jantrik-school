import { describe, expect, it } from 'vitest';
import {
  BAZAR_CATEGORIES,
  bazarChangeProblem,
  bazarDateProblem,
  bazarMonthDays,
  bazarTotals,
  bazarWindow,
  monthBounds,
  monthMealCount,
  type BazarAmount,
} from './bazar.js';
import {
  bazarMonthCsvQuerySchema,
  createBazarEntrySchema,
  voidBazarEntrySchema,
} from './bazar-schema.js';
import { todayAt } from './dates.js';

// Build program item 8 (docs/plans/bazar-ledger.md): the window, who may change an entry, the
// month's totals by day and category, the meals count and the request schemas.

describe('bazarWindow and bazarDateProblem (BZ-3)', () => {
  it('runs from the 1st of the previous month to today', () => {
    expect(bazarWindow('2026-12-07')).toEqual({ from: '2026-11-01', to: '2026-12-07' });
    expect(bazarWindow('2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-12-01' });
    expect(bazarWindow('2026-12-31')).toEqual({ from: '2026-11-01', to: '2026-12-31' });
  });

  it('crosses the year in January, and March reaches back over a leap February', () => {
    expect(bazarWindow('2027-01-15')).toEqual({ from: '2026-12-01', to: '2027-01-15' });
    expect(bazarWindow('2028-03-01')).toEqual({ from: '2028-02-01', to: '2028-03-01' });
    expect(bazarDateProblem('2028-02-29', '2028-03-31')).toBeNull();
  });

  it('refuses a day to come and a day before the window', () => {
    expect(bazarDateProblem('2026-12-08', '2026-12-07')).toBe('FUTURE_DATE');
    expect(bazarDateProblem('2026-12-07', '2026-12-07')).toBeNull();
    expect(bazarDateProblem('2026-11-01', '2026-12-07')).toBeNull();
    expect(bazarDateProblem('2026-10-31', '2026-12-07')).toBe('TOO_OLD');
  });

  it('is the Dhaka calendar: just after midnight in Dhaka it is already the next day', () => {
    // 1 December 00:30 in Dhaka is still 30 November in UTC.
    const today = todayAt('Asia/Dhaka', new Date('2026-11-30T18:30:00Z'));
    expect(today).toBe('2026-12-01');
    expect(bazarWindow(today).from).toBe('2026-11-01');
    expect(bazarDateProblem('2026-12-01', today)).toBeNull();
    // And at 23:59 in Dhaka on 30 November the window still reaches back to 1 October.
    const before = todayAt('Asia/Dhaka', new Date('2026-11-30T17:59:00Z'));
    expect(before).toBe('2026-11-30');
    expect(bazarDateProblem('2026-10-01', before)).toBeNull();
    expect(bazarDateProblem('2026-12-01', before)).toBe('FUTURE_DATE');
  });

  it('knows each month’s last day', () => {
    expect(monthBounds('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthBounds('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthBounds('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('bazarChangeProblem (BZ-2, BZ-9, BZ-10)', () => {
  const entry = {
    status: 'ACTIVE' as const,
    spentOn: '2026-12-05',
    recordedById: 'acc',
    recordedOn: '2026-12-05',
  };

  it('OWNER/ADMIN: any live entry dated inside the window', () => {
    const today = '2026-12-07';
    expect(bazarChangeProblem({ entry, today, me: 'adm', manages: true })).toBeNull();
    expect(
      bazarChangeProblem({
        entry: { ...entry, spentOn: '2026-11-01', recordedOn: '2026-11-02' },
        today,
        me: 'adm',
        manages: true,
      }),
    ).toBeNull();
    // On 1 January November is outside: final.
    expect(
      bazarChangeProblem({
        entry: { ...entry, spentOn: '2026-11-30' },
        today: '2027-01-01',
        me: 'adm',
        manages: true,
      }),
    ).toBe('ENTRY_CLOSED');
  });

  it('an accountant: their own entry, only on the day they recorded it', () => {
    expect(
      bazarChangeProblem({ entry, today: '2026-12-05', me: 'acc', manages: false }),
    ).toBeNull();
    expect(bazarChangeProblem({ entry, today: '2026-12-06', me: 'acc', manages: false })).toBe(
      'ENTRY_CLOSED',
    );
    expect(bazarChangeProblem({ entry, today: '2026-12-05', me: 'other', manages: false })).toBe(
      'NOT_OWN_ENTRY',
    );
    // Back-dated by them today: still theirs to change today.
    expect(
      bazarChangeProblem({
        entry: { ...entry, spentOn: '2026-11-20', recordedOn: '2026-12-05' },
        today: '2026-12-05',
        me: 'acc',
        manages: false,
      }),
    ).toBeNull();
  });

  it('a voided entry is never changed again, by anyone', () => {
    const voided = { ...entry, status: 'VOID' as const };
    expect(
      bazarChangeProblem({ entry: voided, today: '2026-12-05', me: 'acc', manages: false }),
    ).toBe('ALREADY_VOID');
    expect(bazarChangeProblem({ entry: voided, today: '2026-12-05', me: 'x', manages: true })).toBe(
      'ALREADY_VOID',
    );
  });
});

describe('the month’s totals (hand-computed)', () => {
  // December 2026: three days with entries, one entry voided.
  const entries: BazarAmount[] = [
    { spentOn: '2026-12-01', category: 'BAZAR', amountPaisa: 450_000, status: 'ACTIVE' },
    { spentOn: '2026-12-01', category: 'FUEL', amountPaisa: 120_050, status: 'ACTIVE' },
    { spentOn: '2026-12-01', category: 'BAZAR', amountPaisa: 99_999, status: 'VOID' },
    { spentOn: '2026-12-02', category: 'STAFF', amountPaisa: 50_000, status: 'ACTIVE' },
    { spentOn: '2026-12-31', category: 'BAZAR', amountPaisa: 325, status: 'ACTIVE' },
    { spentOn: '2026-12-31', category: 'OTHER', amountPaisa: 10_000, status: 'ACTIVE' },
  ];

  it('totals the live entries by category, in the fixed order', () => {
    const t = bazarTotals(entries);
    // 4500 + 1200.50 + 500 + 3.25 + 100 = ৳6303.75
    expect(t.totalPaisa).toBe(630_375);
    expect(t.count).toBe(5);
    expect(t.voidCount).toBe(1);
    expect(t.byCategory.map((c) => c.category)).toEqual([...BAZAR_CATEGORIES]);
    expect(
      Object.fromEntries(t.byCategory.map((c) => [c.category, [c.totalPaisa, c.count]])),
    ).toEqual({
      BAZAR: [450_325, 2],
      FUEL: [120_050, 1],
      STAFF: [50_000, 1],
      UTENSILS: [0, 0],
      OTHER: [10_000, 1],
    });
  });

  it('lists every day of the month with its live total', () => {
    const days = bazarMonthDays('2026-12', entries);
    expect(days).toHaveLength(31);
    expect(days[0]).toEqual({ date: '2026-12-01', totalPaisa: 570_050, count: 2 });
    expect(days[1]).toEqual({ date: '2026-12-02', totalPaisa: 50_000, count: 1 });
    expect(days[2]).toEqual({ date: '2026-12-03', totalPaisa: 0, count: 0 });
    expect(days[30]).toEqual({ date: '2026-12-31', totalPaisa: 10_325, count: 2 });
    expect(days.reduce((n, d) => n + d.totalPaisa, 0)).toBe(bazarTotals(entries).totalPaisa);
  });

  it('an empty month is all zeros', () => {
    const t = bazarTotals([]);
    expect([t.totalPaisa, t.count, t.voidCount]).toEqual([0, 0, 0]);
    expect(bazarMonthDays('2026-02', [])).toHaveLength(28);
  });
});

describe('monthMealCount (BZ-13)', () => {
  const plans = [
    { id: 'full', meals: ['BREAKFAST', 'LUNCH', 'DINNER'] as const },
    { id: 'lunch', meals: ['LUNCH'] as const },
  ];

  it('sums the kitchen count over the month’s days up to `through`', () => {
    const count = monthMealCount({
      month: '2026-12',
      through: '2026-12-03',
      plans: plans.map((p) => ({ id: p.id, meals: [...p.meals] })),
      members: [
        { studentId: 'a', planId: 'full', from: '2026-11-01', to: null },
        // Joins on the 2nd.
        { studentId: 'b', planId: 'full', from: '2026-12-02', to: null },
        // Lunch only, leaves after the 1st.
        { studentId: 'c', planId: 'lunch', from: '2026-11-15', to: '2026-12-01' },
      ],
      absences: [
        { studentId: 'a', date: '2026-12-02', meal: 'DINNER' },
        // Not a member that day: changes nothing.
        { studentId: 'c', date: '2026-12-03', meal: 'LUNCH' },
      ],
    });
    // 1st: a 3 + c 1 = 4; 2nd: a 3 − 1 + b 3 = 5; 3rd: a 3 + b 3 = 6.
    expect(count).toBe(15);
  });

  it('stops at the month’s end and is 0 without a plan', () => {
    const base = {
      month: '2026-11',
      plans: [{ id: 'full', meals: ['LUNCH' as const] }],
      members: [{ studentId: 'a', planId: 'full', from: '2026-01-01', to: null }],
      absences: [],
    };
    expect(monthMealCount({ ...base, through: '2026-12-25' })).toBe(30);
    expect(monthMealCount({ ...base, through: '2026-11-10' })).toBe(10);
    expect(monthMealCount({ ...base, plans: [], members: [], through: '2026-11-30' })).toBe(0);
  });
});

describe('the request schemas', () => {
  const valid = {
    clientRequestId: '0193A7E8-0000-7000-8000-000000000001',
    spentOn: '2026-12-07',
    category: 'BAZAR',
    items: '  চাল ৫০ কেজি, ডাল ১০ কেজি ',
    amountPaisa: 450_000,
    method: 'CASH',
    buyerName: 'আব্দুল করিম',
  };

  it('trims, lower-cases the request id and fills the optional fields with null', () => {
    const e = createBazarEntrySchema.parse(valid);
    expect(e.clientRequestId).toBe('0193a7e8-0000-7000-8000-000000000001');
    expect(e.items).toBe('চাল ৫০ কেজি, ডাল ১০ কেজি');
    expect([e.reference, e.buyerUserId, e.shopName, e.note]).toEqual([null, null, null, null]);
  });

  it('a buyer is a staff member or a typed name, exactly one', () => {
    const staff = '0193a7e8-0000-7000-8000-0000000000aa';
    expect(createBazarEntrySchema.safeParse({ ...valid, buyerName: '' }).success).toBe(false);
    expect(
      createBazarEntrySchema.safeParse({ ...valid, buyerName: null, buyerUserId: staff }).success,
    ).toBe(true);
    expect(createBazarEntrySchema.safeParse({ ...valid, buyerUserId: staff }).success).toBe(false);
  });

  it('amounts are whole paisa from 1 to ৳10 lakh', () => {
    for (const amountPaisa of [0, -100, 1.5, 100_000_001]) {
      expect(createBazarEntrySchema.safeParse({ ...valid, amountPaisa }).success).toBe(false);
    }
    expect(createBazarEntrySchema.safeParse({ ...valid, amountPaisa: 1 }).success).toBe(true);
    expect(createBazarEntrySchema.safeParse({ ...valid, amountPaisa: 100_000_000 }).success).toBe(
      true,
    );
  });

  it('a reference is normalised, refused for cash, and a typed one must be well formed', () => {
    const bkash = createBazarEntrySchema.parse({
      ...valid,
      method: 'BKASH',
      reference: ' 9ab ১২৩x ',
    });
    expect(bkash.reference).toBe('9AB123X');
    expect(createBazarEntrySchema.safeParse({ ...valid, reference: 'ABC123' }).success).toBe(false);
    expect(
      createBazarEntrySchema.safeParse({ ...valid, method: 'BANK', reference: 'a' }).success,
    ).toBe(false);
    expect(
      createBazarEntrySchema.parse({ ...valid, method: 'BANK', reference: '' }).reference,
    ).toBe(null);
  });

  it('refuses hidden characters, empty items, a bad date and unknown categories', () => {
    expect(createBazarEntrySchema.safeParse({ ...valid, items: 'চাল‮' }).success).toBe(false);
    expect(createBazarEntrySchema.safeParse({ ...valid, items: '   ' }).success).toBe(false);
    expect(createBazarEntrySchema.safeParse({ ...valid, spentOn: '2026-02-30' }).success).toBe(
      false,
    );
    expect(createBazarEntrySchema.safeParse({ ...valid, category: 'RICE' }).success).toBe(false);
    expect(createBazarEntrySchema.safeParse({ ...valid, items: 'x'.repeat(501) }).success).toBe(
      false,
    );
  });

  it('a void needs a reason of 3–500 characters', () => {
    expect(voidBazarEntrySchema.safeParse({ reason: 'ভু' }).success).toBe(false);
    expect(voidBazarEntrySchema.parse({ reason: ' ভুল দাম ' }).reason).toBe('ভুল দাম');
    expect(bazarMonthCsvQuerySchema.parse({}).locale).toBe('bn');
  });

  it('counts characters as the database does (code points, not UTF-16 units)', () => {
    // Two emoji are four UTF-16 units but two characters: too short a reason (the CHECK's
    // char_length), never a 500 from the database.
    expect(voidBazarEntrySchema.safeParse({ reason: '😀😀' }).success).toBe(false);
    expect(voidBazarEntrySchema.safeParse({ reason: '😀😀😀' }).success).toBe(true);
    expect(voidBazarEntrySchema.safeParse({ reason: '😀'.repeat(500) }).success).toBe(true);
    expect(voidBazarEntrySchema.safeParse({ reason: '😀'.repeat(501) }).success).toBe(false);
    const sized = (field: string, n: number) =>
      createBazarEntrySchema.safeParse({ ...valid, [field]: '😀'.repeat(n) }).success;
    expect([sized('items', 500), sized('items', 501)]).toEqual([true, false]);
    expect([sized('buyerName', 100), sized('buyerName', 101)]).toEqual([true, false]);
    expect([sized('shopName', 100), sized('shopName', 101)]).toEqual([true, false]);
    expect([sized('note', 300), sized('note', 301)]).toEqual([true, false]);
  });
});
