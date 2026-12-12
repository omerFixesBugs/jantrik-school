'use client';

import { useQuery } from '@tanstack/react-query';
import {
  MONTH_LIST_AHEAD,
  MONTH_LIST_PAST,
  formatCount,
  formatMonth,
  formatTaka,
  type ChandaMonthList,
  type PledgesResponse,
} from '@jantrik/shared';
import { CalendarHeartIcon, DownloadIcon, PlusIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import {
  MoneyCell,
  MonthSelect,
  PledgeStatusPill,
  PrintHeading,
  Signatures,
  TD,
  TH,
  TH_END,
  useCollectorName,
  useCollectors,
  useFunds,
  useInstituteToday,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  downloadCsv,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { ChoiceChip, SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { monthsAround, queryString } from '@/lib/chanda';

export default function ChandaPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <Chanda />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * Monthly chanda (build program item 6): a month's list of regular donors (what the month asks,
 * what is paid, earlier dues), for one collector or fund, to print on A4 or download; or every
 * regular donor with their dues. Dues are a reminder, never an invoice (DC-10).
 */
function Chanda() {
  const t = useTranslations('donations.chanda');
  const params = useSearchParams();
  const router = useRouter();
  const view = params.get('view') === 'all' ? 'all' : 'month';
  const { manages } = useDonationRoles();
  const today = useInstituteToday();
  const funds = useFunds();
  const collectors = useCollectors();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const [month, setMonth] = useState('');
  const [collectorId, setCollectorId] = useState('');
  const [fundId, setFundId] = useState('');
  if (!today) return <Skeleton className="h-96 w-full" />;
  const shownMonth = month || today.month;

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground max-w-prose text-sm">{t('subtitle')}</p>
        </div>
        {manages && (
          <ButtonLink href="/donations/chanda/new" data-testid="pledge-new">
            <PlusIcon aria-hidden />
            {t('newPledge')}
          </ButtonLink>
        )}
      </div>

      <div className="flex flex-wrap gap-2 print:hidden" role="group" aria-label={t('view')}>
        {(['month', 'all'] as const).map((v) => (
          <ChoiceChip
            key={v}
            type="radio"
            name="chanda-view"
            checked={view === v}
            onChange={() =>
              router.replace(v === 'all' ? '/donations/chanda?view=all' : '/donations/chanda')
            }
          >
            {t(v === 'month' ? 'viewMonth' : 'viewAll')}
          </ChoiceChip>
        ))}
      </div>

      <div className="grid gap-(--gap) sm:grid-cols-3 print:hidden">
        {view === 'month' && (
          <MonthSelect
            id="chanda-month"
            label={t('month')}
            value={shownMonth}
            onChange={setMonth}
            // DC-21: the API answers 24 months back to 12 ahead.
            months={monthsAround(today.month, MONTH_LIST_PAST, MONTH_LIST_AHEAD)}
          />
        )}
        <SelectField
          id="chanda-collector"
          label={t('collector')}
          value={collectorId}
          onChange={setCollectorId}
          placeholder={t('allCollectors')}
          options={(collectors.data ?? []).map((c) => ({
            value: c.id,
            label: c.isActive ? collectorName(c) : `${collectorName(c)} (${t('inactive')})`,
          }))}
        />
        <SelectField
          id="chanda-fund"
          label={t('fund')}
          value={fundId}
          onChange={setFundId}
          placeholder={t('allFunds')}
          options={(funds.data?.funds ?? []).map((f) => ({ value: f.id, label: fundName(f) }))}
        />
      </div>

      {view === 'month' ? (
        <MonthList month={shownMonth} collectorId={collectorId} fundId={fundId} />
      ) : (
        <PledgeList collectorId={collectorId} fundId={fundId} />
      )}
    </div>
  );
}

function MonthList({
  month,
  collectorId,
  fundId,
}: {
  month: string;
  collectorId: string;
  fundId: string;
}) {
  const t = useTranslations('donations.chanda');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const collectors = useCollectors();
  const funds = useFunds();
  const { manages } = useDonationRoles();
  const [downloading, setDownloading] = useState(false);
  const q = queryString({ month, collectorId, fundId });
  const list = useQuery({
    queryKey: donationKeys.chandaMonth(session?.tenant?.id, q),
    queryFn: () => client.api<ChandaMonthList>(`/donations/chanda/month?${q}`),
  });
  if (list.isPending) return <Skeleton className="h-64 w-full" />;
  if (list.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(list.error)}`}
        onRetry={() => void list.refetch()}
      />
    );
  }
  const data = list.data;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const collector = collectors.data?.find((c) => c.id === collectorId);
  const fund = funds.data?.funds.find((f) => f.id === fundId);
  const csv = async () => {
    setDownloading(true);
    try {
      await downloadCsv(
        client,
        `/donations/chanda/month/csv?${queryString({ month, collectorId, fundId, locale })}`,
        `chanda-${month}.csv`,
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setDownloading(false);
    }
  };

  if (data.rows.length === 0) {
    return (
      <EmptyState
        icon={CalendarHeartIcon}
        title={t('empty', { month: formatMonth(month, locale) })}
        text={manages ? t('emptyManager') : t('emptyOthers')}
        testId="chanda-month-empty"
        action={
          manages ? (
            <ButtonLink href="/donations/chanda/new" variant="outline">
              <PlusIcon aria-hidden />
              {t('newPledge')}
            </ButtonLink>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <p className="text-sm" data-testid="chanda-month-summary">
          {t('summary', {
            count: formatCount(data.rows.length, locale),
            total: taka(data.totals.toCollectPaisa),
          })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => window.print()} data-testid="chanda-print">
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
          <Button variant="outline" onClick={() => void csv()} disabled={downloading}>
            <DownloadIcon aria-hidden />
            {tCommon('csv')}
          </Button>
        </div>
      </div>

      <div className="print-area flex flex-col gap-3" data-testid="chanda-month">
        <PrintHeading
          title={t('printTitle', { month: formatMonth(month, locale) })}
          lines={[
            collector ? `${t('collector')}: ${collectorName(collector)}` : null,
            fund ? `${t('fund')}: ${fundName(fund)}` : null,
          ].filter(Boolean)}
        />

        {/* Phones: one card per donor. */}
        <ul className="bg-card rounded-card divide-y border sm:hidden print:hidden">
          {data.rows.map((r) => (
            <li key={r.pledgeId} className="flex flex-col gap-1 p-3" data-testid="chanda-row">
              <div className="flex items-start justify-between gap-2">
                <Link
                  href={`/donations/chanda/${r.pledgeId}`}
                  className="text-link min-w-0 font-medium break-words"
                >
                  {r.donor.name}
                </Link>
                <span className="font-semibold whitespace-nowrap tabular-nums">
                  {taka(r.toCollectPaisa)}
                </span>
              </div>
              <p className="text-muted-foreground text-sm">
                {fundName(r.fund)}
                {r.collector && <> · {collectorName(r.collector)}</>}
              </p>
              <p className="text-muted-foreground text-sm tabular-nums">
                {t('rowLine', {
                  month: taka(r.monthAmountPaisa),
                  paid: taka(r.monthPaidPaisa),
                  earlier: taka(r.earlierDuesPaisa),
                })}
              </p>
            </li>
          ))}
        </ul>

        {/* Desks and paper: the table. */}
        <div className="hidden overflow-x-auto sm:block print:block print:overflow-visible">
          <table className="bg-card w-full border text-sm print:border-black">
            <thead className="bg-muted print:bg-transparent">
              <tr>
                <th className={TH_END}>#</th>
                <th className={TH}>{t('donor')}</th>
                <th className={TH}>{t('phone')}</th>
                <th className={TH}>{t('fund')}</th>
                <th className={TH}>{t('collector')}</th>
                <th className={TH_END}>{t('monthAmount')}</th>
                <th className={TH_END}>{t('monthPaid')}</th>
                <th className={TH_END}>{t('earlierDues')}</th>
                <th className={TH_END}>{t('toCollect')}</th>
                <th className={`${TH} hidden print:table-cell`}>{t('collectedByHand')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.rows.map((r, i) => (
                <tr key={r.pledgeId} data-testid="chanda-table-row">
                  <td className={`${TD} text-end tabular-nums`}>{formatCount(i + 1, locale)}</td>
                  <td className={TD}>
                    <Link href={`/donations/chanda/${r.pledgeId}`} className="text-link">
                      {r.donor.name}
                    </Link>
                  </td>
                  <td className={`${TD} font-mono whitespace-nowrap`}>{r.donor.phone ?? ''}</td>
                  <td className={TD}>{fundName(r.fund)}</td>
                  <td className={TD}>{r.collector ? collectorName(r.collector) : ''}</td>
                  <MoneyCell paisa={r.monthAmountPaisa} blankZero />
                  <MoneyCell paisa={r.monthPaidPaisa} blankZero />
                  <MoneyCell paisa={r.earlierDuesPaisa} blankZero />
                  <MoneyCell paisa={r.toCollectPaisa} />
                  <td className={`${TD} hidden min-w-24 print:table-cell`} />
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 font-semibold">
              <tr>
                <td className={TD} colSpan={5}>
                  {t('total')}
                </td>
                <MoneyCell paisa={data.totals.monthAmountPaisa} />
                <MoneyCell paisa={data.totals.monthPaidPaisa} />
                <MoneyCell paisa={data.totals.earlierDuesPaisa} />
                <MoneyCell paisa={data.totals.toCollectPaisa} />
                <td className={`${TD} hidden print:table-cell`} />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="text-muted-foreground text-sm">{t('duesNote')}</p>
        <Signatures roles={[t('signCollector'), t('signAccountant'), t('signHead')]} />
      </div>
    </div>
  );
}

function PledgeList({ collectorId, fundId }: { collectorId: string; fundId: string }) {
  const t = useTranslations('donations.chanda');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const q = queryString({ collectorId, fundId });
  const pledges = useQuery({
    queryKey: donationKeys.pledges(session?.tenant?.id, q),
    queryFn: () => client.api<PledgesResponse>(`/donations/pledges?${q}`),
  });
  if (pledges.isPending) return <Skeleton className="h-64 w-full" />;
  if (pledges.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(pledges.error)}`}
        onRetry={() => void pledges.refetch()}
      />
    );
  }
  if (pledges.data.pledges.length === 0) {
    return <p className="text-muted-foreground">{t('noPledges')}</p>;
  }
  const taka = (paisa: number) => formatTaka(paisa, locale);
  return (
    <ul className="bg-card rounded-card divide-y border" data-testid="pledge-list">
      {pledges.data.pledges.map((p) => (
        <li key={p.id} className="flex flex-col gap-1 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <Link
              href={`/donations/chanda/${p.id}`}
              className="text-link min-w-0 font-medium break-words"
            >
              {p.donor.name}
            </Link>
            <PledgeStatusPill status={p.status} />
          </div>
          <p className="text-muted-foreground text-sm">
            {fundName(p.fund)}
            {!p.fund.isActive && <> ({t('fundClosed')})</>}
            {p.collector && <> · {collectorName(p.collector)}</>}
            {' · '}
            {p.amountPaisa === null ? t('paused') : t('perMonth', { amount: taka(p.amountPaisa) })}
          </p>
          {p.dues.duesPaisa > 0 && (
            // A closed fund's dues cannot be collected (DC-33): shown, not as something to collect.
            <p
              className={p.fund.isActive ? 'text-sm font-medium' : 'text-muted-foreground text-sm'}
            >
              {t(p.fund.isActive ? 'dues' : 'closedDues', {
                amount: taka(p.dues.duesPaisa),
                months: formatCount(p.dues.monthsBehind, locale),
              })}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
