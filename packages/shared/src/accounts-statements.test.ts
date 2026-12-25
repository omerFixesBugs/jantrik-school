import { describe, expect, it } from 'vitest';
import type { FundAccountTotals, LineDraft } from './accounts.js';
import {
  balanceSheet,
  cashFlow,
  cashFlowClassAllowed,
  cashFlowClassOf,
  cashFlowRows,
  defaultCashFlowClass,
  takaText,
  type SheetTotals,
  type StatementAccount,
  type StatementVoucher,
} from './accounts-statements.js';
import { toCsv } from './csv.js';

/** A small chart: the default chart's kinds of account, and a few an institute adds. */
const account = (
  id: string,
  kind: StatementAccount['kind'],
  extra: Partial<StatementAccount> = {},
): StatementAccount => ({
  id,
  kind,
  book: null,
  systemKey: null,
  groupSystemKey: null,
  cashFlowClass: null,
  ...extra,
});

const CHART = new Map<string, StatementAccount>(
  [
    account('cash', 'ASSET', { book: 'CASH', systemKey: 'CASH', groupSystemKey: 'CASH_BANK' }),
    account('bank', 'ASSET', { book: 'BANK', systemKey: 'BANK', groupSystemKey: 'CASH_BANK' }),
    account('advance', 'ASSET', { systemKey: 'STAFF_ADVANCES', groupSystemKey: 'ADVANCES' }),
    account('furniture', 'ASSET'),
    account('payable', 'LIABILITY', { systemKey: 'PAYABLES', groupSystemKey: 'PAYABLES' }),
    account('loan', 'LIABILITY'),
    account('opening', 'EQUITY', { systemKey: 'OPENING_BALANCE', groupSystemKey: 'FUNDS' }),
    account('transfers', 'EQUITY', { systemKey: 'FUND_TRANSFERS', groupSystemKey: 'FUNDS' }),
    account('fees', 'INCOME', { groupSystemKey: 'FEES' }),
    account('food', 'EXPENSE', { groupSystemKey: 'BOARDING' }),
  ].map((a) => [a.id, a]),
);

const dr = (accountId: string, amountPaisa: number, fundId = 'g'): LineDraft => ({
  accountId,
  fundId,
  side: 'DEBIT',
  amountPaisa,
});
const cr = (accountId: string, amountPaisa: number, fundId = 'g'): LineDraft => ({
  accountId,
  fundId,
  side: 'CREDIT',
  amountPaisa,
});
const v = (
  date: string,
  lines: LineDraft[],
  purpose: StatementVoucher['purpose'] = 'ORDINARY',
): StatementVoucher => ({ date, purpose, lines });

/** Each account's and fund's debits and credits of the vouchers up to a day (as the SQL sums). */
function totalsOf(vouchers: readonly StatementVoucher[], asOf: string): FundAccountTotals[] {
  const out = new Map<string, FundAccountTotals>();
  for (const x of vouchers) {
    if (x.date > asOf) continue;
    for (const l of x.lines) {
      const key = `${l.accountId}|${l.fundId}`;
      const t = out.get(key) ?? {
        accountId: l.accountId,
        fundId: l.fundId,
        debitPaisa: 0,
        creditPaisa: 0,
      };
      if (l.side === 'DEBIT') t.debitPaisa += l.amountPaisa;
      else t.creditPaisa += l.amountPaisa;
      out.set(key, t);
    }
  }
  return [...out.values()];
}

/** The madrasa's month: opening balances, fees, food, a contra, salaries owed, a transfer. */
const BOOKS: StatementVoucher[] = [
  v(
    '2026-01-01',
    [
      dr('cash', 50_000, 'g'),
      dr('bank', 100_000, 'g'),
      cr('payable', 10_000, 'g'),
      cr('opening', 140_000, 'g'),
      dr('cash', 20_000, 'z'),
      cr('opening', 20_000, 'z'),
    ],
    'OPENING',
  ),
  v('2026-01-05', [dr('cash', 30_000), cr('fees', 30_000)]),
  v('2026-01-10', [dr('food', 12_000), cr('cash', 12_000)]),
  v('2026-01-15', [dr('bank', 10_000), cr('cash', 10_000)]),
  v('2026-01-20', [dr('food', 5_000), cr('payable', 5_000)]),
  v(
    '2026-01-25',
    [
      dr('transfers', 7_000, 'g'),
      cr('cash', 7_000, 'g'),
      dr('cash', 7_000, 'b'),
      cr('transfers', 7_000, 'b'),
    ],
    'FUND_TRANSFER',
  ),
];

