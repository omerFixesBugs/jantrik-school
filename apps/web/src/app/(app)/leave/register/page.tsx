'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatYear,
  formatMonth,
  type StaffLeaveOverview,
  type StaffLeaveRegister,
  type StaffOnLeave,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import {
  DeciderGate,
  LeaveEmpty,
  LeaveLoadError,
  LeaveTabs,
  downloadLeaveFile,
  leavePersonName,
  useBalanceText,
  useLeaveDates,
  useLeaveError,
  useWorkingDays,
} from '@/components/staff-leave/kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { leaveKeys, leaveTypeName, yearParam } from '@/lib/staff-leave';
import { cn } from '@/lib/utils';

export default function LeaveRegisterPage() {
  return (
    <DeciderGate>
      <div className="flex flex-col gap-(--section-gap)">
        <LeaveTabs />
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <Overview />
          <Register />
        </Suspense>
      </div>
    </DeciderGate>
  );
}

/** Who is on leave today, and who this month (the institute's leave at a glance). */
function Overview() {
  const t = useTranslations('staffLeave.register');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: leaveKeys.overview(session?.tenant?.id, ''),
    queryFn: () => client.api<StaffLeaveOverview>('/staff-leave/overview'),
  });
  if (!q.data) return null;
  const o = q.data;
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="leave-overview">
      <OnLeaveList
        title={t('todayTitle')}
        empty={t('todayEmpty')}
        list={o.onLeaveToday}
        testId="leave-today"
      />
      <OnLeaveList
        title={t('monthTitle', { month: formatMonth(o.month, locale) })}
        empty={t('monthEmpty')}
        list={o.inMonth}
        testId="leave-month"
        showDays
      />
    </div>
  );
}

function OnLeaveList({
  title,
  empty,
  list,
  testId,
  showDays = false,
}: {
  title: string;
  empty: string;
  list: StaffOnLeave[];
  testId: string;
  showDays?: boolean;
}) {
  const locale = useLocale() as Locale;
  const dates = useLeaveDates();
  const days = useWorkingDays();
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-2 border p-(--panel-p)"
      data-testid={testId}
    >
      <h3 className="font-semibold">{title}</h3>
      {list.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul className="flex flex-col divide-y text-sm">
          {list.map((l) => (
            <li key={l.applicationId} className="flex flex-col gap-0.5 py-2">
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{leavePersonName(l.person, locale)}</span>
                <span className="text-muted-foreground">{leaveTypeName(l.type, locale)}</span>
              </span>
              <span className="text-muted-foreground font-numeric">
                {dates(l.from, l.to)}
                {showDays && ` · ${days(l.days)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The year's register (SL-15): each person's leave taken by type against the allowance, what is
 * still waiting, and over the allowance where it is (warns, never blocks); a person's year one tap
 * away; the CSV and the A4 print.
 */
function Register() {
  const t = useTranslations('staffLeave.register');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const describe = useLeaveError();
  const text = useBalanceText();
  const router = useRouter();
  const params = useSearchParams();
  const year = yearParam(params.get('year'));
  const [downloading, setDownloading] = useState(false);
  const q = useQuery({
    queryKey: leaveKeys.register(tenantId, year),
    queryFn: () =>
      client.api<StaffLeaveRegister>(`/staff-leave/register${year ? `?year=${year}` : ''}`),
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
  const r = q.data;
  const thisYear = Number(r.today.slice(0, 4));
  const f = (n: number) => formatCount(n, locale);
  const yearText = formatYear(r.year, locale);
  const go = (y: number) =>
    router.push(y === thisYear ? '/leave/register' : `/leave/register?year=${y}`);
  const csv = async () => {
    setDownloading(true);
    try {
      await downloadLeaveFile(
        client,
        `/staff-leave/register/csv?year=${r.year}&locale=${locale}`,
        `staff-leave-${r.year}.csv`,
      );
    } catch (error) {
      toast.error(`${t('csvFailed')} ${describe(error)}`);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="leave-register-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="leave-register-title" className="text-xl font-semibold">
          {t('title', { year: yearText })}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={t('prevYear')}
            onClick={() => go(r.year - 1)}
          >
            <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={t('nextYear')}
            onClick={() => go(r.year + 1)}
            disabled={r.year > thisYear}
          >
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </Button>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => void csv()}
            disabled={downloading || r.people.length === 0}
            data-testid="leave-register-csv"
          >
            <DownloadIcon aria-hidden />
            {t('csv')}
          </Button>
          <ButtonLink
            variant="outline"
            className="min-h-11"
            href={`/leave/print?year=${r.year}`}
            data-testid="leave-register-print"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </ButtonLink>
        </div>
      </div>

      {r.types.length === 0 || r.people.length === 0 ? (
        <LeaveEmpty
          title={r.types.length === 0 ? t('noTypes') : t('noPeople')}
          action={
            r.types.length === 0 ? (
              <ButtonLink href="/leave/types" className="min-h-11">
                {t('setupTypes')}
              </ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <div className="bg-card overflow-x-auto rounded-xl border shadow-xs">
          <table
            className="w-full min-w-[36rem] border-collapse text-sm"
            data-testid="leave-register"
          >
            <thead>
              <tr className="bg-muted/60 border-b">
                <th className="bg-muted sticky start-0 z-10 px-3 py-2 text-start font-semibold">
                  {t('colName')}
                </th>
                {r.types.map((type) => (
                  <th key={type.id} className="px-3 py-2 text-start font-semibold">
                    {leaveTypeName(type, locale)}
                    <span className="text-muted-foreground font-numeric block text-xs font-normal">
                      {type.yearlyDays === null
                        ? t('noLimit')
                        : t('allowance', { days: f(type.yearlyDays) })}
                    </span>
                  </th>
                ))}
                <th className="px-3 py-2 text-end font-semibold">{t('colTaken')}</th>
                <th className="px-3 py-2 text-end font-semibold">{t('colPending')}</th>
              </tr>
            </thead>
            <tbody>
              {r.people.map((p) => (
                <tr
                  key={p.userId}
                  className="border-b last:border-0"
                  data-testid="leave-register-row"
                >
                  <th
                    scope="row"
                    className="bg-card sticky start-0 z-10 px-3 py-2 text-start font-medium"
                  >
                    <Link
                      href={`/leave/register/${p.userId}${r.year !== thisYear ? `?year=${r.year}` : ''}`}
                      className="text-primary-ink inline-flex min-h-(--touch-min) items-center underline-offset-4 hover:underline"
                    >
                      {leavePersonName(p, locale)}
                    </Link>
                  </th>
                  {p.balances.map((b) => (
                    <td
                      key={b.typeId}
                      className={cn(
                        'font-numeric px-3 py-2',
                        b.over > 0 && 'text-warning font-semibold',
                      )}
                    >
                      <span className="block">{t('takenCell', { taken: f(b.taken) })}</span>
                      <span className="text-muted-foreground block text-xs">{text(b)}</span>
                    </td>
                  ))}
                  <td className="font-numeric px-3 py-2 text-end font-semibold">{f(p.taken)}</td>
                  <td className="font-numeric px-3 py-2 text-end">{f(p.pending)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
