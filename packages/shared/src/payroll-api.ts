/**
 * Payroll API (build program item 4, docs/payroll.md): request schemas and response shapes.
 * Money is integer paisa, months `YYYY-MM`, dates `YYYY-MM-DD`. The rules live in payroll.ts.
 */
import { z } from 'zod';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { hasLetterOrDigit, hasUnsafeText } from './donations.js';
import { bdPhoneSchema } from './phone-schema.js';
import {
  MAX_PAYROLL_LINE_PAISA,
  normalizePayoutReference,
  PAYROLL_PAY_MANY_MAX,
  PAYROLL_PAY_MANY_METHODS,
  PAYROLL_REPAYMENT_METHODS,
  PAYROLL_CALCS,
  PAYROLL_COMPONENT_KINDS,
  PAYROLL_PAYOUT_METHODS,
  PAYROLL_ROUNDINGS,
  type PayrollAdvanceKind,
  type PayrollAdvanceStatus,
  type PayrollCalc,
  type PayrollComponentKind,
  type PayrollLineSource,
  type PayrollPayoutMethod,
  type PayrollPayState,
  type PayrollPayslipStatus,
  type PayrollRecordStatus,
  type PayrollRounding,
  type PayrollRunKind,
  type PayrollRunStatus,
} from './payroll.js';

const safe = { message: 'Invisible or control characters are not allowed' };
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(min)
    .max(max);
const visible = { message: 'A name needs a letter or a digit' };
const name = (max: number) => text(1, max).refine(hasLetterOrDigit, visible);
const optionalName = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .max(max)
    .refine((v) => v === '' || hasLetterOrDigit(v), visible)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const uuidSchema = z.uuid().transform((v) => v.toLowerCase());
/** A month, `YYYY-MM`. */
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month is YYYY-MM');
const amountSchema = z.number().int().min(0).max(MAX_PAYROLL_LINE_PAISA);
const basisPointsSchema = z.number().int().min(0).max(10_000);
/** A typed identifier: Bangla digits accepted, spaces dropped, upper case. */
const identifier = (re: RegExp, message: string) =>
  z
    .string()
    .transform((v) => toAsciiDigits(v).replace(/\s+/g, '').toUpperCase())
    .pipe(z.string().regex(re, message));
const optional = <T extends z.ZodType>(s: T) =>
  z
    .union([z.literal('').transform(() => null), s])
    .nullable()
    .optional();

// ─────────────────────────── Setup ───────────────────────────

export const payrollSettingsSchema = z.object({
  adminsApprove: z.boolean(),
  rounding: z.enum(PAYROLL_ROUNDINGS),
  payslipNote: optional(text(1, 300)),
});

const componentFields = {
  nameBn: name(60),
  nameEn: optionalName(60),
  calc: z.enum(PAYROLL_CALCS),
  defaultAmountPaisa: amountSchema.nullable().optional(),
  defaultBasisPoints: basisPointsSchema.nullable().optional(),
  taxable: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9_999).optional(),
};
const componentShape = (
  c: { calc?: PayrollCalc; defaultAmountPaisa?: number | null; defaultBasisPoints?: number | null },
  ctx: z.RefinementCtx,
) => {
  if (c.calc === 'FIXED' && c.defaultBasisPoints != null)
    ctx.addIssue({
      code: 'custom',
      path: ['defaultBasisPoints'],
      message: 'A fixed component has no percent',
    });
  if (c.calc === 'PERCENT_OF_BASIC' && c.defaultAmountPaisa != null)
    ctx.addIssue({
      code: 'custom',
      path: ['defaultAmountPaisa'],
      message: 'A percent component has no amount',
    });
};
export const componentSchema = z
  .object({ ...componentFields, kind: z.enum(PAYROLL_COMPONENT_KINDS) })
  .superRefine(componentShape);
export const componentUpdateSchema = z
  .object({ ...componentFields, isActive: z.boolean() })
  .partial()
  .superRefine(componentShape);

// ─────────────────────────── Employees and structures ───────────────────────────

