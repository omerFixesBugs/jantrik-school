import { readFileSync } from 'node:fs';
import path from 'node:path';
import { zeroModulePrices, type BillingView } from '@jantrik/shared';
import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { removalNotices, type BillingChoice } from '@/lib/billing-choice';
import { BillingNotices } from './billing-notices';

// What /billing says when a change switches a module off (SS-5a.14, the owner's decisions of
// 29 Dec 2026), rendered as the server would with the app's own Bangla and English messages: no
// refund for a module this month's invoice paid for (on again within the month costs nothing
// extra), by days for one switched on after it, and nothing in a trial.

const messages = (locale: 'bn' | 'en') =>
  JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, `../../../messages/${locale}.json`), 'utf8'),
  ) as Record<string, unknown>;

const view = (over: Partial<BillingView> = {}): BillingView => ({
  selfServe: true,
  state: 'active',
  status: 'ACTIVE',
  today: '2027-01-12',
  trialEndsOn: null,
  billingStartsOn: '2027-01-01',
  activeStudents: 7,
  modulesOn: ['EXAMS', 'FEES'],
  plan: {
    name: 'Build your own',
    pricing: 'PER_STUDENT',
    cycle: 'MONTHLY',
    package: null,
    modulePrices: { ...zeroModulePrices(), CORE: 1000, EXAMS: 300, FEES: 700 },
    minimumPaisa: 0,
  },
  pricesFrom: 'own',
  offer: {
    models: 'BOTH',
    minimumPaisa: 0,
    modulePrices: { ...zeroModulePrices(), CORE: 1000 },
    packages: [],
    onSale: true,
    version: 'a'.repeat(32),
  },
  version: 'b'.repeat(32),
  nextInvoiceOn: '2027-02-01',
  // This month's invoice paid for EXAMS; FEES was switched on after it.
  paid: { packageId: null, package: null, modules: ['EXAMS'], backFree: true },
  invoices: [],
  ...over,
});

const rendered = (locale: 'bn' | 'en', v: BillingView, choice: BillingChoice) =>
  renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      // The children go as createElement's third argument (react/no-children-prop).
      {
        locale,
        messages: messages(locale),
        timeZone: 'Asia/Dhaka',
      } as ComponentProps<typeof NextIntlClientProvider>,
      createElement(BillingNotices, {
        notices: removalNotices(v, choice),
        moduleName: (m) => m,
        packageName: (p) => p.nameEn,
      }),
    ),
  ).replace(/<[^>]*>/g, '|');

describe('the notice of a change that switches a module off', () => {
  it('a module this month’s invoice paid for: no refund, on again within the month costs nothing extra', () => {
    const off = { packageId: null, modules: ['FEES'] } as BillingChoice;
    expect(rendered('en', view(), off)).toContain(
      'EXAMS: No refund for this month. Switching it back on within this month costs nothing extra.',
    );
    expect(rendered('bn', view(), off)).toContain(
      'EXAMS: এই মাসের টাকা ফেরত হবে না। এই মাসের মধ্যে আবার চালু করলে বাড়তি কিছু লাগবে না।',
    );
  });

  it('a module switched on after this month’s invoice: paid by days, for the days it is on', () => {
    const off = { packageId: null, modules: ['EXAMS'] } as BillingChoice;
    const en = rendered('en', view(), off);
    expect(en).toContain('FEES: You pay by days only for the days it is on.');
    expect(en).not.toContain('No refund');
    expect(rendered('bn', view(), off)).toContain(
      'FEES: যত দিন চালু থাকে, শুধু তত দিনের টাকা দিনের হিসাবে দেবেন।',
    );
  });

  it('after a platform admin’s change since this month’s invoice: no refund, and no promise that switching back is free (the review of #215, round 2, S1)', () => {
    const changed = view({
      paid: { packageId: null, package: null, modules: ['EXAMS'], backFree: false },
    });
    const off = { packageId: null, modules: ['FEES'] } as BillingChoice;
    // The sentence ends there (its element closes): no promise after it.
    const en = rendered('en', changed, off);
    expect(en).toContain('|EXAMS: No refund for this month.|');
    expect(en).not.toContain('costs nothing extra');
    const bn = rendered('bn', changed, off);
    expect(bn).toContain('|EXAMS: এই মাসের টাকা ফেরত হবে না।|');
    expect(bn).not.toContain('বাড়তি কিছু লাগবে না');
  });

  it('nothing in a trial, before billing starts', () => {
    const trial = view({
      state: 'trial',
      status: 'TRIAL',
      trialEndsOn: '2027-01-19',
      billingStartsOn: null,
      pricesFrom: 'list',
      plan: null,
      paid: null,
    });
    const off = { packageId: null, modules: [] } as BillingChoice;
    expect(renderToStaticMarkup(createElement('div'))).toBe('<div></div>');
    for (const locale of ['bn', 'en'] as const) expect(rendered(locale, trial, off)).toBe('');
  });
});
