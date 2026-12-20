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
    expect(api.updateAccountsSettingsSchema.safeParse({}).success).toBe(false);
    expect(api.updateAccountsSettingsSchema.parse({ lockDate: null })).toEqual({ lockDate: null });
  });
});
