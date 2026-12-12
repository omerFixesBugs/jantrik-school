/**
 * Donations API (madrasa pack 2a, docs/donations.md): request schemas and response shapes. Money
 * is integer paisa, dates are `YYYY-MM-DD`. The rules themselves live in donations.ts.
 */
import { z } from 'zod';
import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import {
  DONATION_FUND_KINDS,
  DONATION_METHODS,
  DONATION_METHODS_WITH_TRX,
  MAX_DONATION_PAISA,
  hasLetterOrDigit,
  hasUnsafeText,
  mustBeRestricted,
  normalizeDonationReference,
  normalizeReceiptPrefix,
  statementRangeOk,
  type DonationEntryStatus,
  type DonationFundKind,
  type DonationMethod,
} from './donations.js';
import { normalizeTrxId } from './fees.js';
import { bdPhoneSchema } from './phone-schema.js';

const safe = { message: 'Invisible or control characters are not allowed' };
/** A required single-line text, checked before trimming (trim would drop a hidden character). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(min)
    .max(max);
const visible = { message: 'A name needs a letter or a digit' };
/** A required name (fund, donor, beneficiary, purpose): visible, with a letter or a digit. */
const name = (max: number) => text(1, max).refine(hasLetterOrDigit, visible);
/** An optional name: empty clears it (null); otherwise as `name`. */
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
/**
 * A UUID in lower case, as the database returns it (review round 2 of #54): an id sent in upper
 * case still matches its saved row, so a retry is a replay and a fund is found in the lock map.
 */
const uuidSchema = z.uuid().transform((v) => v.toLowerCase());
const amountSchema = z.number().int().min(1).max(MAX_DONATION_PAISA);
const reasonSchema = text(3, 500);
/** An optional phone: empty clears it. */
const optionalPhone = z
  .union([z.literal('').transform(() => null), bdPhoneSchema])
  .nullable()
  .optional();

// ─────────────────────────── Funds ───────────────────────────

const receiptPrefixSchema = z.string().transform((value, ctx) => {
  const prefix = normalizeReceiptPrefix(value);
  if (!prefix) {
    ctx.addIssue({ code: 'custom', message: 'A receipt prefix is 1–4 letters (A–Z)' });
    return z.NEVER;
  }
  return prefix;
});

/** POST /donations/funds (OWNER/ADMIN). ZAKAT and LILLAH must be restricted (MD-4). */
export const createDonationFundSchema = z
  .object({
    kind: z.enum(DONATION_FUND_KINDS),
    nameBn: name(80),
    nameEn: optionalName(80),
    receiptPrefix: receiptPrefixSchema,
    restricted: z.boolean(),
    sortOrder: z.number().int().min(0).max(9999).default(0),
  })
  .refine((f) => f.restricted || !mustBeRestricted(f.kind), {
    message: 'Zakat and lillah funds are always restricted',
    path: ['restricted'],
  });
export type CreateDonationFundInput = z.input<typeof createDonationFundSchema>;

/**
 * PATCH /donations/funds/:id (OWNER/ADMIN): names, order, active. `restricted` may only be turned
 * on (422 RESTRICTION_PERMANENT otherwise). The kind and the receipt prefix never change.
 */
