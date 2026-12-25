'use client';

import {
  CASH_FLOW_CLASSES,
  formatDate,
  monthSoFar,
  reportRangeOk,
  type CashFlowReport,
} from '@jantrik/shared';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import {
  AccountsTabs,
  Money,
  NotStarted,
  PeriodFields,
  PrintTitle,
  SignatureLines,
  useAccountLabel,
  useAccountsError,
  useAccountsRoles,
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
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { urlPeriod } from '@/lib/accounts-reports';

export default function CashFlowPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Suspense>
          <CashFlowScreen />
        </Suspense>
      </div>
    </PageGate>
  );
}

const SECTION_KEY = {
  OPERATING: 'operating',
  INVESTING: 'investing',
  FINANCING: 'financing',
} as const;

/** A money cell that may be below zero (money out): a real minus sign, never colour alone. */
function SignedCell({ paisa, testId }: { paisa: number; testId?: string }) {
  return (
    <td className="num px-3 py-2 text-end whitespace-nowrap" data-testid={testId}>
      <Money paisa={paisa} />
    </td>
  );
}

/**
 * The cash flow statement (phase 2 item 7c, direct): the cash and bank at the start, each
 * account's money in and out by class (operating, investing, financing), the transfers between
 * funds in one fund's view, and the cash and bank at the end, from the books. A line placed by the
 * default rule outside operating is marked. `?from=`, `?to=` and `?fund=` set the first view.
 */
function CashFlowScreen() {
  const t = useTranslations('accounts.cashFlow');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const { manages } = useAccountsRoles();
  const params = useSearchParams();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const start = setup.data?.settings?.booksStartDate ?? '';
  const month = today ? monthSoFar(today) : { from: '', to: '' };
  // The month so far by default, from the books' start if they began this month.
  const firstDay = start && month.from < start ? start : month.from;
  // Only real calendar dates from the URL; anything else opens the default period (review
  // round 1 of #170).
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(() =>
    urlPeriod(params.get('from'), params.get('to')),
  );
  const [fundId, setFundId] = useState(params.get('fund') ?? '');
  const from = period?.from ?? firstDay;
  const to = period?.to ?? month.to;
  const ok = !!from && !!to && !!start && reportRangeOk(from, to) && to <= today && from >= start;
  const path = `/accounts/reports/cash-flow?from=${from}&to=${to}${fundId ? `&fundId=${fundId}` : ''}`;
  const report = useReport<CashFlowReport>('cash-flow', path, ok);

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
    <div className="print-area flex flex-col gap-(--section-gap)" data-testid="report-cash-flow">
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/cash-flow?', '/cash-flow/csv?')}
        csvName={`cash-flow-${from}-${to}.csv`}
        ready={ok && !!report.data}
      >
        <div className="grid max-w-md gap-(--gap)">
          <SelectField
            id="cash-flow-fund"
            label={t('fund')}
            value={fundId}
            onChange={setFundId}
            placeholder={t('allFunds')}
            options={setup.data.funds.map((f) => ({ value: f.id, label: name(f) }))}
          />
        </div>
        <PeriodFields
          idPrefix="cash-flow"
          from={from}
          to={to}
          today={today}
          onChange={(f, tt) => setPeriod({ from: f, to: tt })}
          error={ok ? null : t('badPeriod', { date: formatDate(start, locale) })}
        />
      </ReportHeader>
      <PrintTitle
        title={t('title')}
        lines={[
          tCommon('period', {
            from: formatDate(from, locale, 'long'),
            to: formatDate(to, locale, 'long'),
          }),
          ...(fund ? [name(fund)] : []),
        ]}
      />
      {ok && (
        <ReportState query={report}>
          {(r) => {
            const flagged = CASH_FLOW_CLASSES.some((c) =>
              r[SECTION_KEY[c]].lines.some((l) => l.flagged),
            );
            const books = (pick: 'openingPaisa' | 'closingPaisa') =>
              r.books.map((b) => (
                <tr key={`${pick}-${b.account.id}`} className="text-muted-foreground">
                  <td className={`${TD} ps-6`}>{label(b.account)}</td>
                  <SignedCell paisa={b[pick]} />
                </tr>
              ));
            return (
              <div className="flex flex-col gap-2">
                <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                  <table className="w-full text-sm" data-testid="cash-flow-table">
                    <thead>
                      <tr className="border-b">
                        <th className={TH}>{t('account')}</th>
                        <th className={TH_END}>{t('amount')}</th>
                      </tr>
                    </thead>
                    <tbody className="border-b">
                      <tr className="font-semibold" data-testid="cf-opening">
                        <td className={TD}>{t('opening')}</td>
                        <SignedCell paisa={r.openingPaisa} />
                      </tr>
                      {books('openingPaisa')}
                    </tbody>
                    {CASH_FLOW_CLASSES.map((c) => {
                      const s = r[SECTION_KEY[c]];
                      return (
                        <tbody key={c} className="border-b" data-testid={`cf-${SECTION_KEY[c]}`}>
                          <tr>
                            <th className={`${TH} bg-muted`} colSpan={2} scope="colgroup">
                              {t(`class.${c}`)}
                            </th>
                          </tr>
                          {s.lines.length === 0 ? (
                            <tr>
                              <td className={`${TD} text-muted-foreground ps-6`} colSpan={2}>
                                {t('none')}
                              </td>
                            </tr>
                          ) : (
                            s.lines.map((l) => (
                              <tr key={l.account.id} data-testid="cf-row">
                                <td className={`${TD} ps-6`}>
                                  {label(l.account)}
                                  {l.flagged && (
                                    <span
                                      className="bg-warning-soft text-warning ms-2 inline-block rounded-full px-2 text-xs font-medium"
                                      data-testid="cf-flagged"
                                    >
                                      {t('flagged')}
                                    </span>
                                  )}
                                </td>
                                <SignedCell paisa={l.paisa} />
                              </tr>
                            ))
                          )}
                          <tr className="font-semibold">
                            <td className={TD}>{t(`net.${c}`)}</td>
                            <SignedCell paisa={s.totalPaisa} />
                          </tr>
                        </tbody>
                      );
                    })}
                    <tfoot>
                      {(r.fund || r.transfersPaisa !== 0) && (
                        <tr data-testid="cf-transfers">
                          <td className={TD}>{t('transfers')}</td>
                          <SignedCell paisa={r.transfersPaisa} />
                        </tr>
                      )}
                      <tr className="font-semibold" data-testid="cf-net">
                        <td className={TD}>{t('netChange')}</td>
                        <SignedCell paisa={r.netPaisa} />
                      </tr>
                      <tr className="border-t-2 font-semibold" data-testid="cf-closing">
                        <td className={TD}>{t('closing')}</td>
                        <SignedCell paisa={r.closingPaisa} />
                      </tr>
                      {books('closingPaisa')}
                      {r.differencePaisa !== 0 && (
                        <tr className="text-destructive font-semibold" data-testid="cf-difference">
                          <td className={TD}>{t('difference')}</td>
                          <SignedCell paisa={r.differencePaisa} />
                        </tr>
                      )}
                    </tfoot>
                  </table>
                </div>
                {r.differencePaisa !== 0 && (
                  <p className="text-destructive text-sm font-medium" role="alert">
                    {t('differenceHelp')}
                  </p>
                )}
                {flagged && (
                  <p className="text-muted-foreground max-w-prose text-sm print:hidden">
                    {t('flaggedNote')}{' '}
                    {manages && (
                      <Link href="/accounts/setup#accounts-chart" className="text-link font-medium">
                        {t('goToChart')}
                      </Link>
                    )}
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
