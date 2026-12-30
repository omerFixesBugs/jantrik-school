import type { PlatformInvoiceListItem } from '@jantrik/shared';
import { createTranslator } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { InvoiceList } from './billing-kit';

// The platform's invoice list (/platform/billing, and an institute's page): a yearly plan's
// top-up invoice (self-serve step 5a-3, SS-5a3.7) is labelled as one, in the cards (phones) and
// the table (desktop); a month's or a year's invoice is not (the review of #219, round 1, SF2).
// Messages: each call's namespace and key, as text; the label's words from the real messages.

vi.mock('next-intl', async (actual) => ({
  ...(await actual<typeof import('next-intl')>()),
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
  useLocale: () => 'en',
}));

const item = (over: Partial<PlatformInvoiceListItem>): PlatformInvoiceListItem => ({
  id: 'inv-1',
  tenant: { id: 't-1', name: 'Sunrise School', slug: 'sunrise' },
  periodStart: '2027-03-01',
  periodEnd: '2027-03-31',
  cycle: 'MONTHLY',
  issuedOn: '2027-04-01',
  dueOn: '2027-04-11',
  status: 'ISSUED',
  totalPaisa: 9000,
  paidPaisa: 0,
  overdue: false,
  topUp: false,
  graceDueOn: null,
  ...over,
});

describe('the platform’s invoice list: a top-up invoice', () => {
  const html = renderToStaticMarkup(
    createElement(InvoiceList, {
      items: [
        item({ id: 'a', topUp: true, periodStart: '2027-01-01', periodEnd: '2027-03-31' }),
        item({ id: 'b' }),
        item({ id: 'c', cycle: 'YEARLY', periodStart: '2027-01-01', periodEnd: '2027-12-31' }),
      ],
      showInstitute: true,
      onOpen: () => {},
    }),
  );
  const labelled = (rows: string[]) => rows.map((r) => r.includes('data-testid="invoice-top-up"'));

  it('is labelled in its card and its row, beside its months; the others are not', () => {
    const [cards, table] = html.split('data-testid="invoice-table"') as [string, string];
    expect(labelled(cards.split('<li').slice(1))).toEqual([true, false, false]);
    // The table's rows after its head's.
    expect(labelled(table.split('<tr').slice(2))).toEqual([true, false, false]);
    expect(html.match(/platformBilling\.topUp</g)).toHaveLength(2);
  });

  it('reads “Top-up” in English and “টপ-আপ” in Bangla', async () => {
    for (const [locale, text] of [
      ['en', 'Top-up'],
      ['bn', 'টপ-আপ'],
    ] as const) {
      const t = createTranslator({
        locale,
        messages: (await loadMessages(locale)) as never,
        namespace: 'platformBilling' as never,
      }) as unknown as (key: string) => string;
      expect(t('topUp')).toBe(text);
    }
  });
});

// The review of #220, round 2, N-b (default, owner to confirm): a back-dated invoice's printed due
// day stays in the list; the day its owner's grace counts from (the owner's due day) is shown under
// it, in the card and the row; an ordinary invoice shows its due day alone.
describe('the platform’s invoice list: a back-dated invoice', () => {
  const html = renderToStaticMarkup(
    createElement(InvoiceList, {
      items: [item({ id: 'a', graceDueOn: '2027-05-20' }), item({ id: 'b' })],
      showInstitute: true,
      onOpen: () => {},
    }),
  );
  const noted = (rows: string[]) => rows.map((r) => r.includes('data-testid="invoice-grace-due"'));

  it('shows the owner’s due day under the printed one, in its card and its row only', () => {
    const [cards, table] = html.split('data-testid="invoice-table"') as [string, string];
    expect(noted(cards.split('<li').slice(1))).toEqual([true, false]);
    expect(noted(table.split('<tr').slice(2))).toEqual([true, false]);
    expect(html.match(/platformBilling\.graceDueOn</g)).toHaveLength(2);
  });

  it('reads the day in English and in Bangla', async () => {
    for (const [locale, text] of [
      ['en', 'Owner’s due date: 20 May'],
      ['bn', 'মালিকের শেষ তারিখ: 20 May'],
    ] as const) {
      const t = createTranslator({
        locale,
        messages: (await loadMessages(locale)) as never,
        namespace: 'platformBilling' as never,
      }) as unknown as (key: string, values: Record<string, string>) => string;
      expect(t('graceDueOn', { date: '20 May' })).toBe(text);
    }
  });
});
