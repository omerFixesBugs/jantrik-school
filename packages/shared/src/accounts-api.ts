/**
 * Accounts API (build program item 3, docs/accounts.md): request schemas and response shapes.
 * Money is integer paisa, dates are `YYYY-MM-DD`. The rules themselves live in accounts.ts.
 */
import { z } from 'zod';
import {
  ACCOUNT_BOOKS,
  ACCOUNT_KINDS,
  MAX_LINE_PAISA,
  MAX_VOUCHER_LINES,
  VOUCHER_SIDES,
  VOUCHER_TYPES,
  reportRangeOk,
  type AccountBook,
  type AccountKind,
  type VoucherPurpose,
  type VoucherSide,
  type VoucherStatus,
  type VoucherType,
} from './accounts.js';
import type { PostingStatusView } from './accounts-posting.js';
import { CASH_FLOW_CLASSES, type CashFlowClass } from './accounts-statements.js';
import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import type { FinancialYear } from './financial-year.js';
import { hasLetterOrDigit, hasUnsafeText } from './donations.js';

const safe = { message: 'Invisible or control characters are not allowed' };
const visible = { message: 'A name needs a letter or a digit' };
/** A required single-line text, checked before trimming (trim would drop a hidden character). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(min)
    .max(max);
/** A required name: visible, with a letter or a digit (the database's donation_name_ok). */
const name = (max: number) => text(1, max).refine(hasLetterOrDigit, visible);
/** An optional name: empty clears it (null). */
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
/** An optional single-line text: empty clears it (null). */
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
/** A UUID in lower case, as the database returns it. */
const uuidSchema = z.uuid().transform((v) => v.toLowerCase());
const amountSchema = z.number().int().min(1).max(MAX_LINE_PAISA);
const reasonSchema = text(3, 500);
const sortOrderSchema = z.number().int().min(0).max(9999);
const localeSchema = z.enum(['bn', 'en']).default('bn');

/**
 * An account code: ASCII letters, digits, dots and hyphens, up to 12 (Bangla digits accepted and
 * turned to ASCII; letters in upper case), as the database's `accounts_code`.
 */
export const accountCodeSchema = z.string().transform((value, ctx) => {
  const code = toAsciiDigits(value).trim().toUpperCase();
  if (!/^[0-9A-Z][0-9A-Z.-]{0,11}$/.test(code)) {
    ctx.addIssue({ code: 'custom', message: 'A code is 1–12 letters, digits, dots or hyphens' });
    return z.NEVER;
  }
  return code;
});

// ─────────────────────────── Setup ───────────────────────────

export interface AccountGroupView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  kind: AccountKind;
  sortOrder: number;
  systemKey: string | null;
}

export interface AccountRef {
  id: string;
  code: string;
  nameBn: string;
  nameEn: string | null;
  kind: AccountKind;
  book: AccountBook | null;
}

export interface AccountView extends AccountRef {
  groupId: string | null;
  systemKey: string | null;
  isActive: boolean;
  /**
   * A bank account allowed below zero (an overdraft). Every other cash or bank account is never
   * below zero on any day (AC-27).
   */
  allowOverdraft: boolean;
  /**
   * The cash flow statement's class set in the chart (phase 2 item 7c); null: the default rule
   * (`defaultCashFlowClass`). Never on a cash or bank account, the opening balance or the fund
   * transfers account.
   */
  cashFlowClass: CashFlowClass | null;
  /** Whether a voucher line uses it (then it is deactivated, never deleted). */
  used: boolean;
  /**
   * When it last changed (an ISO instant, UTC): an edit sends it back, and an edit from an older
   * copy is 409 STALE (review of #170).
   */
  updatedAt: string;
}

export interface AccountFundRef {
  id: string;
  nameBn: string;
  nameEn: string | null;
  isGeneral: boolean;
  restricted: boolean;
  isActive: boolean;
}

export interface AccountFundView extends AccountFundRef {
  sortOrder: number;
  /**
   * A restricted fund, or one holding a donation fund's money, pays salaries only when this is on
   * (payroll 4c; off by default; review round 1 of #84).
   */
  paysSalaries: boolean;
  /** A donation fund's money goes into it (a DONATION_FUND posting map points at it). */
  donationLinked: boolean;
  /** The fund's money: its cash and bank lines of live vouchers (account_fund_money). */
  moneyPaisa: number;
}

