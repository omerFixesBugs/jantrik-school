/**
 * Monthly chanda and paper receipt books (build program item 6, docs/donations.md → Monthly
 * chanda): request schemas and response shapes. Money is integer paisa, months `YYYY-MM`, dates
 * `YYYY-MM-DD`. The rules themselves live in chanda.ts.
 */
import { z } from 'zod';
import type { PersonRef } from './attendance.js';
import {
  BATCH_MAX_RECEIPTS,
  BOOK_MAX_LEAVES,
  REPORT_MAX_MONTHS,
  normalizeBookNo,
  reportRangeMonths,
  type Month,
  type PledgeDues,
  type PledgeMonthLine,
  type PledgeStatus,
} from './chanda.js';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import {
  MAX_DONATION_PAISA,
  hasLetterOrDigit,
  hasUnsafeText,
  type DonationEntryStatus,
} from './donations.js';
import {
  donorSchema,
  leafNoSchema,
  type DonationFundRef,
  type DonationReceipt,
} from './donations-api.js';

const safe = { message: 'Invisible or control characters are not allowed' };
const visible = { message: 'A name needs a letter or a digit' };
const uuidSchema = z.uuid().transform((v) => v.toLowerCase());
const amountSchema = z.number().int().min(1).max(MAX_DONATION_PAISA);
/** A calendar month, `YYYY-MM`. */
export const chandaMonthSchema = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'A month is YYYY-MM, 2000 to 2099');
const nameSchema = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(1)
    .max(max)
    .refine(hasLetterOrDigit, visible);
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const reasonSchema = z
  .string()
  .refine((v) => !hasUnsafeText(v), safe)
  .trim()
  .min(3)
  .max(500);

// ─────────────────────────── Collectors ───────────────────────────

/**
 * POST /donations/collectors (OWNER/ADMIN): a staff member of the institute (`userId`), or a named
 * person without an account (`name` only, DC-3). Exactly one.
 */
export const createCollectorSchema = z
  .object({
    userId: uuidSchema.nullable().optional(),
    name: nameSchema(120).nullable().optional(),
  })
  .refine((c) => !!c.userId !== !!c.name, {
    message: 'Choose a staff member or type a name, not both',
    path: ['name'],
  });
export type CreateCollectorInput = z.input<typeof createCollectorSchema>;

/** PATCH /donations/collectors/:id (OWNER/ADMIN): a named person's name; active or not. */
export const updateCollectorSchema = z.object({
  name: nameSchema(120).optional(),
  isActive: z.boolean().optional(),
});

/** A collector as lists show them: a staff member's institute name, or the typed name. */
export interface CollectorRef {
  id: string;
  /** The staff member's name (English or as typed), or the named person's. */
  name: string;
  /** The staff member's Bangla name, if any. */
  nameBn: string | null;
  isActive: boolean;
}

export interface CollectorView extends CollectorRef {
  kind: 'STAFF' | 'NAMED';
  userId: string | null;
  /** Pledges they collect (live, not ended) and books they hold now. */
  pledges: number;
  booksHeld: number;
}

// ─────────────────────────── Pledges ───────────────────────────

/**
 * POST /donations/pledges (OWNER/ADMIN): a regular donor's monthly chanda: an existing donor or a
 * new one, the fund, the amount a month, the first month and optionally the last, a collector.
 */
export const createPledgeSchema = z
  .object({
    donorId: uuidSchema.nullable().optional(),
    newDonor: donorSchema.nullable().optional(),
    fundId: uuidSchema,
    amountPaisa: amountSchema,
    firstMonth: chandaMonthSchema,
    lastMonth: chandaMonthSchema.nullable().optional(),
    collectorId: uuidSchema.nullable().optional(),
    note: optionalText(300),
    clientRequestId: uuidSchema,
  })
  .refine((p) => !!p.donorId !== !!p.newDonor, {
    message: 'Choose a donor or add a new one',
    path: ['donorId'],
  })
  .refine((p) => !p.lastMonth || p.lastMonth >= p.firstMonth, {
    message: 'The last month is not before the first',
    path: ['lastMonth'],
  });
export type CreatePledgeInput = z.input<typeof createPledgeSchema>;

/** PATCH /donations/pledges/:id (OWNER/ADMIN): the collector and the note. */
export const updatePledgeSchema = z.object({
  collectorId: uuidSchema.nullable().optional(),
  note: optionalText(300),
});

/**
 * POST /donations/pledges/:id/terms (OWNER/ADMIN): from a month on (DC-7), a new amount (also to
 * resume a paused pledge) or a pause.
 */
export const pledgeTermSchema = z
  .object({
    kind: z.enum(['AMOUNT', 'PAUSE']),
    fromMonth: chandaMonthSchema,
    /** With AMOUNT only. */
    amountPaisa: amountSchema.optional(),
    clientRequestId: uuidSchema,
  })
  .refine((t) => (t.kind === 'AMOUNT') === (t.amountPaisa !== undefined), {
    message: 'An amount comes with AMOUNT only',
    path: ['amountPaisa'],
  });
