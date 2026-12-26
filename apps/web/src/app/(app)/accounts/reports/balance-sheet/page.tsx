'use client';

import {
  formatDate,
  formatFinancialYear,
  type BalanceSheetReport,
  type BalanceSheetSectionView,
} from '@jantrik/shared';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment, Suspense, useState } from 'react';
import {
  AccountsTabs,
  Money,
  NotStarted,
  PrintTitle,
  SignatureLines,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import {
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
import { urlDay } from '@/lib/accounts-reports';

export default function BalanceSheetPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Suspense>
          <BalanceSheetScreen />
        </Suspense>
      </div>
    </PageGate>
  );
}

/** A money cell that may be below zero: a real minus sign (never colour alone). */
function SignedCell({ paisa, testId }: { paisa: number; testId?: string }) {
  return (
    <td className="num px-3 py-2 text-end whitespace-nowrap" data-testid={testId}>
      <Money paisa={paisa} />
    </td>
  );
}

/**
 * The balance sheet (phase 2 item 7c): on a day from the books' start to today, assets,
 * liabilities and the funds by group and account, a column per fund and the total, plus the
 * surplus by financial year (the owner, 20 Dec 2026): of earlier years (left out when zero) and of
 * the year holding the day. An odd balance stays in its section, negative and marked. If the
 * sides ever differ, the difference shows in red: never a balancing figure. `?asOf=` and `?fund=`
 * set the first view.
 */