/**
 * `GET /accounts/postings/opening-payroll` (OWNER/ADMIN; review rounds 1 and 2 of #84, PB-69,
 * PB-82, PB-83): payroll's part of the opening balances. What payroll recorded before the books'
 * start is the books' past (never posted), while what follows it posts: staff advances and
 * salaries payable outstanding at the start belong in the opening balances, each in its fund
 * (General first). What was so at the start never moves with what came after it.
 */
export interface OpeningPayrollView {
  /**
   * Staff advances at the start: every advance given before it and live then (an opening one, or
   * one given in Jantrik: its payout is before the start), less what was recovered or repaid
   * before it (and, for an opening one, before Jantrik). A debit on `accountId` (payroll's staff
   * advances map; null: none in the chart) in each fund.
   */
  advances: {
    accountId: string | null;
    funds: { fund: AccountFundRef; outstandingPaisa: number; advances: number }[];
  };
  /**
   * Salaries payable at the start: each payslip issued before it and live then, its net less what
   * was paid before it. A credit on `accountId` (payroll's salaries payable map) in each fund.
   */
  payable: {
    accountId: string | null;
    funds: { fund: AccountFundRef; payablePaisa: number; payslips: number }[];
  };
  /** Opening advances the opening balances cannot settle: a voucher by hand each (oldest first). */
  byHand: OpeningPayrollByHand[];
}

/**
 * GIVEN_AFTER_START: an opening advance (given before Jantrik) given on or after the books' start:
 * a payment by hand, Dr staff advances, Cr where it was paid from, `amountPaisa` (the amount); what
 * was recovered before Jantrik is a credit to staff advances with those months' salaries.
 * VOIDED_AFTER_START: an opening advance live at the start (so counted in it), voided after it:
 * the books hold `amountPaisa` for it (its amount less what was recovered before Jantrik); take it
 * out of staff advances by hand.
 */
export type OpeningPayrollByHandReason = 'GIVEN_AFTER_START' | 'VOIDED_AFTER_START';

export interface OpeningPayrollByHand {
  advanceId: string;
  /** The advance's number (ADV-…). */
  number: string;
  employeeCode: string;
  fund: AccountFundRef;
  reason: OpeningPayrollByHandReason;
  givenOn: IsoDate;
  /** Its void's day (the institute's), when void. */
  voidedOn: IsoDate | null;
  amountPaisa: number;
  /** What was recovered before Jantrik. */
  recoveredBeforePaisa: number;
}

export interface AccountsSettingsView {
  booksStartDate: IsoDate;
  lockDate: IsoDate | null;
  /**
   * The financial year starts on the 1st of this month, 1–12, July by default (phase 2 item 7c,
   * the owner's decisions of 20 Dec 2026: the balance sheet splits the surplus at it).
   */
  financialYearStartMonth: number;
  /** When the settings last changed (an ISO instant, UTC): a start month edit sends it back. */
  updatedAt: string;
}

/** GET /accounts/setup: the books' settings (null until started), the chart and the funds. */
export interface AccountsSetup {
  today: IsoDate;
  settings: AccountsSettingsView | null;
  groups: AccountGroupView[];
  accounts: AccountView[];
  funds: AccountFundView[];
  /** The live opening journal, if any. */
  openingVoucherId: string | null;
}

/** POST /accounts/setup/start (OWNER/ADMIN): the opening day; copies the default chart if missing. */
export const startBooksSchema = z.object({ booksStartDate: isoDateSchema });

/** The range a copy's `updatedAt` is in: anything else is a malformed request (400, never 500). */
const SEEN_FROM = Date.UTC(2000, 0, 1);
const SEEN_UNTIL = Date.UTC(2100, 0, 1);

/**
 * A row's `updatedAt` as the client last read it: a UTC instant (`…Z`, as the API answers it) in a
 * sane range. A write from an older copy is 409 STALE, so it never undoes another person's change.
 */
const seenSchema = z.iso.datetime().refine(
  (v) => {
    const at = Date.parse(v);
    return at >= SEEN_FROM && at < SEEN_UNTIL;
  },
  { message: 'Not a time this was read at' },
);

