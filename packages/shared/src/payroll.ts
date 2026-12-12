/**
 * Payroll's pay engine and rules (build program item 4, docs/payroll.md). Pure: the API, the web
 * preview and the tests compute a payslip with the same code. Money is integer paisa; percentages
 * are basis points (1 % = 100); no float ever touches an amount (PY-10).
 */
import { toCsv } from './csv.js';
import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

export const PAYROLL_COMPONENT_KINDS = ['EARNING', 'DEDUCTION', 'EMPLOYER'] as const;
export type PayrollComponentKind = (typeof PAYROLL_COMPONENT_KINDS)[number];
export const PAYROLL_CALCS = ['FIXED', 'PERCENT_OF_BASIC'] as const;
export type PayrollCalc = (typeof PAYROLL_CALCS)[number];
export const PAYROLL_PAYOUT_METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CHEQUE'] as const;
export type PayrollPayoutMethod = (typeof PAYROLL_PAYOUT_METHODS)[number];
export const PAYROLL_RUN_KINDS = ['MONTHLY', 'BONUS', 'SUPPLEMENTARY'] as const;
export type PayrollRunKind = (typeof PAYROLL_RUN_KINDS)[number];
export type PayrollRunStatus = 'DRAFT' | 'APPROVED' | 'CANCELLED';
export type PayrollPayslipStatus = 'DRAFT' | 'EXCLUDED' | 'ISSUED' | 'VOID';
export type PayrollLineSource = 'STRUCTURE' | 'MANUAL' | 'ARREARS' | 'ADVANCE_RECOVERY';
export type PayrollRounding = 'TAKA' | 'PAISA';
export const PAYROLL_ROUNDINGS = ['TAKA', 'PAISA'] as const;

/** The components the engine knows by key (data with a key, never a branch on a name). */
export const PAYROLL_SYSTEM_KEYS = [
  'BASIC',
  'ABSENCE',
  'LATE',
  'ADVANCE_RECOVERY',
  'ARREARS',
  'PF_EMPLOYEE',
  'PF_EMPLOYER',
  'TDS',
  'FESTIVAL_BONUS',
] as const;
export type PayrollSystemKey = (typeof PAYROLL_SYSTEM_KEYS)[number];

/** ৳1 crore, the largest amount on one line. */
export const MAX_PAYROLL_LINE_PAISA = 1_000_000_000;
/** ৳2 crore, the largest gross on one payslip. */
export const MAX_PAYROLL_GROSS_PAISA = 2_000_000_000;
/** A payslip whose net moved more than this share from the person's last one is flagged. */
export const NET_MOVE_FLAG_BASIS_POINTS = 2_000;
/** How far back a draft looks for arrears (months already approved). */
export const ARREARS_LOOKBACK_MONTHS = 12;
/** The reason recorded on a payslip left out because the person has no structure that month. */
export const NO_STRUCTURE = 'NO_STRUCTURE';
/**
 * The reason recorded on a payslip left out because the month's structure pay was already issued
 * to the person in another run (a month is paid once, whatever the run's kind).
 */
export const PAID_ALREADY = 'PAID_ALREADY';
/** The reason recorded on a payslip left out at approval: nothing to pay on it (a gross of 0). */
export const NOTHING_TO_PAY = 'NOTHING_TO_PAY';
/**
 * The engine's reasons for leaving a payslip out: it sets them as it computes and approves (the
 * database's own-pay rule passes them), so a person never types one (review round 2 of #81).
 */
export const PAYROLL_ENGINE_REASONS = [NO_STRUCTURE, PAID_ALREADY, NOTHING_TO_PAY] as const;

/** Whether a typed reason is one of the engine's, whatever its letter case or the spaces around it. */
export function isEngineReason(reason: string): boolean {
  return (PAYROLL_ENGINE_REASONS as readonly string[]).includes(reason.trim().toUpperCase());
}

/**
 * The usual components (PY-7, **verify the names and amounts** with two institutes' salary
 * sheets): basic, house rent (50 % of basic), medical (৳500), conveyance (৳300) and the arrears
 * line the engine uses; from 4b the advance recovery. Created on request, editable.
 */
