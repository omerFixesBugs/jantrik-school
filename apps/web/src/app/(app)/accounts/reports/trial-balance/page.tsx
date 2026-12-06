'use client';

import { formatDate, type TrialBalanceReport } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AccountsTabs,
  NotStarted,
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
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';

export default function TrialBalancePage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <TrialBalanceScreen />
      </div>
    </PageGate>
  );
}

/** Each account's balance on a day in the debit or credit column; both columns' totals agree. */
function TrialBalanceScreen() {
  const t = useTranslations('accounts.trialBalance');
  const tCommon = useTranslations('accounts.common');
  const tLedger = useTranslations('accounts.ledger');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const [picked, setPicked] = useState('');
  const [fundId, setFundId] = useState('');
  const asOf = picked || today;
  const ok = !!asOf && asOf <= today;
  const path = `/accounts/reports/trial-balance?asOf=${asOf}${fundId ? `&fundId=${fundId}` : ''}`;
  const report = useReport<TrialBalanceReport>('trial-balance', path, ok);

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
  const fund = setup.data.funds.find((f) => f.id === fundId);

  return (
    <div
      className="print-area flex flex-col gap-(--section-gap)"
      data-testid="report-trial-balance"
    >
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/trial-balance?', '/trial-balance/csv?')}
        csvName={`trial-balance-${asOf}.csv`}
        ready={ok && !!report.data}
      >
        <div className="grid max-w-xl gap-(--gap) sm:grid-cols-2">
          <TextField
            id="trial-balance-date"
            type="date"
            label={t('asOf')}
            value={asOf}
            max={today}
            onChange={setPicked}
          />
          <SelectField
            id="trial-balance-fund"
            label={tLedger('fund')}
            value={fundId}
            onChange={setFundId}
            placeholder={tLedger('allFunds')}
            options={setup.data.funds.map((f) => ({ value: f.id, label: name(f) }))}
          />
        </div>
      </ReportHeader>
      <PrintTitle
        title={t('title')}
        lines={[
          t('asOfLine', { date: formatDate(asOf, locale, 'long') }),
          ...(fund ? [name(fund)] : []),
        ]}
      />
      {ok && (
        <ReportState query={report}>
          {(r) => (
            <div className="bg-card rounded-card overflow-x-auto border print:border-0">
              <table className="w-full text-sm" data-testid="trial-balance-table">
                <thead>
                  <tr className="border-b">
                    <th className={TH}>{t('account')}</th>
                    <th className={TH_END}>{t('debit')}</th>
                    <th className={TH_END}>{t('credit')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {r.rows.map((row) => (
                    <tr key={row.account.id} data-testid="trial-balance-row">
                      <td className={TD}>{label(row.account)}</td>
                      <MoneyCell paisa={row.debitPaisa} blankZero />
                      <MoneyCell paisa={row.creditPaisa} blankZero />
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t font-semibold" data-testid="trial-balance-total">
                    <td className={TD}>{tCommon('total')}</td>
                    <MoneyCell paisa={r.debitPaisa} />
                    <MoneyCell paisa={r.creditPaisa} />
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