describe('cash flow classes', () => {
  it('the default rule: income and expense, advances and payables operating; other assets investing; the rest financing', () => {
    const cls = (id: string) => defaultCashFlowClass(CHART.get(id)!);
    expect(['fees', 'food', 'advance', 'payable'].map(cls)).toEqual([
      'OPERATING',
      'OPERATING',
      'OPERATING',
      'OPERATING',
    ]);
    expect(cls('furniture')).toBe('INVESTING');
    expect([cls('loan'), cls('opening'), cls('transfers')]).toEqual([
      'FINANCING',
      'FINANCING',
      'FINANCING',
    ]);
  });

  it('a class set in the chart wins; only an account with no book outside the system pair takes one', () => {
    expect(cashFlowClassOf({ ...CHART.get('advance')!, cashFlowClass: 'INVESTING' })).toEqual({
      cashFlowClass: 'INVESTING',
      byDefault: false,
    });
    expect(cashFlowClassOf(CHART.get('loan')!)).toEqual({
      cashFlowClass: 'FINANCING',
      byDefault: true,
    });
    expect(
      ['cash', 'bank', 'opening', 'transfers', 'advance', 'loan', 'fees'].map((id) =>
        cashFlowClassAllowed(CHART.get(id)!),
      ),
    ).toEqual([false, false, false, false, true, true, true]);
  });

  it('taka for a CSV cell, in integers; a negative with a minus, a number a spreadsheet adds up', () => {
    // The owner (20 Dec 2026): CSV exports keep negative numbers as numbers, in every report.
    // The formula-safe toCsv writes a cell that is exactly an ASCII number as is (no brackets,
    // no apostrophe).
    expect([0, 1, 5, 100, 123_456, -1, -120_005, 1_000_000_000_000].map(takaText)).toEqual([
      '0.00',
      '0.01',
      '0.05',
      '1.00',
      '1234.56',
      '-0.01',
      '-1200.05',
      '10000000000.00',
    ]);
    expect(toCsv([[takaText(-12_000), takaText(12_000)]])).toBe('\uFEFF-120.00,120.00\r\n');
  });
});