export const DEFAULT_PAYROLL_COMPONENTS: readonly {
  nameBn: string;
  nameEn: string;
  kind: PayrollComponentKind;
  calc: PayrollCalc;
  defaultAmountPaisa: number | null;
  defaultBasisPoints: number | null;
  systemKey: PayrollSystemKey | null;
  sortOrder: number;
}[] = [
  {
    nameBn: 'মূল বেতন',
    nameEn: 'Basic',
    kind: 'EARNING',
    calc: 'FIXED',
    defaultAmountPaisa: null,
    defaultBasisPoints: null,
    systemKey: 'BASIC',
    sortOrder: 10,
  },
  {
    nameBn: 'বাড়ি ভাড়া',
    nameEn: 'House rent',
    kind: 'EARNING',
    calc: 'PERCENT_OF_BASIC',
    defaultAmountPaisa: null,
    defaultBasisPoints: 5_000,
    systemKey: null,
    sortOrder: 20,
  },
  {
    nameBn: 'চিকিৎসা ভাতা',
    nameEn: 'Medical allowance',
    kind: 'EARNING',
    calc: 'FIXED',
    defaultAmountPaisa: 50_000,
    defaultBasisPoints: null,
    systemKey: null,
    sortOrder: 30,
  },
  {
    nameBn: 'যাতায়াত ভাতা',
    nameEn: 'Conveyance',
    kind: 'EARNING',
    calc: 'FIXED',
    defaultAmountPaisa: 30_000,
    defaultBasisPoints: null,
    systemKey: null,
    sortOrder: 40,
  },
  {
    nameBn: 'বকেয়া',
    nameEn: 'Arrears',
    kind: 'EARNING',
    calc: 'FIXED',
    defaultAmountPaisa: null,
    defaultBasisPoints: null,
    systemKey: 'ARREARS',
    sortOrder: 900,
  },
  {
    nameBn: 'অগ্রিম কর্তন',
    nameEn: 'Advance recovery',
    kind: 'DEDUCTION',
    calc: 'FIXED',
    defaultAmountPaisa: null,
    defaultBasisPoints: null,
    systemKey: 'ADVANCE_RECOVERY',
    sortOrder: 910,
  },
];

// ─────────────────────────── Months and days ───────────────────────────

/** `YYYY-MM` → its first day. */
export const monthStart = (month: string): IsoDate => `${month}-01`;
/** A date's month, `YYYY-MM`. */
export const monthOf = (date: IsoDate): string => date.slice(0, 7);

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const dayNumber = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Calendar days employed in the month (PY-11): the overlap of the month and joining … leaving. */
export function daysPaid(month: string, joinedOn: IsoDate, leftOn: IsoDate | null): number {
  const first = dayNumber(monthStart(month));
  const last = first + daysInMonth(month) - 1;
  const from = Math.max(first, dayNumber(joinedOn));
  const to = Math.min(last, leftOn ? dayNumber(leftOn) : last);
  return Math.max(0, to - from + 1);
}

/** Whether a person is employed on any day of the month. */
export const employedIn = (month: string, joinedOn: IsoDate, leftOn: IsoDate | null): boolean =>
  daysPaid(month, joinedOn, leftOn) > 0;

// ─────────────────────────── Rounding (PY-10) ───────────────────────────

/**
 * `numerator / denominator` paisa, rounded half up to a whole taka (`TAKA`) or a paisa
 * (`PAISA`). Integers only; non-negative inputs (amounts are never negative here).
 */
export function roundShare(
  numerator: number,
  denominator: number,
  rounding: PayrollRounding,
): number {
  const unit = rounding === 'TAKA' ? 100 : 1;
  const den = denominator * unit;
  return Math.floor((2 * numerator + den) / (2 * den)) * unit;
}

// ─────────────────────────── The payslip ───────────────────────────

export interface StructureLineInput {
  componentId: string;
  kind: PayrollComponentKind;
  systemKey: string | null;
  labelBn: string;
  labelEn: string | null;
  amountPaisa: number | null;
  basisPoints: number | null;
}

export interface ManualLineInput {
  kind: 'EARNING' | 'DEDUCTION';
  labelBn: string;
  labelEn: string | null;
  amountPaisa: number;
  reason: string;
  /** Carried through to the computed line (the API's row id and author). */
  id?: string;
  createdById?: string;
}

export interface ArrearsInput {
  /** The approved month it pays, `YYYY-MM`. */
  month: string;
  componentId: string | null;
  labelBn: string;
  labelEn: string | null;
  amountPaisa: number;
}

