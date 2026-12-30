import {
  normalizeBdPhone,
  normalizeClaimTrxId,
  toAsciiDigits,
  type BillingClaim,
  type BillingClaimInput,
  type BillingInvoice,
  type BillingView,
} from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';

// The owner's bKash claim on /billing (self-serve step 5b, docs/plans/self-serve-saas.md → SS-5b.15):
// plain TypeScript the page and its form share, unit-tested on its own. The API and the database
// check every claim again; this is what the form refuses first and how their refusals read.

/** What is left to pay on an invoice (paisa). */
export const dueOf = (invoice: BillingInvoice): number =>
  Math.max(0, invoice.totalPaisa - invoice.paidPaisa);

/** Paisa as taka typed into a field: "774.50", "600" (ASCII digits, no separators). */
export const takaText = (paisa: number): string =>
  paisa % 100 === 0 ? String(paisa / 100) : (paisa / 100).toFixed(2);

/**
 * Taka as typed ("৭৭৪.৫০", "1,250", "0.01") → paisa above 0, or null (empty, 0, more than 2
 * decimals, anything else). Bangla digits accepted.
 */
export function parseTakaAmount(input: string): number | null {
  const text = toAsciiDigits(input).trim().replaceAll(',', '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const paisa = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return paisa > 0 && paisa <= 2_147_483_647 ? paisa : null;
}

/**
 * What an invoice shows under it: the form; a claim waiting to be checked (one at a time per
 * invoice, SS-5b.4); "not open yet" while Jantrik's number is not set (SS-5b.1); nothing on a paid
 * or void invoice, or for a platform-made institute (it pays Jantrik directly, SS-5b.3).
 */
export type PayState = 'form' | 'waiting' | 'notOpen' | 'none';

export function payState(view: BillingView, invoice: BillingInvoice): PayState {
  if (!view.selfServe || invoice.status !== 'ISSUED') return 'none';
  if (view.bkashNumber === null) return 'notOpen';
  if (view.claims.some((c) => c.invoiceId === invoice.id && c.status === 'PENDING')) {
    return 'waiting';
  }
  return 'form';
}

/**
 * Whether the page loads the bKash part: an open invoice to pay while Jantrik's number is set, or
 * claims to show (a waiting one stays shown when the number is cleared, SS-5b.1).
 */
export const showsPay = (view: BillingView): boolean =>
  view.selfServe &&
  (view.claims.length > 0 ||
    (view.bkashNumber !== null && view.invoices.some((i) => i.status === 'ISSUED')));

/** The open invoices, oldest first: the order to pay them in. */
export const invoicesToPay = (view: BillingView): BillingInvoice[] =>
  view.invoices
    .filter((i) => i.status === 'ISSUED')
    .sort((a, b) => a.periodStart.localeCompare(b.periodStart));

/** An invoice's claims, newest first (as the API sends them). */
export const claimsOf = (view: BillingView, invoiceId: string): BillingClaim[] =>
  view.claims.filter((c) => c.invoiceId === invoiceId);

/** The form as typed. */
export interface ClaimForm {
  trxId: string;
  senderNumber: string;
  /** Taka, as typed. */
  amount: string;
}

export type ClaimField = 'trxId' | 'senderNumber' | 'amountPaisa';
export type ClaimProblem = 'trx' | 'phone' | 'amount' | 'tooMuch';

/** The form for an invoice: the amount prefilled with what is left to pay (SS-5b.15). */
export const initialClaimForm = (invoice: BillingInvoice): ClaimForm => ({
  trxId: '',
  senderNumber: '',
  amount: takaText(dueOf(invoice)),
});

/**
 * The request body, or each field's problem: a TrxID of 8 to 12 letters and digits, a Bangladeshi
 * mobile number, an amount above ৳0 and at most what is left to pay (SS-5b.2).
 */
export function claimInput(
  invoice: BillingInvoice,
  form: ClaimForm,
):
  | { body: BillingClaimInput; problems: Record<string, never> }
  | { body: null; problems: Partial<Record<ClaimField, ClaimProblem>> } {
  const problems: Partial<Record<ClaimField, ClaimProblem>> = {};
  const trxId = normalizeClaimTrxId(toAsciiDigits(form.trxId));
  if (trxId === null) problems.trxId = 'trx';
  const senderNumber = normalizeBdPhone(form.senderNumber);
  if (senderNumber === null) problems.senderNumber = 'phone';
  const amountPaisa = parseTakaAmount(form.amount);
  if (amountPaisa === null) problems.amountPaisa = 'amount';
  else if (amountPaisa > dueOf(invoice)) problems.amountPaisa = 'tooMuch';
  if (trxId === null || senderNumber === null || amountPaisa === null || problems.amountPaisa) {
    return { body: null, problems };
  }
  return { body: { invoiceId: invoice.id, trxId, senderNumber, amountPaisa }, problems: {} };
}

export type ClaimErrorKey =
  'trxTaken' | 'waiting' | 'notOpen' | 'closed' | 'invoiceClosed' | 'tooMuch' | 'limit';

/** The API's refusal of a claim in plain words (and the field it points at); null: any other. */
export function claimError(error: unknown): { key: ClaimErrorKey; field?: ClaimField } | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 429) return { key: 'limit' };
  switch (error.code) {
    case 'CLAIM_TRX_TAKEN':
      return { key: 'trxTaken', field: 'trxId' };
    case 'CLAIM_BAD_AMOUNT':
      return { key: 'tooMuch', field: 'amountPaisa' };
    case 'CLAIM_WAITING':
      return { key: 'waiting' };
    case 'CLAIM_NOT_OPEN':
      return { key: 'notOpen' };
    case 'CLAIM_CLOSED':
      return { key: 'closed' };
    case 'CLAIM_INVOICE_CLOSED':
      return { key: 'invoiceClosed' };
    default:
      return null;
  }
}
