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
  PAYROLL_CALCS,
  PAYROLL_COMPONENT_KINDS,
  PAYROLL_PAYOUT_METHODS,
  PAYROLL_ROUNDINGS,
  type PayrollCalc,
  type PayrollComponentKind,
  type PayrollLineSource,
  type PayrollPayoutMethod,
  type PayrollPayslipStatus,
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
  /** May let admins approve, or stop them (the OWNER, PB-38). */
  canSetApprovers: boolean;
}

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
