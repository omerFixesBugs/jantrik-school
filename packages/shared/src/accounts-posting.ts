import { z } from 'zod';
import type { LineDraft } from './accounts.js';
import type { IsoDate } from './dates.js';

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting). Each money event has a source key (`fee-payment:<id>`, …); it is
 * posted once (the key is unique on the voucher and on its posting row).
 */

/** The money events, by source. A void's key names the original's id. */
export const POSTING_SOURCES = [
  'fee-payment',
  'fee-payment-void',
  'donation',
  'donation-void',
  'donation-disbursement',
  'donation-disbursement-void',
  'donation-transfer',
  'donation-transfer-void',
] as const;
export type PostingSource = (typeof POSTING_SOURCES)[number];

export const postingKey = (source: PostingSource, id: string): string => `${source}:${id}`;

const KEY = /^([a-z][a-z-]{1,39}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function parsePostingKey(key: string): { source: PostingSource; id: string } | null {
  const m = KEY.exec(key);
  if (!m || !(POSTING_SOURCES as readonly string[]).includes(m[1]!)) return null;
  return { source: m[1] as PostingSource, id: m[2]! };
}

/** A void's key, and the original's key from a void's. */
export const isVoidSource = (s: PostingSource): boolean => s.endsWith('-void');
export const originalSource = (s: PostingSource): PostingSource =>
  (isVoidSource(s) ? s.slice(0, -'-void'.length) : s) as PostingSource;

export const POSTING_STATUSES = ['POSTED', 'SKIPPED', 'HELD'] as const;
export type PostingStatus = (typeof POSTING_STATUSES)[number];

/**
 * Why an event waits (HELD, tried again at every run): its day is on or before the lock date; a
 * fund's money would go below zero; a mapped account or fund is closed or of the wrong kind;
 * anything else (logged). A void of an event not yet posted skips both (SKIPPED, VOIDED).
 */
export const HELD_REASONS = [
  'LOCKED',
  'FUND_BALANCE_LOW',
  'MAPPING',
  'ERROR',
] as const;
export type HeldReason = (typeof HELD_REASONS)[number];

/** Why an event is not in the books (SKIPPED, final): voided before it was posted; before the start. */
export const SKIPPED_REASONS = ['VOIDED', 'BEFORE_START'] as const;
export type SkippedReason = (typeof SKIPPED_REASONS)[number];

/** The payment methods of fees and donations together. */
export const POSTING_METHODS = [
  'CASH',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CARD',
  'OTHER_ONLINE',
  'BANK',
  'OTHER',
] as const;
export type PostingMethod = (typeof POSTING_METHODS)[number];

/** The default cash or bank account of each method (system keys of the default chart). */
export const DEFAULT_METHOD_ACCOUNT: Record<PostingMethod, 'CASH' | 'BANK' | 'MOBILE'> = {
  CASH: 'CASH',
  OTHER: 'CASH',
  BKASH: 'MOBILE',
  NAGAD: 'MOBILE',
  ROCKET: 'MOBILE',
  CARD: 'BANK',
  OTHER_ONLINE: 'BANK',
  BANK: 'BANK',
};

/** The default income account of a donation fund, by its kind. */
export function defaultDonationIncome(
  kind: string,
): 'DONATION_ZAKAT' | 'DONATION_LILLAH' | 'DONATION_GENERAL' {
  if (kind === 'ZAKAT') return 'DONATION_ZAKAT';
  if (kind === 'LILLAH') return 'DONATION_LILLAH';
  return 'DONATION_GENERAL';
}

/** The other defaults: fee heads, fines and a donation fund's disbursements. */
export const DEFAULT_POSTING_ACCOUNTS = {
  feeHead: 'FEE_INCOME',
  fines: 'FINE_INCOME',
  payout: 'HELP_PAID',
} as const;

/** One part of a receipt: an income account in a fund. */
export interface ReceiptPart {
  accountId: string;
  fundId: string;
  amountPaisa: number;
}

/**
 * A receipt's lines: in each fund, the money account debited with the fund's total and each
 * income account credited (parts of one account and fund added together). Balanced in every fund.
 */
export function receiptLines(moneyAccountId: string, parts: readonly ReceiptPart[]): LineDraft[] {
  const credits = new Map<string, ReceiptPart>();
  const funds = new Map<string, number>();
  for (const p of parts) {
    if (p.amountPaisa <= 0) continue;
    const key = `${p.fundId}|${p.accountId}`;
    const c = credits.get(key);
    credits.set(key, { ...p, amountPaisa: (c?.amountPaisa ?? 0) + p.amountPaisa });
    funds.set(p.fundId, (funds.get(p.fundId) ?? 0) + p.amountPaisa);
  }
  const lines: LineDraft[] = [];
  for (const [fundId, amountPaisa] of funds) {
    lines.push({ accountId: moneyAccountId, fundId, side: 'DEBIT', amountPaisa });
    for (const c of credits.values()) {
      if (c.fundId === fundId) {
        lines.push({ accountId: c.accountId, fundId, side: 'CREDIT', amountPaisa: c.amountPaisa });
      }
    }
  }
  return lines;
}

/** A reversal's lines: the same lines with every side swapped. */
export function reversedLines<T extends LineDraft>(lines: readonly T[]): T[] {
  return lines.map((l) => ({ ...l, side: l.side === 'DEBIT' ? 'CREDIT' : 'DEBIT' }));
}

// ───────────────────────────── API ─────────────────────────────

/** An event that waits (HELD), as the banner and the setup list show it. */
export interface HeldPostingView {
  sourceKey: string;
  source: PostingSource;
  sourceId: string;
  eventDay: IsoDate;
  amountPaisa: number;
  reason: HeldReason;
}

/** `GET /accounts/postings`: what is not in the books yet. */
export interface PostingStatusView {
  /** Money events seen in the sources and not yet tried. */
  waiting: number;
  /** Events tried and held, newest first (at most 50; `heldCount` is all of them). */
  held: HeldPostingView[];
  heldCount: number;
}

/** `POST /accounts/postings/sync`: one run's result, then the status after it. */
export interface PostingRunView extends PostingStatusView {
  posted: number;
  skipped: number;
  newlyHeld: number;
}

export interface MethodMapView {
  method: PostingMethod;
  accountId: string;
  isDefault: boolean;
}

export interface FeeHeadMapView {
  feeHeadId: string;
  nameBn: string;
  nameEn: string;
  isActive: boolean;
  accountId: string;
  fundId: string;
  isDefault: boolean;
}

export interface DonationFundMapView {
  donationFundId: string;
  nameBn: string;
  nameEn: string | null;
  kind: string;
  restricted: boolean;
  isActive: boolean;
  accountId: string;
  payoutAccountId: string;
  /** Its fund in the books; null until linked (a new fund of its name at its first posting). */
  fundId: string | null;
  isDefault: boolean;
}

/** `GET /accounts/postings/maps`: where every source's money goes (a default where no row is). */
export interface PostingMapsView {
  methods: MethodMapView[];
  fines: { accountId: string; fundId: string; isDefault: boolean };
  feeHeads: FeeHeadMapView[];
  donationFunds: DonationFundMapView[];
}

const id = z.uuid().transform((v) => v.toLowerCase());

/** `PUT /accounts/postings/maps` (OWNER/ADMIN): one map; it applies to events posted from then on. */
export const postingMapSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('FEE_HEAD'),
    feeHeadId: id,
    accountId: id,
    fundId: id,
  }),
  z.object({ kind: z.literal('FEE_FINES'), accountId: id, fundId: id }),
  z.object({ kind: z.literal('METHOD'), method: z.enum(POSTING_METHODS), accountId: id }),
  z.object({
    kind: z.literal('DONATION_FUND'),
    donationFundId: id,
    accountId: id,
    payoutAccountId: id,
    /** Only before the link exists (it never changes after). */
    fundId: id.optional(),
  }),
]);
export type PostingMapInput = z.input<typeof postingMapSchema>;
