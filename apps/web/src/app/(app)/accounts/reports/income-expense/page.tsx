'use client';

import { formatDate, monthSoFar, reportRangeOk, type IncomeExpenseReport } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment, useState } from 'react';
import {
  AccountsTabs,
  NotStarted,
  PeriodFields,
  PrintTitle,
  SignatureLines,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import {
  MoneyCell,
  ReportHeader,
  ReportState,
  TD,
  TH,
  TH_END,
  useReport,
} from '@/components/accounts/report-kit';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';

export default function IncomeExpensePage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <IncomeExpenseScreen />
      </div>
    </PageGate>
  );
}

/**
 * The income and expense statement for the committee: income and expense by group and account,
 * a column per fund and the total, the surplus or deficit; signature lines on paper.
 */
function IncomeExpenseScreen() {
  const t = useTranslations('accounts.incomeExpense');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const month = today ? monthSoFar(today) : { from: '', to: '' };
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const from = period?.from ?? month.from;
  const to = period?.to ?? month.to;
  const ok = !!from && !!to && reportRangeOk(from, to) && to <= today;
  const path = `/accounts/reports/income-expense?from=${from}&to=${to}`;
  const report = useReport<IncomeExpenseReport>('income-expense', path, ok);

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

  return (
    <div
      className="print-area flex flex-col gap-(--section-gap)"
      data-testid="report-income-expense"
    >
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/income-expense?', '/income-expense/csv?')}
        csvName={`income-expense-${from}-${to}.csv`}
        ready={ok && !!report.data}
      >
        <PeriodFields
          idPrefix="income-expense"
          from={from}
          to={to}
          today={today}
          onChange={(f, tt) => setPeriod({ from: f, to: tt })}
          error={ok ? null : tCommon('badPeriod')}
        />
      </ReportHeader>
      <PrintTitle
        title={t('title')}
        lines={[
          tCommon('period', {
            from: formatDate(from, locale, 'long'),
            to: formatDate(to, locale, 'long'),
          }),
        ]}
      />
      {ok && (
        <ReportState query={report}>
          {(r) => {
            const cols = r.funds.length + 2;
            const section = (key: 'income' | 'expense') => {
              const s = r[key];
              return (
                <tbody className="border-b" data-testid={`ie-${key}`}>
                  <tr>
                    <th className={`${TH} bg-muted`} colSpan={cols} scope="colgroup">
                      {t(key)}
                    </th>
                  </tr>
                  {s.groups.map((g) => (
                    <Fragment key={g.group?.id ?? 'none'}>
                      <tr>
                        <td className={`${TD} font-medium`} colSpan={cols}>
                          {g.group ? name(g.group) : t('noGroup')}
                        </td>
                      </tr>
                      {g.rows.map((row) => (
                        <tr key={row.account.id} data-testid="ie-row">
                          <td className={`${TD} ps-6`}>{label(row.account)}</td>
                          {r.funds.map((f) => (
                            <MoneyCell key={f.id} paisa={row.byFund[f.id] ?? 0} blankZero />
                          ))}
                          <MoneyCell paisa={row.totalPaisa} />
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                  <tr className="font-semibold">
                    <td className={TD}>{t(`total.${key}`)}</td>
                    {r.funds.map((f) => (
                      <MoneyCell key={f.id} paisa={s.byFund[f.id] ?? 0} />
                    ))}
                    <MoneyCell paisa={s.totalPaisa} />
                  </tr>
                </tbody>
              );
            };
            return (
              <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                <table className="w-full text-sm" data-testid="income-expense-table">
                  <thead>
                    <tr className="border-b">
                      <th className={TH}>{t('account')}</th>
                      {r.funds.map((f) => (
                        <th key={f.id} className={TH_END}>
                          {name(f)}
                        </th>
                      ))}
                      <th className={TH_END}>{tCommon('total')}</th>
                    </tr>
                  </thead>
                  {section('income')}
                  {section('expense')}
                  <tfoot>
                    <tr className="font-semibold" data-testid="ie-surplus">
                      <td className={TD}>{r.surplusPaisa < 0 ? t('deficit') : t('surplus')}</td>
                      {r.funds.map((f) => (
                        <MoneyCell key={f.id} paisa={r.surplusByFund[f.id] ?? 0} />
                      ))}
                      <MoneyCell paisa={r.surplusPaisa} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            );
          }}
        </ReportState>
      )}
      <SignatureLines roles={[t('signAccountant'), t('signHead'), t('signCommittee')]} />
    </div>
  );
}
