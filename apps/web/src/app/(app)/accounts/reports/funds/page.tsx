'use client';

import { formatDate, monthSoFar, reportRangeOk, type FundsReport } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AccountsTabs,
  NotStarted,
  PeriodFields,
  PrintTitle,
  SignatureLines,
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

export default function FundsReportPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <FundsScreen />
      </div>
    </PageGate>
  );
}

const COLUMNS = ['opening', 'in', 'out', 'transfersIn', 'transfersOut', 'closing'] as const;
const FIELD = {
  opening: 'openingPaisa',
  in: 'inPaisa',
  out: 'outPaisa',
  transfersIn: 'transfersInPaisa',
  transfersOut: 'transfersOutPaisa',
  closing: 'closingPaisa',
} as const;

/** Each fund's money over a period: opening, in, out, transfers in and out, closing. */
function FundsScreen() {
  const t = useTranslations('accounts.fundsReport');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const name = useName();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const month = today ? monthSoFar(today) : { from: '', to: '' };
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const from = period?.from ?? month.from;
  const to = period?.to ?? month.to;
  const ok = !!from && !!to && reportRangeOk(from, to) && to <= today;
  const path = `/accounts/reports/funds?from=${from}&to=${to}`;
  const report = useReport<FundsReport>('funds', path, ok);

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
    <div className="print-area flex flex-col gap-(--section-gap)" data-testid="report-funds">
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/funds?', '/funds/csv?')}
        csvName={`funds-${from}-${to}.csv`}
        ready={ok && !!report.data}
      >
        <PeriodFields
          idPrefix="funds-report"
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
          {(r) => (
            <div className="bg-card rounded-card overflow-x-auto border print:border-0">
              <table className="w-full text-sm" data-testid="funds-table">
                <thead>
                  <tr className="border-b">
                    <th className={TH}>{t('fund')}</th>
                    {COLUMNS.map((c) => (
                      <th key={c} className={TH_END}>
                        {t(c)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {r.rows.map((row) => (
                    <tr key={row.fund.id} data-testid="funds-row">
                      <td className={TD}>
                        {name(row.fund)}
                        {row.fund.restricted && (
                          <span className="text-muted-foreground block text-xs">
                            {tCommon('restricted')}
                          </span>
                        )}
                      </td>
                      {COLUMNS.map((c) => (
                        <MoneyCell key={c} paisa={row[FIELD[c]]} />
                      ))}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t font-semibold">
                    <td className={TD}>{tCommon('total')}</td>
                    {COLUMNS.map((c) => (
                      <MoneyCell key={c} paisa={r.totals[FIELD[c]]} />
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </ReportState>
      )}
      <SignatureLines roles={[t('signAccountant'), t('signHead'), t('signCommittee')]} />
    </div>
  );
}
