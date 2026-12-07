'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, type StaffLeavePersonYear } from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { ApplicationActions } from '@/components/staff-leave/actions';
import {
  ApplicationFacts,
  BalanceCards,
  LeaveEmpty,
  LeaveLoadError,
  LeaveTabs,
  leavePersonName,
  useLeaveError,
  useLeaveRoles,
} from '@/components/staff-leave/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { leaveKeys, yearParam } from '@/lib/staff-leave';

export default function LeavePersonPage() {
  return (
    <PageGate page="leave">
      <div className="flex flex-col gap-(--section-gap)">
        <LeaveTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <PersonYear />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * A person's year (deciders for anyone, anyone else only for themselves; the API answers 404
 * otherwise): what is left of each allowance and every application with its decisions, and the
 * year's A4 print.
 */
function PersonYear() {
  const t = useTranslations('staffLeave.person');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { isDecider } = useLeaveRoles();
  const describe = useLeaveError();
  const router = useRouter();
  const { userId } = useParams<{ userId: string }>();
  const params = useSearchParams();
  const year = yearParam(params.get('year'));
  const q = useQuery({
    queryKey: leaveKeys.person(session?.tenant?.id, userId, year),
    queryFn: () =>
      client.api<StaffLeavePersonYear>(
        `/staff-leave/register/${encodeURIComponent(userId)}${year ? `?year=${year}` : ''}`,
      ),
  });
  if (q.isError) {
    return (
      <LeaveLoadError
        message={`${t('loadFailed')} ${describe(q.error)}`}
        onRetry={() => void q.refetch()}
      />
    );
  }
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const p = q.data;
  const thisYear = Number(p.today.slice(0, 4));
  const yearText = formatCount(p.year, locale).replace(/[,٬]/g, '');
  const base = `/leave/register/${userId}`;
  const go = (y: number) => router.push(y === thisYear ? base : `${base}?year=${y}`);

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="leave-person">
      {isDecider && (
        <Link
          href={`/leave/register${p.year !== thisYear ? `?year=${p.year}` : ''}`}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm print:hidden"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('back')}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold break-words">{leavePersonName(p.person, locale)}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle', { year: yearText })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={t('prevYear')}
            onClick={() => go(p.year - 1)}
          >
            <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={t('nextYear')}
            onClick={() => go(p.year + 1)}
            disabled={p.year > thisYear}
          >
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </Button>
          <ButtonLink
            variant="outline"
            className="min-h-11"
            href={`/leave/print?year=${p.year}&userId=${userId}`}
            data-testid="leave-person-print"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </ButtonLink>
        </div>
      </div>

      <BalanceCards balances={p.balances} />

      <section className="flex flex-col gap-3" aria-labelledby="leave-person-applications">
        <h3 id="leave-person-applications" className="font-semibold">
          {t('applications')}
        </h3>
        {p.applications.length === 0 ? (
          <LeaveEmpty title={t('empty')} />
        ) : (
          <ul className="flex flex-col gap-2">
            {p.applications.map((a) => (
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
