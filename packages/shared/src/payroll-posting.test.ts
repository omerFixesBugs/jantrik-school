import { describe, expect, it } from 'vitest';
import { checkVoucher, fundNets, type AccountRule } from './accounts.js';
import {
  DEFAULT_PAYROLL_ACCOUNTS,
  PAYROLL_MAP_KINDS,
  PAYROLL_POSTING_ACCOUNTS,
  POSTING_SOURCES,
  fundPaysSalaries,
  originalSource,
  parsePostingKey,
  payrollPostingMethod,
  payslipJournalLines,
  postingKey,
  reversedLines,
} from './accounts-posting.js';
import { postingMapSchema } from './accounts-posting-schema.js';
import { updateAccountFundSchema } from './accounts-api.js';
import { PAYROLL_FLAG_KINDS, employeeSchema, payslipFundSchema } from './payroll-api.js';

/**
 * Payroll 4c (build program item 4, docs/accounts.md → Posting): payroll's money events posted
 * into the books: their keys, the payslip's accrual journal (PB-9) and the maps.
 */
const ID = '0193a3a0-0000-7000-8000-000000000001';
const FUND = '0193a3a0-0000-7000-8000-0000000000f1';
const GENERAL = '0193a3a0-0000-7000-8000-0000000000f0';
const LILLAH = '0193a3a0-0000-7000-8000-0000000000f2';

const rule = (id: string, kind: AccountRule['kind'], book: AccountRule['book'] = null) => ({
  id,
  kind,
  book,
  systemKey: null,
  isActive: true,
});
const accounts = new Map<string, AccountRule>([
  ['salary', rule('salary', 'EXPENSE')],
  ['rent', rule('rent', 'EXPENSE')],
  ['payable', rule('payable', 'LIABILITY')],
  ['advances', rule('advances', 'ASSET')],
  ['deductions', rule('deductions', 'INCOME')],
]);

const journal = (over: Partial<Parameters<typeof payslipJournalLines>[0]> = {}) => ({
  fundId: FUND,
  earnings: [
    { accountId: 'salary', amountPaisa: 1_000_000 },
    { accountId: 'rent', amountPaisa: 500_000 },
    { accountId: 'salary', amountPaisa: 50_000 },
  ],
  payableAccountId: 'payable',
  netPaisa: 1_350_000,
  advancesAccountId: 'advances',
  recoveries: [{ fundId: FUND, amountPaisa: 150_000 }],
  deductionsAccountId: 'deductions',
  otherDeductionsPaisa: 50_000,
  ...over,
});