const payoutFields = {
  payoutMethod: z.enum(PAYROLL_PAYOUT_METHODS).default('CASH'),
  bankName: optionalName(80),
  bankBranch: optionalName(80),
  bankAccountNo: optional(
    identifier(/^[0-9A-Z-]{4,24}$/, 'An account number is 4–24 digits or letters'),
  ),
  bankRoutingNo: optional(identifier(/^[0-9]{9}$/, 'A routing number is 9 digits')),
  walletNo: optional(bdPhoneSchema),
};
const employeeFields = {
  employeeCode: identifier(
    /^[A-Z0-9][A-Z0-9-]{0,19}$/,
    'A code is 1–20 letters, digits or hyphens',
  ),
  designationBn: name(80),
  designationEn: optionalName(80),
  joinedOn: isoDateSchema,
  leftOn: isoDateSchema.nullable().optional(),
  tin: optional(identifier(/^[0-9]{12}$/, 'A TIN is 12 digits')),
  /** 4c: the fund in the books that pays this person (null: the General fund; absent: unchanged). */
  payingFundId: uuidSchema.nullable().optional(),
  ...payoutFields,
};
const payoutShape = (
  e: {
    payoutMethod?: PayrollPayoutMethod;
    bankName?: string | null;
    bankAccountNo?: string | null;
    walletNo?: string | null;
    joinedOn?: IsoDate;
    leftOn?: IsoDate | null;
  },
  ctx: z.RefinementCtx,
) => {
  if (e.payoutMethod === 'BANK' && (!e.bankName || !e.bankAccountNo))
    ctx.addIssue({
      code: 'custom',
      path: ['bankAccountNo'],
      message: 'A bank payout needs the bank and the account number',
    });
  if ((e.payoutMethod === 'BKASH' || e.payoutMethod === 'NAGAD') && !e.walletNo)
    ctx.addIssue({
      code: 'custom',
      path: ['walletNo'],
      message: 'A wallet payout needs the wallet number',
    });
  if (e.joinedOn && e.leftOn && e.leftOn < e.joinedOn)
    ctx.addIssue({ code: 'custom', path: ['leftOn'], message: 'Leaving is on or after joining' });
};
export const employeeSchema = z
  .object({ userId: uuidSchema, ...employeeFields })
  .superRefine(payoutShape);
/** Every field at once (the edit form sends the whole record): the payout's shape is checked. */
export const employeeUpdateSchema = z.object(employeeFields).superRefine(payoutShape);

export const structureLineSchema = z
  .object({
    componentId: uuidSchema,
    amountPaisa: amountSchema.nullable().optional(),
    basisPoints: basisPointsSchema.nullable().optional(),
  })
  .refine((l) => (l.amountPaisa == null) !== (l.basisPoints == null), {
    message: 'A line is an amount or a percent of basic, not both',
  });
export const structureSchema = z.object({
  month: monthSchema,
  note: optional(text(1, 300)),
  lines: z.array(structureLineSchema).min(1).max(50),
});

// ─────────────────────────── Runs and payslips ───────────────────────────

export const createRunSchema = z
  .object({
    kind: z.enum(['MONTHLY', 'SUPPLEMENTARY']),
    month: monthSchema,
    title: optional(text(1, 100)),
    employeeIds: z.array(uuidSchema).max(1_000).optional(),
  })
  .refine((r) => r.kind !== 'SUPPLEMENTARY' || (r.employeeIds?.length ?? 0) > 0, {
    path: ['employeeIds'],
    message: 'A supplementary run names its people',
  });
export const manualLineSchema = z.object({
  kind: z.enum(['EARNING', 'DEDUCTION']),
  labelBn: name(80),
  labelEn: optionalName(80),
  amountPaisa: z.number().int().min(1).max(MAX_PAYROLL_LINE_PAISA),
  reason: text(1, 300),
});
export const reasonSchema = z.object({ reason: text(3, 300) });
export const acceptArrearsSchema = z.object({ month: monthSchema });
export const approveRunSchema = z.object({ previewToken: z.string().regex(/^[0-9a-f]{64}$/) });

// ─────────────────────────── 4b: payouts, advances and loans ───────────────────────────

const moneySchema = z.number().int().min(1).max(MAX_PAYROLL_LINE_PAISA);
/** A reference checked and stored as `normalizePayoutReference` says for the method. */
const withReference = <
  T extends { method: PayrollPayoutMethod | null; reference?: string | null | undefined },
