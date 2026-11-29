/**
 * Donations (madrasa pack 2a, docs/donations.md): lillah, zakat and other donation funds, kept
 * apart from fees. Rules shared by the API, the web app, the seed and the tests. Money is integer
 * paisa. The database enforces fund separation itself (the triggers of migration
 * 20261129130100_donations); these functions only mirror its rules for screens and tests.
 */
import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';
import { daysBetween } from './fees.js';

export const DONATION_FUND_KINDS = [
  'ZAKAT',
  'LILLAH',
  'SADAQAH',
  'GENERAL',
  'CONSTRUCTION',
  'HIDES',
  'OTHER',
] as const;
export type DonationFundKind = (typeof DONATION_FUND_KINDS)[number];

/** Kinds that are always restricted (MD-4; the CHECK `donation_funds_restricted_kinds`). */
const ALWAYS_RESTRICTED: readonly DonationFundKind[] = ['ZAKAT', 'LILLAH'];
export function mustBeRestricted(kind: DonationFundKind): boolean {
  return ALWAYS_RESTRICTED.includes(kind);
}

export const DONATION_METHODS = ['CASH', 'BKASH', 'NAGAD', 'BANK', 'OTHER'] as const;
export type DonationMethod = (typeof DONATION_METHODS)[number];
/** Methods whose donation names its transaction ID (counted once among live donations, MD-17). */
export const DONATION_METHODS_WITH_TRX: readonly DonationMethod[] = ['BKASH', 'NAGAD'];

export const DONATION_ENTRY_STATUSES = ['ACTIVE', 'VOID'] as const;
export type DonationEntryStatus = (typeof DONATION_ENTRY_STATUSES)[number];

/** One donation, disbursement or transfer: at most ৳1 crore (as a fee payment). */
export const MAX_DONATION_PAISA = 1_000_000_000;

/** The usual funds (MD-5), made by "create the usual funds" when missing (by prefix). */
export const DEFAULT_DONATION_FUNDS: readonly {
  kind: DonationFundKind;
  nameBn: string;
  nameEn: string;
  receiptPrefix: string;
  restricted: boolean;
  sortOrder: number;
}[] = [
  {
    kind: 'ZAKAT',
    nameBn: 'যাকাত তহবিল',
    nameEn: 'Zakat fund',
    receiptPrefix: 'Z',
    restricted: true,
    sortOrder: 1,
  },
  {
    kind: 'LILLAH',
    nameBn: 'লিল্লাহ তহবিল',
    nameEn: 'Lillah fund',
    receiptPrefix: 'L',
    restricted: true,
    sortOrder: 2,
  },
  {
    kind: 'GENERAL',
    nameBn: 'সাধারণ দান',
    nameEn: 'General donations',
    receiptPrefix: 'G',
    restricted: false,
    sortOrder: 3,
  },
];

/** Money may leave a fund by transfer only when it is active and unrestricted. */
export function canTransferFrom(fund: { restricted: boolean; isActive: boolean }): boolean {
  return fund.isActive && !fund.restricted;
}

// ─────────────────────────── Identifiers ───────────────────────────

/** A donation receipt number: the fund's prefix, the year and the sequence: `Z-2026-000012`. */
export function donationReceiptNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
}

const RECEIPT_PREFIX = /^[A-Z]{1,4}$/;
/** A fund's receipt prefix as typed → 1–4 capital ASCII letters, or null. */
export function normalizeReceiptPrefix(input: string): string | null {
  const prefix = input.trim().toUpperCase();
  return RECEIPT_PREFIX.test(prefix) ? prefix : null;
}

const REFERENCE = /^[A-Z0-9-]{3,30}$/;
/**
 * A transaction ID, cheque number or bank reference as typed → upper-case ASCII letters, digits
 * and hyphens (a slash becomes a hyphen), without spaces; Bangla digits accepted; or null.
 */
