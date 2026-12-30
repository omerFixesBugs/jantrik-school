import type { BillingClaim, BillingInvoice, BillingView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  claimError,
  claimInput,
  claimsOf,
  initialClaimForm,
  invoicesToPay,
  parseTakaAmount,
  payState,
  showsPay,
  takaText,
} from './billing-claim';

// The owner's bKash claim on /billing (self-serve step 5b, SS-5b.15): what each open invoice
// shows (the form, a claim waiting, or "not open yet"), what the form sends and refuses first, and
// the API's refusals in plain words. The amounts are the tests' own.

// An invoice's reference is J and the last 8 of its id (invoiceReference): INV's is JC3D2E1F0.
const INV = '0f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f0';
const OTHER = '0f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f1';

const invoice = (over: Partial<BillingInvoice> = {}): BillingInvoice => ({
  id: INV,
  periodStart: '2027-01-20',
  periodEnd: '2027-01-31',
  issuedOn: '2027-01-20',
  dueOn: '2027-01-30',
  status: 'ISSUED',
  totalPaisa: 77_450,
  paidPaisa: 0,
  reference: 'JC3D2E1F0',
  topUps: [],
  readOnlyFrom: null,
  readOnlyDelayed: false,
  ...over,
});
const claim = (over: Partial<BillingClaim> = {}): BillingClaim => ({
  id: 'claim-1',
  invoiceId: INV,
  trxId: 'ABCD123456',
  senderNumber: '+8801711000001',
  amountPaisa: 77_450,
  status: 'PENDING',
  rejectReason: null,
  createdAt: '2027-01-21T04:00:00.000Z',
  decidedAt: null,
  ...over,
});
const view = (over: Partial<BillingView> = {}): BillingView =>
  ({
    selfServe: true,
    state: 'active',
    status: 'ACTIVE',
    today: '2027-01-21',
    invoices: [invoice()],
    bkashNumber: '+8801811000005',
    claims: [],
    readOnlyFrom: null,
    ...over,
  }) as BillingView;

describe('what an invoice shows', () => {
  it('an open invoice: the form, once Jantrik’s number is set', () => {
    expect(payState(view(), invoice())).toBe('form');
    expect(payState(view({ bkashNumber: null }), invoice())).toBe('notOpen');
  });

  it('a claim waiting on it: no form; a rejected or another invoice’s claim leaves the form', () => {
    expect(payState(view({ claims: [claim()] }), invoice())).toBe('waiting');
    expect(
      payState(
        view({ claims: [claim({ status: 'REJECTED', rejectReason: 'No such TrxID' })] }),
        invoice(),
      ),
    ).toBe('form');
    expect(payState(view({ claims: [claim({ invoiceId: OTHER })] }), invoice())).toBe('form');
  });

  it('nothing on a paid or void invoice, or for a platform-made institute', () => {
    expect(payState(view(), invoice({ status: 'PAID', paidPaisa: 77_450 }))).toBe('none');
    expect(payState(view(), invoice({ status: 'VOID' }))).toBe('none');
    expect(payState(view({ selfServe: false }), invoice())).toBe('none');
  });

  it('the page loads the bKash part for an open invoice once the number is set, or for claims', () => {
    expect(showsPay(view())).toBe(true);
    expect(showsPay(view({ bkashNumber: null }))).toBe(false);
    expect(showsPay(view({ bkashNumber: null, claims: [claim()] }))).toBe(true);
    expect(showsPay(view({ invoices: [invoice({ status: 'PAID' })] }))).toBe(false);
    expect(showsPay(view({ selfServe: false, claims: [claim()] }))).toBe(false);
  });

  it('the invoices to pay, oldest first; an invoice’s claims, newest first as the API sends them', () => {
    const older = invoice({ id: OTHER, periodStart: '2027-01-01', periodEnd: '2027-01-19' });
    const v = view({
      invoices: [invoice(), invoice({ id: 'paid', status: 'PAID' }), older],
      claims: [claim({ id: 'c2' }), claim({ id: 'c1', invoiceId: OTHER }), claim({ id: 'c0' })],
    });
    expect(invoicesToPay(v).map((i) => i.id)).toEqual([OTHER, INV]);
    expect(claimsOf(v, INV).map((c) => c.id)).toEqual(['c2', 'c0']);
  });
});