>(
  v: T,
  ctx: z.RefinementCtx,
): Omit<T, 'reference'> & { reference: string | null } => {
  const typed = v.reference?.trim() ? v.reference : null;
  if (v.method === null || v.method === 'CASH') return { ...v, reference: null };
  const reference = normalizePayoutReference(v.method, typed);
  if (reference === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['reference'],
      message:
        v.method === 'BKASH' || v.method === 'NAGAD'
          ? 'A wallet payment needs its TrxID (8–20 letters and digits)'
          : 'A bank or cheque payment needs its reference (4–40 letters, digits, / or -)',
    });
    return { ...v, reference: null };
  }
  return { ...v, reference };
};
const referenceField = z.string().max(80).nullable().optional();

/** One payout to an issued payslip (PY2): recorded after the money moved outside Jantrik. */
export const payoutSchema = z
  .object({
    clientRequestId: uuidSchema,
    amountPaisa: moneySchema,
    method: z.enum(PAYROLL_PAYOUT_METHODS),
    reference: referenceField,
    paidOn: isoDateSchema,
  })
  .transform(withReference);

/**
 * Pay many at once: each chosen payslip its whole remaining net, all or nothing (`batchId`). Each
 * payslip comes with the amount the person confirmed; one that changed since is refused (409
 * `AMOUNT_CHANGED`, review round 1 of #82).
 */
export const payManySchema = z
  .object({
    batchId: uuidSchema,
    payslips: z
      .array(z.object({ payslipId: uuidSchema, amountPaisa: moneySchema }))
      .min(1)
      .max(PAYROLL_PAY_MANY_MAX)
      .refine((xs) => new Set(xs.map((x) => x.payslipId)).size === xs.length, {
        message: 'Each payslip once',
      }),
    method: z.enum(PAYROLL_PAY_MANY_METHODS),
    reference: referenceField,
    paidOn: isoDateSchema,
  })
  .transform(withReference);

/**
 * An advance or a loan (PY-20), interest-free. An ADVANCE is recovered at once (its instalment is
 * its amount); a LOAN names its instalment. Given out by a payout recorded with it (method, day);
 * an opening balance (from before Jantrik) has none and states what was recovered already.
 */
export const advanceSchema = z
  .object({
    clientRequestId: uuidSchema,
    employeeId: uuidSchema,
    kind: z.enum(['ADVANCE', 'LOAN']),
    amountPaisa: moneySchema,
    instalmentPaisa: moneySchema.nullable().optional(),
    firstMonth: monthSchema,
    givenOn: isoDateSchema,
    reason: text(1, 300),
    opening: z.boolean().default(false),
    openingRecoveredPaisa: z.number().int().min(0).max(MAX_PAYROLL_LINE_PAISA).default(0),
    method: z.enum(PAYROLL_PAYOUT_METHODS).nullable().optional(),
    reference: referenceField,
  })
  .superRefine((a, ctx) => {
    if (a.kind === 'ADVANCE' && a.instalmentPaisa != null && a.instalmentPaisa !== a.amountPaisa)
      ctx.addIssue({
        code: 'custom',
        path: ['instalmentPaisa'],
        message: 'An advance is recovered at once',
      });
    if (a.kind === 'LOAN' && (a.instalmentPaisa == null || a.instalmentPaisa > a.amountPaisa))
      ctx.addIssue({
        code: 'custom',
        path: ['instalmentPaisa'],
        message: 'A loan names its instalment, at most its amount',
      });
    if (!a.opening && a.openingRecoveredPaisa !== 0)
      ctx.addIssue({
        code: 'custom',
        path: ['openingRecoveredPaisa'],
        message: 'Only an opening balance was recovered before',
      });
    if (a.opening && a.openingRecoveredPaisa >= a.amountPaisa)
      ctx.addIssue({
        code: 'custom',
        path: ['openingRecoveredPaisa'],
        message: 'An opening balance still has something to recover',
      });
    if (!a.opening && a.method == null)
      ctx.addIssue({ code: 'custom', path: ['method'], message: 'How was it given out?' });
  })
  .transform((a, ctx) =>
    withReference(
      {
        ...a,
        instalmentPaisa: a.kind === 'ADVANCE' ? a.amountPaisa : (a.instalmentPaisa ?? 0),
        method: a.opening ? null : (a.method ?? null),
      },
      ctx,
    ),
  );

/** A repayment of an advance in cash, by bank or a wallet (with its TrxID). */
export const repaymentSchema = z
  .object({
    clientRequestId: uuidSchema,
    amountPaisa: moneySchema,
    method: z.enum(PAYROLL_REPAYMENT_METHODS),
    reference: referenceField,
    paidOn: isoDateSchema,
  })
  .transform(withReference);

