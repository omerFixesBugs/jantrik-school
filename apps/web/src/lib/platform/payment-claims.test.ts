import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PlatformPaymentClaim } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  approveChecks,
  approveInput,
  claimActions,
  claimDecisionError,
  initialApproveAmount,
  rejectInput,
} from './payment-claims';

// "Payments to check" (self-serve step 5b, SS-5b.7 to SS-5b.10): which actions a row offers, what
// approving and rejecting send and refuse first, and the API's refusals in plain words.

const claim = (over: Partial<PlatformPaymentClaim> = {}): PlatformPaymentClaim => ({
  id: 'claim-1',
  tenant: { id: 't-1', name: 'Shapla School', slug: 'shapla' },
  invoice: {
    id: 'inv-1',
    reference: 'JC3D2E1F0',
    periodStart: '2027-01-20',
    periodEnd: '2027-01-31',
    status: 'ISSUED',
    totalPaisa: 77_450,
    paidPaisa: 20_000,
  },
  amountPaisa: 50_000,
  trxId: 'ABCD123456',
  senderNumber: '+8801711000001',
  status: 'PENDING',
  rejectReason: null,
  createdAt: '2027-01-21T04:00:00.000Z',
  claimedBy: { name: 'Rahim', nameBn: null, phone: '+8801711000001' },
  decidedAt: null,
  decidedBy: null,
  paymentId: null,
  ...over,
});

describe('a row’s actions', () => {
  it('a waiting claim on an open invoice: approve and reject', () => {
    expect(claimActions(claim())).toEqual(['approve', 'reject']);
  });

  it('a waiting claim whose invoice was paid or voided meanwhile: reject only', () => {
    const paid = claim({ invoice: { ...claim().invoice, status: 'PAID', paidPaisa: 77_450 } });
    expect(claimActions(paid)).toEqual(['reject']);
    expect(claimActions(claim({ invoice: { ...claim().invoice, status: 'VOID' } }))).toEqual([
      'reject',
    ]);
  });

  it('a decided claim: none', () => {
    expect(claimActions(claim({ status: 'APPROVED', paymentId: 'p-1' }))).toEqual([]);
    expect(claimActions(claim({ status: 'REJECTED', rejectReason: 'No such TrxID' }))).toEqual([]);
  });
});

describe('approving', () => {
  it('starts from the amount claimed, at most what is left to pay', () => {
    expect(initialApproveAmount(claim())).toBe('500');
    expect(initialApproveAmount(claim({ amountPaisa: 60_000 }))).toBe('574.50');
  });

  it('sends a positive amount up to what is left; refuses none, nothing or more', () => {
    expect(approveInput(claim(), '574.50')).toEqual({ amountPaisa: 57_450 });
    expect(approveInput(claim(), '৫০০')).toEqual({ amountPaisa: 50_000 });
    expect(approveInput(claim(), '')).toEqual({ problem: 'amount' });
    expect(approveInput(claim(), '0')).toEqual({ problem: 'amount' });
    expect(approveInput(claim(), '574.51')).toEqual({ problem: 'tooMuch' });
  });
});

describe('rejecting', () => {
  it('a reason of 3 to 500 characters, trimmed', () => {
    expect(rejectInput('  No such TrxID in our statement ')).toEqual({
      reason: 'No such TrxID in our statement',
    });
    expect(rejectInput(' ab ')).toEqual({ problem: 'short' });
    expect(rejectInput('x'.repeat(501))).toEqual({ problem: 'long' });
  });
});

describe('the API’s refusals', () => {
  const api = (status: number, code?: string) => new ApiError(status, code, 'x');
  it('decided meanwhile, a TrxID already recorded, more than is left, the invoice closed', () => {
    expect(claimDecisionError(api(409, 'CLAIM_DECIDED'))).toBe('decided');
    expect(claimDecisionError(api(409, 'BKASH_REFERENCE_USED'))).toBe('referenceUsed');
    expect(claimDecisionError(api(422, 'BAD_AMOUNT'))).toBe('tooMuch');
    expect(claimDecisionError(api(409, 'INVOICE_CLOSED'))).toBe('invoiceClosed');
    expect(claimDecisionError(api(500))).toBeNull();
  });
});

// The review of #218, round 1 (N11): a TrxID claimed first by someone else is the risk, so the
// approve dialog asks the admin to match the statement's sender, amount and reference.
describe('what the admin checks on the bKash statement before approving', () => {
  it('the number the money came from, the amount claimed and the invoice’s reference', () => {
    expect(approveChecks(claim(), 'en')).toEqual({
      number: '01711-000001',
      amount: '৳500',
      reference: 'JC3D2E1F0',
    });
    expect(approveChecks(claim(), 'bn').amount).toBe('৳৫০০');
  });

  it.each(['bn', 'en'])('%s: the dialog names all three and the statement', (locale) => {
    const messages = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, `../../../messages/${locale}.json`), 'utf8'),
    ) as { platformClaims: Record<string, string> };
    const check = messages.platformClaims['approveCheck'];
    expect(check).toContain('{number}');
    expect(check).toContain('{amount}');
    expect(check).toContain('{reference}');
    expect(check).toMatch(locale === 'en' ? /statement/ : /স্টেটমেন্ট/);
  });
});