/**
 * PATCH /accounts/setup: the books' start (OWNER/ADMIN, while no voucher is live), the lock date
 * (OWNER only; null removes it) and the financial year's start month (OWNER/ADMIN, 1–12; phase 2
 * item 7c). The month goes with the `updatedAt` the settings showed (an older copy is 409 STALE,
 * as an account's edit; review of #170); the start and the lock date may send it too (then it is
 * checked), and are taken without it as before.
 */
export const updateAccountsSettingsSchema = z
  .object({
    booksStartDate: isoDateSchema.optional(),
    lockDate: isoDateSchema.nullable().optional(),
    financialYearStartMonth: z.number().int().min(1).max(12).optional(),
    // Every write carries the updatedAt the settings showed (#175's version check; review round
    // 2 of #170): a copy someone changed meanwhile is 409 STALE, never written over. The row
    // always exists here: the books' first start is POST /accounts/setup/start.
    updatedAt: seenSchema,
  })
  .refine(
    (v) =>
      v.booksStartDate !== undefined ||
      v.lockDate !== undefined ||
      v.financialYearStartMonth !== undefined,
    { message: 'Nothing to change' },
  );

export const createAccountGroupSchema = z.object({
  nameBn: name(80),
  nameEn: optionalName(80),
  kind: z.enum(ACCOUNT_KINDS),
  sortOrder: sortOrderSchema.default(0),
});
export type CreateAccountGroupInput = z.input<typeof createAccountGroupSchema>;

export const updateAccountGroupSchema = z.object({
  nameBn: name(80).optional(),
  nameEn: optionalName(80),
  sortOrder: sortOrderSchema.optional(),
});

/** POST /accounts/chart (OWNER/ADMIN): a book (cash or bank) only on an asset. */
export const createAccountSchema = z
  .object({
    code: accountCodeSchema,
    nameBn: name(80),
    nameEn: optionalName(80),
    kind: z.enum(ACCOUNT_KINDS),
    groupId: uuidSchema.nullable().optional(),
    book: z.enum(ACCOUNT_BOOKS).nullable().optional(),
  })
  .refine((v) => !v.book || v.kind === 'ASSET', {
    message: 'Only an asset is a cash or bank account',
    path: ['book'],
  });
export type CreateAccountInput = z.input<typeof createAccountSchema>;

/**
 * PATCH /accounts/chart/:id: only the fields changed, with the `updatedAt` the chart showed (an
 * older copy is 409 STALE; review of #170). The kind, the book and a system key never change.
 * `allowOverdraft` only on a bank account (AC-27). `cashFlowClass` (phase 2 item 7c): a class, or
 * null for the default rule; never on a cash or bank account, the opening balance or the fund
 * transfers account.
 */
export const updateAccountSchema = z.object({
  code: accountCodeSchema.optional(),
  nameBn: name(80).optional(),
  nameEn: optionalName(80),
  groupId: uuidSchema.nullable().optional(),
  isActive: z.boolean().optional(),
  allowOverdraft: z.boolean().optional(),
  cashFlowClass: z.enum(CASH_FLOW_CLASSES).nullable().optional(),
  updatedAt: seenSchema,
});
export type UpdateAccountInput = z.input<typeof updateAccountSchema>;

export const createAccountFundSchema = z.object({
  nameBn: name(80),
  nameEn: optionalName(80),
  restricted: z.boolean().default(false),
  sortOrder: sortOrderSchema.default(0),
});
export type CreateAccountFundInput = z.input<typeof createAccountFundSchema>;

/** PATCH /accounts/funds/:id: a restriction is never lifted (`restricted: false` is refused). */
export const updateAccountFundSchema = z.object({
  nameBn: name(80).optional(),
  nameEn: optionalName(80),
  restricted: z.literal(true).optional(),
  isActive: z.boolean().optional(),
  sortOrder: sortOrderSchema.optional(),
  /** Payroll 4c: a restricted fund pays salaries only when this is on. */
  paysSalaries: z.boolean().optional(),
});

const lineSchema = z.object({
  accountId: uuidSchema,
  fundId: uuidSchema,
  side: z.enum(VOUCHER_SIDES),
  amountPaisa: amountSchema,
  note: optionalText(200),
});
export type VoucherLineInput = z.input<typeof lineSchema>;

