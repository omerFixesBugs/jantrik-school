'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  formatTaka,
  pageSpan,
  type DonationFundsResponse,
  type DonationFundView,
  type DonationReceiptsPage,
} from '@jantrik/shared';
import {
  ArrowLeftRightIcon,
  HandCoinsIcon,
  HandHeartIcon,
  LandmarkIcon,
  ReceiptTextIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  RestrictedBadge,
  donationKeys,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { EmptyState, LoadError, StatusPill } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/** The day's donations, a page at a time (the API gives at most 100 a page). */
const DAY_PAGE_SIZE = 50;

export default function DonationsPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Overview />
      </div>
    </PageGate>
  );
}

/**
 * The funds at a glance (docs/donations.md): each fund's balance and this month's money in and
 * out, the day's donations, and the actions (receive; OWNER/ADMIN also pay out and move money).
 */
function Overview() {
  const t = useTranslations('donations.overview');
  const tCommon = useTranslations('donations.common');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useDonationRoles();
  const describe = useDonationError();
  const queryClient = useQueryClient();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [creating, setCreating] = useState(false);

  const createDefaults = async () => {
    setCreating(true);
    try {
      await client.api('/donations/funds/defaults', { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['donations'] });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setCreating(false);
    }
  };

  if (funds.isPending) {
    return (
      <div className="grid gap-(--gap) sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-40 w-full" />
        ))}
      </div>
    );
  }
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const list = funds.data.funds;
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="donations-overview">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        {list.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/donations/receive" data-testid="donations-receive">
              <HandHeartIcon aria-hidden />
              {t('receive')}
            </ButtonLink>
            {manages && (
              <>
                <ButtonLink href="/donations/disburse" variant="outline">
                  <HandCoinsIcon aria-hidden />
                  {t('disburse')}
                </ButtonLink>
                <ButtonLink
                  href="/donations/transfer"
                  variant="outline"
                  data-testid="donations-transfer"
                >
                  <ArrowLeftRightIcon aria-hidden />
                  {t('transfer')}
                </ButtonLink>
              </>
            )}
          </div>
        )}
      </div>

      {list.length === 0 ? (
        <EmptyState
          icon={LandmarkIcon}
          title={t('noFunds')}
          text={manages ? t('noFundsText') : t('askAdmin')}
          testId="donations-no-funds"
          action={
            manages ? (
              <Button onClick={() => void createDefaults()} disabled={creating}>
                {t('createDefaults')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="grid gap-(--gap) sm:grid-cols-2 lg:grid-cols-3" aria-label={t('title')}>
          {list.map((f) => (
            <FundCard key={f.id} fund={f} />
          ))}
        </ul>
      )}

      {list.length > 0 && <TodayList />}
    </div>
  );
}

function FundCard({ fund }: { fund: DonationFundView }) {
  const t = useTranslations('donations.overview');
  const tCommon = useTranslations('donations.common');
  const tKind = useTranslations('donations.kind');
  const locale = useLocale() as Locale;
  const name = useFundName();
  return (
    <li
      data-slot="card"
      className="bg-card rounded-card shadow-card flex min-w-0 flex-col gap-3 border p-(--panel-p)"
      data-testid={`fund-card-${fund.receiptPrefix}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h3 className="font-semibold break-words">{name(fund)}</h3>
          <p className="text-muted-foreground text-sm">
            {tKind(fund.kind)} · <span className="font-mono">{fund.receiptPrefix}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {fund.restricted && <RestrictedBadge />}
          {!fund.isActive && (
            <span className="bg-muted text-muted-foreground rounded-full px-2.5 py-0.5 text-xs font-semibold">
              {tCommon('inactive')}
            </span>
          )}
        </div>
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{tCommon('balance')}</p>
        <p className="text-2xl font-semibold tabular-nums" data-testid="fund-balance">
          {formatTaka(fund.balancePaisa, locale)}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="text-muted-foreground">{tCommon('monthIn')}</dt>
          <dd className="tabular-nums">{formatTaka(fund.month.inPaisa, locale)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{tCommon('monthOut')}</dt>
          <dd className="tabular-nums">{formatTaka(fund.month.outPaisa, locale)}</dd>
        </div>
      </dl>
      <ButtonLink
        href={`/donations/funds/${fund.id}`}
        variant="outline"
        size="sm"
        className="self-start"
        data-testid={`fund-statement-${fund.receiptPrefix}`}
      >
        <ReceiptTextIcon aria-hidden />
        {t('statement')}
      </ButtonLink>
    </li>
  );
}

/** The day's donations, newest first (void ones struck through). */
function TodayList() {
  const t = useTranslations('donations.overview');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const name = useFundName();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const today = funds.data?.today ?? '';
  const [pageNo, setPageNo] = useState(1);
  const day = useQuery({
    queryKey: [...donationKeys.day(tenantId, today), pageNo],
    queryFn: () =>
      client.api<DonationReceiptsPage>(
        `/donations/receipts?date=${today}&page=${pageNo}&pageSize=${DAY_PAGE_SIZE}`,
      ),
    enabled: !!today,
    placeholderData: (previous) => previous,
  });
  const span = day.data ? pageSpan(day.data) : null;
  return (
    <section
      data-slot="card"
      aria-labelledby="donations-today-title"
      className="bg-card rounded-card shadow-card flex min-w-0 flex-col gap-3 border p-(--panel-p)"
    >
      <h3 id="donations-today-title" className="font-semibold">
        {t('today')}
      </h3>
      {day.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : day.isError ? (
        <p className="text-destructive text-sm">{tCommon('loadFailed')}</p>
      ) : day.data.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noneToday')}</p>
      ) : (
        <ul className="divide-y" data-testid="donations-today">
          {day.data.items.map((d) => (
            <li key={d.id}>
              <Link
                href={`/donations/receipts/${d.id}`}
                className="hover:bg-muted flex min-h-(--control-h) flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className={d.status === 'VOID' ? 'line-through' : undefined}>
                    <span className="font-mono text-sm">{d.receiptNumber}</span> · {name(d.fund)}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {d.donorName ?? tCommon('anonymous')}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {d.status === 'VOID' && <StatusPill kind="void">{tCommon('void')}</StatusPill>}
                  <span className="font-semibold tabular-nums">
                    {formatTaka(d.amountPaisa, locale)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {span && day.data && day.data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground" data-testid="donations-today-count">
            {t('shown', {
              first: formatCount(span.first, locale),
              last: formatCount(span.last, locale),
              total: formatCount(day.data.total, locale),
            })}
          </span>
          {(span.hasPrevious || span.hasNext) && (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!span.hasPrevious || day.isFetching}
                onClick={() => setPageNo((n) => n - 1)}
              >
                {t('previous')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!span.hasNext || day.isFetching}
                onClick={() => setPageNo((n) => n + 1)}
                data-testid="donations-today-next"
              >
                {t('next')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
