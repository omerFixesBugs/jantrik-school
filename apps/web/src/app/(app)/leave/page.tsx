'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, type StaffLeaveMine, type StaffLeaveSummary } from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, InboxIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useEffect } from 'react';
import { ApplicationActions } from '@/components/staff-leave/actions';
import {
  ApplicationFacts,
  BalanceCards,
  LeaveEmpty,
  LeaveLoadError,
  LeaveTabs,
  useLeaveError,
} from '@/components/staff-leave/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { leaveKeys, yearParam } from '@/lib/staff-leave';

export default function LeavePage() {
  return (
    <PageGate page="leave">
      <div className="flex flex-col gap-(--section-gap)">
        <LeaveTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <Mine />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * One's own leave (every staff member, phone first): what is left of each type's allowance this
 * year, the applications with their decisions, and "apply". Opening it marks new decisions seen
 * (SL-13). A decider also sees what waits for them.
 */
function Mine() {
  const t = useTranslations('staffLeave.home');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const describe = useLeaveError();
  const router = useRouter();
  const params = useSearchParams();
  const year = yearParam(params.get('year'));
  const queryClient = useQueryClient();
  const mine = useQuery({
    queryKey: leaveKeys.mine(tenantId, year),
    queryFn: () => client.api<StaffLeaveMine>(`/staff-leave/me${year ? `?year=${year}` : ''}`),
  });
  const summary = useQuery({
    queryKey: leaveKeys.summary(tenantId),
    queryFn: () => client.api<StaffLeaveSummary>('/staff-leave/summary'),
  });
  // New decisions are seen once the page shows them; the menu's count follows.
  const seen = useMutation({
    mutationFn: () => client.api('/staff-leave/me/seen', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: leaveKeys.summary(tenantId) }),
  });
  const hasUnseen = mine.data?.applications.some((a) => a.unseen) ?? false;
  const { mutate: markSeen, isIdle } = seen;
  useEffect(() => {
    if (hasUnseen && isIdle) markSeen();
  }, [hasUnseen, isIdle, markSeen]);

  if (mine.isPending) return <Skeleton className="h-96 w-full" />;
  if (mine.isError) {
    return (
      <LeaveLoadError
        message={`${t('loadFailed')} ${describe(mine.error)}`}
        onRetry={() => void mine.refetch()}
      />
    );
  }
  const m = mine.data;
  const thisYear = Number(m.today.slice(0, 4));
  const go = (y: number) => router.push(y === thisYear ? '/leave' : `/leave?year=${y}`);
  const waiting = summary.data?.isDecider ? summary.data.waiting : 0;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="leave-mine">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        {m.eligible && (
          <ButtonLink href="/leave/apply" className="min-h-11" data-testid="leave-apply">
            <PlusIcon aria-hidden />
            {t('apply')}
          </ButtonLink>
        )}
      </div>

      {waiting > 0 && (
        <Link
          href="/leave/requests"
          className="bg-info-soft text-info rounded-card flex min-h-(--touch-min) items-center gap-2 px-4 py-2 text-sm font-medium"
          data-testid="leave-waiting"
        >
          <InboxIcon aria-hidden className="size-4.5 shrink-0" />
          {t('waiting', { count: formatCount(waiting, locale), n: waiting })}
        </Link>
      )}

      {!m.eligible && (
        <p className="text-muted-foreground text-sm" data-testid="leave-not-eligible">
          {t('notEligible')}
        </p>
      )}

      <nav className="flex items-center justify-between gap-2" aria-label={t('year')}>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={t('prevYear')}
          onClick={() => go(m.year - 1)}
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <span className="font-numeric font-medium" data-testid="leave-year">
          {t('yearLabel', { year: formatCount(m.year, locale).replace(/[,٬]/g, '') })}
        </span>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={t('nextYear')}
          onClick={() => go(m.year + 1)}
          disabled={m.year > thisYear}
        >
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </Button>
      </nav>

      <BalanceCards balances={m.balances} />

      <section className="flex flex-col gap-3" aria-labelledby="leave-applications">
        <h3 id="leave-applications" className="font-semibold">
          {t('applications')}
        </h3>
        {m.applications.length === 0 ? (
          <LeaveEmpty title={t('empty')} text={m.eligible ? t('emptyHint') : undefined} />
        ) : (
          <ul className="flex flex-col gap-2" data-testid="leave-applications">
            {m.applications.map((a) => (
              <li
                key={a.id}
                className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
                data-testid="leave-application"
                data-status={a.status}
              >
                <ApplicationFacts a={a} showPerson={false} />
                <ApplicationActions a={a} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
