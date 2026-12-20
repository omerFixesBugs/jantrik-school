import { describe, expect, it } from 'vitest';
import {
  checkVoucher,
  daySummaries,
  debitNormal,
  fundStatementRow,
  fundTransferLines,
  incomeExpense,
  moneyChanges,
  openingLines,
  reportRangeOk,
  runningBalances,
  trialBalance,
  voucherNumber,
  voucherTotals,
  type AccountKind,
  type AccountRule,
  type FundAccountTotals,
  type LineDraft,
  type VoucherType,
} from './accounts.js';
import {
  balanceSheet,
  cashFlow,
  cashFlowRows,
  type SheetTotals,
  type StatementAccount,
  type StatementVoucher,
} from './accounts-statements.js';
import { addDays } from './dates.js';
import { financialYearSplit } from './financial-year.js';

const rule = (
  id: string,
  kind: AccountKind,
  book: 'CASH' | 'BANK' | null = null,
  extra: Partial<AccountRule> = {},
): AccountRule => ({ id, kind, book, systemKey: null, isActive: true, ...extra });

const ACCOUNTS = new Map<string, AccountRule>(
  [
    rule('cash', 'ASSET', 'CASH'),
    rule('bank', 'ASSET', 'BANK'),
    rule('advance', 'ASSET'),
    rule('payable', 'LIABILITY'),
    rule('fees', 'INCOME'),
    rule('food', 'EXPENSE'),
    rule('salary', 'EXPENSE'),
    rule('opening', 'EQUITY', null, { systemKey: 'OPENING_BALANCE' }),
    rule('transfers', 'EQUITY', null, { systemKey: 'FUND_TRANSFERS' }),
    rule('closed', 'EXPENSE', null, { isActive: false }),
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

const check = (type: VoucherType, lines: LineDraft[], purpose?: 'OPENING' | 'FUND_TRANSFER') =>
  checkVoucher({ type, purpose, lines, accounts: ACCOUNTS });

/** A small seeded random source (mulberry32), so a failing property names its seed. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

describe('voucher numbers and periods', () => {
  it('numbers are ASCII, by type, year and a six-digit sequence', () => {
    expect(voucherNumber('RECEIPT', 2026, 12)).toBe('RV-2026-000012');
    expect(voucherNumber('PAYMENT', 2026, 1)).toBe('PV-2026-000001');
    expect(voucherNumber('CONTRA', 2027, 123456)).toBe('CV-2027-123456');
    expect(voucherNumber('JOURNAL', 2026, 1234567)).toBe('JV-2026-1234567');
  });

  it('a report covers at most 366 days, in order', () => {
    expect(reportRangeOk('2026-01-01', '2026-12-31')).toBe(true);
    expect(reportRangeOk('2026-01-01', '2027-01-01')).toBe(true);
    expect(reportRangeOk('2026-01-01', '2027-01-02')).toBe(false);
    expect(reportRangeOk('2026-02-01', '2026-01-31')).toBe(false);
  });

  it('assets and expenses are debit-normal', () => {
    expect(
      ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'].map((k) =>
        debitNormal(k as AccountKind),
      ),
    ).toEqual([true, false, false, false, true]);
  });
});

describe('checkVoucher (the database rules, first)', () => {
  it('accepts each type in its own shape', () => {
    expect(check('RECEIPT', [dr('cash', 500), cr('fees', 500)])).toEqual({ ok: true });
    expect(check('RECEIPT', [dr('cash', 300), dr('bank', 200), cr('fees', 500)])).toEqual({
      ok: true,
    });
    expect(check('PAYMENT', [dr('food', 400), dr('salary', 100), cr('cash', 500)])).toEqual({
      ok: true,
    });
    expect(check('CONTRA', [dr('bank', 500), cr('cash', 500)])).toEqual({ ok: true });
    expect(check('JOURNAL', [dr('food', 500), cr('payable', 500)])).toEqual({ ok: true });
    expect(check('JOURNAL', [dr('cash', 900), cr('opening', 900)], 'OPENING')).toEqual({
      ok: true,
    });
  });

  it('refuses the wrong type for the lines', () => {
    expect(check('RECEIPT', [dr('food', 500), cr('cash', 500)])).toMatchObject({
      problem: 'TYPE_RULE',
    });
    expect(check('RECEIPT', [dr('cash', 500), cr('bank', 500)])).toMatchObject({
      problem: 'TYPE_RULE',
    });
    expect(check('PAYMENT', [dr('cash', 500), cr('fees', 500)])).toMatchObject({
      problem: 'TYPE_RULE',
    });
    expect(check('CONTRA', [dr('bank', 500), cr('fees', 500)])).toMatchObject({
      problem: 'TYPE_RULE',
    });
    expect(check('JOURNAL', [dr('food', 500), cr('cash', 500)])).toMatchObject({
      problem: 'TYPE_RULE',
    });
    // An opening journal or a fund transfer is a JOURNAL.
    expect(check('RECEIPT', [dr('cash', 900), cr('opening', 900)], 'OPENING')).toMatchObject({
      problem: 'TYPE_RULE',
    });
  });

  it('refuses unbalanced vouchers, in total and in any one fund', () => {
    expect(check('RECEIPT', [dr('cash', 500), cr('fees', 499)])).toEqual({
      ok: false,
      problem: 'UNBALANCED',
      fundId: 'g',
    });
    expect(check('RECEIPT', [dr('cash', 500, 'g'), cr('fees', 500, 'z')])).toMatchObject({
      problem: 'UNBALANCED',
    });
  });

  it('refuses too few or too many lines, bad amounts, unknown or closed accounts', () => {
    expect(check('RECEIPT', [dr('cash', 500)])).toMatchObject({ problem: 'LINES' });
    const many = Array.from({ length: 26 }, () => [dr('food', 1), cr('payable', 1)]).flat();
    expect(check('JOURNAL', many)).toMatchObject({ problem: 'LINES' });
    for (const amount of [0, -1, 1.5, 1_000_000_001]) {
      expect(check('RECEIPT', [dr('cash', amount), cr('fees', amount)])).toMatchObject({
        problem: 'AMOUNT',
      });
    }
    expect(check('JOURNAL', [dr('nope', 1), cr('payable', 1)])).toMatchObject({
      problem: 'ACCOUNT_UNKNOWN',
    });
    expect(check('JOURNAL', [dr('closed', 1), cr('payable', 1)])).toMatchObject({
      problem: 'ACCOUNT_INACTIVE',
    });
  });

  it('the opening balance and fund transfer accounts only in their own vouchers', () => {
    expect(check('JOURNAL', [dr('food', 1), cr('opening', 1)])).toMatchObject({
      problem: 'SYSTEM_ACCOUNT',
    });
    expect(check('JOURNAL', [dr('food', 1), cr('transfers', 1)])).toMatchObject({
      problem: 'SYSTEM_ACCOUNT',
    });
    expect(check('JOURNAL', [dr('transfers', 1), cr('opening', 1)], 'OPENING')).toMatchObject({
      problem: 'SYSTEM_ACCOUNT',
    });
  });

  it('a fund transfer balances each fund and moves the money', () => {
    const lines = fundTransferLines({
      fromFundId: 'g',
      toFundId: 'z',
      fromAccountId: 'cash',
      toAccountId: 'bank',
      transfersAccountId: 'transfers',
      amountPaisa: 700,
    });
    expect(check('JOURNAL', lines, 'FUND_TRANSFER')).toEqual({ ok: true });
    expect(Object.fromEntries(moneyChanges(lines, ACCOUNTS))).toEqual({ g: -700, z: 700 });
    expect(voucherTotals(lines)).toEqual({ debitPaisa: 1_400, creditPaisa: 1_400 });
  });

  it('the opening journal balances every fund against the opening balance account', () => {
    const lines = openingLines(
      [
        dr('cash', 5_000, 'g'),
        dr('bank', 20_000, 'g'),
        cr('payable', 3_000, 'g'),
        dr('cash', 800, 'z'),
      ],
      'opening',
    );
    expect(lines.slice(4)).toEqual([cr('opening', 22_000, 'g'), cr('opening', 800, 'z')]);
    expect(check('JOURNAL', lines, 'OPENING')).toEqual({ ok: true });
    // A fund whose typed lines balance gets no opening balance line; a net credit gets a debit.
    expect(openingLines([dr('cash', 5, 'g'), cr('payable', 5, 'g')], 'opening')).toHaveLength(2);
    expect(openingLines([cr('payable', 5, 'g')], 'opening').at(-1)).toEqual(dr('opening', 5, 'g'));
  });
});

describe('report arithmetic', () => {
  it('running balances and a book by day', () => {
    const rows = [
      { date: '2026-03-01', debitPaisa: 1_000, creditPaisa: 0 },
      { date: '2026-03-01', debitPaisa: 0, creditPaisa: 300 },
      { date: '2026-03-03', debitPaisa: 0, creditPaisa: 200 },
    ];
    expect(runningBalances(500, rows)).toEqual([1_500, 1_200, 1_000]);
    expect(daySummaries(500, rows)).toEqual([
      { date: '2026-03-01', debitPaisa: 1_000, creditPaisa: 300, closingPaisa: 1_200 },
      { date: '2026-03-03', debitPaisa: 0, creditPaisa: 200, closingPaisa: 1_000 },
    ]);
    expect(daySummaries(500, [])).toEqual([]);
  });

  it('the trial balance puts each balance in its column and leaves zeros out', () => {
    expect(
      trialBalance([
        { accountId: 'cash', debitPaisa: 1_000, creditPaisa: 300 },
        { accountId: 'fees', debitPaisa: 0, creditPaisa: 700 },
        { accountId: 'bank', debitPaisa: 50, creditPaisa: 50 },
      ]),
    ).toEqual({
      rows: [
        { accountId: 'cash', debitPaisa: 700, creditPaisa: 0 },
        { accountId: 'fees', debitPaisa: 0, creditPaisa: 700 },
      ],
      totalDebitPaisa: 700,
      totalCreditPaisa: 700,
    });
  });

  it('income and expense per fund and in total, with the surplus or deficit', () => {
    const kinds = new Map([...ACCOUNTS.values()].map((a) => [a.id, a.kind]));
    const r = incomeExpense(
      [
        { accountId: 'fees', fundId: 'g', debitPaisa: 0, creditPaisa: 10_000 },
        { accountId: 'fees', fundId: 'z', debitPaisa: 100, creditPaisa: 2_100 },
        { accountId: 'food', fundId: 'g', debitPaisa: 4_000, creditPaisa: 0 },
        { accountId: 'food', fundId: 'z', debitPaisa: 3_000, creditPaisa: 0 },
        { accountId: 'cash', fundId: 'g', debitPaisa: 6_000, creditPaisa: 0 },
        { accountId: 'salary', fundId: 'g', debitPaisa: 0, creditPaisa: 0 },
      ],
      kinds,
      ['g', 'z'],
    );
    expect(r.income).toEqual([
      { accountId: 'fees', byFund: { g: 10_000, z: 2_000 }, totalPaisa: 12_000 },
    ]);
    expect(r.expense).toEqual([
      { accountId: 'food', byFund: { g: 4_000, z: 3_000 }, totalPaisa: 7_000 },
    ]);
    expect(r.surplusByFund).toEqual({ g: 6_000, z: -1_000 });
    expect(r.surplusPaisa).toBe(5_000);
  });

  it('a fund statement closes at opening + in − out + transfers in − out', () => {
    expect(
      fundStatementRow(1_000, {
        fundId: 'g',
        inPaisa: 500,
        outPaisa: 300,
        transfersInPaisa: 50,
        transfersOutPaisa: 200,
      }).closingPaisa,
    ).toBe(1_050);
  });

  it('property: for any set of balanced vouchers the books add up', () => {
    const kinds = new Map([...ACCOUNTS.values()].map((a) => [a.id, a.kind]));
    const accounts = [...ACCOUNTS.values()]
      .filter((a) => a.isActive && !a.systemKey)
      .map((a) => a.id);
    const funds = ['g', 'z', 'l'];
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = random(seed);
      const lines: LineDraft[] = [];
      for (let v = 0; v < rnd.int(1, 25); v++) {
        // A voucher: debits and credits of the same total in one fund.
        const fund = rnd.pick(funds);
        const total = rnd.int(1, 100_000);
        const split = rnd.int(1, total);
        lines.push(dr(rnd.pick(accounts), split, fund));
        if (split < total) lines.push(dr(rnd.pick(accounts), total - split, fund));
        lines.push(cr(rnd.pick(accounts), total, fund));
      }
      const totals = new Map<string, FundAccountTotals>();
      for (const l of lines) {
        const key = `${l.accountId}|${l.fundId}`;
        const t = totals.get(key) ?? {
          accountId: l.accountId,
          fundId: l.fundId,
          debitPaisa: 0,
          creditPaisa: 0,
        };
        if (l.side === 'DEBIT') t.debitPaisa += l.amountPaisa;
        else t.creditPaisa += l.amountPaisa;
        totals.set(key, t);
      }
      // Trial balance: both columns equal (any fund, and all together).
      const byAccount = new Map<
        string,
        { accountId: string; debitPaisa: number; creditPaisa: number }
      >();
      for (const t of totals.values()) {
        const a = byAccount.get(t.accountId) ?? {
          accountId: t.accountId,
          debitPaisa: 0,
          creditPaisa: 0,
        };
        a.debitPaisa += t.debitPaisa;
        a.creditPaisa += t.creditPaisa;
        byAccount.set(t.accountId, a);
      }
      const tb = trialBalance([...byAccount.values()]);
      expect(tb.totalDebitPaisa, `seed ${seed}`).toBe(tb.totalCreditPaisa);
      // Income and expense: the funds' columns add up to the totals; surplus = income − expense.
      const ie = incomeExpense([...totals.values()], kinds, funds);
      const sum = (r: Record<string, number>) => Object.values(r).reduce((s, v) => s + v, 0);
      expect(sum(ie.incomeByFund), `seed ${seed}`).toBe(ie.incomePaisa);
      expect(sum(ie.expenseByFund), `seed ${seed}`).toBe(ie.expensePaisa);
      expect(sum(ie.surplusByFund), `seed ${seed}`).toBe(ie.surplusPaisa);
      expect(ie.surplusPaisa).toBe(ie.incomePaisa - ie.expensePaisa);
      for (const line of [...ie.income, ...ie.expense]) {
        expect(sum(line.byFund), `seed ${seed}`).toBe(line.totalPaisa);
      }
      // A ledger closes at opening + debits − credits, whatever the order.
      const opening = rnd.int(-50_000, 50_000);
      const moves = lines.map((l) => ({
        debitPaisa: l.side === 'DEBIT' ? l.amountPaisa : 0,
        creditPaisa: l.side === 'CREDIT' ? l.amountPaisa : 0,
      }));
      const { debitPaisa, creditPaisa } = voucherTotals(lines);
      expect(runningBalances(opening, moves).at(-1), `seed ${seed}`).toBe(
        opening + debitPaisa - creditPaisa,
      );
      expect(debitPaisa).toBe(creditPaisa);
    }
  });

  /**
   * Phase 2 item 7c: random books of every voucher type (the opening journal, receipts, payments,
   * contras, journals, transfers between funds) as the type rules allow them. Review round 1 of
   * #170: three books (cash, bank, mobile money), receipts and payments of several lines on
   * several books in one or two funds, a fixed asset and a loan, and classes set at random.
   */
  it('property: the balance sheet balances and cash flows add up, in total and in each fund', () => {
    const rules = new Map<string, AccountRule>([
      ...ACCOUNTS,
      ...[
        rule('mobile', 'ASSET', 'BANK'),
        rule('furniture', 'ASSET'),
        rule('loan', 'LIABILITY'),
      ].map((x) => [x.id, x] as const),
    ]);
    const BOOKS = ['cash', 'bank', 'mobile'];
    const FROM = {
      RECEIPT: ['fees', 'payable', 'advance', 'loan'],
      PAYMENT: ['food', 'salary', 'advance', 'payable', 'furniture', 'loan'],
    };
    const CLASSES = [null, null, 'OPERATING', 'INVESTING', 'FINANCING'] as const;
    const funds = ['g', 'z', 'l'];
    const start = '2026-01-01';
    // The vouchers spread over more than a year, so every start month below crosses a financial
    // year's boundary (review round 2 of #170).
    const HORIZON = 500;
    const START_MONTHS = [1, 2, 3, 4, 7, 12];
    /** The start months whose earlier years' part was not zero on some day, over all seeds. */
    const crossed = new Set<number>();
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = random(seed);
      // The chart as the reports read it: some accounts given a class, the others by default.
      const chart = new Map<string, StatementAccount>(
        [...rules.values()].map((x) => [
          x.id,
          {
            ...x,
            groupSystemKey: x.id === 'advance' ? 'ADVANCES' : null,
            cashFlowClass: x.book || x.systemKey ? null : rnd.pick(CLASSES),
          },
        ]),
      );
      const day = () => addDays(start, rnd.int(0, HORIZON));
      const amount = () => rnd.int(1, 100_000);
      /** `total` in `n` parts of at least 1 paisa each. */
      const parts = (total: number, n: number) => {
        const out: number[] = [];
        let left = total;
        for (let i = Math.min(n, total); i > 1; i--) {
          const p = rnd.int(1, left - (i - 1));
          out.push(p);
          left -= p;
        }
        return [...out, left];
      };
      const vouchers: (StatementVoucher & { type: VoucherType })[] = [];
      const add = (
        type: VoucherType,
        lines: LineDraft[],
        purpose: 'ORDINARY' | 'OPENING' | 'FUND_TRANSFER' = 'ORDINARY',
        date = day(),
      ) => {
        expect(
          checkVoucher({ type, purpose, lines, accounts: rules, maxLines: 200 }),
          `seed ${seed}`,
        ).toEqual({ ok: true });
        vouchers.push({ type, purpose, date, lines });
      };
      /** A receipt or a payment: in one fund or two, one to three books and counter-accounts each. */
      const money = (type: 'RECEIPT' | 'PAYMENT') => {
        const first = rnd.pick(funds);
        const inFunds = rnd.int(0, 1)
          ? [first]
          : [first, rnd.pick(funds.filter((x) => x !== first))];
        const [bookSide, otherSide] = type === 'RECEIPT' ? [dr, cr] : [cr, dr];
        add(
          type,
          inFunds.flatMap((f) => {
            const books = Array.from({ length: rnd.int(1, 3) }, amount);
            const total = books.reduce((t, x) => t + x, 0);
            return [
              ...books.map((x) => bookSide(rnd.pick(BOOKS), x, f)),
              ...parts(total, rnd.int(1, 3)).map((x) => otherSide(rnd.pick(FROM[type]), x, f)),
            ];
          }),
        );
      };
      // The opening balances: cash, bank and advances, payables, in each fund.
      add(
        'JOURNAL',
        openingLines(
          funds.flatMap((f) => [
            dr(rnd.pick(BOOKS), amount(), f),
            dr('advance', amount(), f),
            cr('payable', amount(), f),
          ]),
          'opening',
        ),
        'OPENING',
        start,
      );
      for (let n = 0; n < rnd.int(5, 30); n++) {
        const f = rnd.pick(funds);
        const a = amount();
        const kind = rnd.int(0, 4);
        if (kind === 0) {
          money('RECEIPT');
        } else if (kind === 1) {
          money('PAYMENT');
        } else if (kind === 2) {
          const from = rnd.pick(BOOKS);
          add('CONTRA', [dr(rnd.pick(BOOKS.filter((x) => x !== from)), a, f), cr(from, a, f)]);
        } else if (kind === 3) {
          add('JOURNAL', [dr(rnd.pick(['food', 'salary']), a, f), cr('payable', a, f)]);
        } else {
          const toFund = rnd.pick(funds.filter((x) => x !== f));
          add(
            'JOURNAL',
            fundTransferLines({
              fromFundId: f,
              toFundId: toFund,
              fromAccountId: rnd.pick(BOOKS),
              toAccountId: rnd.pick(BOOKS),
              transfersAccountId: 'transfers',
              amountPaisa: a,
            }),
            'FUND_TRANSFER',
          );
        }
      }
      // The balance sheet as of a day: assets = liabilities + funds + surplus, in every fund.
      const asOfDays = rnd.int(0, HORIZON);
      const asOf = addDays(start, asOfDays);
      const totals = new Map<string, FundAccountTotals>();
      for (const x of vouchers.filter((x) => x.date <= asOf)) {
        for (const l of x.lines) {
          const key = `${l.accountId}|${l.fundId}`;
          const t = totals.get(key) ?? {
            accountId: l.accountId,
            fundId: l.fundId,
            debitPaisa: 0,
            creditPaisa: 0,
          };
          if (l.side === 'DEBIT') t.debitPaisa += l.amountPaisa;
          else t.creditPaisa += l.amountPaisa;
          totals.set(key, t);
        }
      }
      const sheet = balanceSheet([...totals.values()], chart, funds);
      expect(sheet.balanced, `seed ${seed}`).toBe(true);
      expect(sheet.assets.totalPaisa, `seed ${seed}`).toBe(sheet.claimsPaisa);
      expect(sheet.assets.byFund, `seed ${seed}`).toEqual(sheet.claimsByFund);
      const sum = (r: Record<string, number>) => Object.values(r).reduce((s, v) => s + v, 0);
      for (const s of [sheet.assets, sheet.liabilities, sheet.funds]) {
        expect(sum(s.byFund), `seed ${seed}`).toBe(s.totalPaisa);
      }
      // The cash flow of a period: opening + flows = closing, in total and in each fund.
      const from = day();
      const to = addDays(from, rnd.int(0, 60));
      const rows = cashFlowRows(vouchers, chart, from, to);
      const all = cashFlow(rows, chart);
      expect(all.differencePaisa, `seed ${seed}`).toBe(0);
      expect(all.closingPaisa, `seed ${seed}`).toBe(all.openingPaisa + all.netPaisa);
      // A transfer between funds nets to zero for every fund together.
      expect(all.transfersPaisa, `seed ${seed}`).toBe(0);
      const perFund = funds.map((f) => cashFlow(rows, chart, f));
      for (const r of perFund) {
        expect(r.differencePaisa, `seed ${seed}`).toBe(0);
        expect(r.closingPaisa, `seed ${seed}`).toBe(r.openingPaisa + r.netPaisa);
      }
      const add3 = (pick: (r: ReturnType<typeof cashFlow>) => number) =>
        perFund.reduce((s, r) => s + pick(r), 0);
      expect(add3((r) => r.openingPaisa)).toBe(all.openingPaisa);
      expect(add3((r) => r.netPaisa)).toBe(all.netPaisa);
      expect(add3((r) => r.transfersPaisa)).toBe(0);
      // A contra and the opening journal give no flow, whatever the period.
      const quiet = vouchers.filter((x) => x.type === 'CONTRA' || x.purpose === 'OPENING');
      expect(
        cashFlowRows(quiet, chart, start, addDays(start, HORIZON)).flows,
        `seed ${seed}`,
      ).toEqual([]);
      // Transfers alone: nothing for every fund together; in and out of single funds.
      const transfers = vouchers.filter((x) => x.purpose === 'FUND_TRANSFER');
      const moved = cashFlowRows(transfers, chart, start, addDays(start, HORIZON));
      expect(cashFlow(moved, chart).netPaisa, `seed ${seed}`).toBe(0);
      expect(cashFlow(moved, chart).transfersPaisa, `seed ${seed}`).toBe(0);
      const each = funds.map((f) => cashFlow(moved, chart, f));
      for (const r of each) expect(r.netPaisa, `seed ${seed}`).toBe(r.transfersPaisa);

      // A class set on an account places its line there, unmarked; a default outside operating
      // is marked.
      for (const [c, section] of [
        ['OPERATING', all.operating],
        ['INVESTING', all.investing],
        ['FINANCING', all.financing],
      ] as const) {
        for (const l of section.lines) {
          const set = chart.get(l.accountId)!.cashFlowClass;
          expect(set ?? c, `seed ${seed} ${l.accountId}`).toBe(c);
          expect(l.byDefault, `seed ${seed} ${l.accountId}`).toBe(set === null);
          expect(l.flagged, `seed ${seed} ${l.accountId}`).toBe(set === null && c !== 'OPERATING');
        }
      }

      // Across the two reports: the cash flow's closing on the sheet's day is the sheet's cash and
      // bank lines on that day, in total, in each fund and for each book, from any start.
      const since = addDays(start, rnd.int(0, asOfDays));
      const toDay = cashFlowRows(vouchers, chart, since, asOf);
      const bookLines = sheet.assets.lines.filter((l) => chart.get(l.accountId)!.book !== null);
      for (const fund of [undefined, ...funds]) {
        const r = cashFlow(toDay, chart, fund);
        const onSheet = (l: (typeof bookLines)[number]) =>
          fund === undefined ? l.totalPaisa : (l.byFund[fund] ?? 0);
        expect(r.closingPaisa, `seed ${seed} ${fund ?? 'all'}`).toBe(
          bookLines.reduce((t, l) => t + onSheet(l), 0),
        );
        for (const book of BOOKS) {
          const line = bookLines.find((l) => l.accountId === book);
          expect(
            r.books.find((b) => b.accountId === book)?.closingPaisa ?? 0,
            `seed ${seed} ${fund ?? 'all'} ${book}`,
          ).toBe(line ? onSheet(line) : 0);
        }
      }

      // The owner (20 Dec 2026): the surplus split by financial year. For every start month, on
      // the sheet's day and on the last day (past every month's year boundary), the earlier
      // years' part and the year's add up to the line they replace, each is the income less
      // expense of its own days, and the sheet still balances, in total and in each fund.
      /** Each account's totals per fund up to a day; with a year's start, the days before apart. */
      const totalsTo = (to: string, yearStart?: string) => {
        const out = new Map<string, SheetTotals>();
        for (const x of vouchers.filter((x) => x.date <= to)) {
          const earlier = yearStart !== undefined && x.date < yearStart;
          for (const l of x.lines) {
            const key = `${l.accountId}|${l.fundId}|${earlier}`;
            const t = out.get(key) ?? {
              accountId: l.accountId,
              fundId: l.fundId,
              debitPaisa: 0,
              creditPaisa: 0,
              ...(yearStart === undefined ? {} : { earlier }),
            };
            if (l.side === 'DEBIT') t.debitPaisa += l.amountPaisa;
            else t.creditPaisa += l.amountPaisa;
            out.set(key, t);
          }
        }
        return [...out.values()];
      };
      const surplusOf = (from: string, to: string, fund: string) =>
        vouchers
          .filter((x) => x.date >= from && x.date <= to)
          .flatMap((x) => x.lines)
          .filter(
            (l) =>
              l.fundId === fund && ['INCOME', 'EXPENSE'].includes(rules.get(l.accountId)!.kind),
          )
          .reduce((t, l) => t + (l.side === 'CREDIT' ? l.amountPaisa : -l.amountPaisa), 0);
      const last = addDays(start, HORIZON);
      for (const startMonth of START_MONTHS) {
        for (const on of [asOf, last]) {
          const at = `seed ${seed} month ${startMonth} on ${on}`;
          const split = financialYearSplit(on, start, startMonth);
          if (on === last) expect(split.earlierTo, at).not.toBeNull();
          const plain = balanceSheet(totalsTo(on), chart, funds);
          const byYear = balanceSheet(totalsTo(on, split.year.start), chart, funds);
          expect(plain.balanced, at).toBe(true);
          expect(byYear.balanced, at).toBe(true);
          expect(byYear.assets.byFund, at).toEqual(byYear.claimsByFund);
          expect([byYear.assets, byYear.liabilities, byYear.funds], at).toEqual([
            plain.assets,
            plain.liabilities,
            plain.funds,
          ]);
          expect([byYear.surplusByFund, byYear.surplusPaisa], at).toEqual([
            plain.surplusByFund,
            plain.surplusPaisa,
          ]);
          expect(byYear.earlierSurplusPaisa + byYear.yearSurplusPaisa, at).toBe(plain.surplusPaisa);
          expect(sum(byYear.earlierSurplusByFund), at).toBe(byYear.earlierSurplusPaisa);
          expect(sum(byYear.yearSurplusByFund), at).toBe(byYear.yearSurplusPaisa);
          for (const f of funds) {
            expect(
              (byYear.earlierSurplusByFund[f] ?? 0) + (byYear.yearSurplusByFund[f] ?? 0),
              `${at} ${f}`,
            ).toBe(plain.surplusByFund[f] ?? 0);
            expect(byYear.earlierSurplusByFund[f] ?? 0, `${at} ${f}`).toBe(
              split.earlierTo === null ? 0 : surplusOf(start, split.earlierTo, f),
            );
            expect(byYear.yearSurplusByFund[f] ?? 0, `${at} ${f}`).toBe(
              surplusOf(split.yearFrom, on, f),
            );
          }
          if (byYear.earlierSurplusPaisa !== 0) crossed.add(startMonth);
        }
      }
    }
    // Every start month split some sheet: its earlier years' part was not zero on some day.
    expect([...crossed].sort((x, y) => x - y)).toEqual(START_MONTHS);
  });
});

