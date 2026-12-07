import { describe, expect, it } from 'vitest';
import {
  bankAdviceCsv,
  computePayslip,
  DEFAULT_PAYROLL_COMPONENTS,
  normalizePayoutReference,
  paidOnProblem,
  isPaidState,
  PAYROLL_PAY_MANY_MAX,
  payState,
  recoveryDue,
  walletListCsv,
  type StructureLineInput,
} from './payroll.js';
import { advanceSchema, payManySchema, payoutSchema, repaymentSchema } from './payroll-api.js';

/** A small seeded generator: the same numbers on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const basic = (amountPaisa: number): StructureLineInput => ({
  componentId: 'basic',
  kind: 'EARNING',
  systemKey: 'BASIC',
  labelBn: 'মূল বেতন',
  labelEn: 'Basic',
  amountPaisa,
  basisPoints: null,
});

describe('recovery (PY-20, PY-21)', () => {
  const loan = { amountPaisa: 300_000, instalmentPaisa: 100_000, firstMonth: '2026-12' };

  it('an instalment a month from the first month, never past what is left', () => {
    expect(recoveryDue({ ...loan, recoveredPaisa: 0 }, '2026-11')).toBe(0);
    expect(recoveryDue({ ...loan, recoveredPaisa: 0 }, '2026-12')).toBe(100_000);
    expect(recoveryDue({ ...loan, recoveredPaisa: 250_000 }, '2027-02')).toBe(50_000);
    expect(recoveryDue({ ...loan, recoveredPaisa: 300_000 }, '2027-03')).toBe(0);
    // An advance is recovered at once.
    expect(
      recoveryDue(
        { amountPaisa: 80_000, instalmentPaisa: 80_000, firstMonth: '2026-12', recoveredPaisa: 0 },
        '2027-01',
      ),
    ).toBe(80_000);
  });

  it('a recovery is capped by what fits in the net; the rest is the shortfall', () => {
    const p = computePayslip({
      month: '2026-12',
      joinedOn: '2020-01-01',
      leftOn: null,
      rounding: 'TAKA',
      structure: [basic(50_000)],
      manual: [
        { kind: 'DEDUCTION', labelBn: 'জরিমানা', labelEn: null, amountPaisa: 20_000, reason: 'x' },
      ],
      recoveries: [
        {
          advanceId: 'a1',
          componentId: null,
          labelBn: 'অগ্রিম কর্তন',
          labelEn: null,
          wantedPaisa: 100_000,
        },
      ],
    });
    const r = p.lines.find((l) => l.source === 'ADVANCE_RECOVERY')!;
    expect(r).toMatchObject({ advanceId: 'a1', amountPaisa: 30_000, wantedPaisa: 100_000 });
    expect(p.netPaisa).toBe(0);
    expect(p.shortfallPaisa).toBe(70_000);
  });

  it('property: months of recovery never pass the amount and end exactly at it', () => {
    const r = rng(11);
    for (let i = 0; i < 300; i += 1) {
      const amount = 1 + Math.floor(r() * 5_000_000);
      const instalment = 1 + Math.floor(r() * amount);
      const opening = Math.floor(r() * amount);
      let recovered = opening;
      let month = 0;
      while (recovered < amount) {
        const net = Math.floor(r() * 2 * instalment);
        const due = recoveryDue(
          {
            amountPaisa: amount,
            instalmentPaisa: instalment,
            firstMonth: '2026-01',
            recoveredPaisa: recovered,
          },
          '2026-02',
        );
        expect(due).toBeGreaterThan(0);
        expect(due).toBeLessThanOrEqual(Math.min(instalment, amount - recovered));
        recovered += Math.min(due, net);
        month += 1;
        if (month > 10_000) break;
      }
      expect(recovered).toBe(amount);
    }
  });

  it('the usual components gain the advance recovery (a deduction the engine uses)', () => {
    expect(DEFAULT_PAYROLL_COMPONENTS.map((c) => [c.nameBn, c.kind, c.systemKey]).at(-1)).toEqual([
      'অগ্রিম কর্তন',
      'DEDUCTION',
      'ADVANCE_RECOVERY',
    ]);
  });
});

describe('payouts (PY2)', () => {
  it('TrxIDs and references: typed loosely, stored upper case ASCII', () => {
    expect(normalizePayoutReference('BKASH', ' 9jk4 abc১২৩ ')).toBe('9JK4ABC123');
    expect(normalizePayoutReference('NAGAD', '71a2-b3c4')).toBe('71A2B3C4');
    expect(normalizePayoutReference('BKASH', 'ab')).toBeNull();
    expect(normalizePayoutReference('CHEQUE', ' ০০১২৩৪৫ ')).toBe('0012345');
    expect(normalizePayoutReference('BANK', 'adv/2026-12')).toBe('ADV/2026-12');
    expect(normalizePayoutReference('BANK', 'a=1')).toBeNull();
    expect(normalizePayoutReference('CASH', '')).toBeNull();
  });

  it('a payout: its reference by method; never in the future, at most 31 days back', () => {
    const base = {
      clientRequestId: '0190A9C4-0000-7000-8000-000000000001',
      amountPaisa: 1_000,
      paidOn: '2026-12-07',
    };
    expect(payoutSchema.safeParse({ ...base, method: 'BKASH' }).success).toBe(false);
    expect(payoutSchema.safeParse({ ...base, method: 'BANK', reference: '' }).success).toBe(false);
    const ok = payoutSchema.parse({ ...base, method: 'BKASH', reference: '9jk4abc123' });
    expect(ok).toMatchObject({
      reference: '9JK4ABC123',
      clientRequestId: base.clientRequestId.toLowerCase(),
    });
    expect(payoutSchema.parse({ ...base, method: 'CASH', reference: '' }).reference).toBeNull();
    expect(payoutSchema.safeParse({ ...base, method: 'CASH', amountPaisa: 0 }).success).toBe(false);
    expect(paidOnProblem('2026-12-07', '2026-12-08')).toBe('FUTURE');
    expect(paidOnProblem('2026-12-07', '2026-11-05')).toBe('TOO_OLD');
    expect(paidOnProblem('2026-12-07', '2026-11-06')).toBeNull();
    expect(paidOnProblem('2026-12-07', '2026-12-07')).toBeNull();
    // Review round 1 of #82: a payslip's payout is never dated before its run was approved.
    expect(paidOnProblem('2026-12-07', '2026-12-02', '2026-12-03')).toBe('BEFORE_APPROVAL');
    expect(paidOnProblem('2026-12-07', '2026-12-03', '2026-12-03')).toBeNull();
    expect(paidOnProblem('2026-12-07', '2026-12-08', '2026-12-03')).toBe('FUTURE');
  });

  it('pay many: cash, bank or cheque only; a bank or cheque payment names its reference; each payslip once with the amount confirmed', () => {
    const slip = '0190a9c4-0000-7000-8000-000000000003';
    const base = {
      batchId: '0190a9c4-0000-7000-8000-000000000002',
      payslips: [{ payslipId: slip, amountPaisa: 600_000 }],
      paidOn: '2026-12-07',
    };
    expect(payManySchema.safeParse({ ...base, method: 'BKASH', reference: 'X1234' }).success).toBe(
      false,
    );
    expect(payManySchema.safeParse({ ...base, method: 'BANK' }).success).toBe(false);
    expect(payManySchema.safeParse({ ...base, method: 'CASH' }).success).toBe(true);
    expect(payManySchema.safeParse({ ...base, method: 'CASH', payslips: [] }).success).toBe(false);
    // Review round 1 of #82: the amounts the person confirmed travel with the payslips.
    expect(
      payManySchema.safeParse({ ...base, method: 'CASH', payslips: [{ payslipId: slip }] }).success,
    ).toBe(false);
    expect(
      payManySchema.safeParse({
        ...base,
        method: 'CASH',
        payslips: [
          { payslipId: slip, amountPaisa: 1 },
          { payslipId: slip.toUpperCase(), amountPaisa: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it('pay many takes at most 300 payslips at once (review round 2 of #82: timed at the cap)', () => {
    expect(PAYROLL_PAY_MANY_MAX).toBe(300);
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        payslipId: `0190a9c4-0000-7000-8000-${String(i).padStart(12, '0')}`,
        amountPaisa: 1,
      }));
    const base = { batchId: '0190a9c4-0000-7000-8000-000000000001', paidOn: '2026-12-07' };
    expect(payManySchema.safeParse({ ...base, method: 'CASH', payslips: many(300) }).success).toBe(
      true,
    );
    expect(payManySchema.safeParse({ ...base, method: 'CASH', payslips: many(301) }).success).toBe(
      false,
    );
  });

  it('a payslip is unpaid, part paid or paid; with a net of 0 nothing is due (counted as paid)', () => {
    expect(payState(1_000, 0)).toBe('UNPAID');
    expect(payState(1_000, 400)).toBe('PART');
    expect(payState(1_000, 1_000)).toBe('PAID');
    expect(payState(0, 0)).toBe('NOTHING_DUE');
    expect(isPaidState('NOTHING_DUE')).toBe(true);
    expect(isPaidState('PAID')).toBe(true);
    expect(isPaidState('PART')).toBe(false);
  });

  it('the bank advice CSV: generic columns, ASCII digits, taka with two decimals, formula-safe', () => {
    const csv = bankAdviceCsv([
      {
        employeeCode: 'T-001',
        name: '=Ali',
        bankName: 'Sonali Bank',
        bankBranch: 'Motijheel',
        accountNo: '0012345678',
        routingNo: '200270522',
        amountPaisa: 1_540_000,
        accountChanged: false,
      },
    ]);
    expect(csv).toBe(
      "﻿employee_code,name,bank,branch,account_no,routing_no,amount,account_changed\r\nT-001,'=Ali,Sonali Bank,Motijheel,0012345678,200270522,15400.00,\r\n",
    );
    expect(
      walletListCsv([
        {
          employeeCode: 'T-002',
          name: 'Karim',
          walletNo: '01712345678',
          amountPaisa: 50,
          accountChanged: false,
        },
      ]),
    ).toBe(
      '﻿employee_code,name,wallet_no,amount,account_changed\r\nT-002,Karim,01712345678,0.50,\r\n',
    );
  });

  it('the CSVs flag an account changed after the approval and list those rows last, as on paper (review round 2 of #82)', () => {
    const row = (employeeCode: string, accountNo: string, accountChanged: boolean) => ({
      employeeCode,
      name: employeeCode,
      bankName: 'Sonali Bank',
      bankBranch: 'Motijheel',
      accountNo,
      routingNo: '200270522',
      amountPaisa: 100,
      accountChanged,
    });
    const advice = bankAdviceCsv([
      row('A-001', '0011', true),
      row('B-001', '0022', false),
      row('C-001', '0033', true),
    ]);
    expect(advice.split('\r\n').slice(1, 4)).toEqual([
      'B-001,B-001,Sonali Bank,Motijheel,0022,200270522,1.00,',
      'A-001,A-001,Sonali Bank,Motijheel,0011,200270522,1.00,yes',
      'C-001,C-001,Sonali Bank,Motijheel,0033,200270522,1.00,yes',
    ]);
    const wallets = walletListCsv([
      {
        employeeCode: 'A-001',
        name: 'A',
        walletNo: '01711111111',
        amountPaisa: 1,
        accountChanged: true,
      },
      {
        employeeCode: 'B-001',
        name: 'B',
        walletNo: '01722222222',
        amountPaisa: 1,
        accountChanged: false,
      },
    ]);
    expect(wallets.split('\r\n').slice(1, 3)).toEqual([
      'B-001,B,01722222222,0.01,',
      'A-001,A,01711111111,0.01,yes',
    ]);
  });
});

describe('advances and repayments (PY-20)', () => {
  const base = {
    clientRequestId: '0190a9c4-0000-7000-8000-000000000004',
    employeeId: '0190a9c4-0000-7000-8000-000000000005',
    amountPaisa: 300_000,
    firstMonth: '2026-12',
    givenOn: '2026-12-01',
    reason: 'চিকিৎসা',
  };

  it('an advance is recovered at once; a loan names its instalment within the amount', () => {
    expect(advanceSchema.parse({ ...base, kind: 'ADVANCE', method: 'CASH' }).instalmentPaisa).toBe(
      300_000,
    );
    expect(
      advanceSchema.safeParse({ ...base, kind: 'ADVANCE', method: 'CASH', instalmentPaisa: 1 })
        .success,
    ).toBe(false);
    expect(advanceSchema.safeParse({ ...base, kind: 'LOAN', method: 'CASH' }).success).toBe(false);
    expect(
      advanceSchema.safeParse({ ...base, kind: 'LOAN', method: 'CASH', instalmentPaisa: 300_001 })
        .success,
    ).toBe(false);
    expect(
      advanceSchema.parse({ ...base, kind: 'LOAN', method: 'CASH', instalmentPaisa: 100_000 }),
    ).toMatchObject({ opening: false, openingRecoveredPaisa: 0 });
  });

  it('given out by a payout (method, reference); an opening balance has none and states what was recovered', () => {
    expect(advanceSchema.safeParse({ ...base, kind: 'ADVANCE' }).success).toBe(false);
    expect(advanceSchema.safeParse({ ...base, kind: 'ADVANCE', method: 'BKASH' }).success).toBe(
      false,
    );
    const opening = advanceSchema.parse({
      ...base,
      kind: 'LOAN',
      instalmentPaisa: 100_000,
      opening: true,
      openingRecoveredPaisa: 100_000,
    });
    expect(opening).toMatchObject({ opening: true, method: null, openingRecoveredPaisa: 100_000 });
    expect(
      advanceSchema.safeParse({
        ...base,
        kind: 'LOAN',
        instalmentPaisa: 100_000,
        opening: true,
        openingRecoveredPaisa: 300_000,
      }).success,
    ).toBe(false);
    expect(
      advanceSchema.safeParse({
        ...base,
        kind: 'ADVANCE',
        method: 'CASH',
        openingRecoveredPaisa: 1,
      }).success,
    ).toBe(false);
  });

  it('a repayment: cash, bank or a wallet (with its TrxID), never a cheque', () => {
    const r = { clientRequestId: base.clientRequestId, amountPaisa: 100, paidOn: '2026-12-07' };
    expect(repaymentSchema.safeParse({ ...r, method: 'CHEQUE', reference: '123456' }).success).toBe(
      false,
    );
    expect(repaymentSchema.safeParse({ ...r, method: 'NAGAD' }).success).toBe(false);
    expect(repaymentSchema.parse({ ...r, method: 'CASH' }).reference).toBeNull();
  });
});