export interface RecoveryInput {
  advanceId: string;
  componentId: string | null;
  labelBn: string;
  labelEn: string | null;
  wantedPaisa: number;
}

export interface PayslipInput {
  month: string;
  joinedOn: IsoDate;
  leftOn: IsoDate | null;
  rounding: PayrollRounding;
  structure: StructureLineInput[];
  manual?: ManualLineInput[];
  arrears?: ArrearsInput[];
  recoveries?: RecoveryInput[];
}

export interface ComputedLine {
  kind: PayrollComponentKind;
  source: PayrollLineSource;
  componentId: string | null;
  labelBn: string;
  labelEn: string | null;
  amountPaisa: number;
  /** What the line asked before the net-at-zero cap. */
  wantedPaisa: number;
  basisPoints: number | null;
  reason: string | null;
  arrearsMonth: string | null;
  advanceId: string | null;
  manualId: string | null;
  createdById: string | null;
}

export interface ComputedPayslip {
  lines: ComputedLine[];
  grossPaisa: number;
  deductionsPaisa: number;
  employerPaisa: number;
  netPaisa: number;
  /** Deductions that did not fit (PY-21): listed, never silently dropped. */
  shortfallPaisa: number;
  daysInMonth: number;
  daysPaid: number;
}

const blank = {
  basisPoints: null,
  reason: null,
  arrearsMonth: null,
  advanceId: null,
  manualId: null,
  createdById: null,
} as const;

/**
 * One person's payslip for a month (PY1). Structure lines: a percent of basic on the month's
 * full basic; every structure line prorated by the days paid and rounded once. Manual lines as
 * typed; arrears as given (computed with `arrearsDue`). Deductions in order (the structure's,
 * the manual ones, the recoveries), each reduced to what still fits so net is never below zero;
 * the rest is the shortfall. Employer lines are printed and never in net.
 */
export function computePayslip(input: PayslipInput): ComputedPayslip {
  const dim = daysInMonth(input.month);
  const paid = daysPaid(input.month, input.joinedOn, input.leftOn);
  const basicLine = input.structure.find((l) => l.systemKey === 'BASIC');
  const monthlyBasic = basicLine?.amountPaisa ?? 0;
  const structure: ComputedLine[] = input.structure.map((l) => {
    const amount =
      l.basisPoints !== null
        ? roundShare(monthlyBasic * l.basisPoints * paid, 10_000 * dim, input.rounding)
        : roundShare((l.amountPaisa ?? 0) * paid, dim, input.rounding);
    return {
      ...blank,
      kind: l.kind,
      source: 'STRUCTURE',
      componentId: l.componentId,
      labelBn: l.labelBn,
      labelEn: l.labelEn,
      amountPaisa: amount,
      wantedPaisa: amount,
      basisPoints: l.basisPoints,
    };
  });
  const manual: ComputedLine[] = (input.manual ?? []).map((m) => ({
    ...blank,
    kind: m.kind,
    source: 'MANUAL',
    componentId: null,
    labelBn: m.labelBn,
    labelEn: m.labelEn,
    amountPaisa: m.amountPaisa,
    wantedPaisa: m.amountPaisa,
    reason: m.reason,
    manualId: m.id ?? null,
    createdById: m.createdById ?? null,
  }));
  const arrears: ComputedLine[] = (input.arrears ?? []).map((a) => ({
    ...blank,
    kind: 'EARNING',
    source: 'ARREARS',
    componentId: a.componentId,
    labelBn: a.labelBn,
    labelEn: a.labelEn,
    amountPaisa: a.amountPaisa,
    wantedPaisa: a.amountPaisa,
    arrearsMonth: a.month,
  }));
  const recoveries: ComputedLine[] = (input.recoveries ?? []).map((r) => ({
    ...blank,
    kind: 'DEDUCTION',
    source: 'ADVANCE_RECOVERY',
    componentId: r.componentId,
    labelBn: r.labelBn,
    labelEn: r.labelEn,
    amountPaisa: r.wantedPaisa,
    wantedPaisa: r.wantedPaisa,
    advanceId: r.advanceId,
  }));
  const lines = [...structure, ...manual, ...arrears, ...recoveries];
  const gross = lines.filter((l) => l.kind === 'EARNING').reduce((s, l) => s + l.amountPaisa, 0);
  const employer = lines
    .filter((l) => l.kind === 'EMPLOYER')
    .reduce((s, l) => s + l.amountPaisa, 0);
  let left = gross;
  let shortfall = 0;
  for (const l of lines) {
    if (l.kind !== 'DEDUCTION') continue;
    l.amountPaisa = Math.min(l.wantedPaisa, left);
    left -= l.amountPaisa;
    shortfall += l.wantedPaisa - l.amountPaisa;
  }
  return {
    lines,
    grossPaisa: gross,
    deductionsPaisa: gross - left,
    employerPaisa: employer,
    netPaisa: left,
    shortfallPaisa: shortfall,
    daysInMonth: dim,
    daysPaid: paid,
  };
}