export const payoutListQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export const walletQuerySchema = z.object({ method: z.enum(['BKASH', 'NAGAD']) });

// ─────────────────────────── Views ───────────────────────────

export interface PayrollSettingsView {
  adminsApprove: boolean;
  rounding: PayrollRounding;
  payslipNote: string | null;
}

export interface PayrollComponentView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  kind: PayrollComponentKind;
  calc: PayrollCalc;
  defaultAmountPaisa: number | null;
  defaultBasisPoints: number | null;
  systemKey: string | null;
  taxable: boolean;
  sortOrder: number;
  isActive: boolean;
}

export interface PayrollSetupView {
  settings: PayrollSettingsView;
  components: PayrollComponentView[];
  today: IsoDate;
  /** May set up (OWNER, ADMIN). */
  canManage: boolean;
  /** May approve runs (the OWNER; an ADMIN when the setting allows). */
  canApprove: boolean;
  /** May void payslips (the OWNER). */
  canVoid: boolean;
  /**
   * 4c: the funds in the books that may pay salaries (open; unrestricted, or restricted with
   * "pays salaries" on); empty while the books are not set up (everything is the General fund's).
   */
  funds: PayrollFundOption[];
  /** May let admins approve, or stop them (the OWNER, PB-38). */
  canSetApprovers: boolean;
  /**
   * 4b: an opening balance (an advance or loan from before Jantrik) is the owner's alone: the
   * institute's first monthly run is approved (before it, an admin's too; review round 1 of #82).
   */
  openingOwnerOnly: boolean;
}

/**
 * A fund in the books, for payroll (4c): every fund is listed (a payslip's or a person's fund
 * always shows by its own name), with whether it may pay salaries now (review round 1 of #84).
 */
export interface PayrollFundOption {
  id: string;
  nameBn: string;
  nameEn: string | null;
  isGeneral: boolean;
  restricted: boolean;
  isActive: boolean;
  /** Open, and "pays salaries" on, or unrestricted and not a donation fund's (PB-27, PB-68). */
  canPaySalaries: boolean;
}

/** `PUT /payroll/payslips/:id/fund` (4c): a draft payslip's fund (null: the person's own). */
export const payslipFundSchema = z.object({ fundId: uuidSchema.nullable() });

export interface PayrollStructureView {
  id: string;
  month: string;
  note: string | null;
  createdAt: string;
  lines: {
    componentId: string;
    nameBn: string;
    nameEn: string | null;
    kind: PayrollComponentKind;
    amountPaisa: number | null;
    basisPoints: number | null;
  }[];
}

export interface PayrollEmployeeView {
  id: string;
  userId: string;
  name: string;
  nameBn: string | null;
  employeeCode: string;
  designationBn: string;
  designationEn: string | null;
  joinedOn: IsoDate;
  leftOn: IsoDate | null;
  status: 'ACTIVE' | 'LEFT';
  payoutMethod: PayrollPayoutMethod;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountNo: string | null;
  bankRoutingNo: string | null;
  walletNo: string | null;
  tin: string | null;
  accountChangedAt: string | null;
  /** 4c: the fund in the books that pays this person (null: the General fund). */
  payingFundId: string | null;
  /** The basic of the structure in force this month (null: none yet). */
  basicPaisa: number | null;
}

export interface PayrollEmployeeDetail extends PayrollEmployeeView {
  structures: PayrollStructureView[];
}

/** A staff profile not on payroll yet. */
export interface PayrollStaffCandidate {
  userId: string;
  name: string;
  nameBn: string | null;
}

export interface PayrollRunSummary {
  id: string;
  kind: PayrollRunKind;
  month: string;
  title: string | null;
  status: PayrollRunStatus;
  createdAt: string;
  approvedAt: string | null;
  cancelReason: string | null;
  payslips: number;
  grossPaisa: number;
  netPaisa: number;
}

export interface PayrollPayslipLineView {
  id: string;
  lineNo: number;
  kind: PayrollComponentKind;
  source: PayrollLineSource;
  componentId: string | null;
  labelBn: string;
  labelEn: string | null;
  amountPaisa: number;
  wantedPaisa: number;
  basisPoints: number | null;
  reason: string | null;
  arrearsMonth: string | null;
}

