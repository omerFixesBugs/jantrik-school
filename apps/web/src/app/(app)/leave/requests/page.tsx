'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  type StaffLeaveApplicationView,
  type StaffLeaveSummary,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { ApplicationActions } from '@/components/staff-leave/actions';
import {
  ApplicationFacts,
  DeciderGate,
  LeaveEmpty,
  LeaveLoadError,
  LeaveTabs,
  useLeaveError,
} from '@/components/staff-leave/kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { leaveKeys, orderRequests, yearParam } from '@/lib/staff-leave';
import { cn } from '@/lib/utils';

export default function LeaveRequestsPage() {
  return (
    <DeciderGate>
      <div className="flex flex-col gap-(--section-gap)">
        <LeaveTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <Requests />
        </Suspense>
      </div>
    </DeciderGate>
  );
}

/**
 * The applications for a decider (OWNER/ADMIN): what waits for them first (pending ones and open
 * cancel requests, the earliest leave first), or a year's every application. Their own wait for
 * another decider (SL-9): no buttons on them here.
 */
function Requests() {
  const t = useTranslations('staffLeave.requests');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const describe = useLeaveError();
  const router = useRouter();
  const params = useSearchParams();
  const all = params.get('show') === 'all';
  const year = yearParam(params.get('year'));
  const summary = useQuery({
    queryKey: leaveKeys.summary(tenantId),
    queryFn: () => client.api<StaffLeaveSummary>('/staff-leave/summary'),
  });
  const thisYear = summary.data ? Number(summary.data.today.slice(0, 4)) : null;
  const shownYear = year ?? thisYear;
  const filter = all ? `year=${shownYear ?? ''}` : 'waiting=1';
  const list = useQuery({
    queryKey: leaveKeys.list(tenantId, filter),
    queryFn: () => client.api<StaffLeaveApplicationView[]>(`/staff-leave/applications?${filter}`),
    enabled: !all || shownYear !== null,
  });
  const go = (show: 'waiting' | 'all', y: number | null = null) =>
    router.push(
      show === 'waiting'
        ? '/leave/requests'
        : `/leave/requests?show=all${y && y !== thisYear ? `&year=${y}` : ''}`,
    );

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="leave-requests">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        <ButtonLink href="/leave/apply" variant="outline" className="min-h-11">
          <PlusIcon aria-hidden />
          {t('paper')}
        </ButtonLink>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t('show')} className="flex gap-2">
          {(['waiting', 'all'] as const).map((s) => (
            <Button
              key={s}
              type="button"
              variant="outline"
              aria-pressed={(s === 'all') === all}
              className={cn(
                'min-h-(--touch-min) rounded-full',
                (s === 'all') === all &&
                  'border-primary-ink bg-primary-soft text-accent-foreground',
              )}
              onClick={() => go(s, shownYear)}
              data-testid={`leave-requests-${s}`}
            >
              {t(s === 'all' ? 'showAll' : 'showWaiting')}
            </Button>
          ))}
        </div>
        {all && shownYear !== null && thisYear !== null && (
          <nav className="flex items-center gap-2" aria-label={t('year')}>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={t('prevYear')}
              onClick={() => go('all', shownYear - 1)}
            >
              <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
            </Button>
            <span className="font-numeric font-medium">
              {formatCount(shownYear, locale).replace(/[,٬]/g, '')}
            </span>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={t('nextYear')}
              onClick={() => go('all', shownYear + 1)}
              disabled={shownYear > thisYear}
            >
              <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
            </Button>
          </nav>
        )}
      </div>

      {list.isError ? (
        <LeaveLoadError
          message={`${t('loadFailed')} ${describe(list.error)}`}
          onRetry={() => void list.refetch()}
        />
      ) : !list.data ? (
        <Skeleton className="h-64 w-full" />
      ) : list.data.length === 0 ? (
        <LeaveEmpty
          title={all ? t('emptyAll') : t('emptyWaiting')}
          text={all ? undefined : t('emptyWaitingHint')}
          testId="leave-requests-empty"
        />
      ) : (
        <RequestList list={list.data} />
      )}
    </div>
  );
}

function RequestList({ list }: { list: StaffLeaveApplicationView[] }) {
  const t = useTranslations('staffLeave.requests');
  const { waiting, rest } = orderRequests(list);
  const item = (a: StaffLeaveApplicationView) => (
    <li
      key={a.id}
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
      data-testid="leave-request"
      data-status={a.status}
    >
      <ApplicationFacts a={a} showPerson />
      {a.cancelRequest && !a.cancelRequest.declined && a.status === 'APPROVED' && (
        <p className="text-info text-sm font-medium">{t('cancelAsked')}</p>
      )}
      <ApplicationActions a={a} />
    </li>
  );
  return (
    <div className="flex flex-col gap-4">
      {waiting.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="leave-waiting-title">
          <h3 id="leave-waiting-title" className="font-semibold">
            {t('waitingTitle')}
          </h3>
          <ul className="flex flex-col gap-2">{waiting.map(item)}</ul>
        </section>
      )}
      {rest.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="leave-rest-title">
          <h3 id="leave-rest-title" className="font-semibold">
            {t('restTitle')}
          </h3>
          <ul className="flex flex-col gap-2">{rest.map(item)}</ul>
        </section>
      )}
    </div>
  );
}