/**
 * What a structure pays in a month before manual lines and the cap: its earnings less its
 * deductions (as wanted). The arrears compare two of these.
 */
export function structureNet(
  input: Omit<PayslipInput, 'manual' | 'arrears' | 'recoveries'>,
): number {
  const p = computePayslip({ ...input, manual: [], arrears: [], recoveries: [] });
  return p.lines.reduce(
    (s, l) =>
      l.kind === 'EARNING' ? s + l.amountPaisa : l.kind === 'DEDUCTION' ? s - l.wantedPaisa : s,
    0,
  );
}

/**
 * Arrears for an approved month (PB-4): what the structure in force now would pay for that month
 * (the same days) less what was paid for it (`paidPaisa`: the structure lines of its live
 * payslips, earnings less deductions, plus arrears already paid for it). Only a positive
 * difference is proposed; a lower structure never claws money back by itself.
 */
export function arrearsDue(
  input: Omit<PayslipInput, 'manual' | 'arrears' | 'recoveries'> & { paidPaisa: number },
): number {
  return Math.max(0, structureNet(input) - input.paidPaisa);
}

// ─────────────────────────── Numbers, masks, the preview ───────────────────────────

/** `PS-2026-000123` (PY-17): ASCII in every language. */
export const payslipNumber = (year: number, n: number): string =>
  `PS-${year}-${String(n).padStart(6, '0')}`;
/** `ADV-2026-0001` (PY-17). */
export const advanceNumber = (year: number, n: number): string =>
  `ADV-${year}-${String(n).padStart(4, '0')}`;

/** An account or wallet number as printed and audited: its last 4 characters only. */
export function maskAccount(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.slice(-4);
}

export interface PreviewPayslip {
  id: string;
  employeeId: string;
  status: string;
  grossPaisa: number;
  deductionsPaisa: number;
  employerPaisa: number;
  netPaisa: number;
  shortfallPaisa: number;
  excludeReason: string | null;
  fundId?: string | null;
  payoutMethod?: string | null;
  payoutMasked?: string | null;
  lines: {
    lineNo: number;
    kind: string;
    source: string;
    labelBn: string;
    amountPaisa: number;
    wantedPaisa: number;
    reason: string | null;
    arrearsMonth?: string | null;
  }[];
}