export interface PayrollPayslipView {
  id: string;
  runId: string;
  runKind: PayrollRunKind;
  employeeId: string;
  month: string;
  status: PayrollPayslipStatus;
  /** `PS-2026-000123` once issued. */
  number: string | null;
  grossPaisa: number;
  deductionsPaisa: number;
  employerPaisa: number;
  netPaisa: number;
  shortfallPaisa: number;
  daysInMonth: number;
  daysPaid: number;
  employeeCode: string;
  name: string;
  nameBn: string | null;
  designationBn: string;
  designationEn: string | null;
  payoutMethod: PayrollPayoutMethod;
  payoutMasked: string | null;
  excludeReason: string | null;
  issuedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  /** 4c: the fund in the books that pays it (null: the General fund). */
  fundId: string | null;
  /** 4c: chosen on this payslip, not the person's own fund (audited, flagged). */
  fundChosen: boolean;
  lines: PayrollPayslipLineView[];
}

export const PAYROLL_FLAG_KINDS = [
  'ACCOUNT_CHANGED',
  'NEW_ON_PAYROLL',
  'NET_MOVED',
  'NEW_STRUCTURE',
  'MANUAL_LINES',
  'LEFT_OUT',
  'ARREARS_PENDING',
  'SHORTFALL',
  'OWN_PAYSLIP',
  'FUND_CHOSEN',
] as const;
export type PayrollFlagKind = (typeof PAYROLL_FLAG_KINDS)[number];

export interface PayrollRunFlag {
  employeeId: string;
  payslipId: string;
  kind: PayrollFlagKind;
  /** NET_MOVED: the last issued MONTHLY net. */
  previousNetPaisa?: number;
}

export interface PayrollArrearsProposal {
  payslipId: string;
  employeeId: string;
  month: string;
  amountPaisa: number;
}

export interface PayrollRunView extends PayrollRunSummary {
  payslipList: PayrollPayslipView[];
  flags: PayrollRunFlag[];
  proposals: PayrollArrearsProposal[];
  /** A draft's token for approval (what the approver sees, hashed). */
  previewToken: string | null;
  /** This person may approve this run now (null) or why not. */
  approveBlocked: 'NOT_DRAFT' | 'NOT_ALLOWED' | 'OWN_PAYSLIP' | 'EMPTY' | null;
}

export interface PayrollSheetColumn {
  key: string;
  labelBn: string;
  labelEn: string | null;
  kind: PayrollComponentKind;
}

export interface PayrollSheetView {
  run: PayrollRunSummary;
  columns: PayrollSheetColumn[];
  rows: {
    payslipId: string;
    number: string | null;
    status: PayrollPayslipStatus;
    employeeCode: string;
    name: string;
    nameBn: string | null;
    designationBn: string;
    designationEn: string | null;
    payoutMethod: PayrollPayoutMethod;
    amounts: Record<string, number>;
    grossPaisa: number;
    deductionsPaisa: number;
    netPaisa: number;
  }[];
  totals: {
    amounts: Record<string, number>;
    grossPaisa: number;
    deductionsPaisa: number;
    netPaisa: number;
  };
}

export interface MyPayslipSummary {
  id: string;
  month: string;
  number: string | null;
  status: PayrollPayslipStatus;
  netPaisa: number;
  runKind: PayrollRunKind;
}

// ─────────────────────────── 4b views ───────────────────────────

export interface PayrollPayoutView {
  id: string;
  employeeId: string;
  employeeCode: string;
  name: string;
  nameBn: string | null;
  payslipId: string | null;
  /** `PS-2026-000123` of the payslip it pays. */
  payslipNumber: string | null;
  month: string | null;
  advanceId: string | null;
  /** `ADV-2026-0001` of the advance it gives out. */
  advanceNumber: string | null;
  amountPaisa: number;
  method: PayrollPayoutMethod;
  reference: string | null;
  paidOn: IsoDate;
  accountMasked: string | null;
  batchId: string | null;
  recordedById: string;
  recordedBy: string | null;
  status: PayrollRecordStatus;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  /** The answer to a retried request (the same `clientRequestId`). */
  replayed?: boolean;
}

export interface PayrollRunPaymentRow {
  payslipId: string;
  employeeId: string;
  employeeCode: string;
  name: string;
  nameBn: string | null;
  number: string | null;
  status: PayrollPayslipStatus;
  netPaisa: number;
  paidPaisa: number;
  leftPaisa: number;
  state: PayrollPayState;
  payoutMethod: PayrollPayoutMethod;
  payoutMasked: string | null;
  /** The caller's own payslip: they record no payout to it (PY-5; an OWNER may). */
  own: boolean;
}

