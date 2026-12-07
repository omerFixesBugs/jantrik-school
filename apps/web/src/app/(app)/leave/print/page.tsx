'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatYear,
  formatDate,
  type StaffLeavePersonYear,
  type StaffLeaveRegister,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, type ReactNode } from 'react';
import { PageGate } from '@/components/page-gate';
import {
  LeaveLoadError,
  leavePersonName,
  useBalanceText,
  useLeaveDates,
  useLeaveError,
} from '@/components/staff-leave/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';
import { leaveKeys, leaveTypeName, yearParam } from '@/lib/staff-leave';

export default function LeavePrintPage() {
  return (
    <PageGate page="leave">
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <PrintScreen />
      </Suspense>
    </PageGate>
  );
}

/**
 * The leave register on A4 (SL-15): the institute's year on landscape (each person's leave taken
 * by type against the allowance, what waits, over the allowance), or one person's year on
 * portrait (the balances and every application with its decision). The institute's name heads
 * it; signature lines close it.
 */
function PrintScreen() {
  const t = useTranslations('staffLeave.print');
  const params = useSearchParams();
  const year = yearParam(params.get('year'));
  const userId = params.get('userId');
  const back = userId
    ? `/leave/register/${userId}${year ? `?year=${year}` : ''}`
    : `/leave/register${year ? `?year=${year}` : ''}`;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={back}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('back')}
        </Link>
        <Button onClick={() => window.print()} className="min-h-11" data-testid="leave-print">
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      {userId ? <PersonPrint userId={userId} year={year} /> : <InstitutePrint year={year} />}
    </div>
  );
}

function Sheet({
  kind,
  title,
  sub,
  children,
}: {
  kind: 'institute' | 'person';
  title: string;
  sub: string;
  children: ReactNode;
}) {
  const t = useTranslations('staffLeave.print');
  const { data: context } = useMeContext();
  return (
    <article
      className={`leave-print leave-print-${kind} print-area bg-card rounded-card flex flex-col gap-4 border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none`}
      data-testid="leave-print-page"
    >
      <header className="flex flex-col items-center gap-1 text-center">
        <p className="text-xl font-semibold" data-testid="leave-print-institute">
          {context?.tenant.name}
        </p>
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm">{sub}</p>
      </header>
      {children}
      <footer className="leave-print-keep mt-10 grid grid-cols-2 gap-10 text-center text-sm">
        <p className="border-t border-current pt-1">{t('preparedBy')}</p>
        <p className="border-t border-current pt-1">{t('head')}</p>
      </footer>
    </article>
  );
}