export type PledgeTermRequest = z.input<typeof pledgeTermSchema>;

/**
 * POST /donations/pledges/:id/end (OWNER/ADMIN): the last month it asks for (DC-8), or `null` to
 * open it again.
 */
export const endPledgeSchema = z.object({
  lastMonth: chandaMonthSchema.nullable(),
  clientRequestId: uuidSchema,
});

export const pledgesQuerySchema = z.object({
  donorId: uuidSchema.optional(),
  collectorId: uuidSchema.optional(),
  fundId: uuidSchema.optional(),
});

export interface PledgeTermView {
  version: number;
  fromMonth: Month;
  /** null: paused from that month. */
  amountPaisa: number | null;
  createdAt: string;
  createdBy: PersonRef;
}

/** A donor as chanda lists show them: the phone masked for an accountant (MD-25). */
export interface ChandaDonorRef {
  id: string;
  name: string;
  phone: string | null;
}

export interface PledgeView {
  id: string;
  donor: ChandaDonorRef;
  fund: DonationFundRef;
  collector: CollectorRef | null;
  firstMonth: Month;
  lastMonth: Month | null;
  status: PledgeStatus;
  /** The amount in force this month (or the first month's); null while paused. */
  amountPaisa: number | null;
  /** OWNER/ADMIN only; null for an accountant (MD-25, DC-18). */
  note: string | null;
  terms: PledgeTermView[];
  /** As of the current month (DC-10). */
  dues: PledgeDues;
}

/** GET /donations/pledges. */
export interface PledgesResponse {
  today: IsoDate;
  currentMonth: Month;
  pledges: PledgeView[];
}

export interface PledgeMonthPayment {
  donationId: string;
  receiptNumber: string;
  amountPaisa: number;
  receivedOn: IsoDate;
}

/** GET /donations/pledges/:id: the pledge with every month from its first to its horizon. */
export interface PledgeDetail extends PledgeView {
  today: IsoDate;
  currentMonth: Month;
  months: (PledgeMonthLine & { payments: PledgeMonthPayment[] })[];
  /** The most one payment can take now (up to the end, at most 12 months ahead). */
  maxPaymentPaisa: number;
  /** The earliest month an end may name (DC-8). */
  endMin: Month;
}

// ─────────────────────────── The month's list ───────────────────────────

/**
 * GET /donations/chanda/month: one month's regular donors (optionally a collector or fund); the
 * month 24 back to 12 ahead of the current one (DC-21: 422 CHANDA_MONTH_RANGE otherwise).
 */
export const chandaMonthQuerySchema = z.object({
  month: chandaMonthSchema.optional(),
  collectorId: uuidSchema.optional(),
  fundId: uuidSchema.optional(),
  /** The CSV's language. */
  locale: z.enum(['bn', 'en']).default('bn'),
});

export interface ChandaMonthTotals {
  monthAmountPaisa: number;
  monthPaidPaisa: number;
  monthRemainingPaisa: number;
  earlierDuesPaisa: number;
  toCollectPaisa: number;
}

export interface ChandaMonthRow extends ChandaMonthTotals {
  pledgeId: string;
  donor: ChandaDonorRef;
  fund: { id: string; nameBn: string; nameEn: string | null };
  collector: CollectorRef | null;
  status: PledgeStatus;
}

export interface ChandaMonthList {
  month: Month;
  currentMonth: Month;
  today: IsoDate;
  institute: { name: string };
  rows: ChandaMonthRow[];
  totals: ChandaMonthTotals;
}

// ─────────────────────────── Receipts printed together ───────────────────────────

/**
 * GET /donations/receipts/batch: recorded receipts only (DC-16): a selection (`ids`, comma
 * separated), or a day's (`date`), optionally of who recorded them or of a field collector.
 */
export const receiptBatchQuerySchema = z
  .object({
    ids: z
      .string()
      .transform((v) => v.split(',').filter(Boolean))
      .pipe(z.array(uuidSchema).min(1).max(BATCH_MAX_RECEIPTS))
      .optional(),
    date: isoDateSchema.optional(),
    recordedById: uuidSchema.optional(),
    collectorId: uuidSchema.optional(),
  })
  .refine((q) => !!q.ids !== !!q.date, {
    message: 'Choose receipts, or a day',
    path: ['date'],
  });

/** GET /donations/receipts/batch: at most BATCH_MAX_RECEIPTS, in receipt order. */
export interface ReceiptBatch {
  receipts: DonationReceipt[];
  /** How many matched (more than shown when over the limit). */
  total: number;
}

// ─────────────────────────── Paper receipt books ───────────────────────────

const bookNoSchema = z.string().transform((value, ctx) => {
  const no = normalizeBookNo(value);
  if (!no) {
    ctx.addIssue({ code: 'custom', message: 'A book number is letters, digits and hyphens' });
    return z.NEVER;
  }
  return no;
});