describe('the balance sheet', () => {
  it('assets = liabilities + funds + surplus, in total and in each fund', () => {
    const r = balanceSheet(totalsOf(BOOKS, '2026-01-31'), CHART, ['g', 'b', 'z']);
    expect(r.assets.lines.map((l) => [l.accountId, l.byFund, l.totalPaisa])).toEqual([
      ['cash', { g: 51_000, b: 7_000, z: 20_000 }, 78_000],
      ['bank', { g: 110_000, b: 0, z: 0 }, 110_000],
    ]);
    expect(r.liabilities.lines.map((l) => [l.accountId, l.totalPaisa])).toEqual([
      ['payable', 15_000],
    ]);
    // The fund transfers account: 0 in total, out of one fund and into another.
    expect(r.funds.lines.map((l) => [l.accountId, l.byFund, l.totalPaisa])).toEqual([
      ['opening', { g: 140_000, b: 0, z: 20_000 }, 160_000],
      ['transfers', { g: -7_000, b: 7_000, z: 0 }, 0],
    ]);
    expect([r.surplusByFund, r.surplusPaisa]).toEqual([{ g: 13_000, b: 0, z: 0 }, 13_000]);
    expect(r.assets.byFund).toEqual(r.claimsByFund);
    expect([r.assets.totalPaisa, r.claimsPaisa]).toEqual([188_000, 188_000]);
    expect(r.differenceByFund).toEqual({ g: 0, b: 0, z: 0 });
    expect([r.differencePaisa, r.balanced]).toEqual([0, true]);
    // On an earlier day: before the transfer and the salaries.
    const early = balanceSheet(totalsOf(BOOKS, '2026-01-12'), CHART, ['g', 'z']);
    expect([early.assets.totalPaisa, early.surplusPaisa, early.balanced]).toEqual([
      188_000,
      18_000,
      true,
    ]);
    expect(early.funds.lines.map((l) => l.accountId)).toEqual(['opening']);
  });

  it('odd balances stay in their kind, negative and marked; zeros are left out', () => {
    const r = balanceSheet(
      [
        // An overdrawn bank (a credit balance) and a payable paid twice (a debit balance).
        { accountId: 'bank', fundId: 'g', debitPaisa: 1_000, creditPaisa: 3_000 },
        { accountId: 'cash', fundId: 'g', debitPaisa: 9_000, creditPaisa: 0 },
        { accountId: 'payable', fundId: 'g', debitPaisa: 500, creditPaisa: 0 },
        { accountId: 'advance', fundId: 'g', debitPaisa: 700, creditPaisa: 700 },
        { accountId: 'opening', fundId: 'g', debitPaisa: 0, creditPaisa: 7_500 },
      ],
      CHART,
      ['g'],
    );
    expect(r.assets.lines.map((l) => [l.accountId, l.totalPaisa, l.odd])).toEqual([
      ['bank', -2_000, true],
      ['cash', 9_000, false],
    ]);
    expect(r.liabilities.lines.map((l) => [l.accountId, l.totalPaisa, l.odd])).toEqual([
      ['payable', -500, true],
    ]);
    expect([r.assets.totalPaisa, r.claimsPaisa, r.balanced]).toEqual([7_000, 7_000, true]);
    // A cash account below zero in one fund only (another fund's cash above it) is marked too.
    const split = balanceSheet(
      [
        { accountId: 'cash', fundId: 'g', debitPaisa: 0, creditPaisa: 100 },
        { accountId: 'cash', fundId: 'z', debitPaisa: 300, creditPaisa: 0 },
        { accountId: 'opening', fundId: 'g', debitPaisa: 100, creditPaisa: 0 },
        { accountId: 'opening', fundId: 'z', debitPaisa: 0, creditPaisa: 300 },
      ],
      CHART,
      ['g', 'z'],
    );
    expect(split.assets.lines[0]).toMatchObject({ totalPaisa: 200, odd: true });
  });

  it('never a balancing figure: sides that differ are reported', () => {
    const r = balanceSheet(
      [
        { accountId: 'cash', fundId: 'g', debitPaisa: 1_000, creditPaisa: 0 },
        { accountId: 'fees', fundId: 'g', debitPaisa: 0, creditPaisa: 900 },
      ],
      CHART,
      ['g'],
    );
    expect([r.assets.totalPaisa, r.claimsPaisa]).toEqual([1_000, 900]);
    expect([r.differencePaisa, r.differenceByFund, r.balanced]).toEqual([100, { g: 100 }, false]);
    expect(r.funds.lines).toEqual([]);
  });

  it('the surplus split by financial year: earlier years and the year add up to the whole (the owner, 20 Dec 2026)', () => {
    // Books started on 15 March 2026; a July–June year: the earlier part ends on 30 June.
    const books = [
      v(
        '2026-03-15',
        [dr('cash', 50_000, 'g'), cr('opening', 50_000, 'g'), dr('cash', 10_000, 'z')].concat(
          cr('opening', 10_000, 'z'),
        ),
        'OPENING',
      ),
      v('2026-05-10', [dr('cash', 30_000), cr('fees', 30_000)]),
      v('2026-06-30', [dr('food', 12_000), cr('cash', 12_000)]),
      v('2026-07-01', [dr('cash', 8_000, 'z'), cr('fees', 8_000, 'z')]),
      v('2026-09-01', [dr('food', 20_000), cr('cash', 20_000)]),
    ];
    const flagged = (asOf: string, yearStart: string): SheetTotals[] =>
      [false, true].flatMap((earlier) =>
        totalsOf(
          books.filter((x) => x.date < yearStart === earlier),
          asOf,
        ).map((t) => ({ ...t, earlier })),
      );
    const whole = balanceSheet(totalsOf(books, '2026-12-20'), CHART, ['g', 'z']);
    const r = balanceSheet(flagged('2026-12-20', '2026-07-01'), CHART, ['g', 'z']);
    expect([r.earlierSurplusByFund, r.earlierSurplusPaisa]).toEqual([{ g: 18_000, z: 0 }, 18_000]);
    expect([r.yearSurplusByFund, r.yearSurplusPaisa]).toEqual([{ g: -20_000, z: 8_000 }, -12_000]);
    // Together the line they replace: the sheet unchanged and still balanced, in every fund.
    expect([r.surplusByFund, r.surplusPaisa]).toEqual([{ g: -2_000, z: 8_000 }, 6_000]);
    expect([whole.surplusByFund, whole.surplusPaisa]).toEqual([r.surplusByFund, r.surplusPaisa]);
    expect([r.assets, r.liabilities, r.funds]).toEqual([
      whole.assets,
      whole.liabilities,
      whole.funds,
    ]);
    expect([r.claimsByFund, r.claimsPaisa, r.balanced]).toEqual([
      whole.claimsByFund,
      whole.claimsPaisa,
      true,
    ]);
    // Rows without the flag (the books started in the year): all of it is the year's.
    expect([whole.earlierSurplusPaisa, whole.yearSurplusPaisa]).toEqual([0, 6_000]);
    expect(whole.earlierSurplusByFund).toEqual({ g: 0, z: 0 });
    // A day in the books' first year: nothing earlier.
    const first = balanceSheet(flagged('2026-06-30', '2025-07-01'), CHART, ['g', 'z']);
    expect([first.earlierSurplusPaisa, first.yearSurplusPaisa, first.balanced]).toEqual([
      0,
      18_000,
      true,
    ]);
  });
});