function BalanceSheetScreen() {
  const t = useTranslations('accounts.balanceSheet');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const params = useSearchParams();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const start = setup.data?.settings?.booksStartDate ?? '';
  // Only a real calendar date from the URL; anything else opens today (review round 1 of #170).
  const [picked, setPicked] = useState<string>(urlDay(params.get('asOf')) ?? '');
  const [fundId, setFundId] = useState(params.get('fund') ?? '');
  const asOf = picked || today;
  const ok = !!asOf && !!start && asOf <= today && asOf >= start;
  const path = `/accounts/reports/balance-sheet?asOf=${asOf}${fundId ? `&fundId=${fundId}` : ''}`;
  const report = useReport<BalanceSheetReport>('balance-sheet', path, ok);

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
      data-testid="report-balance-sheet"
    >
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/balance-sheet?', '/balance-sheet/csv?')}
        csvName={`balance-sheet-${asOf}.csv`}
        ready={ok && !!report.data}
      >
        <div className="grid max-w-xl gap-(--gap) sm:grid-cols-2">
          <TextField
            id="balance-sheet-date"
            type="date"
            label={t('asOf')}
            value={asOf}
            min={start}
            max={today}
            onChange={setPicked}
            error={ok ? null : t('badDay', { date: formatDate(start, locale) })}
          />
          <SelectField
            id="balance-sheet-fund"
            label={t('fund')}
            value={fundId}
            onChange={setFundId}
            placeholder={t('allFunds')}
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
          {(r) => {
            // A column per fund only for every fund together (one fund: its total is its column).
            const funds = r.fund === null && r.funds.length > 1 ? r.funds : [];
            const cols = funds.length + 2;
            const cells = (byFund: Record<string, number>, total: number) => (
              <>
                {funds.map((f) => (
                  <SignedCell key={f.id} paisa={byFund[f.id] ?? 0} />
                ))}
                <SignedCell paisa={total} />
              </>
            );
            const section = (
              key: 'assets' | 'liabilities' | 'equity',
              kind: 'ASSET' | 'LIABILITY' | 'EQUITY',
              total: string,
              s: BalanceSheetSectionView,
            ) => (
              <tbody className="border-b" data-testid={`bs-${key}`}>
                <tr>
                  <th className={`${TH} bg-muted`} colSpan={cols} scope="colgroup">
                    {t(key)}
                  </th>
                </tr>
                {s.groups.map((g) => (
                  <Fragment key={g.group?.id ?? (g.cashAndBank ? 'books' : 'other')}>
                    <tr>
                      <td className={`${TD} font-medium`} colSpan={cols}>
                        {g.group
                          ? name(g.group)
                          : g.cashAndBank
                            ? t('otherCashAndBank')
                            : t(`other.${kind}`)}
                      </td>
                    </tr>
                    {g.rows.map((row) => (
                      <tr key={row.account.id} data-testid="bs-row">
                        <td className={`${TD} ps-6`}>
                          {label(row.account)}
                          {row.odd && kind !== 'EQUITY' && (
                            <span
                              className="text-destructive ms-2 text-xs font-medium"
                              data-testid="bs-odd"
                            >
                              ({t(`odd${kind}`)})
                            </span>
                          )}
                        </td>
                        {cells(row.byFund, row.totalPaisa)}
                      </tr>
                    ))}
                  </Fragment>
                ))}
                <tr className="font-semibold" data-testid={`bs-total-${key}`}>
                  <td className={TD}>{total}</td>
                  {cells(s.byFund, s.totalPaisa)}
                </tr>
              </tbody>
            );
            const nothing =
              r.assets.groups.length + r.liabilities.groups.length + r.equity.groups.length === 0 &&
              r.earlierSurplusPaisa === 0 &&
              r.yearSurplusPaisa === 0;
            const earlierShown =
              r.earlierSurplusPaisa !== 0 ||
              Object.values(r.earlierSurplusByFund).some((v) => v !== 0);
            const yearLabel = formatFinancialYear(r.financialYear.label, locale);
            return (
              <div className="flex flex-col gap-2">
                {nothing && (
                  <p className="text-muted-foreground text-sm" data-testid="bs-empty">
                    {t('empty')}
                  </p>
                )}
                <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                  <table className="w-full text-sm" data-testid="balance-sheet-table">
                    <thead>
                      <tr className="border-b">
                        <th className={TH}>{t('account')}</th>
                        {funds.map((f) => (
                          <th key={f.id} className={TH_END}>
                            {name(f)}
                          </th>
                        ))}
                        <th className={TH_END}>{r.fund ? name(r.fund) : tCommon('total')}</th>
                      </tr>
                    </thead>
                    {section('assets', 'ASSET', t('totalAssets'), r.assets)}
                    {section('liabilities', 'LIABILITY', t('totalLiabilities'), r.liabilities)}
                    {section('equity', 'EQUITY', t('totalEquity'), r.equity)}
                    <tbody>
                      {earlierShown && (
                        <tr data-testid="bs-surplus-earlier">
                          <td className={TD}>
                            {r.earlierSurplusPaisa < 0 ? t('earlierDeficit') : t('earlierSurplus')}
                          </td>
                          {cells(r.earlierSurplusByFund, r.earlierSurplusPaisa)}
                        </tr>
                      )}
                      <tr data-testid="bs-surplus">
                        <td className={TD}>
                          {r.yearSurplusPaisa < 0
                            ? t('yearDeficit', { label: yearLabel })
                            : t('yearSurplus', { label: yearLabel })}
                          <Link
                            href="/accounts/reports/income-expense"
                            className="text-link ms-2 text-xs print:hidden"
                          >
                            {t('surplusLink')}
                          </Link>
                          <span className="text-muted-foreground block text-xs">
                            {t('yearPeriod', {
                              from: formatDate(r.yearFrom, locale),
                              to: formatDate(r.asOf, locale),
                            })}
                          </span>
                        </td>
                        {cells(r.yearSurplusByFund, r.yearSurplusPaisa)}
                      </tr>
                    </tbody>
                    <tfoot className="border-t-2">
                      <tr className="font-semibold" data-testid="bs-assets-line">
                        <td className={TD}>{t('totalAssets')}</td>
                        {cells(r.assets.byFund, r.assets.totalPaisa)}
                      </tr>
                      <tr className="font-semibold" data-testid="bs-claims-line">
                        <td className={TD}>{t('claims')}</td>
                        {cells(r.claimsByFund, r.claimsPaisa)}
                      </tr>
                      {!r.balanced && (
                        <tr className="text-destructive font-semibold" data-testid="bs-difference">
                          <td className={TD}>{t('difference')}</td>
                          {cells(r.differenceByFund, r.differencePaisa)}
                        </tr>
                      )}
                    </tfoot>
                  </table>
                </div>
                {r.balanced ? (
                  <p className="text-muted-foreground text-sm" data-testid="bs-balanced">
                    {t('balanced')}
                  </p>
                ) : (
                  <p className="text-destructive text-sm font-medium" role="alert">
                    {t('differenceHelp')}
                  </p>
                )}
              </div>
            );
          }}
        </ReportState>
      )}
      <SignatureLines roles={[t('signAccountant'), t('signHead'), t('signCommittee')]} />
    </div>
  );
}
