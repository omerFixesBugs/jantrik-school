'use client';

import { formatDate, monthSoFar, reportRangeOk, type LedgerReport } from '@jantrik/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import {
  AccountsTabs,
  NotStarted,
  PeriodFields,
  PrintTitle,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import {
  Balance,
  MoneyCell,
  ReportHeader,
  ReportState,
  TD,
  TH,
  TH_END,
  useReport,
} from '@/components/accounts/report-kit';
import { LoadError } from '@/components/fees/counter/kit';
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';

export default function LedgerPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Suspense>
          <Ledger />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * An account's ledger over a period (this month by default): the opening balance, each line with
 * the balance after it, the closing balance. For a cash or bank account it is the cash (bank)
 * book, with each day's in, out and closing balance. `?account=` picks the account.
 */
function Ledger() {
  const t = useTranslations('accounts.ledger');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const router = useRouter();
  const params = useSearchParams();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const month = today ? monthSoFar(today) : { from: '', to: '' };
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const [fundId, setFundId] = useState('');
  const from = period?.from ?? month.from;
  const to = period?.to ?? month.to;
  const cash = setup.data?.accounts.find((a) => a.systemKey === 'CASH')?.id ?? '';
  const accountId = params.get('account') ?? cash;
  const ok = !!accountId && !!from && !!to && reportRangeOk(from, to) && to <= today;
  const path = `/accounts/reports/ledger?accountId=${accountId}&from=${from}&to=${to}${fundId ? `&fundId=${fundId}` : ''}`;
  const report = useReport<LedgerReport>('ledger', path, ok);

  if (setup.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  if (!setup.data.settings) return <NotStarted />;
  const account = setup.data.accounts.find((a) => a.id === accountId);
  const title = account?.book
    ? account.book === 'CASH'
      ? t('cashBook')
      : t('bankBook')
    : t('title');

  return (
    <div className="print-area flex flex-col gap-(--section-gap)" data-testid="report-ledger">
      <ReportHeader
        title={title}
        intro={t('intro')}
        csvPath={path.replace('/ledger?', '/ledger/csv?')}
        csvName={`ledger-${account?.code ?? ''}-${from}-${to}.csv`}
        ready={ok && !!report.data}
      >
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <SelectField
            id="ledger-account"
            label={t('account')}
            value={accountId}
            onChange={(v) => router.replace(`/accounts/reports/ledger?account=${v}`)}
            options={setup.data.accounts.map((a) => ({ value: a.id, label: label(a) }))}
          />
          <SelectField
            id="ledger-fund"
            label={t('fund')}
            value={fundId}
            onChange={setFundId}
            placeholder={t('allFunds')}
            options={setup.data.funds.map((f) => ({ value: f.id, label: name(f) }))}
          />
        </div>
        <PeriodFields
          idPrefix="ledger"
          from={from}
          to={to}
          today={today}
          onChange={(f, tt) => setPeriod({ from: f, to: tt })}
          error={ok ? null : tCommon('badPeriod')}
        />
      </ReportHeader>
      {account && (
        <PrintTitle
          title={`${title}: ${label(account)}`}
          lines={[
            tCommon('period', {
              from: formatDate(from, locale, 'long'),
              to: formatDate(to, locale, 'long'),
            }),
          ]}
        />
      )}
      {ok && (
        <ReportState query={report}>
          {(r) => (
            <>
              <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                <table className="w-full text-sm" data-testid="ledger-table">
                  <thead>
                    <tr className="border-b">
                      <th className={TH}>{t('date')}</th>
                      <th className={TH}>{t('voucher')}</th>
                      <th className={TH}>{t('narration')}</th>
                      <th className={TH_END}>{t('debit')}</th>
                      <th className={TH_END}>{t('credit')}</th>
                      <th className={TH_END}>{t('balance')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    <tr className="font-medium" data-testid="ledger-opening">
                      <td className={TD}>{formatDate(r.from, locale)}</td>
                      <td className={TD} colSpan={4}>
                        {t('opening')}
                      </td>
                      <td className={`${TD} text-end`}>
                        <Balance paisa={r.openingPaisa} />
                      </td>
                    </tr>
                    {r.rows.map((row, i) => (
                      <tr key={`${row.voucherId}-${i}`} data-testid="ledger-row">
                        <td className={`${TD} whitespace-nowrap`}>
                          {formatDate(row.date, locale)}
                        </td>
                        <td className={TD}>
                          <Link
                            href={`/accounts/vouchers/${row.voucherId}`}
                            className="text-link font-mono"
                          >
                            {row.number}
                          </Link>
                        </td>
                        <td className={TD}>
                          {row.narration}
                          {row.note && (
                            <span className="text-muted-foreground block text-xs">{row.note}</span>
                          )}
                          {!fundId && (
                            <span className="text-muted-foreground block text-xs">
                              {name(row.fund)}
                            </span>
                          )}
                        </td>
                        <MoneyCell paisa={row.debitPaisa} blankZero />
                        <MoneyCell paisa={row.creditPaisa} blankZero />
                        <td className={`${TD} text-end whitespace-nowrap`}>
                          <Balance paisa={row.balancePaisa} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t font-semibold" data-testid="ledger-closing">
                      <td className={TD}>{formatDate(r.to, locale)}</td>
                      <td className={TD} colSpan={2}>
                        {t('closing')}
                      </td>
                      <MoneyCell paisa={r.debitPaisa} />
                      <MoneyCell paisa={r.creditPaisa} />
                      <td className={`${TD} text-end whitespace-nowrap`}>
                        <Balance paisa={r.closingPaisa} />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {r.days.length > 0 && (
                <section className="flex flex-col gap-2" aria-labelledby="ledger-days">
                  <h3 id="ledger-days" className="font-semibold">
                    {t('days')}
                  </h3>
                  <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                    <table className="w-full text-sm" data-testid="ledger-days">
                      <thead>
                        <tr className="border-b">
                          <th className={TH}>{t('date')}</th>
                          <th className={TH_END}>{t('in')}</th>
                          <th className={TH_END}>{t('out')}</th>
                          <th className={TH_END}>{t('dayClosing')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {r.days.map((d) => (
                          <tr key={d.date}>
                            <td className={TD}>{formatDate(d.date, locale)}</td>
                            <MoneyCell paisa={d.debitPaisa} />
                            <MoneyCell paisa={d.creditPaisa} />
                            <td className={`${TD} text-end`}>
                              <Balance paisa={d.closingPaisa} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}
        </ReportState>
      )}
    </div>
  );
}