/**
 * PUT /accounts/opening (OWNER/ADMIN): the opening balances as lines (any account but the opening
 * balance account, either side); the API adds one line per fund on the opening balance account
 * and replaces the live opening journal (a void and a new one, while the start is not locked).
 */
export const openingBalancesSchema = z.object({
  lines: z
    .array(lineSchema.omit({ note: true }))
    .min(1)
    .max(150),
  clientRequestId: uuidSchema,
});

// ─────────────────────────── Vouchers ───────────────────────────

/** POST /accounts/vouchers (OWNER, ADMIN, ACCOUNTANT). Idempotent per clientRequestId. */
export const createVoucherSchema = z.object({
  type: z.enum(VOUCHER_TYPES),
  date: isoDateSchema,
  narration: name(500),
  lines: z.array(lineSchema).min(2).max(MAX_VOUCHER_LINES),
  clientRequestId: uuidSchema,
});
export type CreateVoucherInput = z.input<typeof createVoucherSchema>;

/** POST /accounts/fund-transfers: money from one fund's cash or bank account to another fund's. */
export const createFundTransferSchema = z
  .object({
    fromFundId: uuidSchema,
    toFundId: uuidSchema,
    fromAccountId: uuidSchema,
    toAccountId: uuidSchema,
    amountPaisa: amountSchema,
    date: isoDateSchema,
    narration: name(500),
    clientRequestId: uuidSchema,
  })
  .refine((v) => v.fromFundId !== v.toFundId, {
    message: 'Two different funds',
    path: ['toFundId'],
  });
export type CreateFundTransferInput = z.input<typeof createFundTransferSchema>;

export const voucherVoidSchema = z.object({ reason: reasonSchema });

const rangeSchema = {
  from: isoDateSchema,
  to: isoDateSchema,
};
const rangeOk = <S extends z.ZodType<{ from: IsoDate; to: IsoDate }>>(s: S): S =>
  s
    .refine((q) => q.from <= q.to, { message: 'From must not be after to', path: ['to'] })
    .refine((q) => q.from > q.to || reportRangeOk(q.from, q.to), {
      message: 'A report covers at most 366 days',
      path: ['to'],
    });

/** GET /accounts/vouchers?from&to&type&page&pageSize: newest first. */
export const vouchersQuerySchema = rangeOk(
  z.object({
    ...rangeSchema,
    type: z.enum(VOUCHER_TYPES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  }),
);

export interface VoucherVoidView {
  at: string;
  reason: string;
  by: PersonRef;
}

export interface VoucherLineView {
  lineNo: number;
  account: AccountRef;
  fund: Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'>;
  side: VoucherSide;
  amountPaisa: number;
  note: string | null;
}

export interface VoucherView {
  id: string;
  type: VoucherType;
  purpose: VoucherPurpose;
  /** RV-2026-000012 (ASCII). */
  number: string;
  date: IsoDate;
  narration: string;
  status: VoucherStatus;
  void: VoucherVoidView | null;
  lines: VoucherLineView[];
  totalPaisa: number;
  /** null for a voucher posted from fees or donations (3b). */
  createdBy: PersonRef | null;
  createdAt: string;
  /** Posted from its source (3b): only the source reverses it. */
  posted: boolean;
  /** 3b: the money event it posts (`fee-payment:<id>`, …), and the voucher it reverses. */
  sourceKey: string | null;
  reversesId: string | null;
  institute: { name: string };
  /** A retry of a request that already succeeded. */
  replayed?: boolean;
}

export interface VoucherSummary {
  id: string;
  type: VoucherType;
  purpose: VoucherPurpose;
  number: string;
  date: IsoDate;
  narration: string;
  status: VoucherStatus;
  totalPaisa: number;
  posted: boolean;
}

export interface VouchersPage {
  items: VoucherSummary[];
  page: number;
  pageSize: number;
  total: number;
}

// ─────────────────────────── Reports ───────────────────────────

/** GET /accounts/reports/ledger (and the cash and bank books): an account over a period. */
export const ledgerQuerySchema = rangeOk(
  z.object({
    ...rangeSchema,
    accountId: uuidSchema,
    fundId: uuidSchema.optional(),
    locale: localeSchema,
  }),
);

export interface LedgerRow {
  date: IsoDate;
  voucherId: string;
  number: string;
  type: VoucherType;
  narration: string;
  fund: Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'>;
  note: string | null;
  debitPaisa: number;
  creditPaisa: number;
  /** After this line, debit-positive. */
  balancePaisa: number;
}

export interface LedgerReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  account: AccountRef;
  fund: Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'> | null;
  from: IsoDate;
  to: IsoDate;
  /** Everything before `from` (the opening journal included), debit-positive. */
  openingPaisa: number;
  rows: LedgerRow[];
  /** For a cash or bank book: each day's in, out and closing balance. */
  days: { date: IsoDate; debitPaisa: number; creditPaisa: number; closingPaisa: number }[];
  debitPaisa: number;
  creditPaisa: number;
  closingPaisa: number;
}

