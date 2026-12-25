'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AccountsTabs, useSetup } from '@/components/accounts/kit';
import { PageGate } from '@/components/page-gate';

export default function ReportsPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <ReportList />
      </div>
    </PageGate>
  );
}

/**
 * The books' reports: the cash and bank books, the ledger, the day book, the trial balance, …, and
 * (phase 2 item 7c) the balance sheet and the cash flow.
 */
function ReportList() {
  const t = useTranslations('accounts.reports');
  const setup = useSetup();
  const idOf = (key: string) => setup.data?.accounts.find((a) => a.systemKey === key)?.id;
  const cash = idOf('CASH');
  const bank = idOf('BANK');
  const reports = [
    {
      key: 'cashBook',
      href: cash ? `/accounts/reports/ledger?account=${cash}` : '/accounts/reports/ledger',
    },
    {
      key: 'bankBook',
      href: bank ? `/accounts/reports/ledger?account=${bank}` : '/accounts/reports/ledger',
    },
    { key: 'ledger', href: '/accounts/reports/ledger' },
    { key: 'dayBook', href: '/accounts/reports/day-book' },
    { key: 'trialBalance', href: '/accounts/reports/trial-balance' },
    { key: 'incomeExpense', href: '/accounts/reports/income-expense' },
    { key: 'funds', href: '/accounts/reports/funds' },
    { key: 'balanceSheet', href: '/accounts/reports/balance-sheet' },
    { key: 'cashFlow', href: '/accounts/reports/cash-flow' },
  ] as const;
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <h2 className="text-xl font-semibold">{t('title')}</h2>
      <ul className="grid gap-(--gap) sm:grid-cols-2" data-testid="accounts-reports">
        {reports.map((r) => (
          <li key={r.key}>
            <Link
              href={r.href}
              className="bg-card rounded-card hover:bg-muted focus-visible:ring-ring flex h-full flex-col gap-1 border p-3 focus-visible:ring-3 focus-visible:outline-none"
              data-testid={`report-link-${r.key}`}
            >
              <span className="font-semibold">{t(`${r.key}.title`)}</span>
              <span className="text-muted-foreground text-sm">{t(`${r.key}.hint`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
