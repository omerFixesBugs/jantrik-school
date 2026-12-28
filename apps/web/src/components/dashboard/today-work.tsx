'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatTaka,
  todayWork,
  type AdmissionApplicationsSummary,
  type AttendanceTodayReport,
  type ExamsSummary,
  type FeeSummary,
  type MeContext,
  type ModuleKey,
  type SmsDailyStatus,
  type StaffLeaveSummary,
  type StudentBirthdays,
  type TodayWorkKind,
  type TodayWorkRow,
} from '@jantrik/shared';
import {
  CakeIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClipboardCheckIcon,
  FileCheckIcon,
  MessageSquareWarningIcon,
  UserPlusIcon,
  WalletIcon,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { canSee, navItem } from '@/lib/navigation';
import { leaveKeys } from '@/lib/staff-leave';
import { cn } from '@/lib/utils';

const ICON: Record<TodayWorkKind, LucideIcon> = {
  attendance: ClipboardCheckIcon,
  dues: WalletIcon,
  results: FileCheckIcon,
  leave: CalendarClockIcon,
  admissions: UserPlusIcon,
  birthdays: CakeIcon,
  sms: MessageSquareWarningIcon,
};

// Warning for what goes wrong if left (no register, SMS stopping); the rest is ordinary work.
const TONE: Record<TodayWorkKind, string> = {
  attendance: 'bg-warning-soft text-warning',
  dues: 'bg-primary-soft text-primary-ink',
  results: 'bg-primary-soft text-primary-ink',
  leave: 'bg-primary-soft text-primary-ink',
  admissions: 'bg-primary-soft text-primary-ink',
  birthdays: 'bg-accent-warm-soft text-foreground',
  sms: 'bg-warning-soft text-warning',
};

// The 11rem basis: on a narrow phone (320 px) the dues row's reminder button wraps under the row
// instead of squeezing its title to one clipped word.
const ROW_CLASS =
  'hover:bg-muted/60 focus-visible:ring-ring -mx-2 flex min-h-(--control-h) min-w-0 flex-[1_1_11rem] items-center gap-3 rounded-xl px-2 py-2 text-start outline-none focus-visible:ring-2';

/**
 * The office's "Today's work" (docs/plans/phase1-workload.md, item a): one row per kind of
 * pending work with its count and one action. Each count comes from its own module's summary
 * (shared query keys, so the dashboard's own requests are not repeated); a row with nothing
 * pending is hidden. OWNER and ADMIN see every row, an ACCOUNTANT only the dues.
 */
export function TodayWork({ context }: { context: MeContext }) {
  const t = useTranslations('dashboard.todayWork');
  const tCommon = useTranslations('common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const admin = context.roles.some((r) => r === 'OWNER' || r === 'ADMIN');
  const on = (m: ModuleKey) => admin && context.modules.includes(m);
  const [birthdaysOpen, setBirthdaysOpen] = useState(false);

  const report = useQuery({
    queryKey: ['attendance-report-today', tenantId],
    queryFn: () => client.api<AttendanceTodayReport>('/attendance/reports/today'),
    enabled: on('ATTENDANCE'),
  });
  const sms = useQuery({
    queryKey: ['sms-today', tenantId],
    queryFn: () => client.api<SmsDailyStatus>('/attendance/sms/today'),
    enabled: on('ATTENDANCE'),
  });
  const fees = useQuery({
    queryKey: ['fees', 'summary', tenantId],
    queryFn: () => client.api<FeeSummary>('/fees/summary'),
    enabled: canSee(navItem('fees'), context),
  });
  const exams = useQuery({
    queryKey: ['exams', tenantId, '/exams/summary'],
    queryFn: () => client.api<ExamsSummary>('/exams/summary'),
    enabled: on('EXAMS'),
  });
  const leave = useQuery({
    queryKey: leaveKeys.summary(tenantId),
    queryFn: () => client.api<StaffLeaveSummary>('/staff-leave/summary'),
    enabled: on('CORE'),
  });
  const admissions = useQuery({
    queryKey: ['admission-applications', tenantId, 'summary'],
    queryFn: () => client.api<AdmissionApplicationsSummary>('/admission/applications/summary'),
    enabled: on('ADMISSION'),
  });
  const birthdays = useQuery({
    queryKey: ['students-birthdays', tenantId, context.today],
    queryFn: () => client.api<StudentBirthdays>(`/students/birthdays?date=${context.today}`),
    enabled: on('CORE'),
  });

  const r = report.data;
  const rows = todayWork({
    roles: context.roles,
    today: context.today,
    notTaken: r
      ? r.nonWorkingDay
        ? []
        : r.sections.filter((s) => !s.register).map((s) => s.section.id)
      : null,
    overdue: fees.data?.overdue,
    exam: exams.data?.current,
    leaveWaiting: leave.data?.waiting,
    admissions: admissions.data,
    birthdays: birthdays.data?.items.length,
    sms: sms.data,
  });
  const queries = [report, sms, fees, exams, leave, admissions, birthdays];
  // Disabled queries never load: only those on their way count.
  const loading = queries.some((q) => q.isLoading);
  // A count that failed hides its row: say so, so an empty card never reads as "all done".
  const failed = queries.filter((q) => q.isError && !q.data);

  const f = (n: number) => formatCount(n, locale);
  const section = label('section', 'Section', { inText: true });
  const student = label('student', 'Student', { inText: true });
  const classLevel = label('class_level', 'Class', { inText: true });
  const text = (row: TodayWorkRow): { title: string; detail?: string } => {
    const n = row.count;
    switch (row.kind) {
      case 'attendance':
        return {
          title: t('attendance', { n, count: f(n), section }),
          detail: t('attendanceDetail'),
        };
      case 'dues':
        return {
          title: t('dues', { n, count: f(n), student }),
          detail: t('duesDetail', { amount: formatTaka(row.paisa, locale) }),
        };
      case 'results':
        return {
          title: t('results', { n, count: f(n), classLevel }),
          detail: row.ready ? t('resultsReady') : t('resultsEnded'),
        };
      case 'leave':
        return { title: t('leave', { count: f(n) }) };
      case 'admissions':
        return { title: t('admissions', { count: f(n) }) };
      case 'birthdays':
        return { title: t('birthdays', { n, count: f(n), student }), detail: t('birthdaysDetail') };
      case 'sms':
        return {
          title: t('sms', { used: f(row.used), cap: f(row.cap) }),
          detail: row.count > 0 ? t('smsHeld', { count: f(row.count) }) : t('smsCap'),
        };
    }
  };

  return (
    <section
      data-slot="card"
      data-testid="today-work"
      aria-labelledby="today-work-title"
      aria-busy={loading}
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
    >
      <h2 id="today-work-title" className="text-lg font-semibold">
        {t('title')}
      </h2>
      {rows.length === 0 ? (
        loading ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-2/3 rounded-xl" />
          </div>
        ) : failed.length === 0 ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <CircleCheckIcon aria-hidden className="size-4" />
            {t('none')}
          </p>
        ) : null
      ) : (
        <ul className="-my-1 flex flex-col">
          {rows.map((row) => {
            const { title, detail } = text(row);
            const body = <RowBody kind={row.kind} title={title} detail={detail} />;
            return (
              <li key={row.kind} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {row.href === null ? (
                  <button
                    type="button"
                    className={ROW_CLASS}
                    data-testid={`today-work-${row.kind}`}
                    onClick={() => setBirthdaysOpen(true)}
                    aria-haspopup="dialog"
                  >
                    {body}
                  </button>
                ) : (
                  <Link
                    href={row.href}
                    className={ROW_CLASS}
                    data-testid={`today-work-${row.kind}`}
                  >
                    {body}
                  </Link>
                )}
                {row.kind === 'dues' && row.reminderHref && (
                  <ButtonLink
                    href={row.reminderHref}
                    variant="outline"
                    size="sm"
                    className="ms-auto shrink-0"
                    data-testid="today-work-reminder"
                  >
                    {t('sendReminder')}
                  </ButtonLink>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!loading && failed.length > 0 && (
        <p
          className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm"
          data-testid="today-work-failed"
        >
          {t('failed')}
          <Button
            size="sm"
            variant="outline"
            onClick={() => failed.forEach((q) => void q.refetch())}
          >
            {tCommon('retry')}
          </Button>
        </p>
      )}
      <BirthdaysSheet open={birthdaysOpen} onOpenChange={setBirthdaysOpen} data={birthdays.data} />
    </section>
  );
}

function RowBody({
  kind,
  title,
  detail,
}: {
  kind: TodayWorkKind;
  title: string;
  detail?: string;
}): ReactNode {
  const Icon = ICON[kind];
  return (
    <>
      <span
        className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl', TONE[kind])}
      >
        <Icon aria-hidden className="size-4.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium wrap-break-word">{title}</span>
        {detail && <span className="text-muted-foreground truncate text-xs">{detail}</span>}
      </span>
      <ChevronRightIcon
        aria-hidden
        className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
      />
    </>
  );
}

function BirthdaysSheet({
  open,
  onOpenChange,
  data,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: StudentBirthdays | undefined;
}) {
  const t = useTranslations('dashboard.todayWork');
  const locale = useLocale() as Locale;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
        data-testid="today-work-birthdays-sheet"
      >
        <SheetHeader className="pe-12">
          <SheetTitle className="text-lg">{t('birthdaysTitle')}</SheetTitle>
          <SheetDescription>{t('birthdaysDescription')}</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <ul className="flex flex-col divide-y">
            {(data?.items ?? []).map((s) => (
              <li key={s.id}>
                <Link
                  href={`/students/${s.id}`}
                  className="hover:bg-muted/60 focus-visible:ring-ring -mx-2 flex min-h-(--control-h) items-center gap-3 rounded-lg px-2 py-2 outline-none focus-visible:ring-2"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium">
                      {displayName(s.nameBn, s.nameEn, locale)}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {[
                        s.enrolment &&
                          `${displayName(s.enrolment.classLevel.nameBn, s.enrolment.classLevel.nameEn, locale)}${s.enrolment.section ? ` ${s.enrolment.section.name}` : ''}`,
                        t('turns', { age: formatCount(s.turns, locale) }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}
