'use client';

import { useQuery } from '@tanstack/react-query';
import {
  REPORT_MAX_MONTHS,
  addMonths,
  formatMonth,
  formatTaka,
  monthRange,
  type DonorReport,
} from '@jantrik/shared';
import { DownloadIcon, PrinterIcon, XIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import {
  MoneyCell,
  MonthSelect,
  PrintHeading,
  Signatures,
  TD,
  TH,
  TH_END,
  useFunds,
  useInstituteToday,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  downloadCsv,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { monthsAround, queryString } from '@/lib/chanda';

export default function DonorReportPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <Report />
        </Suspense>
      </div>
    </PageGate>
  );
}

/** The default period: the last six months, this one included. */
const DEFAULT_MONTHS = 6;

/**
 * Donor-wise giving (DC-17): per donor and fund, what they gave month by month (live donations,
 * by the month received) and, for a regular donor, what the pledge asked, what was paid towards
 * those months and the dues, over at most 12 months; on screen, on A4 and as a CSV.
 */
function Report() {
  const t = useTranslations('donations.report');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const params = useSearchParams();
  const router = useRouter();
  const { client, session } = useAuth();
  const describe = useDonationError();
  const fundName = useFundName();
  const today = useInstituteToday();
  const funds = useFunds();
  const donorId = params.get('donor') ?? '';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [fundId, setFundId] = useState('');
  const [downloading, setDownloading] = useState(false);
  const current = today?.month ?? '';
  const end = to || current;
  const start = from || (current ? addMonths(end, -(DEFAULT_MONTHS - 1)) : '');
  const valid = !!start && start <= end && monthRange(start, end).length <= REPORT_MAX_MONTHS;
  const q = queryString({ from: start, to: end, donorId, fundId });
  const report = useQuery({
    queryKey: donationKeys.donorReport(session?.tenant?.id, q),
    queryFn: () => client.api<DonorReport>(`/donations/reports/donors?${q}`),
    enabled: valid,
  });
  if (!today) return <Skeleton className="h-96 w-full" />;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const fund = funds.data?.funds.find((f) => f.id === fundId);
  const donorName = donorId ? report.data?.rows[0]?.donor.name : undefined;
  const period = `${formatMonth(start, locale)} – ${formatMonth(end, locale)}`;
  const csv = async () => {
    setDownloading(true);
    try {
      await downloadCsv(
        client,
        `/donations/reports/donors/csv?${queryString({ from: start, to: end, donorId, fundId, locale })}`,
        `donors-${start}-${end}.csv`,
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <div className="flex flex-col gap-1 print:hidden">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose text-sm">{t('subtitle')}</p>
      </div>
      <div className="grid gap-(--gap) sm:grid-cols-3 print:hidden">
        <MonthSelect
          id="report-from"
          label={t('from')}
          value={start}
          onChange={setFrom}
          months={monthsAround(current, 36, 12)}
        />
        <MonthSelect
          id="report-to"
          label={t('to')}
          value={end}
          onChange={setTo}
          months={monthsAround(current, 36, 12)}
        />
        <SelectField
          id="report-fund"
          label={t('fund')}
          value={fundId}
          onChange={setFundId}
          placeholder={t('allFunds')}
          options={(funds.data?.funds ?? []).map((f) => ({ value: f.id, label: fundName(f) }))}
        />
      </div>
      {donorId && (
        <p className="flex flex-wrap items-center gap-2 print:hidden" data-testid="report-donor">
          {donorName ? t('oneDonor', { name: donorName }) : t('oneDonorNoRows')}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => router.replace('/donations/report')}
          >
            <XIcon aria-hidden />
            {t('allDonors')}
          </Button>
        </p>
      )}
      {!valid ? (
        <p className="text-destructive" role="alert">
          {t('badPeriod', { max: REPORT_MAX_MONTHS })}
        </p>
      ) : report.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : report.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(report.error)}`}
          onRetry={() => void report.refetch()}
        />
      ) : report.data.rows.length === 0 ? (
        <p className="text-muted-foreground" data-testid="report-empty">
          {t('empty')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap justify-end gap-2 print:hidden">
            <Button variant="outline" onClick={() => window.print()}>
              <PrinterIcon aria-hidden />
              {tCommon('print')}
            </Button>
            <Button variant="outline" onClick={() => void csv()} disabled={downloading}>
              <DownloadIcon aria-hidden />
              {tCommon('csv')}
            </Button>
          </div>
          <div className="print-area flex flex-col gap-3" data-testid="donor-report">
            <PrintHeading
              title={t('title')}
              lines={[period, fund ? `${t('fund')}: ${fundName(fund)}` : null].filter(Boolean)}
            />

            {/* Phones: one card per donor and fund. */}
            <ul className="bg-card rounded-card divide-y border sm:hidden print:hidden">
              {report.data.rows.map((r) => (
                <li
                  key={`${r.donor.id}-${r.fund.id}`}
                  className="flex flex-col gap-1 p-3"
                  data-testid="report-card"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-medium break-words">{r.donor.name}</span>
                    <span className="font-semibold whitespace-nowrap tabular-nums">
                      {taka(r.givenPaisa)}
                    </span>
                  </div>
                  <p className="text-muted-foreground text-sm">
                    {fundName(r.fund)}
                    {r.fundClosed && <FundClosedTag />}
                  </p>
                  {r.pledge && (
                    <p className="text-sm tabular-nums" data-testid="report-card-pledge">
                      {t('pledgeLine', {
                        asked: taka(r.pledge.askedPaisa),
                        paid: taka(r.pledge.paidPaisa),
                        dues: taka(r.pledge.duesPaisa),
                      })}
                    </p>
                  )}
                </li>
              ))}
            </ul>

            {/* Desks and paper: month by month. */}
            <div className="hidden overflow-x-auto sm:block print:block print:overflow-visible">
              <table className="bg-card w-full border text-sm" data-testid="report-table">
                <thead className="bg-muted print:bg-transparent">
                  <tr>
                    <th className={TH}>{t('donor')}</th>
                    <th className={TH}>{t('fund')}</th>
                    {report.data.months.map((m) => (
                      <th key={m} className={`${TH_END} whitespace-nowrap`}>
                        {formatMonth(m, locale)}
                      </th>
                    ))}
                    <th className={TH_END}>{t('given')}</th>
                    <th className={TH_END}>{t('asked')}</th>
                    <th className={TH_END}>{t('paid')}</th>
                    <th className={TH_END}>{t('dues')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {report.data.rows.map((r) => (
                    <tr key={`${r.donor.id}-${r.fund.id}`} data-testid="report-row">
                      <td className={TD}>
                        {r.donor.name}
                        {r.donor.phone && (
                          <span className="text-muted-foreground block font-mono text-xs">
                            {r.donor.phone}
                          </span>
                        )}
                      </td>
                      <td className={TD}>
                        {fundName(r.fund)}
                        {r.fundClosed && <FundClosedTag />}
                      </td>
                      {r.byMonth.map((paisa, i) => (
                        <MoneyCell key={report.data.months[i]} paisa={paisa} blankZero />
                      ))}
                      <MoneyCell paisa={r.givenPaisa} />
                      {r.pledge ? (
                        <>
                          <MoneyCell paisa={r.pledge.askedPaisa} />
                          <MoneyCell paisa={r.pledge.paidPaisa} />
                          <MoneyCell paisa={r.pledge.duesPaisa} />
                        </>
                      ) : (
                        <td className={TD} colSpan={3} />
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 font-semibold">
                  <tr>
                    <td className={TD} colSpan={2}>
                      {t('total')}
                    </td>
                    {report.data.totals.byMonth.map((paisa, i) => (
                      <MoneyCell key={report.data.months[i]} paisa={paisa} />
                    ))}
                    <MoneyCell paisa={report.data.totals.givenPaisa} />
                    <MoneyCell paisa={report.data.totals.askedPaisa} />
                    <MoneyCell paisa={report.data.totals.paidPaisa} />
                    <MoneyCell paisa={report.data.totals.duesPaisa} />
                  </tr>
                  {report.data.totals.closedDuesPaisa > 0 && (
                    <tr
                      className="text-muted-foreground font-normal"
                      data-testid="report-closed-dues"
                    >
                      <td className={TD} colSpan={report.data.months.length + 5}>
                        {t('closedDues')}
                      </td>
                      <MoneyCell paisa={report.data.totals.closedDuesPaisa} />
                    </tr>
                  )}
                </tfoot>
              </table>
            </div>
            {report.data.totals.closedDuesPaisa > 0 && (
              <p className="text-sm sm:hidden print:hidden" data-testid="report-closed-dues-line">
                {t('closedDuesLine', { amount: taka(report.data.totals.closedDuesPaisa) })}
              </p>
            )}
            <p className="text-muted-foreground text-sm">{t('note')}</p>
            <Signatures roles={[t('signAccountant'), t('signHead'), t('signCommittee')]} />
          </div>
        </>
      )}
    </div>
  );
}

/** A closed fund's row (DC-33): its dues cannot be collected, and are not in the total. */
function FundClosedTag() {
  const t = useTranslations('donations.report');
  return (
    <span
      className="bg-muted text-muted-foreground ms-1.5 inline-block rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap"
      data-testid="report-fund-closed"
    >
      {t('fundClosed')}
    </span>
  );
}