export const updateDonationFundSchema = z.object({
  nameBn: name(80).optional(),
  nameEn: optionalName(80),
  restricted: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export interface DonationFundRef {
  id: string;
  kind: DonationFundKind;
  nameBn: string;
  nameEn: string | null;
  receiptPrefix: string;
  restricted: boolean;
  isActive: boolean;
}

export interface DonationFundView extends DonationFundRef {
  sortOrder: number;
  /** Live donations − disbursements + transfers in − transfers out (donation_fund_balance). */
  balancePaisa: number;
  /** This calendar month so far (live entries): donations + transfers in, disbursements + out. */
  month: { inPaisa: number; outPaisa: number };
}

/** GET /donations/funds. */
export interface DonationFundsResponse {
  today: IsoDate;
  funds: DonationFundView[];
  /** Usual funds (by prefix) the institute does not have yet: "create the usual funds". */
  missingDefaults: number;
}

// ─────────────────────────── Donors ───────────────────────────

/** POST /donations/donors (OWNER/ADMIN/ACCOUNTANT). */
export const donorSchema = z.object({
  name: name(120),
  phone: optionalPhone,
  address: optionalText(200),
  note: optionalText(300),
});
export type DonorInput = z.input<typeof donorSchema>;
/** PATCH /donations/donors/:id (OWNER/ADMIN). */
export const updateDonorSchema = donorSchema.partial();
/** GET /donations/donors?q=: a name, or a whole phone number. */
export const donorSearchSchema = z.object({ q: z.string().trim().max(80).default('') });

export interface DonorView {
  id: string;
  name: string;
  /** In full for OWNER/ADMIN; masked (`018•••••101`) for an accountant (MD-9). */
  phone: string | null;
  /** OWNER/ADMIN only; null for an accountant (MD-25). */
  address: string | null;
  /** OWNER/ADMIN only; null for an accountant (MD-25). */
  note: string | null;
  /** Live donations: how many, and their total. */
  donations: { count: number; totalPaisa: number };
  /**
   * Monthly chanda (build program item 6): their pledges that are not ended, and the dues of their
   * pledges as of the current month (a reminder, DC-10): of open funds, and of closed funds apart
   * (nobody can collect them: DC-33).
   */
  chanda: { pledges: number; duesPaisa: number; closedDuesPaisa: number };
}

// ─────────────────────────── Donations ───────────────────────────

/** A leaf number of a paper receipt book (build program item 6). */
export const leafNoSchema = z.number().int().min(1).max(9_999_999);

/**
 * A donation written from a paper receipt book's leaf (build program item 6, DC-12…DC-15): the
 * book and the leaf number. Our receipt number stays the official one; the leaf is a reference.
 */
export const paperLeafSchema = z.object({
  bookId: uuidSchema,
  leafNo: leafNoSchema,
  /** The leaf's own date, for information only (DC-4): never the donation's date. */
  paperDate: isoDateSchema.nullable().optional(),
});

const referenceSchema = z
  .string()
  .transform((value, ctx) => {
    if (value.trim() === '') return null;
    const ref = normalizeDonationReference(value);
    if (!ref) {
      ctx.addIssue({ code: 'custom', message: 'A reference is 3–30 letters, digits and hyphens' });
      return z.NEVER;
    }
    return ref;
  })
  .nullable()
  .optional();

/**
 * POST /donations/receipts (OWNER/ADMIN/ACCOUNTANT): one donation into one fund. The donor is an
 * existing one (`donorId`), a new one (`newDonor`), or nobody (anonymous). bKash and Nagad name
 * their TrxID; cash has no reference. `clientRequestId` is new per attempt; a retry reuses it.
 */
export const createDonationSchema = z
  .object({
    fundId: uuidSchema,
    amountPaisa: amountSchema,
    method: z.enum(DONATION_METHODS),
    reference: referenceSchema,
    donorId: uuidSchema.nullable().optional(),
    newDonor: donorSchema.nullable().optional(),
    note: optionalText(300),
    clientRequestId: uuidSchema,
    /**
     * Monthly chanda (build program item 6): the pledge this pays. The donor and the fund are the
     * pledge's; the months are spread oldest first (DC-9).
     */
    pledgeId: uuidSchema.nullable().optional(),
    /**
     * The month the chanda pays from, when the donor names one (DC-9): earlier dues stay due. By
     * default the oldest month with something left.
     */
    chandaFrom: z
      .string()
      .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'A month is YYYY-MM, 2000 to 2099')
      .nullable()
      .optional(),
    /** Written on a paper receipt book's leaf (build program item 6). */
    paperLeaf: paperLeafSchema.nullable().optional(),
  })
  .refine((d) => !(d.pledgeId && d.newDonor), {
    message: 'Chanda comes from the pledge donor',
    path: ['newDonor'],
  })
  .refine((d) => !d.chandaFrom || !!d.pledgeId, {
    message: 'A month is named for chanda only',
    path: ['chandaFrom'],
  })
  .refine((d) => !(d.donorId && d.newDonor), {
    message: 'Choose a donor or add a new one, not both',
    path: ['newDonor'],
  })
  .refine((d) => d.method !== 'CASH' || !d.reference, {
    message: 'Cash has no reference',
    path: ['reference'],
  })
  .refine((d) => !DONATION_METHODS_WITH_TRX.includes(d.method) || !!d.reference, {
    message: 'bKash and Nagad need the TrxID',
    path: ['reference'],
  })
  // A bKash/Nagad TrxID as fees keeps it (6–20 letters and digits, no hyphen), so the same
  // transaction compares equal in both modules (MD-26).
  .transform((d, ctx) => {
    if (!DONATION_METHODS_WITH_TRX.includes(d.method) || !d.reference) return d;
    const reference = normalizeTrxId(d.reference);
    if (!reference) {
      ctx.addIssue({
        code: 'custom',
        message: 'A TrxID is 6–20 letters and digits',
        path: ['reference'],
      });
      return z.NEVER;
    }
    return { ...d, reference };
  });
export type CreateDonationInput = z.input<typeof createDonationSchema>;

export const donationVoidSchema = z.object({ reason: reasonSchema });
/** GET /donations/receipts: one day's donations, newest first, a page at a time (nit 10). */
export const donationReceiptsQuerySchema = z.object({
  date: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export interface DonationVoidView {
  at: string;
  reason: string;
  by: PersonRef;
}

export interface DonationReceipt {
  id: string;
  /** `Z-2026-000012` (ASCII: an identifier). */
  receiptNumber: string;
  status: DonationEntryStatus;
  void: DonationVoidView | null;
  fund: DonationFundRef;
  /** null: anonymous. The receipt never shows a phone (MD-9). */
  donor: { id: string; name: string } | null;
  amountPaisa: number;
  method: DonationMethod;
  reference: string | null;
  note: string | null;
  receivedOn: IsoDate;
  createdAt: string;
  institute: { name: string };
  collectedBy: PersonRef;
  /** Monthly chanda (build program item 6): the pledge and the months this pays. */
  chanda: { pledgeId: string; months: { month: string; amountPaisa: number }[] } | null;
  /**
   * The paper receipt book's leaf it was written on (build program item 6): a reference printed
   * on the receipt (ASCII), never the receipt number.
   */
  paperLeaf: { bookId: string; bookNo: string; leafNo: number; paperDate: IsoDate | null } | null;
  /** A retried request answered with the receipt it already made. */
  replayed?: boolean;
}

export interface DonationReceiptsPage {
  items: DonationSummary[];
  page: number;
  pageSize: number;
  /** All the day's donations (every page). */
  total: number;
}

export interface DonationSummary {
  id: string;
  receiptNumber: string;
  status: DonationEntryStatus;
  fund: { id: string; nameBn: string; nameEn: string | null };
  donorName: string | null;
  amountPaisa: number;
  method: DonationMethod;
  receivedOn: IsoDate;
}

// ─────────────────────────── Disbursements and transfers ───────────────────────────

/**
 * POST /donations/disbursements (OWNER/ADMIN). A restricted fund's disbursement names its
 * beneficiary (a student, or a typed name: MD-12); never both.
 */
export const createDisbursementSchema = z
  .object({
    fundId: uuidSchema,
    amountPaisa: amountSchema,
    purpose: name(200),
    studentId: uuidSchema.nullable().optional(),
    beneficiaryName: optionalName(120),
    note: optionalText(300),
    clientRequestId: uuidSchema,
  })
  .refine((d) => !(d.studentId && d.beneficiaryName), {
    message: 'Choose a student or type a name, not both',
    path: ['beneficiaryName'],
  });
export type CreateDisbursementInput = z.input<typeof createDisbursementSchema>;

/** POST /donations/transfers (OWNER/ADMIN). Never out of a restricted fund (the database too). */
export const createTransferSchema = z
  .object({
    fromFundId: uuidSchema,
    toFundId: uuidSchema,
    amountPaisa: amountSchema,
    reason: reasonSchema,
    clientRequestId: uuidSchema,
  })
  .refine((t) => t.fromFundId !== t.toFundId, {
    message: 'Choose two different funds',
    path: ['toFundId'],
  });
export type CreateTransferInput = z.input<typeof createTransferSchema>;

export interface FundDisbursementView {
  id: string;
  fund: DonationFundRef;
  amountPaisa: number;
  paidOn: IsoDate;
  purpose: string;
  /** A student of the institute, or a typed name, or nobody (unrestricted funds only). */
  beneficiary: { studentId: string | null; studentCode: string | null; name: string } | null;
  note: string | null;
  status: DonationEntryStatus;
  void: DonationVoidView | null;
  recordedBy: PersonRef;
  replayed?: boolean;
}

export interface FundTransferView {
  id: string;
  from: DonationFundRef;
  to: DonationFundRef;
  amountPaisa: number;
  transferredOn: IsoDate;
  reason: string;
  status: DonationEntryStatus;
  void: DonationVoidView | null;
  recordedBy: PersonRef;
  replayed?: boolean;
}

// ─────────────────────────── Reports ───────────────────────────

export const fundStatementQuerySchema = z
  .object({
    from: isoDateSchema,
    to: isoDateSchema,
    /** The CSV's language (headers, fund and method names). */
    locale: z.enum(['bn', 'en']).default('bn'),
  })
  .refine((q) => q.from <= q.to, { message: 'From must not be after to', path: ['to'] })
  // At most 366 days in one statement (MD-28): a longer period is asked a year at a time.
  .refine((q) => q.from > q.to || statementRangeOk(q.from, q.to), {
    message: 'A statement covers at most 366 days',
    path: ['to'],
  });

export const DONATION_STATEMENT_KINDS = [
  'DONATION',
  'DISBURSEMENT',
  'TRANSFER_IN',
  'TRANSFER_OUT',
] as const;
export type DonationStatementKind = (typeof DONATION_STATEMENT_KINDS)[number];

export interface FundStatementEntry {
  kind: DonationStatementKind;
  id: string;
  date: IsoDate;
  /** What it is: the receipt number, the purpose, or the other fund's name (bn). */
  label: string;
  /** Who: the donor, the beneficiary, or the other fund. */
  party: string | null;
  /** Always positive; `signedPaisa` is + for money in, − for money out. */
  amountPaisa: number;
  signedPaisa: number;
  status: DonationEntryStatus;
  voidReason: string | null;
  /**
   * The void of an entry, on the day the void was made (`signedPaisa` the other way). The entry
   * itself stays on its own day and counts there (review round 1 of #54).
   */
  reversal: boolean;
}

/**
 * GET /donations/funds/:id/statement: the opening balance (everything dated before `from`, less
 * the voids made before it), every entry of the period on its day and every void made in it on
 * the void's day (a reversal line), and the closing balance. A day once closed never changes.
 */
export interface FundStatement {
  fund: DonationFundRef;
  from: IsoDate;
  to: IsoDate;
  openingPaisa: number;
  inPaisa: number;
  outPaisa: number;
  closingPaisa: number;
  entries: FundStatementEntry[];
}

export const donationClosingQuerySchema = z.object({
  date: isoDateSchema.optional(),
  collectorId: uuidSchema.optional(),
});

export interface DonationClosingCollector {
  collector: PersonRef;
  /** Donations recorded that day, void ones included (a void counts on the day it is made). */
  collected: { count: number; amountPaisa: number };
  /** Voids made that day of this collector's donations (of any day). */
  voided: { id: string; receiptNumber: string; amountPaisa: number; reason: string }[];
  byMethod: { method: DonationMethod; count: number; amountPaisa: number }[];
  byFund: { fundId: string; nameBn: string; nameEn: string | null; amountPaisa: number }[];
  netPaisa: number;
  /** Cash recorded − cash voided that day. */
  cashInHandPaisa: number;
}

/** GET /donations/closing: one day per collector (an accountant sees their own only). */
export interface DonationClosing {
  date: IsoDate;
  collectors: DonationClosingCollector[];
  total: { collectedPaisa: number; voidedPaisa: number; netPaisa: number; cashInHandPaisa: number };
}