export function normalizeDonationReference(input: string): string | null {
  const ref = toAsciiDigits(input).replace(/\s+/g, '').replace(/\//g, '-').toUpperCase();
  return REFERENCE.test(ref) ? ref : null;
}

/**
 * Characters a name, purpose or note never holds (the database refuses the same set,
 * donation_text_hidden): controls, line and paragraph separators, and every format character
 * (Cf: bidi marks and overrides, zero-width space, word joiner, soft hyphen, the byte order mark,
 * …), as 1a's Arabic-name rule. Bangla's zero-width non-joiner and joiner (U+200C, U+200D) are
 * allowed: conjuncts such as র\u200D্যা need them.
 */
const UNSAFE_TEXT = /[\p{Cc}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|(?![\u200C\u200D])\p{Cf}/u;
export function hasUnsafeText(value: string): boolean {
  return UNSAFE_TEXT.test(value);
}

/**
 * A name (of a fund, donor or beneficiary, or a purpose) has a letter or a decimal digit: a
 * fraction alone (½) is not a name, as the database also refuses (review round 2 of #54).
 */
const LETTER_OR_DIGIT = /[\p{L}\p{Nd}]/u;
export function hasLetterOrDigit(value: string): boolean {
  return LETTER_OR_DIGIT.test(value);
}

// ─────────────────────────── Statements ───────────────────────────

/** A statement covers at most 366 days (MD-28): `to` at most 365 days after `from`. */
export const MAX_STATEMENT_SPAN_DAYS = 365;

/** Whether a statement period is in order and at most 366 days long (the API refuses others). */
export function statementRangeOk(from: IsoDate, to: IsoDate): boolean {
  return from <= to && daysBetween(from, to) <= MAX_STATEMENT_SPAN_DAYS;
}

/**
 * What a statement screen's two date fields may hold, given the other one and today (review
 * round 2 of #54): `from` from 365 days before `to` up to `to`; `to` from `from` up to the
 * earlier of today and 365 days after `from`.
 */
export function statementBounds(input: { from: IsoDate; to: IsoDate; today: IsoDate }): {
  fromMin: IsoDate;
  fromMax: IsoDate;
  toMin: IsoDate;
  toMax: IsoDate;
} {
  const latest = addDays(input.from, MAX_STATEMENT_SPAN_DAYS);
  return {
    fromMin: addDays(input.to, -MAX_STATEMENT_SPAN_DAYS),
    fromMax: input.to,
    toMin: input.from,
    toMax: latest < input.today ? latest : input.today,
  };
}

/** A page of a list: the first and last row it shows (1-based; 0 when empty) and its neighbours. */
export function pageSpan(input: { page: number; pageSize: number; total: number }): {
  first: number;
  last: number;
  hasPrevious: boolean;
  hasNext: boolean;
} {
  const first = input.total === 0 ? 0 : (input.page - 1) * input.pageSize + 1;
  const last = Math.min(input.page * input.pageSize, input.total);
  return { first, last, hasPrevious: input.page > 1, hasNext: last < input.total };
}

// ─────────────────────────── Balances ───────────────────────────

/** A fund's entry, as the balance counts it. */
export type FundEntry =
  | { type: 'DONATION'; fundId: string; amountPaisa: number; status: DonationEntryStatus }
  | { type: 'DISBURSEMENT'; fundId: string; amountPaisa: number; status: DonationEntryStatus }
  | {
      type: 'TRANSFER';
      fromFundId: string;
      toFundId: string;
      amountPaisa: number;
      status: DonationEntryStatus;
    };

/**
 * A fund's balance: live donations − live disbursements + live transfers in − live transfers out
 * (the SQL function `donation_fund_balance`, MD-22; voids never count).
 */
export function fundBalance(fundId: string, entries: readonly FundEntry[]): number {
  let balance = 0;
  for (const e of entries) {
    if (e.status !== 'ACTIVE') continue;
    if (e.type === 'TRANSFER') {
      if (e.toFundId === fundId) balance += e.amountPaisa;
      if (e.fromFundId === fundId) balance -= e.amountPaisa;
    } else if (e.fundId === fundId) {
      balance += e.type === 'DONATION' ? e.amountPaisa : -e.amountPaisa;
    }
  }
  return balance;
}