export interface PayrollRunPaymentsView {
  runId: string;
  rows: PayrollRunPaymentRow[];
  payouts: PayrollPayoutView[];
  totals: {
    netPaisa: number;
    paidPaisa: number;
    leftPaisa: number;
    paid: number;
    payslips: number;
  };
  /** May void payouts (OWNER, ADMIN). */
  canVoid: boolean;
}

export interface PayrollPayManyResult {
  batchId: string;
  payouts: PayrollPayoutView[];
  replayed: boolean;
}

export interface PayrollBankAdviceRow {
  payslipId: string;
  employeeCode: string;
  name: string;
  nameBn: string | null;
  /** The account was changed after the run was approved: check it before sending money. */
  accountChanged: boolean;
  bankName: string | null;
  bankBranch: string | null;
  accountNo: string | null;
  routingNo: string | null;
  amountPaisa: number;
}

export interface PayrollBankAdviceView {
  run: PayrollRunSummary;
  /** Everyone paid by bank with an account number (those changed since approval marked). */
  rows: PayrollBankAdviceRow[];
  /** All of `rows`. */
  totalPaisa: number;
  /** The rows whose account changed after the run was approved: listed apart on paper. */
  changedPaisa: number;
  /** BANK payees whose account number is missing: fix the employee record first. */
  missing: { employeeCode: string; name: string }[];
}

export interface PayrollWalletListView {
  run: PayrollRunSummary;
  method: 'BKASH' | 'NAGAD';
  rows: {
    payslipId: string;
    employeeCode: string;
    name: string;
    nameBn: string | null;
    /** The wallet was changed after the run was approved: check it before sending money. */
    accountChanged: boolean;
    walletNo: string | null;
    amountPaisa: number;
  }[];
  /** All of `rows` (people with a wallet number). */
  totalPaisa: number;
  /** The rows whose wallet changed after the run was approved. */
  changedPaisa: number;
  /** Paid by this wallet but with no wallet number: fix the employee record first. */
  missing: { employeeCode: string; name: string }[];
}

export interface PayrollPayoutListView {
  from: IsoDate;
  to: IsoDate;
  /** The newest payouts of the range, at most PAYOUT_LIST_ROWS (`truncated` says when more). */
  payouts: PayrollPayoutView[];
  /** Every payout of the range, live and void. */
  count: number;
  truncated: boolean;
  /** Live payouts only. */
  byMethod: { method: PayrollPayoutMethod; amountPaisa: number; count: number }[];
  byRecorder: {
    recordedById: string;
    recordedBy: string | null;
    amountPaisa: number;
    count: number;
  }[];
  totalPaisa: number;
}

export interface PayrollRepaymentView {
  id: string;
  amountPaisa: number;
  method: PayrollPayoutMethod;
  reference: string | null;
  paidOn: IsoDate;
  status: PayrollRecordStatus;
  recordedBy: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  replayed?: boolean;
}

export interface PayrollAdvanceView {
  id: string;
  /** `ADV-2026-0001`. */
  number: string;
  employeeId: string;
  employeeCode: string;
  name: string;
  nameBn: string | null;
  kind: PayrollAdvanceKind;
  amountPaisa: number;
  instalmentPaisa: number;
  firstMonth: string;
  givenOn: IsoDate;
  opening: boolean;
  openingRecoveredPaisa: number;
  /** Opening + recovery lines of issued payslips + live repayments. */
  recoveredPaisa: number;
  leftPaisa: number;
  paidOutPaisa: number;
  reason: string;
  status: PayrollAdvanceStatus;
  settledAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  replayed?: boolean;
}

export interface PayrollAdvanceDetail extends PayrollAdvanceView {
  recoveries: {
    payslipId: string;
    number: string | null;
    month: string;
    amountPaisa: number;
    status: PayrollPayslipStatus;
  }[];
  repayments: PayrollRepaymentView[];
  payouts: PayrollPayoutView[];
  /** May give, void and void repayments (OWNER, ADMIN). */
  canManage: boolean;
}

/** A person's own advances and loans on "my payslips" (PY-20): the balance only. */
export interface MyAdvanceSummary {
  id: string;
  number: string;
  kind: PayrollAdvanceKind;
  amountPaisa: number;
  instalmentPaisa: number;
  recoveredPaisa: number;
  leftPaisa: number;
  status: PayrollAdvanceStatus;
}
