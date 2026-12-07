import type { LineDraft } from './accounts.js';
import type { IsoDate } from './dates.js';
import type { FeePaymentChannel, FeePaymentMethod } from './fees.js';

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting). Each money event has a source key (`fee-payment:<id>`, …); it is
 * posted once (the key is unique on the voucher and on its posting row).
 */

/**
 * The money events, by source. A void's key names the original's id. An online fee payment's
 * gateway charge is a voucher of its own (`fee-payment-charge:<payment id>`), written and
 * reversed with its payment's (it has no posting row of its own).
 */
export const POSTING_SOURCES = [
  'fee-payment',
  'fee-payment-void',
  'fee-payment-charge',
  'fee-payment-charge-void',
  'donation',
  'donation-void',
  'donation-disbursement',
  'donation-disbursement-void',
  'donation-transfer',
  'donation-transfer-void',
  // Payroll (4c): a payslip's accrual journal, a payout (of a payslip or an advance), an advance's
  // repayment, and their voids.
  'payroll-payslip',
  'payroll-payslip-void',
  'payroll-payout',
  'payroll-payout-void',
  'payroll-repayment',
  'payroll-repayment-void',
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
 * Why an event waits (HELD, tried again nightly, on "Post now" and after a hand-made change to the
 * books): its day is on or before the lock date; a fund's money would go below zero; a cash or
 * bank account would go below zero on some day (3a's AC-27; a bank account may be allowed an
 * overdraft); money would leave a restricted fund (a void after the books' start of a transfer
 * into one from before it); a mapped account or fund is closed or of the wrong kind; anything
 * else (logged). A void of an event not yet posted skips both (SKIPPED, VOIDED).
 */
export const HELD_REASONS = [
  'LOCKED',
  'FUND_BALANCE_LOW',
  'BOOK_LOW',
  'RESTRICTED',
  'MAPPING',
  'ERROR',
] as const;
export type HeldReason = (typeof HELD_REASONS)[number];

/** Why an event is not in the books (SKIPPED, final): voided before it was posted; before the start. */
export const SKIPPED_REASONS = ['VOIDED', 'BEFORE_START'] as const;
export type SkippedReason = (typeof SKIPPED_REASONS)[number];

/**
 * The payment methods of fees and donations together, and `GATEWAY`: every fee payment made
 * online through the institute's gateway (SSLCommerz), whatever its instrument (a bKash payment
 * through the gateway reaches the gateway's settlement, not the institute's bKash number).
 */
export const POSTING_METHODS = [
  'CASH',
  'BKASH',
  'NAGAD',
  'ROCKET',
  'CARD',
  'OTHER_ONLINE',
  'BANK',
  'OTHER',
  'GATEWAY',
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
  GATEWAY: 'BANK',
};

/** The map a payment's money follows: its channel's for an online payment, its method's otherwise. */
export function postingMethodOf(
  method: FeePaymentMethod | 'BANK' | 'OTHER',
  channel?: FeePaymentChannel,
): PostingMethod {
  return channel === 'GATEWAY' ? 'GATEWAY' : method;
}

/**
 * The gateway's charge on an online payment: the validated amount less the store amount (what
 * SSLCommerz pays out; the online payments report's "charges"), when both are known, the store
 * amount is not above the validated one, and the charge is less than the payment; 0 otherwise.
 */
export function gatewayChargePaisa(p: {
  amountPaisa: number;
  validatedPaisa: number | null;
  storePaisa: number | null;
}): number {
  if (p.validatedPaisa === null || p.storePaisa === null) return 0;
  const charge = p.validatedPaisa - p.storePaisa;
  return charge > 0 && charge < p.amountPaisa ? charge : 0;
}

/** The default income account of a donation fund, by its kind. */
export function defaultDonationIncome(
  kind: string,
): 'DONATION_ZAKAT' | 'DONATION_LILLAH' | 'DONATION_GENERAL' {
  if (kind === 'ZAKAT') return 'DONATION_ZAKAT';
  if (kind === 'LILLAH') return 'DONATION_LILLAH';
  return 'DONATION_GENERAL';
}

/**
 * The other defaults: fee heads, fines, a donation fund's disbursements and the gateway's charge
 * (other expenses where the institute's chart has no gateway charges account: its books were
 * started before 3b).
 */
export const DEFAULT_POSTING_ACCOUNTS = {
  feeHead: 'FEE_INCOME',
  fines: 'FINE_INCOME',
  payout: 'HELP_PAID',
  gatewayCharges: 'GATEWAY_CHARGES',
  gatewayChargesFallback: 'OTHER_EXPENSE',
} as const;

/**
 * Payroll's default accounts (build program item 4c, system keys of the default chart): each
 * earning's expense (salaries 5001), salaries payable 2002, staff advances 1301 and salary
 * deductions 4302. Books started before 4c have no 2002 or 4302: the maps screen creates or picks
 * them, and until then payroll's events wait (MAPPING).
 */
export const PAYROLL_POSTING_ACCOUNTS = {
  salary: 'SALARY',
  payable: 'SALARIES_PAYABLE',
  advances: 'STAFF_ADVANCES',
  deductions: 'SALARY_DEDUCTIONS',
} as const;

/** The two accounts 4c adds to the default chart, as the maps screen creates them. */
export const DEFAULT_PAYROLL_ACCOUNTS = {
  SALARIES_PAYABLE: {
    code: '2002',
    nameBn: 'প্রদেয় বেতন',
    nameEn: 'Salaries payable',
    kind: 'LIABILITY',
    group: 'PAYABLES',
  },
  SALARY_DEDUCTIONS: {
    code: '4302',
    nameBn: 'বেতন থেকে কর্তন ও জরিমানা',
    nameEn: 'Salary deductions and fines',
    kind: 'INCOME',
    group: 'OTHER_INCOME',
  },
} as const;

/** Payroll's maps of one account each (a component's expense is a map of its own). */
export const PAYROLL_MAP_KINDS = [
  'PAYROLL_PAYABLE',
  'PAYROLL_ADVANCES',
  'PAYROLL_DEDUCTIONS',
] as const;
export type PayrollMapKind = (typeof PAYROLL_MAP_KINDS)[number];

/** The money account a payroll payout or repayment follows (3b's METHOD maps): a cheque is the bank's. */
export function payrollPostingMethod(
  method: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD' | 'CHEQUE',
): PostingMethod {
  return method === 'CHEQUE' ? 'BANK' : method;
}

/** A payslip's accrual journal, in its fund (PB-9), and its recoveries in their advances' funds. */
export interface PayslipJournal {
  /** The fund that pays the payslip. */
  fundId: string;
  /** Each earning line with its expense account (the component's map, salaries by default). */
  earnings: readonly { accountId: string; amountPaisa: number }[];
  payableAccountId: string;
  netPaisa: number;
  /** Staff advances, credited with the payslip's advance recoveries. */
  advancesAccountId: string;
  /** Each advance recovery, in the fund its advance was given from (PB-29). */
  recoveries: readonly { fundId: string; amountPaisa: number }[];
  /** Every other deduction (structure and by hand). */
  deductionsAccountId: string;
  otherDeductionsPaisa: number;
}

/**
 * A payslip's accrual journal (build program item 4c, PB-9): Dr each earning's expense account
 * (one line an account), Cr salaries payable with the net, staff advances with the recoveries and
 * salary deductions with every other deduction; no zero line. A recovery of an advance given from
 * another fund (review round 1 of #84, PB-67) is in that fund: Dr expense, Cr staff advances
 * there, the expense taken from the earnings' accounts in their order (the first earning's
 * account first); the payslip's fund bears the rest. Every fund balances. Null when it does not
 * balance, a part is negative or nothing was earned (the posting holds it, ERROR).
 */
export function payslipJournalLines(j: PayslipJournal): LineDraft[] | null {
  const debits = new Map<string, number>();
  for (const e of j.earnings) {
    if (!Number.isInteger(e.amountPaisa) || e.amountPaisa < 0) return null;
    if (e.amountPaisa > 0) debits.set(e.accountId, (debits.get(e.accountId) ?? 0) + e.amountPaisa);
  }
  const recovered = new Map<string, number>();
  for (const r of j.recoveries) {
    if (!Number.isInteger(r.amountPaisa) || r.amountPaisa < 0) return null;
    if (r.amountPaisa > 0) recovered.set(r.fundId, (recovered.get(r.fundId) ?? 0) + r.amountPaisa);
  }
  const sameFund = recovered.get(j.fundId) ?? 0;
  const credits = new Map<string, number>();
  for (const [accountId, amount] of [
    [j.payableAccountId, j.netPaisa],
    [j.advancesAccountId, sameFund],
    [j.deductionsAccountId, j.otherDeductionsPaisa],
  ] as const) {
    if (!Number.isInteger(amount) || amount < 0) return null;
    if (amount > 0) credits.set(accountId, (credits.get(accountId) ?? 0) + amount);
  }
  const total = (m: Map<string, number>) => [...m.values()].reduce((s, n) => s + n, 0);
  const otherFunds = [...recovered].filter(([fundId]) => fundId !== j.fundId);
  const elsewhere = otherFunds.reduce((s, [, n]) => s + n, 0);
  if (total(debits) === 0 || total(debits) !== total(credits) + elsewhere) return null;
  // Each other fund's part of the expense, from the earnings' accounts in their order.
  const left = [...debits];
  let at = 0;
  const others: LineDraft[] = [];
  for (const [fundId, amount] of otherFunds) {
    let owed = amount;
    while (owed > 0) {
      const part = left[at]!;
      const take = Math.min(owed, part[1]);
      others.push({ accountId: part[0], fundId, side: 'DEBIT', amountPaisa: take });
      part[1] -= take;
      owed -= take;
      if (part[1] === 0) at += 1;
    }
    others.push({ accountId: j.advancesAccountId, fundId, side: 'CREDIT', amountPaisa: amount });
  }
  const line =
    (side: 'DEBIT' | 'CREDIT') =>
    ([accountId, amountPaisa]: [string, number]): LineDraft => ({
      accountId,
      fundId: j.fundId,
      side,
      amountPaisa,
    });
  return [
    ...left.filter(([, n]) => n > 0).map(line('DEBIT')),
    ...[...credits].map(line('CREDIT')),
    ...others,
  ];
}

/**
 * Whether a fund in the books may pay salaries (4c, PB-27): open, and "pays salaries" on, or
 * unrestricted and holding no donation fund's money (a DONATION_FUND map points at it; review
 * round 1 of #84, PB-68). The General fund always may (never restricted, never a donation's).
 */
export function fundPaysSalaries(f: {
  isActive: boolean;
  restricted: boolean;
  paysSalaries: boolean;
  donationLinked: boolean;
}): boolean {
  return f.isActive && (f.paysSalaries || (!f.restricted && !f.donationLinked));
}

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

/**
 * A void, after the books' start, of money from before it (the original was never in the books):
 * posted as a reversal built from the maps of the void's day (review round 1 of #80).
 */
export interface PreStartVoidView {
  sourceKey: string;
  source: PostingSource;
  sourceId: string;
  /** The void's day (the voucher's). */
  eventDay: IsoDate;
  /** The original's own day, before the books' start. */
  originalDay: IsoDate;
  amountPaisa: number;
  voucherId: string;
}

/** `GET /accounts/postings` (and with every report and the overview): what is not in the books yet. */
export interface PostingStatusView {
  /**
   * Money events seen in the sources and not yet tried: since the posting's cursor, and any of the
   * week before it that has no posting yet (a late commit; the nightly run posts it). Counted up
   * to a bound (1 000): `waitingMore` says more wait than that.
   */
  waiting: number;
  waitingMore: boolean;
  /** Events tried and held, newest first (at most 50; `heldCount` is all of them). */
  held: HeldPostingView[];
  heldCount: number;
  /** The last 30 days' voids of money from before the books' start (posted, shown as a note). */
  preStartVoids: PreStartVoidView[];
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

/** One of payroll's accounts (4c); null: the default account is not in this chart (create or pick). */
export interface PayrollAccountMapView {
  kind: PayrollMapKind;
  accountId: string | null;
  isDefault: boolean;
}

/** An earning component's expense account (4c; salaries 5001 by default). */
export interface PayrollComponentMapView {
  componentId: string;
  nameBn: string;
  nameEn: string | null;
  isActive: boolean;
  accountId: string | null;
  isDefault: boolean;
}

/** `GET /accounts/postings/maps`: where every source's money goes (a default where no row is). */
export interface PostingMapsView {
  methods: MethodMapView[];
  fines: { accountId: string; fundId: string; isDefault: boolean };
  feeHeads: FeeHeadMapView[];
  donationFunds: DonationFundMapView[];
  /** Payroll (4c): its accounts and each earning component's expense. */
  payroll: { accounts: PayrollAccountMapView[]; components: PayrollComponentMapView[] };
}
