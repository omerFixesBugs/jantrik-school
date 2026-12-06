import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAYROLL_COMPONENTS,
  advanceNumber,
  arrearsDue,
  computePayslip,
  daysInMonth,
  daysPaid,
  maskAccount,
  payslipNumber,
  previewString,
  roundShare,
  type ComputedPayslip,
  type PayslipInput,
  type StructureLineInput,
} from './payroll.js';
import {
  createRunSchema,
  employeeSchema,
  manualLineSchema,
  structureSchema,
} from './payroll-api.js';

const basic = (amountPaisa: number): StructureLineInput => ({
  componentId: 'basic',
  kind: 'EARNING',
  systemKey: 'BASIC',
  labelBn: 'মূল বেতন',
  labelEn: 'Basic',
  amountPaisa,
  basisPoints: null,
});
const pct = (
  id: string,
  basisPoints: number,
  kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER' = 'EARNING',
): StructureLineInput => ({
  componentId: id,
  kind,
  systemKey: null,
  labelBn: id,
  labelEn: null,
  amountPaisa: null,
  basisPoints,
});
const fixed = (
  id: string,
  amountPaisa: number,
  kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER' = 'EARNING',
): StructureLineInput => ({
  componentId: id,
  kind,
  systemKey: null,
  labelBn: id,
  labelEn: null,
  amountPaisa,
  basisPoints: null,
});
const input = (over: Partial<PayslipInput> = {}): PayslipInput => ({
  month: '2026-11',
  joinedOn: '2020-01-01',
  leftOn: null,
  rounding: 'TAKA',
  structure: [basic(1_000_000), pct('house', 5000), fixed('medical', 50_000)],
  ...over,
});