describe('payroll posting keys and maps', () => {
  it('payroll’s six sources: keys the database accepts, each void naming its original', () => {
    for (const source of [
      'payroll-payslip',
      'payroll-payslip-void',
      'payroll-payout',
      'payroll-payout-void',
      'payroll-repayment',
      'payroll-repayment-void',
    ] as const) {
      expect(POSTING_SOURCES).toContain(source);
      const key = postingKey(source, ID);
      expect(parsePostingKey(key)).toEqual({ source, id: ID });
      expect(key).toMatch(/^[a-z][a-z-]{1,39}:[0-9a-f-]{36}$/);
    }
    expect(originalSource('payroll-payout-void')).toBe('payroll-payout');
  });

  it('defaults: salaries 5001, salaries payable 2002, staff advances 1301, deductions 4302; a cheque is the bank’s', () => {
    expect(PAYROLL_POSTING_ACCOUNTS).toEqual({
      salary: 'SALARY',
      payable: 'SALARIES_PAYABLE',
      advances: 'STAFF_ADVANCES',
      deductions: 'SALARY_DEDUCTIONS',
    });
    expect(DEFAULT_PAYROLL_ACCOUNTS.SALARIES_PAYABLE).toMatchObject({
      code: '2002',
      kind: 'LIABILITY',
      group: 'PAYABLES',
    });
    expect(DEFAULT_PAYROLL_ACCOUNTS.SALARY_DEDUCTIONS).toMatchObject({
      code: '4302',
      kind: 'INCOME',
      group: 'OTHER_INCOME',
    });
    expect(PAYROLL_MAP_KINDS).toEqual([
      'PAYROLL_PAYABLE',
      'PAYROLL_ADVANCES',
      'PAYROLL_DEDUCTIONS',
    ]);
    expect(payrollPostingMethod('CASH')).toBe('CASH');
    expect(payrollPostingMethod('BKASH')).toBe('BKASH');
    expect(payrollPostingMethod('NAGAD')).toBe('NAGAD');
    expect(payrollPostingMethod('BANK')).toBe('BANK');
    expect(payrollPostingMethod('CHEQUE')).toBe('BANK');
  });

  it('the maps’ request: a component’s expense, or one of the three payroll accounts', () => {
    expect(
      postingMapSchema.parse({ kind: 'PAYROLL_COMPONENT', componentId: ID, accountId: ID }),
    ).toEqual({ kind: 'PAYROLL_COMPONENT', componentId: ID, accountId: ID });
    for (const kind of PAYROLL_MAP_KINDS) {
      expect(postingMapSchema.parse({ kind, accountId: ID })).toEqual({ kind, accountId: ID });
    }
    expect(postingMapSchema.safeParse({ kind: 'PAYROLL_COMPONENT', accountId: ID }).success).toBe(
      false,
    );
  });

  it('a fund pays salaries only when said so; a payslip’s fund is a fund or General (null)', () => {
    expect(updateAccountFundSchema.parse({ paysSalaries: true })).toEqual({ paysSalaries: true });
    expect(payslipFundSchema.parse({ fundId: null })).toEqual({ fundId: null });
    expect(payslipFundSchema.parse({ fundId: ID.toUpperCase() })).toEqual({ fundId: ID });
    expect(payslipFundSchema.safeParse({}).success).toBe(false);
    const e = employeeSchema.parse({
      userId: ID,
      employeeCode: 'T-1',
      designationBn: 'শিক্ষক',
      joinedOn: '2026-01-01',
      payoutMethod: 'CASH',
      payingFundId: FUND,
    });
    expect(e.payingFundId).toBe(FUND);
    expect(PAYROLL_FLAG_KINDS).toContain('FUND_CHOSEN');
  });

  // Review round 1 of #84: a donation fund's books fund is as a restricted one (PB-68).
  it('which funds may pay salaries: open, and "pays salaries" on, or unrestricted and holding no donation fund’s money', () => {
    const f = (over: Partial<Parameters<typeof fundPaysSalaries>[0]> = {}) =>
      fundPaysSalaries({
        isActive: true,
        restricted: false,
        paysSalaries: false,
        donationLinked: false,
        ...over,
      });
    expect(f()).toBe(true);
    expect(f({ isActive: false })).toBe(false);
    expect(f({ isActive: false, paysSalaries: true })).toBe(false);
    expect(f({ restricted: true })).toBe(false);
    expect(f({ restricted: true, paysSalaries: true })).toBe(true);
    expect(f({ donationLinked: true })).toBe(false);
    expect(f({ donationLinked: true, paysSalaries: true })).toBe(true);
    expect(f({ donationLinked: true, restricted: true, paysSalaries: true })).toBe(true);
  });
});