describe('accounts API schemas', async () => {
  const api = await import('./accounts-api.js');
  const id = '0190a3b2-1c2d-7e3f-8a4b-5c6d7e8f9a0b';
  it('codes in ASCII (Bangla digits accepted), names visible', () => {
    expect(api.accountCodeSchema.parse('৫০০১')).toBe('5001');
    expect(api.accountCodeSchema.parse(' 5a-1 ')).toBe('5A-1');
    expect(api.accountCodeSchema.safeParse('খাত').success).toBe(false);
    expect(api.accountCodeSchema.safeParse('1234567890123').success).toBe(false);
    expect(
      api.createAccountSchema.safeParse({ code: '5001', nameBn: '\u200B', kind: 'EXPENSE' })
        .success,
    ).toBe(false);
    expect(
      api.createAccountSchema.safeParse({
        code: '5001',
        nameBn: 'খাবার',
        kind: 'EXPENSE',
        book: 'CASH',
      }).success,
    ).toBe(false);
  });

  it('an account edit carries the chart’s updatedAt: a UTC instant (…Z) in a sane range', () => {
    const seen = '2026-12-20T04:05:06.789Z';
    expect(api.updateAccountSchema.parse({ nameBn: 'খাবার', updatedAt: seen })).toEqual({
      nameBn: 'খাবার',
      updatedAt: seen,
    });
    expect(api.updateAccountSchema.parse({ isActive: false, updatedAt: seen })).toEqual({
      isActive: false,
      updatedAt: seen,
    });
    expect(api.updateAccountSchema.safeParse({ nameBn: 'খাবার' }).success).toBe(false);
    for (const bad of [
      'yesterday',
      '2026-12-20',
      '2026-12-20T10:05:06.789+06:00',
      '2026-12-20T04:05:06.789',
      '2026-02-30T04:05:06.789Z',
      '1999-12-31T23:59:59.999Z',
      '2100-01-01T00:00:00.000Z',
      '+275760-09-13T00:00:00.000Z',
      20261220,
      null,
    ]) {
      expect(
        api.updateAccountSchema.safeParse({ nameBn: 'খাবার', updatedAt: bad }).success,
        String(bad),
      ).toBe(false);
    }
  });

  it('a voucher: two lines at least, whole paisa, a narration; ids in lower case', () => {
    const line = { accountId: id.toUpperCase(), fundId: id, side: 'DEBIT', amountPaisa: 100 };
    const ok = api.createVoucherSchema.parse({
      type: 'RECEIPT',
      date: '2026-03-01',
      narration: 'ফি আদায়',
      lines: [line, { ...line, side: 'CREDIT' }],
      clientRequestId: id,
    });
    expect(ok.lines[0]!.accountId).toBe(id);
    expect(api.createVoucherSchema.safeParse({ ...ok, lines: [line] }).success).toBe(false);
    expect(
      api.createVoucherSchema.safeParse({ ...ok, lines: [line, { ...line, amountPaisa: 1.5 }] })
        .success,
    ).toBe(false);
    expect(api.createVoucherSchema.safeParse({ ...ok, narration: '  ' }).success).toBe(false);
  });

  it('report ranges: in order, at most 366 days; a restriction is never lifted', () => {
    const q = { accountId: id, from: '2026-01-01', to: '2026-12-31' };
    expect(api.ledgerQuerySchema.safeParse(q).success).toBe(true);
    expect(api.ledgerQuerySchema.safeParse({ ...q, to: '2027-01-02' }).success).toBe(false);
    expect(api.ledgerQuerySchema.safeParse({ ...q, from: '2027-01-01' }).success).toBe(false);
    expect(api.updateAccountFundSchema.safeParse({ restricted: false }).success).toBe(false);
    expect(api.updateAccountFundSchema.safeParse({ restricted: true }).success).toBe(true);
    const updatedAt = '2026-12-20T04:05:06.789Z';
    expect(api.updateAccountsSettingsSchema.safeParse({}).success).toBe(false);
    expect(api.updateAccountsSettingsSchema.safeParse({ updatedAt }).success).toBe(false);
    expect(api.updateAccountsSettingsSchema.parse({ lockDate: null, updatedAt })).toEqual({
      lockDate: null,
      updatedAt,
    });
  });

  it('every settings write carries the updatedAt the settings showed (review round 2 of #170)', () => {
    const updatedAt = '2026-12-20T04:05:06.789Z';
    for (const body of [
      { lockDate: null },
      { lockDate: '2026-12-01' },
      { booksStartDate: '2026-07-01' },
      { financialYearStartMonth: 1 },
    ]) {
      expect(api.updateAccountsSettingsSchema.safeParse(body).success, JSON.stringify(body)).toBe(
        false,
      );
      expect(
        api.updateAccountsSettingsSchema.safeParse({ ...body, updatedAt: 'yesterday' }).success,
        JSON.stringify(body),
      ).toBe(false);
      expect(api.updateAccountsSettingsSchema.parse({ ...body, updatedAt })).toEqual({
        ...body,
        updatedAt,
      });
    }
  });
});
