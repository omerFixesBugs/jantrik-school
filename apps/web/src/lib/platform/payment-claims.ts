import type { PlatformPaymentClaim } from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';
import { parseTakaAmount, takaText } from '@/lib/billing-claim';

// "Payments to check" (self-serve step 5b, docs/plans/self-serve-saas.md → SS-5b.7 to SS-5b.10):
// plain TypeScript the page and its dialogs share, unit-tested on its own. The platform functions
// check every decision again.

/** The list's filter: waiting ones by default. */
export const CLAIM_FILTERS = ['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const;
export type ClaimFilter = (typeof CLAIM_FILTERS)[number];

const leftToPay = (c: PlatformPaymentClaim) =>
  Math.max(0, c.invoice.totalPaisa - c.invoice.paidPaisa);

/**
 * What a row offers: a waiting claim on an open invoice is approved or rejected; one whose invoice
 * was paid or voided meanwhile can only be rejected; a decided one, nothing.
 */
export function claimActions(c: PlatformPaymentClaim): ('approve' | 'reject')[] {
  if (c.status !== 'PENDING') return [];
  return c.invoice.status === 'ISSUED' ? ['approve', 'reject'] : ['reject'];
}

/** The amount to confirm, prefilled with the claim's, at most what is left to pay (SS-5b.8). */
export const initialApproveAmount = (c: PlatformPaymentClaim): string =>
  takaText(Math.min(c.amountPaisa, leftToPay(c)));

/** The amount as typed → the request body, or its problem. */
export function approveInput(
  c: PlatformPaymentClaim,
  amount: string,
): { amountPaisa: number } | { problem: 'amount' | 'tooMuch' } {
  const amountPaisa = parseTakaAmount(amount);
  if (amountPaisa === null) return { problem: 'amount' };
  if (amountPaisa > leftToPay(c)) return { problem: 'tooMuch' };
  return { amountPaisa };
}

/** A reason of 3 to 500 characters, shown to the owner (SS-5b.10). */
export function rejectInput(reason: string): { reason: string } | { problem: 'short' | 'long' } {
  const r = reason.trim();
  if (r.length < 3) return { problem: 'short' };
  if (r.length > 500) return { problem: 'long' };
  return { reason: r };
}

export type ClaimDecisionError = 'decided' | 'referenceUsed' | 'tooMuch' | 'invoiceClosed';

/** A refusal of approving or rejecting, in plain words; null: any other (the shared messages). */
export function claimDecisionError(error: unknown): ClaimDecisionError | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case 'CLAIM_DECIDED':
      return 'decided';
    case 'BKASH_REFERENCE_USED':
      return 'referenceUsed';
    case 'BAD_AMOUNT':
      return 'tooMuch';
    case 'INVOICE_CLOSED':
      return 'invoiceClosed';
    default:
      return null;
  }
}