/** A small seeded generator: the same numbers on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('rounding (PY-10)', () => {
  it('half up to a whole taka, or to the paisa', () => {
    expect(roundShare(12_345, 1, 'TAKA')).toBe(12_300);
    expect(roundShare(12_350, 1, 'TAKA')).toBe(12_400);
    expect(roundShare(12_349, 1, 'TAKA')).toBe(12_300);
    expect(roundShare(10, 3, 'PAISA')).toBe(3); // 3.33…
    expect(roundShare(5, 2, 'PAISA')).toBe(3); // 2.5 → 3
    expect(roundShare(0, 7, 'TAKA')).toBe(0);
    // Large amounts stay exact (integers only).
    expect(roundShare(1_000_000_000 * 31, 31, 'TAKA')).toBe(1_000_000_000);
  });
});

describe('days paid (PY-11)', () => {
  it('counts calendar days employed in the month', () => {
    expect(daysInMonth('2026-11')).toBe(30);
    expect(daysInMonth('2026-02')).toBe(28);
    expect(daysInMonth('2028-02')).toBe(29);
    expect(daysPaid('2026-11', '2020-01-01', null)).toBe(30);
    expect(daysPaid('2026-11', '2026-11-16', null)).toBe(15);
    expect(daysPaid('2026-11', '2020-01-01', '2026-11-10')).toBe(10);
    expect(daysPaid('2026-11', '2026-11-05', '2026-11-05')).toBe(1);
    expect(daysPaid('2026-11', '2026-12-01', null)).toBe(0);
    expect(daysPaid('2026-11', '2020-01-01', '2026-10-31')).toBe(0);
  });
});

describe('computePayslip', () => {
  it('a full month: basic, percent of basic, a fixed allowance', () => {
    const p = computePayslip(input());
    expect(p.lines.map((l) => [l.componentId, l.amountPaisa])).toEqual([
      ['basic', 1_000_000],
      ['house', 500_000],
      ['medical', 50_000],
    ]);
    expect(p).toMatchObject({
      grossPaisa: 1_550_000,
      deductionsPaisa: 0,
      netPaisa: 1_550_000,
      daysPaid: 30,
      daysInMonth: 30,
    });
  });

  it('a joiner on the 16th is paid 15 of 30 days, each line rounded once to the taka', () => {
    const p = computePayslip(
      input({ joinedOn: '2026-11-16', structure: [basic(1_000_100), pct('house', 3333)] }),
    );
    // 10 001 × 15/30 = 5 000.50 → 5 001; 10 001 × 33.33 % × 15/30 = 1 666.67 → 1 667.
    expect(p.lines.map((l) => l.amountPaisa)).toEqual([500_100, 166_700]);
    expect(p.grossPaisa).toBe(666_800);
  });

  it('deductions with reasons; employer lines never in net', () => {
    const p = computePayslip(
      input({
        structure: [
          basic(1_000_000),
          fixed('fund', 50_000, 'DEDUCTION'),
          pct('pf-employer', 1000, 'EMPLOYER'),
        ],
        manual: [
          {
            kind: 'EARNING',
            labelBn: 'ঈদ বোনাস',
            labelEn: null,
            amountPaisa: 200_000,
            reason: 'ঈদুল ফিতর',
          },
          {
            kind: 'DEDUCTION',
            labelBn: 'জরিমানা',
            labelEn: null,
            amountPaisa: 10_000,
            reason: 'দেরি',
          },
        ],
      }),
    );
    expect(p.grossPaisa).toBe(1_200_000);
    expect(p.deductionsPaisa).toBe(60_000);
    expect(p.employerPaisa).toBe(100_000);
    expect(p.netPaisa).toBe(1_140_000);
    expect(p.lines.find((l) => l.source === 'MANUAL' && l.kind === 'DEDUCTION')).toMatchObject({
      reason: 'দেরি',
      amountPaisa: 10_000,
    });
  });

  it('net never below zero: a deduction that does not fit is reduced and its shortfall listed (PY-21)', () => {
    const p = computePayslip(
      input({
        joinedOn: '2026-11-30',
        structure: [basic(3_000_000)],
        manual: [
          {
            kind: 'DEDUCTION',
            labelBn: 'ক্ষতিপূরণ',
            labelEn: null,
            amountPaisa: 150_000,
            reason: 'ভাঙা জানালা',
          },
        ],
        recoveries: [
          {
            advanceId: 'adv',
            componentId: 'rec',
            labelBn: 'অগ্রিম',
            labelEn: null,
            wantedPaisa: 50_000,
          },
        ],
      }),
    );
    expect(p.grossPaisa).toBe(100_000);
    expect(p.netPaisa).toBe(0);
    expect(
      p.lines.filter((l) => l.kind === 'DEDUCTION').map((l) => [l.amountPaisa, l.wantedPaisa]),
    ).toEqual([
      [100_000, 150_000],
      [0, 50_000],
    ]);
    expect(p.shortfallPaisa).toBe(100_000);
  });

  it('nobody employed that month gets nothing', () => {
    const p = computePayslip(input({ joinedOn: '2026-12-01' }));
    expect(p).toMatchObject({ grossPaisa: 0, netPaisa: 0, daysPaid: 0 });
  });

  it('arrears are earnings with their month', () => {
    const p = computePayslip(
      input({
        arrears: [
          {
            month: '2026-09',
            componentId: 'arr',
            labelBn: 'বকেয়া',
            labelEn: null,
            amountPaisa: 100_000,
          },
        ],
      }),
    );
    expect(p.lines.at(-1)).toMatchObject({
      source: 'ARREARS',
      arrearsMonth: '2026-09',
      amountPaisa: 100_000,
    });
    expect(p.grossPaisa).toBe(1_650_000);
  });

  it('properties: net = earnings − deductions ≥ 0, the order of lines never changes a total, rounding stable', () => {
    const r = rng(42);
    const int = (max: number) => Math.floor(r() * max);
    for (let i = 0; i < 300; i += 1) {
      const structure: StructureLineInput[] = [basic(int(5_000_000))];
      for (let k = 0; k < int(5); k += 1) {
        const kind = (['EARNING', 'DEDUCTION', 'EMPLOYER'] as const)[int(3)]!;
        structure.push(
          r() < 0.5 ? pct(`p${k}`, int(10_001), kind) : fixed(`f${k}`, int(500_000), kind),
        );
      }
      const manual = Array.from({ length: int(3) }, (_, k) => ({
        kind: (r() < 0.5 ? 'EARNING' : 'DEDUCTION') as 'EARNING' | 'DEDUCTION',
        labelBn: `m${k}`,
        labelEn: null,
        amountPaisa: int(2_000_000),
        reason: 'কারণ',
      }));
      const day = 1 + int(28);
      const base = input({
        rounding: r() < 0.5 ? 'TAKA' : 'PAISA',
        joinedOn: `2026-11-${String(day).padStart(2, '0')}`,
        structure,
        manual,
      });
      const p = computePayslip(base);
      const sum = (kind: string) =>
        p.lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.amountPaisa, 0);
      expect(p.grossPaisa).toBe(sum('EARNING'));
      expect(p.deductionsPaisa).toBe(sum('DEDUCTION'));
      expect(p.employerPaisa).toBe(sum('EMPLOYER'));
      expect(p.netPaisa).toBe(p.grossPaisa - p.deductionsPaisa);
      expect(p.netPaisa).toBeGreaterThanOrEqual(0);
      const wanted = p.lines
        .filter((l) => l.kind === 'DEDUCTION')
        .reduce((s, l) => s + l.wantedPaisa, 0);
      expect(p.deductionsPaisa).toBe(Math.min(wanted, p.grossPaisa));
      expect(p.shortfallPaisa).toBe(wanted - p.deductionsPaisa);
      if (base.rounding === 'TAKA') {
        for (const l of p.lines.filter((x) => x.source === 'STRUCTURE'))
          expect(l.amountPaisa % 100).toBe(0);
      }
      // The same lines in another order: the same totals.
      const shuffled = computePayslip({
        ...base,
        structure: [...structure].reverse(),
        manual: [...manual].reverse(),
      });
      const totals = (x: ComputedPayslip) => [
        x.grossPaisa,
        x.deductionsPaisa,
        x.employerPaisa,
        x.netPaisa,
        x.shortfallPaisa,
      ];
      expect(totals(shuffled)).toEqual(totals(p));
      // Computed twice: the same.
      expect(computePayslip(base)).toEqual(p);
    }
  });

  it('property: a month split at a leave and a rejoin adds up to the whole month (within a taka a line)', () => {
    const r = rng(7);
    for (let i = 0; i < 200; i += 1) {
      const structure = [basic(Math.floor(r() * 5_000_000)), pct('h', Math.floor(r() * 10_001))];
      const cut = 1 + Math.floor(r() * 29); // left on day `cut`, rejoined the day after
      const whole = computePayslip(input({ structure, rounding: 'PAISA' }));
      const first = computePayslip(
        input({ structure, rounding: 'PAISA', leftOn: `2026-11-${String(cut).padStart(2, '0')}` }),
      );
      const second = computePayslip(
        input({
          structure,
          rounding: 'PAISA',
          joinedOn: `2026-11-${String(cut + 1).padStart(2, '0')}`,
        }),
      );
      expect(first.daysPaid + second.daysPaid).toBe(30);
      expect(Math.abs(first.grossPaisa + second.grossPaisa - whole.grossPaisa)).toBeLessThanOrEqual(
        2 * structure.length,
      );
    }
  });
});

describe('arrears (PB-4)', () => {
  it('a back-dated increment: the difference for an approved month, never a negative one', () => {
    const now = [basic(1_200_000), pct('house', 5000)];
    const due = arrearsDue({
      month: '2026-09',
      joinedOn: '2020-01-01',
      leftOn: null,
      rounding: 'TAKA',
      structure: now,
      paidPaisa: 1_500_000,
    });
    expect(due).toBe(300_000);
    expect(
      arrearsDue({
        month: '2026-09',
        joinedOn: '2020-01-01',
        leftOn: null,
        rounding: 'TAKA',
        structure: [basic(900_000)],
        paidPaisa: 1_000_000,
      }),
    ).toBe(0);
  });
});

describe('numbers, masks and the preview string', () => {
  it('payslip and advance numbers are ASCII with the year (PY-17)', () => {
    expect(payslipNumber(2026, 123)).toBe('PS-2026-000123');
    expect(advanceNumber(2026, 1)).toBe('ADV-2026-0001');
  });

  it('an account shows its last 4 characters only', () => {
    expect(maskAccount('0123456789')).toBe('6789');
    expect(maskAccount('+8801711000001')).toBe('0001');
    expect(maskAccount(null)).toBeNull();
  });

  it('the preview string changes with any line or total, and never with the order rows came in', () => {
    const slip = (id: string, net: number) => ({
      id,
      employeeId: `e-${id}`,
      status: 'DRAFT',
      grossPaisa: net,
      deductionsPaisa: 0,
      employerPaisa: 0,
      netPaisa: net,
      shortfallPaisa: 0,
      excludeReason: null,
      fundId: null,
      lines: [
        {
          lineNo: 1,
          kind: 'EARNING',
          source: 'STRUCTURE',
          labelBn: 'মূল',
          amountPaisa: net,
          wantedPaisa: net,
          reason: null,
        },
      ],
    });
    const a = previewString([slip('1', 100), slip('2', 200)]);
    expect(previewString([slip('2', 200), slip('1', 100)])).toBe(a);
    expect(previewString([slip('1', 100), slip('2', 201)])).not.toBe(a);
  });

  it('the usual components (PY-7): basic, house rent, medical, conveyance, arrears; from 4b the advance recovery', () => {
    expect(DEFAULT_PAYROLL_COMPONENTS.map((c) => [c.nameBn, c.kind, c.systemKey])).toEqual([
      ['মূল বেতন', 'EARNING', 'BASIC'],
      ['বাড়ি ভাড়া', 'EARNING', null],
      ['চিকিৎসা ভাতা', 'EARNING', null],
      ['যাতায়াত ভাতা', 'EARNING', null],
      ['বকেয়া', 'EARNING', 'ARREARS'],
      ['অগ্রিম কর্তন', 'DEDUCTION', 'ADVANCE_RECOVERY'],
    ]);
  });
});

describe('schemas', () => {
  it('an employee: ASCII code, Bangla digits accepted, payout shapes', () => {
    const ok = employeeSchema.parse({
      userId: '0190f0a0-0000-7000-8000-000000000001',
      employeeCode: 't-০০১',
      designationBn: 'শিক্ষক',
      joinedOn: '2026-01-01',
      payoutMethod: 'BKASH',
      walletNo: '০১৭১১০০০০০১',
    });
    expect(ok.employeeCode).toBe('T-001');
    expect(ok.walletNo).toBe('+8801711000001');
    expect(
      employeeSchema.safeParse({
        userId: '0190f0a0-0000-7000-8000-000000000001',
        employeeCode: 'T1',
        designationBn: 'x',
        joinedOn: '2026-01-01',
        payoutMethod: 'BANK',
      }).success,
    ).toBe(false);
  });

  it('a structure: one basic amount, percents 0–100 %, a month', () => {
    expect(
      structureSchema.safeParse({
        month: '2026-11',
        lines: [{ componentId: '0190f0a0-0000-7000-8000-000000000001', amountPaisa: 100 }],
      }).success,
    ).toBe(true);
    expect(
      structureSchema.safeParse({
        month: '2026-11',
        lines: [
          {
            componentId: '0190f0a0-0000-7000-8000-000000000001',
            amountPaisa: 100,
            basisPoints: 100,
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      structureSchema.safeParse({
        month: '2026-11',
        lines: [{ componentId: '0190f0a0-0000-7000-8000-000000000001', basisPoints: 10_001 }],
      }).success,
    ).toBe(false);
  });

  it('a manual line needs its reason; a run its month', () => {
    expect(
      manualLineSchema.safeParse({ kind: 'DEDUCTION', labelBn: 'জরিমানা', amountPaisa: 100 })
        .success,
    ).toBe(false);
    expect(
      manualLineSchema.parse({
        kind: 'DEDUCTION',
        labelBn: 'জরিমানা',
        amountPaisa: 100,
        reason: ' দেরি ',
      }).reason,
    ).toBe('দেরি');
    expect(createRunSchema.safeParse({ kind: 'MONTHLY', month: '2026-13' }).success).toBe(false);
  });
});