/** GET /accounts/reports/day-book?date: every voucher of a day (voids listed, not counted). */
export const dayBookQuerySchema = z.object({ date: isoDateSchema, locale: localeSchema });

export interface DayBook {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  date: IsoDate;
  vouchers: VoucherView[];
  /** Live vouchers only. */
  debitPaisa: number;
  creditPaisa: number;
}

/** GET /accounts/reports/trial-balance?asOf&fundId. */
export const trialBalanceQuerySchema = z.object({
  asOf: isoDateSchema,
  fundId: uuidSchema.optional(),
  locale: localeSchema,
});

export interface TrialBalanceReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  asOf: IsoDate;
  fund: Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'> | null;
  rows: { account: AccountRef; debitPaisa: number; creditPaisa: number }[];
  debitPaisa: number;
  creditPaisa: number;
}

/** GET /accounts/reports/income-expense?from&to: for the committee. */
export const incomeExpenseQuerySchema = rangeOk(z.object({ ...rangeSchema, locale: localeSchema }));

export interface IncomeExpenseGroup {
  group: Pick<AccountGroupView, 'id' | 'nameBn' | 'nameEn'> | null;
  rows: { account: AccountRef; byFund: Record<string, number>; totalPaisa: number }[];
  byFund: Record<string, number>;
  totalPaisa: number;
}

export interface IncomeExpenseReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  from: IsoDate;
  to: IsoDate;
  /** The funds with any income or expense in the period, in order. */
  funds: Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'>[];
  income: { groups: IncomeExpenseGroup[]; byFund: Record<string, number>; totalPaisa: number };
  expense: { groups: IncomeExpenseGroup[]; byFund: Record<string, number>; totalPaisa: number };
  surplusByFund: Record<string, number>;
  surplusPaisa: number;
  institute: { name: string };
}

/** GET /accounts/reports/funds?from&to: each fund's money over the period. */
export const fundsReportQuerySchema = incomeExpenseQuerySchema;

export interface FundsReportRow {
  fund: AccountFundRef;
  openingPaisa: number;
  inPaisa: number;
  outPaisa: number;
  transfersInPaisa: number;
  transfersOutPaisa: number;
  closingPaisa: number;
}

export interface FundsReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  from: IsoDate;
  to: IsoDate;
  rows: FundsReportRow[];
  totals: Omit<FundsReportRow, 'fund'>;
}

/** GET /accounts/overview: the books at a glance. */
export interface AccountsOverview {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  today: IsoDate;
  settings: AccountsSettingsView | null;
  funds: AccountFundView[];
  /** Each active cash and bank account's balance today, debit-positive. */
  books: { account: AccountRef; balancePaisa: number }[];
  /** This month so far: income and expense in total. */
  month: { incomePaisa: number; expensePaisa: number };
}

// ─────────────────────────── The balance sheet and cash flow (phase 2 item 7c) ───────────────────────────

/** GET /accounts/reports/balance-sheet?asOf&fundId: as of a day from the books' start to today. */
export const balanceSheetQuerySchema = z.object({
  asOf: isoDateSchema,
  fundId: uuidSchema.optional(),
  locale: localeSchema,
});

type FundPick = Pick<AccountFundRef, 'id' | 'nameBn' | 'nameEn'>;