/** POST /donations/books (OWNER/ADMIN): a printed book of leaves, for one fund or any (DC-12). */
export const receiptBookSchema = z
  .object({
    bookNo: bookNoSchema,
    firstLeaf: leafNoSchema,
    lastLeaf: leafNoSchema,
    fundId: uuidSchema.nullable().optional(),
    note: optionalText(300),
  })
  .refine((b) => b.lastLeaf >= b.firstLeaf, {
    message: 'The last leaf is not before the first',
    path: ['lastLeaf'],
  })
  .refine((b) => b.lastLeaf - b.firstLeaf < BOOK_MAX_LEAVES, {
    message: `A book holds at most ${BOOK_MAX_LEAVES} leaves`,
    path: ['lastLeaf'],
  });
export type ReceiptBookInput = z.input<typeof receiptBookSchema>;

/** POST /donations/books/:id/issue (OWNER/ADMIN): idempotent per clientRequestId (DC-23). */
export const bookIssueSchema = z.object({ collectorId: uuidSchema, clientRequestId: uuidSchema });
/** POST /donations/books/:id/return (OWNER/ADMIN): idempotent per clientRequestId (DC-23). */
export const bookReturnSchema = z.object({
  note: optionalText(300),
  clientRequestId: uuidSchema,
});
/** POST /donations/books/:id/leaves (OWNER/ADMIN): a spoiled or cancelled leaf (DC-14). */
export const leafCancelSchema = z.object({ leafNo: leafNoSchema, reason: reasonSchema });
export const booksQuerySchema = z.object({
  collectorId: uuidSchema.optional(),
});

export const BOOK_STATES = ['IN_STOCK', 'ISSUED', 'RETURNED'] as const;
export type BookState = (typeof BOOK_STATES)[number];

export interface BookIssueView {
  id: string;
  collector: CollectorRef;
  issuedOn: IsoDate;
  issuedBy: PersonRef;
  returnedOn: IsoDate | null;
  returnedBy: PersonRef | null;
  note: string | null;
}

export interface ReceiptBookView {
  id: string;
  bookNo: string;
  firstLeaf: number;
  lastLeaf: number;
  fund: { id: string; nameBn: string; nameEn: string | null } | null;
  note: string | null;
  state: BookState;
  /** The open issue, else the last one. */
  issue: BookIssueView | null;
  counts: { used: number; cancelled: number; unused: number };
}

export interface BookLeafView {
  leafNo: number;
  status: 'USED' | 'CANCELLED';
  donation: {
    id: string;
    receiptNumber: string;
    amountPaisa: number;
    status: DonationEntryStatus;
    receivedOn: IsoDate;
    donorName: string | null;
  } | null;
  reason: string | null;
  paperDate: IsoDate | null;
  recordedBy: PersonRef;
  createdAt: string;
}

/** GET /donations/books/:id: the book's reconciliation. */
export interface ReceiptBookDetail extends ReceiptBookView {
  issues: BookIssueView[];
  leaves: BookLeafView[];
  unusedRanges: [number, number][];
  /** Money recorded on its leaves: live donations, and void ones apart. */
  money: { liveCount: number; livePaisa: number; voidCount: number; voidPaisa: number };
  /**
   * Other books with some of its leaf numbers (DC-29): a warning only ("if your books share one
   * numbering, check this"), never a refusal; by book number.
   */
  overlaps: { id: string; bookNo: string; firstLeaf: number; lastLeaf: number }[];
}

// ─────────────────────────── The donor-wise report ───────────────────────────

/** GET /donations/reports/donors: months `from`…`to` (at most 12), one donor or all, a fund. */
export const donorReportQuerySchema = z
  .object({
    from: chandaMonthSchema,
    to: chandaMonthSchema,
    donorId: uuidSchema.optional(),
    fundId: uuidSchema.optional(),
    locale: z.enum(['bn', 'en']).default('bn'),
  })
  .refine((q) => q.from <= q.to, { message: 'From must not be after to', path: ['to'] })
  .refine((q) => q.from > q.to || reportRangeMonths(q.from, q.to) <= REPORT_MAX_MONTHS, {
    message: `A report covers at most ${REPORT_MAX_MONTHS} months`,
    path: ['to'],
  });

export interface DonorReportPledge {
  /** What the pledge's months in the period (up to the current month) asked. */
  askedPaisa: number;
  paidPaisa: number;
  duesPaisa: number;
}

export interface DonorReportRow {
  donor: ChandaDonorRef;
  fund: { id: string; nameBn: string; nameEn: string | null };
  /** Live donations by the month they were recorded, one figure per report month. */
  byMonth: number[];
  givenPaisa: number;
  /** null: no pledge of this donor to this fund. */
  pledge: DonorReportPledge | null;
  /** The fund is closed: its pledge's dues cannot be collected and stay outside the totals' dues. */
  fundClosed: boolean;
}

export interface DonorReport {
  from: Month;
  to: Month;
  months: Month[];
  currentMonth: Month;
  institute: { name: string };
  rows: DonorReportRow[];
  /** `duesPaisa`: open funds only; `closedDuesPaisa`: closed funds' dues, apart (DC-33). */
  totals: { byMonth: number[]; givenPaisa: number; closedDuesPaisa: number } & DonorReportPledge;
}
