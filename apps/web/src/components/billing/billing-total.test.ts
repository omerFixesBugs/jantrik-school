import type { BillingInvoice } from '@jantrik/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BillingInvoices } from './billing-invoices';
import { BillingTotal } from './billing-total';

// /billing's month and invoices (self-serve step 5a, SS-5a.12), rendered as the server would.
// Messages: each call's namespace, key and values, as text; the amounts through formatTaka (en).

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(',')})`,
  useLocale: () => 'en',
}));

const text = (html: string) => html.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|');

describe('the month’s total', () => {
  it('each line, then the total, with the students it counted', () => {
    const html = renderToStaticMarkup(
      createElement(BillingTotal, {
        estimate: {
          lines: [
            {
              kind: 'PACKAGE',
              module: null,
              students: 7,
              unitPaisa: 100_000,
              amountPaisa: 100_000,
            },
            { kind: 'MODULE', module: 'CORE', students: 7, unitPaisa: 1000, amountPaisa: 7000 },
            { kind: 'MODULE', module: 'FEES', students: 7, unitPaisa: 650, amountPaisa: 4550 },
            { kind: 'MINIMUM', module: null, students: null, unitPaisa: 950, amountPaisa: 950 },
          ],
          totalPaisa: 112_500,
        },
        activeStudents: 7,
        packageName: 'Standard',
        moduleName: (m) => `name:${m}`,
      }),
    );
    const out = text(html);
    expect(out).toContain('billing.linePackage(name=Standard,count=7,n=7)|');
    expect(out).toContain('billing.lineModule(module=billing.core(),count=7,price=৳10)|৳70|');
    expect(out).toContain('billing.lineModule(module=name:FEES,count=7,price=৳6.50)|৳45.50|');
    expect(out).toContain('billing.lineMinimum()|৳9.50|');
    expect(out).toContain('billing.total()|৳1,125|');
    expect(out).toContain('billing.estimateNote(count=7,n=7)');
    expect(html).toContain('data-testid="billing-line-MODULE-FEES"');
  });

  it('at ৳0: no invoice is issued, and it says so', () => {
    const html = renderToStaticMarkup(
      createElement(BillingTotal, {
        estimate: { lines: [], totalPaisa: 0 },
        activeStudents: 0,
        packageName: null,
        moduleName: (m) => m,
      }),
    );
    expect(text(html)).toContain('billing.total()|৳0|');
    expect(html).toContain('billing.totalFree()');
    expect(html).not.toContain('estimateNote');
  });
});

describe('the invoices', () => {
  const invoice = (over: Partial<BillingInvoice> = {}): BillingInvoice => ({
    id: 'inv-1',
    periodStart: '2027-01-20',
    periodEnd: '2027-01-31',
    issuedOn: '2027-01-20',
    dueOn: '2027-01-30',
    status: 'ISSUED',
    totalPaisa: 7742,
    paidPaisa: 0,
    reference: 'JINV1',
    topUps: [],
    readOnlyFrom: null,
    readOnlyDelayed: false,
    ...over,
  });

  it('none yet', () => {
    expect(
      renderToStaticMarkup(createElement(BillingInvoices, { invoices: [], today: '2027-01-25' })),
    ).toContain('billing.invoicesEmpty()');
  });

  it('a first invoice’s part month, its status, total and due day; a part paid', () => {
    const html = renderToStaticMarkup(
      createElement(BillingInvoices, {
        invoices: [invoice(), invoice({ id: 'inv-2', status: 'PAID', paidPaisa: 7742 })],
        today: '2027-01-25',
      }),
    );
    const out = text(html);
    expect(out).toContain('billing.invoicePeriod(from=20 Jan 2027,to=31 Jan 2027)|');
    expect(out).toContain('billing.invoiceDue(date=30 Jan 2027)|');
    expect(out).toContain('billing.status_ISSUED()|৳77.42|');
    expect(out).toContain('billing.status_PAID()|৳77.42|');
    const part = renderToStaticMarkup(
      createElement(BillingInvoices, {
        invoices: [invoice({ paidPaisa: 5000 })],
        today: '2027-01-25',
      }),
    );
    expect(part).toContain('billing.invoicePaid(paid=৳50)');
  });

  // Self-serve step 5a-3 (SS-5a3.1): a yearly plan's months topped up, under their invoice, each
  // with its month, its average instead of the year's count, and its amount.
  it('a top-up invoice: each month topped up, its counts and amount', () => {
    const html = renderToStaticMarkup(
      createElement(BillingInvoices, {
        invoices: [
          invoice({
            periodStart: '2027-02-01',
            periodEnd: '2027-03-31',
            topUps: [
              { month: '2027-02-01', students: 510, yearStudents: 465, amountPaisa: 40_500 },
              { month: '2027-03-01', students: 520, yearStudents: 465, amountPaisa: 49_500 },
            ],
          }),
        ],
        today: '2027-01-25',
      }),
    );
    const out = text(html);
    expect(out).toContain(
      'billing.invoiceTopUp(month=February 2027,students=510,year=465) · ৳405|',
    );
    expect(out).toContain('billing.invoiceTopUp(month=March 2027,students=520,year=465) · ৳495|');
    expect(html.match(/data-testid="billing-invoice-top-up"/g)).toHaveLength(2);
  });

  // Self-serve step 5c (SS-5c.11): past its due date, an open invoice says the day read-only
  // starts (the later day with a claim waiting); not before, and never under a paid one.
  it('past its due date, an open invoice’s read-only day', () => {
    const open = invoice({ readOnlyFrom: '2027-02-15' });
    const render = (today: string, invoices: BillingInvoice[]) =>
      renderToStaticMarkup(createElement(BillingInvoices, { invoices, today }));
    expect(render('2027-01-30', [open])).not.toContain('billing-invoice-read-only');
    expect(text(render('2027-01-31', [open]))).toContain(
      'billing.invoiceReadOnly(date=15 Feb 2027)|',
    );
    expect(
      text(render('2027-01-31', [invoice({ readOnlyFrom: '2027-02-18', readOnlyDelayed: true })])),
    ).toContain('billing.invoiceReadOnlyDelayed(date=18 Feb 2027)|');
    expect(
      render('2027-01-31', [
        invoice({ status: 'PAID', paidPaisa: 7742, readOnlyFrom: '2027-02-15' }),
      ]),
    ).not.toContain('billing-invoice-read-only');
  });
});
