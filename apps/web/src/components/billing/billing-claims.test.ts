import type { BillingClaim } from '@jantrik/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BillingClaimList, BillingPaySteps } from './billing-claims';

// The owner's bKash claims on /billing (self-serve step 5b, SS-5b.15), rendered as the server
// would: waiting (checked by hand), approved, rejected with the admin's reason; and the steps to
// pay. Messages: each call's namespace, key and values, as text; the amounts through formatTaka.

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(',')})`,
  useLocale: () => 'en',
}));

const text = (html: string) => html.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|');

const claim = (over: Partial<BillingClaim> = {}): BillingClaim => ({
  id: 'claim-1',
  invoiceId: 'inv-1',
  trxId: 'ABCD123456',
  senderNumber: '+8801711000001',
  amountPaisa: 77_450,
  status: 'PENDING',
  rejectReason: null,
  createdAt: '2027-01-21T04:00:00.000Z',
  decidedAt: null,
  ...over,
});

describe('the claims', () => {
  it('none: nothing at all', () => {
    expect(renderToStaticMarkup(createElement(BillingClaimList, { claims: [] }))).toBe('');
  });

  it('waiting: checked by hand, with its TrxID, amount and day', () => {
    const html = renderToStaticMarkup(createElement(BillingClaimList, { claims: [claim()] }));
    const out = text(html);
    expect(out).toContain('billing.claimStatus_PENDING()');
    expect(out).toContain('billing.claimWaiting()');
    expect(out).toContain('ABCD123456');
    expect(out).toContain('৳774.50');
    expect(html).toContain('data-status="PENDING"');
  });

  it('approved, and rejected with the admin’s reason', () => {
    const out = text(
      renderToStaticMarkup(
        createElement(BillingClaimList, {
          claims: [
            claim({ id: 'b', status: 'APPROVED', decidedAt: '2027-01-21T08:00:00.000Z' }),
            claim({
              id: 'a',
              status: 'REJECTED',
              rejectReason: 'No such payment in our statement',
              decidedAt: '2027-01-21T08:00:00.000Z',
            }),
          ],
        }),
      ),
    );
    expect(out).toContain('billing.claimStatus_APPROVED()');
    expect(out).toContain('billing.claimApproved()');
    expect(out).toContain('billing.claimStatus_REJECTED()');
    expect(out).toContain('billing.claimRejected(reason=No such payment in our statement)');
    expect(out).not.toContain('billing.claimWaiting()');
  });
});

describe('the steps to pay', () => {
  it('Send Money of what is due to Jantrik’s number, with the invoice’s reference, then the TrxID', () => {
    const out = text(
      renderToStaticMarkup(
        createElement(BillingPaySteps, {
          amountPaisa: 77_450,
          bkashNumber: '+8801811000005',
          reference: 'J0F1E2D3C',
        }),
      ),
    );
    expect(out).toContain('billing.payStep1()');
    expect(out).toContain('billing.payStep2(amount=৳774.50,number=01811-000005)');
    expect(out).toContain('billing.payStep3(reference=J0F1E2D3C)');
    expect(out).toContain('billing.payStep4()');
  });
});