describe('a payslip’s accrual journal (PB-9)', () => {
  it('Dr each earning’s expense (one line an account), Cr payable (net), staff advances (recoveries) and deductions; balanced and a valid journal', () => {
    const lines = payslipJournalLines(journal())!;
    expect(lines).toEqual([
      { accountId: 'salary', fundId: FUND, side: 'DEBIT', amountPaisa: 1_050_000 },
      { accountId: 'rent', fundId: FUND, side: 'DEBIT', amountPaisa: 500_000 },
      { accountId: 'payable', fundId: FUND, side: 'CREDIT', amountPaisa: 1_350_000 },
      { accountId: 'advances', fundId: FUND, side: 'CREDIT', amountPaisa: 150_000 },
      { accountId: 'deductions', fundId: FUND, side: 'CREDIT', amountPaisa: 50_000 },
    ]);
    expect(checkVoucher({ type: 'JOURNAL', lines, accounts })).toEqual({ ok: true });
    // Its reversal (a payslip's void) is a valid journal too.
    expect(checkVoucher({ type: 'JOURNAL', lines: reversedLines(lines), accounts })).toEqual({
      ok: true,
    });
  });

  it('no zero lines: nothing recovered, nothing else deducted, a net of zero', () => {
    expect(
      payslipJournalLines(
        journal({ recoveries: [], otherDeductionsPaisa: 0, netPaisa: 1_550_000 }),
      ),
    ).toHaveLength(3);
    const all = payslipJournalLines(
      journal({
        netPaisa: 0,
        recoveries: [{ fundId: FUND, amountPaisa: 1_500_000 }],
        otherDeductionsPaisa: 50_000,
      }),
    )!;
    expect(all.filter((l) => l.side === 'CREDIT').map((l) => l.accountId)).toEqual([
      'advances',
      'deductions',
    ]);
  });

  it('null when it does not balance, has a negative part or nothing earned', () => {
    expect(payslipJournalLines(journal({ netPaisa: 1_349_999 }))).toBeNull();
    expect(
      payslipJournalLines(
        journal({ recoveries: [{ fundId: FUND, amountPaisa: -1 }], netPaisa: 1_500_001 }),
      ),
    ).toBeNull();
    expect(
      payslipJournalLines(
        journal({ earnings: [], netPaisa: 0, recoveries: [], otherDeductionsPaisa: 0 }),
      ),
    ).toBeNull();
    // Recoveries in another fund never exceed what was earned.
    expect(
      payslipJournalLines(
        journal({
          earnings: [{ accountId: 'salary', amountPaisa: 100 }],
          netPaisa: -50,
          recoveries: [{ fundId: GENERAL, amountPaisa: 150 }],
          otherDeductionsPaisa: 0,
        }),
      ),
    ).toBeNull();
  });

  it('property: any split of gross into net, recoveries (in any funds) and deductions balances in every fund', () => {
    let seed = 7;
    const int = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % n;
    };
    const ids = ['salary', 'rent'];
    const funds = [FUND, GENERAL, LILLAH];
    for (let i = 0; i < 300; i += 1) {
      const earnings = Array.from({ length: 1 + int(5) }, () => ({
        accountId: ids[int(2)]!,
        amountPaisa: 1 + int(2_000_000),
      }));
      const gross = earnings.reduce((s, e) => s + e.amountPaisa, 0);
      let left = gross;
      const recoveries = Array.from({ length: int(4) }, () => {
        const amountPaisa = int(Math.floor(left / 2) + 1);
        left -= amountPaisa;
        return { fundId: funds[int(3)]!, amountPaisa };
      });
      const other = int(left + 1);
      const lines = payslipJournalLines(
        journal({ earnings, recoveries, otherDeductionsPaisa: other, netPaisa: left - other }),
      )!;
      expect(lines).not.toBeNull();
      expect([...fundNets(lines).values()].every((n) => n === 0)).toBe(true);
      expect(lines.every((l) => l.amountPaisa > 0)).toBe(true);
      // The expense is the gross, whichever funds bear it; each fund's staff advances get its own.
      const sum = (pred: (l: (typeof lines)[number]) => boolean) =>
        lines.filter(pred).reduce((s, l) => s + l.amountPaisa, 0);
      expect(sum((l) => l.side === 'DEBIT')).toBe(gross);
      for (const f of funds) {
        expect(sum((l) => l.fundId === f && l.accountId === 'advances')).toBe(
          recoveries.filter((r) => r.fundId === f).reduce((s, r) => s + r.amountPaisa, 0),
        );
        if (f !== FUND) {
          expect(lines.filter((l) => l.fundId === f).map((l) => l.accountId)).not.toContain(
            'payable',
          );
        }
      }
      expect(checkVoucher({ type: 'JOURNAL', lines, accounts }).ok).toBe(true);
    }
  });

  // Review round 1 of #84: an advance keeps its own fund (PB-29), so its recovery is in that fund.
  it('a recovery of an advance from another fund: that fund bears that part of the expense and gets its staff advances back; each fund balances (PB-67)', () => {
    const lines = payslipJournalLines(
      journal({
        recoveries: [
          { fundId: GENERAL, amountPaisa: 100_000 },
          { fundId: FUND, amountPaisa: 50_000 },
        ],
        netPaisa: 1_350_000,
        otherDeductionsPaisa: 50_000,
      }),
    )!;
    expect(lines).toEqual([
      // The payslip's fund: the rest of the expense, the net, its own recoveries, the deductions.
      { accountId: 'salary', fundId: FUND, side: 'DEBIT', amountPaisa: 950_000 },
      { accountId: 'rent', fundId: FUND, side: 'DEBIT', amountPaisa: 500_000 },
      { accountId: 'payable', fundId: FUND, side: 'CREDIT', amountPaisa: 1_350_000 },
      { accountId: 'advances', fundId: FUND, side: 'CREDIT', amountPaisa: 50_000 },
      { accountId: 'deductions', fundId: FUND, side: 'CREDIT', amountPaisa: 50_000 },
      // The advance's fund: the part it recovered, from the first earning's account first.
      { accountId: 'salary', fundId: GENERAL, side: 'DEBIT', amountPaisa: 100_000 },
      { accountId: 'advances', fundId: GENERAL, side: 'CREDIT', amountPaisa: 100_000 },
    ]);
    expect([...fundNets(lines)]).toEqual([
      [FUND, 0],
      [GENERAL, 0],
    ]);
    expect(checkVoucher({ type: 'JOURNAL', lines, accounts })).toEqual({ ok: true });
    expect(checkVoucher({ type: 'JOURNAL', lines: reversedLines(lines), accounts })).toEqual({
      ok: true,
    });
  });

  it('a recovery in another fund larger than the first earning: it takes the next earning’s account too; two other funds in the order recovered', () => {
    const lines = payslipJournalLines(
      journal({
        recoveries: [
          { fundId: LILLAH, amountPaisa: 1_000_000 },
          { fundId: GENERAL, amountPaisa: 200_000 },
          { fundId: LILLAH, amountPaisa: 100_000 },
        ],
        netPaisa: 200_000,
        otherDeductionsPaisa: 50_000,
      }),
    )!;
    expect(lines).toEqual([
      { accountId: 'rent', fundId: FUND, side: 'DEBIT', amountPaisa: 250_000 },
      { accountId: 'payable', fundId: FUND, side: 'CREDIT', amountPaisa: 200_000 },
      { accountId: 'deductions', fundId: FUND, side: 'CREDIT', amountPaisa: 50_000 },
      { accountId: 'salary', fundId: LILLAH, side: 'DEBIT', amountPaisa: 1_050_000 },
      { accountId: 'rent', fundId: LILLAH, side: 'DEBIT', amountPaisa: 50_000 },
      { accountId: 'advances', fundId: LILLAH, side: 'CREDIT', amountPaisa: 1_100_000 },
      { accountId: 'rent', fundId: GENERAL, side: 'DEBIT', amountPaisa: 200_000 },
      { accountId: 'advances', fundId: GENERAL, side: 'CREDIT', amountPaisa: 200_000 },
    ]);
    expect([...fundNets(lines).values()]).toEqual([0, 0, 0]);
  });
});