describe('the cash flow', () => {
  const chart = (overrides: Record<string, Partial<StatementAccount>> = {}) =>
    new Map([...CHART].map(([id, a]) => [id, { ...a, ...overrides[id] }]));

  it('opening cash + flows = closing cash; a contra, a journal and the opening journal give no flow', () => {
    const rows = cashFlowRows(BOOKS, CHART, '2026-01-02', '2026-01-31');
    const r = cashFlow(rows, CHART);
    expect(r.openingPaisa).toBe(170_000);
    expect(r.books).toEqual([
      { accountId: 'cash', openingPaisa: 70_000, closingPaisa: 78_000 },
      { accountId: 'bank', openingPaisa: 100_000, closingPaisa: 110_000 },
    ]);
    expect(r.operating.lines.map((l) => [l.accountId, l.paisa])).toEqual([
      ['fees', 30_000],
      ['food', -12_000],
    ]);
    expect([r.operating.totalPaisa, r.investing.lines, r.financing.lines]).toEqual([
      18_000,
      [],
      [],
    ]);
    // The transfer nets to zero for every fund together.
    expect(r.transfersPaisa).toBe(0);
    expect([r.netPaisa, r.closingPaisa, r.differencePaisa]).toEqual([18_000, 188_000, 0]);
  });

  it('a fund transfer is money between funds in one fund’s view', () => {
    const rows = cashFlowRows(BOOKS, CHART, '2026-01-02', '2026-01-31');
    const g = cashFlow(rows, CHART, 'g');
    const b = cashFlow(rows, CHART, 'b');
    expect([g.openingPaisa, g.transfersPaisa, g.netPaisa, g.closingPaisa]).toEqual([
      150_000, -7_000, 11_000, 161_000,
    ]);
    expect([b.openingPaisa, b.transfersPaisa, b.closingPaisa, b.differencePaisa]).toEqual([
      0, 7_000, 7_000, 0,
    ]);
    expect(b.operating.lines).toEqual([]);
  });

  it('from the books’ start: the opening journal is the opening cash, never a flow', () => {
    const r = cashFlow(cashFlowRows(BOOKS, CHART, '2026-01-01', '2026-01-31'), CHART);
    expect([r.openingPaisa, r.netPaisa, r.closingPaisa, r.differencePaisa]).toEqual([
      170_000, 18_000, 188_000, 0,
    ]);
    expect(r.financing.lines).toEqual([]);
  });

  it('investing and financing: by the default rule (marked) or as the chart sets them', () => {
    const more = [
      ...BOOKS,
      v('2026-02-01', [dr('cash', 50_000), cr('loan', 50_000)]),
      v('2026-02-02', [dr('furniture', 20_000), cr('bank', 20_000)]),
      v('2026-02-03', [dr('advance', 3_000), cr('cash', 3_000)]),
    ];
    const rows = cashFlowRows(more, CHART, '2026-02-01', '2026-02-28');
    const byDefault = cashFlow(rows, CHART);
    expect(byDefault.operating.lines.map((l) => [l.accountId, l.paisa, l.flagged])).toEqual([
      ['advance', -3_000, false],
    ]);
    expect(byDefault.investing.lines).toEqual([
      {
        accountId: 'furniture',
        paisa: -20_000,
        cashFlowClass: 'INVESTING',
        byDefault: true,
        flagged: true,
      },
    ]);
    expect(byDefault.financing.lines.map((l) => [l.accountId, l.paisa, l.flagged])).toEqual([
      ['loan', 50_000, true],
    ]);
    expect([byDefault.netPaisa, byDefault.differencePaisa]).toEqual([27_000, 0]);
    // Set in the chart: no longer marked, and moved where the chart says.
    const set = cashFlow(
      rows,
      chart({ furniture: { cashFlowClass: 'INVESTING' }, advance: { cashFlowClass: 'FINANCING' } }),
    );
    expect(set.investing.lines[0]).toMatchObject({ byDefault: false, flagged: false });
    expect(set.financing.lines.map((l) => [l.accountId, l.flagged])).toEqual([
      ['loan', true],
      ['advance', false],
    ]);
    expect(set.operating.lines).toEqual([]);
    expect(set.netPaisa).toBe(byDefault.netPaisa);
  });

  it('never a balancing figure: a closing that differs is reported', () => {
    const r = cashFlow(
      {
        opening: [{ accountId: 'cash', fundId: 'g', paisa: 1_000 }],
        flows: [{ accountId: 'fees', fundId: 'g', paisa: 500 }],
        closing: [{ accountId: 'cash', fundId: 'g', paisa: 1_400 }],
      },
      CHART,
    );
    expect([r.openingPaisa, r.netPaisa, r.closingPaisa, r.differencePaisa]).toEqual([
      1_000, 500, 1_400, -100,
    ]);
  });
});