function InstitutePrint({ year }: { year: number | null }) {
  const t = useTranslations('staffLeave.print');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useLeaveError();
  const text = useBalanceText();
  const q = useQuery({
    queryKey: leaveKeys.register(session?.tenant?.id, year),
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
  if (!q.data) return <Skeleton className="h-96" />;
  const r = q.data;
  const f = (n: number) => formatCount(n, locale);
  const yearText = formatYear(r.year, locale);
  return (
    <Sheet
      kind="institute"
      title={t('instituteTitle')}
      sub={t('yearPrinted', { year: yearText, date: formatDate(r.today, locale, 'medium') })}
    >
      {r.people.length === 0 ? (
        <p className="text-center text-sm">{t('empty')}</p>
      ) : (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[40rem] border-collapse text-sm print:min-w-0">
            <thead>
              <tr className="border-b-2 border-current">
                <th className="px-2 py-1 text-start font-semibold">{t('colNo')}</th>
                <th className="px-2 py-1 text-start font-semibold">{t('colName')}</th>
                {r.types.map((type) => (
                  <th key={type.id} className="px-2 py-1 text-start font-semibold">
                    {leaveTypeName(type, locale)}
                    <span className="block text-xs font-normal">
                      {type.yearlyDays === null
                        ? t('noLimit')
                        : t('allowance', { days: f(type.yearlyDays) })}
                    </span>
                  </th>
                ))}
                <th className="px-2 py-1 text-end font-semibold">{t('colTaken')}</th>
                <th className="px-2 py-1 text-end font-semibold">{t('colPending')}</th>
              </tr>
            </thead>
            <tbody>
              {r.people.map((p, i) => (
                <tr key={p.userId} className="border-b align-top" data-testid="leave-print-row">
                  <td className="px-2 py-1 tabular-nums">{f(i + 1)}</td>
                  <td className="px-2 py-1 font-medium">{leavePersonName(p, locale)}</td>
                  {p.balances.map((b) => (
                    <td key={b.typeId} className="px-2 py-1 tabular-nums">
                      {t('takenCell', { taken: f(b.taken) })}
                      <span className="block text-xs">{text(b)}</span>
                    </td>
                  ))}
                  <td className="px-2 py-1 text-end font-semibold tabular-nums">{f(p.taken)}</td>
                  <td className="px-2 py-1 text-end tabular-nums">{f(p.pending)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Sheet>
  );
}

function PersonPrint({ userId, year }: { userId: string; year: number | null }) {
  const t = useTranslations('staffLeave.print');
  const tStatus = useTranslations('staffLeave.status');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useLeaveError();
  const dates = useLeaveDates();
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
  if (!q.data) return <Skeleton className="h-96" />;
  const p = q.data;
  const f = (n: number) => formatCount(n, locale);
  const dash = (n: number | null) => (n === null ? '—' : f(n));
  const name = (x: { name: string; nameBn: string | null } | null) =>
    x ? leavePersonName(x, locale) : '—';
  const yearText = formatYear(p.year, locale);
  return (
    <Sheet
      kind="person"
      title={t('personTitle', { name: leavePersonName(p.person, locale) })}
      sub={t('yearPrinted', { year: yearText, date: formatDate(p.today, locale, 'medium') })}
    >
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-current">
            <th className="px-2 py-1 text-start font-semibold">{t('colType')}</th>
            <th className="px-2 py-1 text-end font-semibold">{t('colAllowance')}</th>
            <th className="px-2 py-1 text-end font-semibold">{t('colTaken')}</th>
            <th className="px-2 py-1 text-end font-semibold">{t('colLeft')}</th>
            <th className="px-2 py-1 text-end font-semibold">{t('colOver')}</th>
            <th className="px-2 py-1 text-end font-semibold">{t('colPending')}</th>
          </tr>
        </thead>
        <tbody>
          {p.balances.map((b) => (
            <tr key={b.typeId} className="border-b">
              <td className="px-2 py-1">{leaveTypeName(b.type, locale)}</td>
              <td className="px-2 py-1 text-end tabular-nums">
                {b.allowance === null ? t('noLimit') : f(b.allowance)}
              </td>
              <td className="px-2 py-1 text-end tabular-nums">{f(b.taken)}</td>
              <td className="px-2 py-1 text-end tabular-nums">{dash(b.left)}</td>
              <td className="px-2 py-1 text-end font-semibold tabular-nums">
                {b.over > 0 ? f(b.over) : '—'}
              </td>
              <td className="px-2 py-1 text-end tabular-nums">{f(b.pending)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="font-semibold">{t('applications')}</h2>
      {p.applications.length === 0 ? (
        <p className="text-sm">{t('noApplications')}</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-current">
              <th className="px-2 py-1 text-start font-semibold">{t('colDates')}</th>
              <th className="px-2 py-1 text-start font-semibold">{t('colType')}</th>
              <th className="px-2 py-1 text-end font-semibold">{t('colDays')}</th>
              <th className="px-2 py-1 text-start font-semibold">{t('colStatus')}</th>
              <th className="px-2 py-1 text-start font-semibold">{t('colDecidedBy')}</th>
              <th className="px-2 py-1 text-start font-semibold">{t('colReason')}</th>
            </tr>
          </thead>
          <tbody>
            {p.applications.map((a) => (
              <tr key={a.id} className="border-b align-top" data-testid="leave-print-application">
                <td className="px-2 py-1 tabular-nums">{dates(a.from, a.to)}</td>
                <td className="px-2 py-1">{leaveTypeName(a.type, locale)}</td>
                <td className="px-2 py-1 text-end tabular-nums">{f(a.workingDays)}</td>
                <td className="px-2 py-1">{tStatus(a.status)}</td>
                <td className="px-2 py-1">{name(a.closedBy ?? a.decidedBy)}</td>
                <td className="px-2 py-1 break-words">{a.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Sheet>
  );
}