/** A flag the approver sees on a payslip. */
export interface PreviewFlag {
  payslipId: string;
  kind: string;
  previousNetPaisa?: number;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The canonical text of everything an approver sees (every payslip, line and total, where each
 * person's pay goes, and the flags), in a fixed order. The API hashes it into the preview token:
 * a run changed since the approver looked is refused (409 RUN_CHANGED, as broadcasts' S18).
 */
export function previewString(payslips: PreviewPayslip[], flags: PreviewFlag[] = []): string {
  const flagText = flags
    .map((f) => [f.payslipId, f.kind, f.previousNetPaisa ?? ''].join(':'))
    .sort(byText);
  const slips = [...payslips]
    .sort((a, b) => byText(a.id, b.id))
    .map((p) =>
      [
        [
          p.id,
          p.employeeId,
          p.status,
          p.grossPaisa,
          p.deductionsPaisa,
          p.employerPaisa,
          p.netPaisa,
          p.shortfallPaisa,
          p.excludeReason ?? '',
          p.fundId ?? '',
          p.payoutMethod ?? '',
          p.payoutMasked ?? '',
        ].join('|'),
        ...[...p.lines]
          .sort((a, b) => a.lineNo - b.lineNo)
          .map((l) =>
            [
              l.lineNo,
              l.kind,
              l.source,
              l.amountPaisa,
              l.wantedPaisa,
              l.labelBn,
              l.reason ?? '',
              l.arrearsMonth ?? '',
            ].join(':'),
          ),
      ].join('\n'),
    )
    .join('\n\n');
  return flagText.length === 0 ? slips : `${slips}\n\nflags\n${flagText.join('\n')}`;
}

/**
 * Whether a computed payslip is too large to store: a gross, an employer's share or a shortfall
 * above ৳2 crore (each column holds at most ৳2.1 crore), a line above ৳1 crore.
 */
export function payslipTooLarge(
  p: Pick<ComputedPayslip, 'grossPaisa' | 'employerPaisa' | 'shortfallPaisa' | 'lines'>,
): boolean {
  return (
    p.grossPaisa > MAX_PAYROLL_GROSS_PAISA ||
    p.employerPaisa > MAX_PAYROLL_GROSS_PAISA ||
    p.shortfallPaisa > MAX_PAYROLL_GROSS_PAISA ||
    p.lines.some(
      (l) => l.amountPaisa > MAX_PAYROLL_LINE_PAISA || l.wantedPaisa > MAX_PAYROLL_LINE_PAISA,
    )
  );
}

/** Whether a net moved more than the flag's share from the last one (both in paisa). */
export function netMoved(previousPaisa: number, nowPaisa: number): boolean {
  if (previousPaisa === 0) return nowPaisa !== 0;
  return Math.abs(nowPaisa - previousPaisa) * 10_000 > previousPaisa * NET_MOVE_FLAG_BASIS_POINTS;
}

// ─────────────────────────── 4b: payouts, advances and loans ───────────────────────────

export type PayrollAdvanceKind = 'ADVANCE' | 'LOAN';
export type PayrollAdvanceStatus = 'ACTIVE' | 'SETTLED' | 'VOID';
export type PayrollRecordStatus = 'ACTIVE' | 'VOID';
/** Pay many at once: one cash, bank or cheque payment a person (wallets go one by one). */
export const PAYROLL_PAY_MANY_METHODS = ['CASH', 'BANK', 'CHEQUE'] as const;
/**
 * Pay many takes at most this many payslips at once (review round 2 of #82): timed at the cap
 * well inside a request's 15 s (apps/api/test/payroll-payouts-review-2.e2e-spec.ts); the rest are
 * paid in a second batch.
 */
export const PAYROLL_PAY_MANY_MAX = 300;
/** A repayment of an advance: cash, a bank deposit or a wallet transfer (never a cheque). */
export const PAYROLL_REPAYMENT_METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD'] as const;
/** The payout list shows at most this many rows; its totals are always of the whole range. */
export const PAYOUT_LIST_ROWS = 500;
/** A payout is dated at most this many days back (PY-18), never after today. */
export const PAYOUT_DAYS_BACK = 31;
/** The label of a recovery line when the institute has no ADVANCE_RECOVERY component. */
export const RECOVERY_LABEL = { labelBn: 'অগ্রিম কর্তন', labelEn: 'Advance recovery' } as const;

const WALLET_TRX_ID = /^[A-Z0-9]{8,20}$/;
const REFERENCE = /^[A-Z0-9][A-Z0-9/-]{3,39}$/;

/**
 * A payout's or repayment's reference as typed (spaces, lower case, Bangla digits) → as stored
 * (upper case ASCII), or null when it is not one. A bKash or Nagad TrxID is 8–20 letters and
 * digits (hyphens and spaces dropped); a bank reference or a cheque number 4–40 letters, digits,
 * `/` or `-`. Cash has none.
 */
export function normalizePayoutReference(
  method: PayrollPayoutMethod,
  input: string | null | undefined,
): string | null {
  if (method === 'CASH' || input == null) return null;
  const typed = toAsciiDigits(input).trim().toUpperCase();
  if (method === 'BKASH' || method === 'NAGAD') {
    const id = typed.replace(/[\s-]/g, '');
    return WALLET_TRX_ID.test(id) ? id : null;
  }
  const ref = typed.replace(/\s+/g, '');
  return REFERENCE.test(ref) ? ref : null;
}

/**
 * Why a payout's day is refused (PY-18), or null: never after today, at most 31 days back, and a
 * payslip's never before its run was approved (`approvedOn`, the institute's day; review round 1
 * of #82).
 */
export function paidOnProblem(
  today: IsoDate,
  paidOn: IsoDate,
  approvedOn?: IsoDate,
): 'FUTURE' | 'TOO_OLD' | 'BEFORE_APPROVAL' | null {
  if (paidOn > today) return 'FUTURE';
  if (paidOn < addDays(today, -PAYOUT_DAYS_BACK)) return 'TOO_OLD';
  if (approvedOn !== undefined && paidOn < approvedOn) return 'BEFORE_APPROVAL';
  return null;
}

export type PayrollPayState = 'UNPAID' | 'PART' | 'PAID' | 'NOTHING_DUE';

/**
 * A payslip's state from its net and its live payouts: with a net of 0 (the deductions took it
 * all) nothing is due, and it counts as paid (review round 1 of #82).
 */
export function payState(netPaisa: number, paidPaisa: number): PayrollPayState {
  if (netPaisa <= 0) return 'NOTHING_DUE';
  if (paidPaisa <= 0) return 'UNPAID';
  return paidPaisa >= netPaisa ? 'PAID' : 'PART';
}

/** Counted among the paid in "x of y paid": paid in full, or nothing was due. */
export const isPaidState = (state: PayrollPayState): boolean =>
  state === 'PAID' || state === 'NOTHING_DUE';

/**
 * This month's recovery of an advance or loan (PY-20): nothing before its first month; then its
 * instalment, never more than what is left (amount less what was recovered: opening, issued
 * payslips' recovery lines, live repayments). The engine then caps it by what fits in the net.
 */
export function recoveryDue(
  a: { amountPaisa: number; instalmentPaisa: number; firstMonth: string; recoveredPaisa: number },
  month: string,
): number {
  if (month < a.firstMonth) return 0;
  return Math.max(0, Math.min(a.instalmentPaisa, a.amountPaisa - a.recoveredPaisa));
}

const takaCell = (paisa: number) => (paisa / 100).toFixed(2);

/**
 * As on paper (review round 2 of #82): the rows whose account changed after the approval last,
 * each order kept, and flagged `yes` in the last column, to be checked before the money moves.
 */
const changedLast = <T extends { accountChanged: boolean }>(rows: T[]): T[] => [
  ...rows.filter((r) => !r.accountChanged),
  ...rows.filter((r) => r.accountChanged),
];
const changedCell = (r: { accountChanged: boolean }) => (r.accountChanged ? 'yes' : '');

/**
 * The bank advice as a generic CSV (PY-19, **verify a bank's format**): one row a person, ASCII
 * digits, taka with two decimals, UTF-8 with a BOM, formula-safe; an account changed after the
 * approval flagged and listed last.
 */
export function bankAdviceCsv(
  rows: {
    employeeCode: string;
    name: string;
    bankName: string | null;
    bankBranch: string | null;
    accountNo: string | null;
    routingNo: string | null;
    amountPaisa: number;
    accountChanged: boolean;
  }[],
): string {
  return toCsv([
    [
      'employee_code',
      'name',
      'bank',
      'branch',
      'account_no',
      'routing_no',
      'amount',
      'account_changed',
    ],
    ...changedLast(rows).map((r) => [
      r.employeeCode,
      r.name,
      r.bankName ?? '',
      r.bankBranch ?? '',
      r.accountNo ?? '',
      r.routingNo ?? '',
      takaCell(r.amountPaisa),
      changedCell(r),
    ]),
  ]);
}

/** A wallet number as the bKash and Nagad apps take it: `+8801712345678` → `01712345678`. */
export const localWallet = (walletNo: string | null): string | null =>
  walletNo?.startsWith('+88') ? walletNo.slice(3) : walletNo;

/**
 * The bKash or Nagad list (sent from the institute's own app or portal, never from Jantrik); a
 * wallet number changed after the approval flagged and listed last, as the bank advice.
 */
export function walletListCsv(
  rows: {
    employeeCode: string;
    name: string;
    walletNo: string | null;
    amountPaisa: number;
    accountChanged: boolean;
  }[],
): string {
  return toCsv([
    ['employee_code', 'name', 'wallet_no', 'amount', 'account_changed'],
    ...changedLast(rows).map((r) => [
      r.employeeCode,
      r.name,
      localWallet(r.walletNo) ?? '',
      takaCell(r.amountPaisa),
      changedCell(r),
    ]),
  ]);
}