export interface BalanceSheetGroup {
  /** null: the accounts with no group ("Other assets", "Other liabilities", "Other funds"). */
  group: Pick<AccountGroupView, 'id' | 'nameBn' | 'nameEn'> | null;
  /**
   * With `group: null`: the cash and bank accounts that have no group, listed after the groups
   * holding cash or bank and before the others ("Other cash and bank"). Always false with a group.
   */
  cashAndBank: boolean;
  rows: {
    account: AccountRef;
    /** In the kind's own direction (an asset's debit balance, a liability's credit balance). */
    byFund: Record<string, number>;
    totalPaisa: number;
    /** An asset with a credit balance or a liability with a debit one: negative and marked. */
    odd: boolean;
  }[];
  byFund: Record<string, number>;
  totalPaisa: number;
}

export interface BalanceSheetSectionView {
  groups: BalanceSheetGroup[];
  byFund: Record<string, number>;
  totalPaisa: number;
}

export interface BalanceSheetReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  asOf: IsoDate;
  booksStartDate: IsoDate;
  /** The one fund asked for (`fundId`), or null for every fund. */
  fund: FundPick | null;
  /** The columns: the funds with anything on the sheet, in order (the one fund with `fundId`). */
  funds: FundPick[];
  assets: BalanceSheetSectionView;
  liabilities: BalanceSheetSectionView;
  /** The fund accounts (equity): the opening balances, the transfers between funds, any other. */
  equity: BalanceSheetSectionView;
  /**
   * Income less expense from the books' start to the day (a deficit below zero): the two lines
   * below added up (the owner's decisions of 20 Dec 2026: the surplus split by financial year).
   */
  surplusByFund: Record<string, number>;
  surplusPaisa: number;
  /** The financial year holding `asOf` (`financialYearOf`, the settings' start month). */
  financialYear: FinancialYear;
  /** Where the year's surplus starts: the year's start, or the books' start if that is later. */
  yearFrom: IsoDate;
  /**
   * Of earlier financial years: from the books' start to the day before the year began (0, and
   * the line left out, when the books started in the year).
   */
  earlierSurplusByFund: Record<string, number>;
  earlierSurplusPaisa: number;
  /** Of the financial year: from `yearFrom` to `asOf`. */
  yearSurplusByFund: Record<string, number>;
  yearSurplusPaisa: number;
  /** Liabilities + funds + surplus. */
  claimsByFund: Record<string, number>;
  claimsPaisa: number;
  /** Assets less (liabilities + funds + surplus): 0 when the books balance; never added anywhere. */
  differenceByFund: Record<string, number>;
  differencePaisa: number;
  balanced: boolean;
  institute: { name: string };
}

/** GET /accounts/reports/cash-flow?from&to&fundId: at most 366 days, from the books' start. */
export const cashFlowQuerySchema = rangeOk(
  z.object({ ...rangeSchema, fundId: uuidSchema.optional(), locale: localeSchema }),
);

export interface CashFlowLineView {
  account: AccountRef;
  /** Cash in above zero, out below. */
  paisa: number;
  cashFlowClass: CashFlowClass;
  byDefault: boolean;
  /** Outside operating by the default rule: marked so a wrong default shows. */
  flagged: boolean;
}

export interface CashFlowSectionView {
  lines: CashFlowLineView[];
  totalPaisa: number;
}

export interface CashFlowReport {
  /** 3b: what of the fees' and donations' money waits, as of this answer (posted first). */
  posting?: PostingStatusView;
  from: IsoDate;
  to: IsoDate;
  fund: FundPick | null;
  /** Each cash and bank account: its balance before the period and at its end. */
  books: { account: AccountRef; openingPaisa: number; closingPaisa: number }[];
  openingPaisa: number;
  operating: CashFlowSectionView;
  investing: CashFlowSectionView;
  financing: CashFlowSectionView;
  /** Money between funds: 0 for every fund together, in or out in one fund's view. */
  transfersPaisa: number;
  netPaisa: number;
  /** The cash and bank accounts at the period's end, from the books. */
  closingPaisa: number;
  /** The closing less (opening + net): 0 when the books balance; never added anywhere. */
  differencePaisa: number;
  institute: { name: string };
}