describe('the claim form', () => {
  it('starts with what is left to pay, in taka as typed', () => {
    expect(initialClaimForm(invoice())).toEqual({ trxId: '', senderNumber: '', amount: '774.50' });
    expect(initialClaimForm(invoice({ totalPaisa: 100_000, paidPaisa: 40_000 })).amount).toBe(
      '600',
    );
  });

  it('reads taka typed with Bangla digits or commas, up to 2 decimals', () => {
    expect(parseTakaAmount('৭৭৪.৫০')).toBe(77_450);
    expect(parseTakaAmount(' 1,250 ')).toBe(125_000);
    expect(parseTakaAmount('0.01')).toBe(1);
    for (const bad of ['', '0', '0.00', '-5', '1.234', 'abc', '1e3']) {
      expect(parseTakaAmount(bad), bad).toBeNull();
    }
    expect(takaText(77_450)).toBe('774.50');
    expect(takaText(60_000)).toBe('600');
  });

  it('sends the TrxID upper-cased, the number in +880 form and the amount in paisa', () => {
    const out = claimInput(invoice(), {
      trxId: ' abcd123456 ',
      senderNumber: '০১৭১১-০০০০০১',
      amount: '774.50',
    });
    expect(out).toEqual({
      body: {
        invoiceId: INV,
        trxId: 'ABCD123456',
        senderNumber: '+8801711000001',
        amountPaisa: 77_450,
      },
      problems: {},
    });
  });

  it('refuses a bad TrxID, a number that is no Bangladeshi mobile, no amount, more than is left', () => {
    expect(claimInput(invoice(), { trxId: 'ABC', senderNumber: '123', amount: '' })).toEqual({
      body: null,
      problems: { trxId: 'trx', senderNumber: 'phone', amountPaisa: 'amount' },
    });
    expect(
      claimInput(invoice({ paidPaisa: 50_000 }), {
        trxId: 'ABCD123456',
        senderNumber: '01711000001',
        amount: '274.51',
      }),
    ).toEqual({ body: null, problems: { amountPaisa: 'tooMuch' } });
  });
});

describe('the API’s refusals, in plain words', () => {
  const api = (status: number, code?: string) => new ApiError(status, code, 'x');

  it('names the field a TrxID taken or an amount too large points at', () => {
    expect(claimError(api(409, 'CLAIM_TRX_TAKEN'))).toEqual({ key: 'trxTaken', field: 'trxId' });
    expect(claimError(api(422, 'CLAIM_BAD_AMOUNT'))).toEqual({
      key: 'tooMuch',
      field: 'amountPaisa',
    });
  });

  it('a claim already waiting, not open yet, closed, the invoice paid meanwhile, the daily limit', () => {
    expect(claimError(api(409, 'CLAIM_WAITING'))).toEqual({ key: 'waiting' });
    expect(claimError(api(409, 'CLAIM_NOT_OPEN'))).toEqual({ key: 'notOpen' });
    expect(claimError(api(409, 'CLAIM_CLOSED'))).toEqual({ key: 'closed' });
    expect(claimError(api(409, 'CLAIM_INVOICE_CLOSED'))).toEqual({ key: 'invoiceClosed' });
    expect(claimError(api(429))).toEqual({ key: 'limit' });
  });

  it('anything else is the app’s own message', () => {
    expect(claimError(api(500))).toBeNull();
    expect(claimError(api(403, 'INSTITUTE_READ_ONLY'))).toBeNull();
    expect(claimError(new Error('boom'))).toBeNull();
  });
});
