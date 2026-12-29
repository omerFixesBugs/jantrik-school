'use client';

import { useQuery } from '@tanstack/react-query';
import {
  addDays,
  ATTENDANCE_TARGET,
  attentionItems,
  dashboardInsight,
  dateToDb,
  dayPeriod,
  dhakaHour,
  formatBanglaCalendarDate,
  formatCount,
  formatDate,
  formatTaka,
  LONG_ABSENCE_DAYS,
  periodPercent,
  pointChange,
  splitPeriods,
  type AttendanceTodayReport,
  type AttendanceTodaySummary,
  type AttendanceTrendReport,
  type FeeSummary,
  type SmsDailyStatus,
  type GuardianChild,
  type IsoDate,
  type MeContext,
  type StudentsPage,
  type StudentsSummary,
} from '@jantrik/shared';
import {
  BookMarkedIcon,
  BookOpenCheckIcon,
  CalendarCheckIcon,
  CalendarDaysIcon,
  ClipboardCheckIcon,
  CloudOffIcon,
  MessageSquareTextIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  UserXIcon,
  WalletIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import type { BoardPeriod } from '@/components/dashboard/attendance-overview';
import { Deferred } from '@/components/dashboard/deferred';
import { DashboardHero } from '@/components/dashboard/hero';
import { KpiTile } from '@/components/dashboard/kpi';
import {
  KPI_COLUMNS_CLASS,
  KPI_COLUMNS_HEIGHT,
  KPI_GAUGE_SIZE,
  KpiColumnsBox,
  KpiGaugeBox,
} from '@/components/dashboard/kpi-chart-boxes';
import { DeltaPill, Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { listDrafts } from '@/lib/attendance/drafts';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useHijri, useLabel, useMeContext } from '@/lib/hooks';
import { bnGenitive, displayName, displayUserName } from '@/lib/names';
import { canSee, isStaff, navItem } from '@/lib/navigation';
import { useSetupChecklist } from '@/lib/setup-checklist';

export default function DashboardPage() {
  const { data: context } = useMeContext();
  if (!context) return null;
  return (
    <>
      <InvitationsBanner />
      {context.roles.includes('OWNER') && <ExitNoticeBanner />}
      {context.roles.includes('OWNER') && <BillingNoticeBanner />}
      {(context.roles.includes('OWNER') || context.roles.includes('ADMIN')) && (
        <TrialBanner owner={context.roles.includes('OWNER')} />
      )}
      {context.modules.includes('CORE') &&
        (context.roles.includes('OWNER') || context.roles.includes('ADMIN')) && (
          <SupportReplyNotice />
        )}
      {context.modules.includes('NOTICES') &&
        (context.roles.includes('OWNER') || context.roles.includes('ADMIN')) && <BroadcastAlerts />}
      {context.modules.includes('DIARY') &&
        (context.roles.includes('OWNER') || context.roles.includes('ADMIN')) && (
          <DiaryEveningAlerts />
        )}
      {isStaff(context.roles) ? (
        <StaffDashboard context={context} />
      ) : context.roles.includes('GUARDIAN') ? (
        <GuardianDashboard context={context} />
      ) : (
        <Greeting subtitle={null} today={context.today} />
      )}
      {context.modules.includes('CORE') && isStaff(context.roles) && <LeaveCard />}
      {context.modules.includes('NOTICES') &&
        (isStaff(context.roles) || context.roles.includes('GUARDIAN')) && <NoticesCard />}
    </>
  );
}

// The class routine's card (a teacher's classes today) loads only where it is shown, so the other
// roles' dashboard carries none of the routine's code.
const RoutineTodayCard = dynamic(() =>
  import('@/components/routine/today-card').then((m) => m.RoutineTodayCard),
);
// A teacher's exam duties (workload item 9): staff with the exams module only.
const ExamDutyCard = dynamic(() =>
  import('@/components/exams/duty-card').then((m) => m.ExamDutyCard),
);
// Staff leave's card (build program item 10a): staff only, so guardians' dashboard carries none of it.
const LeaveCard = dynamic(() =>
  import('@/components/staff-leave/leave-card').then((m) => m.LeaveCard),
);

// The notices and banners show nothing until their own data is in (most days none has any): each
// loads on its own, in its own boundary, with nothing in its place meanwhile.
const InvitationsBanner = dynamic(
  () => import('@/components/invitations-banner').then((m) => m.InvitationsBanner),
  { loading: () => null },
);
const ExitNoticeBanner = dynamic(
  () => import('@/components/exit-notice').then((m) => m.ExitNoticeBanner),
  { loading: () => null },
);
const BillingNoticeBanner = dynamic(
  () => import('@/components/billing-notice').then((m) => m.BillingNoticeBanner),
  { loading: () => null },
);
// The trial's days left (phase 2 item 1): owners and admins, only while in a trial with an end; a
// self-serve institute's owners only (self-serve step 4b, SS-4b.5).
const TrialBanner = dynamic(() => import('@/components/trial-banner').then((m) => m.TrialBanner), {
  loading: () => null,
});
// A Jantrik support reply unread (phase 2 item 7b): owners and admins.
const SupportReplyNotice = dynamic(
  () => import('@/components/support/reply-notice').then((m) => m.SupportReplyNotice),
  { loading: () => null },
);
const BroadcastAlerts = dynamic(
  () => import('@/components/notices/broadcast-alerts').then((m) => m.BroadcastAlerts),
  { loading: () => null },
);
// The diary's evening SMS over the cap (DI-3b): only where DIARY is on, for OWNER/ADMIN.
const DiaryEveningAlerts = dynamic(
  () => import('@/components/diary/evening-alerts').then((m) => m.DiaryEveningAlerts),
  { loading: () => null },
);
const NoticesCard = dynamic(
  () => import('@/components/notices/notices-card').then((m) => m.NoticesCard),
  { loading: () => null },
);

/*
 * Each role's own parts load on their own (the dashboard's size budget, docs/design.md →
 * Performance budget), each started beside its role's first data requests so it is in by the time
 * that data is: the owner's and admin's overview (today's line, the KPI tiles' mini charts, the
 * panels under the figures), a guardian's child cards. Until then each shows what it showed while
 * its data loaded: a skeleton, an empty box of the chart's size, the subtitle.
 */
const loadOverview = () => import('@/components/dashboard/overview-parts');
const loadChildCards = () => import('@/components/dashboard/child-cards');
// In a Suspense whose fallback is the hero's subtitle (shown until today's report is in anyway).
const InsightText = lazy(() => loadOverview().then((m) => ({ default: m.InsightText })));
// The mini charts beside the KPI figures: an empty box of their size until their code is in.
const HatchedColumns = dynamic(() => loadOverview().then((m) => m.HatchedColumns), {
  loading: KpiColumnsBox,
});
const HalfGauge = dynamic(() => loadOverview().then((m) => m.HalfGauge), { loading: KpiGaugeBox });
const TodayBoard = dynamic(() => loadOverview().then((m) => m.TodayBoard), {
  loading: () => <Skeleton className="rounded-card h-64" />,
});
const AttendanceTrend = dynamic(() => loadOverview().then((m) => m.AttendanceTrend), {
  loading: () => <Skeleton className="rounded-card h-72" />,
});
const TodayAbsentees = dynamic(() => loadOverview().then((m) => m.TodayAbsentees), {
  loading: () => <Skeleton className="rounded-card h-48" />,
});
const AttentionCard = dynamic(() => loadOverview().then((m) => m.AttentionCard), {
  loading: () => <Skeleton className="rounded-card h-40" />,
});
const StudentsByClass = dynamic(() => loadOverview().then((m) => m.StudentsByClass), {
  loading: () => <Skeleton className="rounded-card h-56" />,
});
// Below the first screen, in Deferred: its skeleton until the code is in.
const TermTimeline = dynamic(() => loadOverview().then((m) => m.TermTimeline), {
  loading: () => <Skeleton className="rounded-card w-full" style={{ height: 200 }} />,
});
const ChildCards = dynamic(() => loadChildCards().then((m) => m.ChildCards), {
  loading: () => <ChildCardsLoading />,
});
// Only when SMS are held back today (it may never show): its code, the dialog's included, loads
// then; nothing in its place meanwhile (its own boundary, so nothing else waits for it).
const HeldSmsBanner = dynamic(
  () => import('@/components/dashboard/held-sms-banner').then((m) => m.HeldSmsBanner),
  { loading: () => null },
);
// The office's "Today's work" (phase 1 workload item a): owners, admins and accountants. Nothing
// in its place until its code is in; on the overview it starts after today's report, so its
// requests never queue ahead of the first screen's.
const TodayWork = dynamic(
  () => import('@/components/dashboard/today-work').then((m) => m.TodayWork),
  { loading: () => null },
);
// Students needing attention (workload item d): low attendance and falling marks, per student.
// Owners and admins with either module on; on the overview it starts after today's report.
const StudentsAttentionCard = dynamic(
  () => import('@/components/dashboard/students-attention').then((m) => m.StudentsAttentionCard),
  { loading: () => null },
);
// The teacher's home (workload item b): their class, their subjects, the day's buttons.
const TeacherHome = dynamic(
  () => import('@/components/dashboard/teacher-home').then((m) => m.TeacherHome),
  { loading: () => null },
);
// Shown only with something to check (fee transfers, online payments).
const PendingFeesCard = dynamic(
  () => import('@/components/dashboard/pending-fees').then((m) => m.PendingFeesCard),
  { loading: () => null },
);
// Device alerts (after today's report) and the setup list: nothing when all is well.
const DeviceAlertsBanner = dynamic(
  () => import('@/components/devices/dashboard-alerts').then((m) => m.DeviceAlertsBanner),
  { loading: () => null },
);
const GettingStarted = dynamic(
  () => import('@/components/dashboard/getting-started').then((m) => m.GettingStarted),
  { loading: () => null },
);
// The exams and Hifz tiles, at the end of the page: each as it looks while its figures load.
const ExamsTile = dynamic(
  () => import('@/components/dashboard/exams-tile').then((m) => m.ExamsTile),
  { loading: () => <ExamsTileLoading /> },
);
const HifzTile = dynamic(() => import('@/components/hifz/hifz-tile').then((m) => m.HifzTile), {
  loading: () => <HifzTileLoading />,
});

const GREETING = {
  morning: 'greetingMorning',
  afternoon: 'greetingAfternoon',
  evening: 'greetingEvening',
  night: 'greetingNight',
} as const;

/**
 * Greeting by time of day in Dhaka, with today's date in both calendars. The date is the
 * server's (`today`): phones often have the wrong date; only the hour comes from the device.
 */
function Greeting({ subtitle, today }: { subtitle: ReactNode; today: IsoDate }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const { session } = useAuth();
  const key = GREETING[dayPeriod(dhakaHour(new Date()))];
  const day = dateToDb(today);
  const hijri = useHijri()(today);
  return (
    <div className="flex flex-col gap-3">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="flex items-center gap-1.5">
          <CalendarDaysIcon aria-hidden className="size-4" />
          {formatDate(day, locale, 'full')}
        </span>
        <span
          className="bg-accent-warm-soft text-foreground inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium"
          title={t('banglaDate')}
        >
          <span aria-hidden className="bg-accent-warm size-1.5 rounded-full" />
          {formatBanglaCalendarDate(day, locale)}
          <span className="sr-only"> ({t('banglaDate')})</span>
        </span>
        {hijri && (
          <span
            className="bg-primary-soft text-foreground inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium"
            data-testid="hijri-date"
          >
            <span aria-hidden className="bg-primary size-1.5 rounded-full" />
            {hijri}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold sm:text-3xl">
          {t(key, { name: displayUserName(session?.user, locale) })}
        </h2>
        {subtitle && <p className="text-muted-foreground max-w-prose">{subtitle}</p>}
      </div>
    </div>
  );
}

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-lg font-semibold">{children}</h2>
      {aside}
    </div>
  );
}

// ───────────────────────────── Staff ─────────────────────────────

function StaffDashboard({ context }: { context: MeContext }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const hijriOf = useHijri();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const isAdmin = context.roles.some((r) => r === 'OWNER' || r === 'ADMIN');
  const isTeacher = context.roles.includes('TEACHER');
  const canSeeStudents = canSee(navItem('students'), context);
  const canSeeAttendance = canSee(navItem('attendance'), context);
  const canSeeFees = canSee(navItem('fees'), context);
  // Owners and admins get the whole picture; everyone else their figures (teachers: part 5).
  const overview = isAdmin && canSeeAttendance;
  const canSeeStudentsAttention =
    isAdmin && (canSeeAttendance || context.modules.includes('EXAMS'));
  // The overview's own code comes in beside today's report, not after it.
  useEffect(() => {
    if (overview) void loadOverview();
  }, [overview]);
  const f = (n: number) => formatCount(n, locale);
  const pct = (n: number) => `${f(Math.round(n))}%`;

  const summary = useQuery({
    queryKey: ['students-summary', tenantId],
    queryFn: () => client.api<StudentsSummary>('/students/summary'),
    enabled: isAdmin && canSeeStudents,
  });
  const students = useQuery({
    queryKey: ['students-total', tenantId],
    queryFn: () => client.api<StudentsPage>('/students?pageSize=1'),
    enabled: !isAdmin && canSeeStudents,
  });
  const todaySummary = useQuery({
    queryKey: ['attendance-summary', tenantId],
    queryFn: () => client.api<AttendanceTodaySummary>('/attendance/summary/today'),
    enabled: canSeeAttendance && !overview,
  });
  const report = useQuery({
    queryKey: ['attendance-report-today', tenantId],
    queryFn: () => client.api<AttendanceTodayReport>('/attendance/reports/today'),
    enabled: overview,
  });
  // The last 14 days, all sections together: the hero's and the KPIs' comparisons.
  const recent = useQuery({
    queryKey: ['attendance-trend', tenantId, 14],
    queryFn: () => client.api<AttendanceTrendReport>('/attendance/reports/trend?days=14'),
    enabled: overview,
  });
  // 60 days by section (the board's week and month, the trend against the period before):
  // loaded once those come near the screen, or a period is chosen.
  const [wantHistory, setWantHistory] = useState(false);
  const loadHistory = useCallback(() => setWantHistory(true), []);
  const history = useQuery({
    queryKey: ['attendance-trend', tenantId, 60, 'bySection'],
    queryFn: () =>
      client.api<AttendanceTrendReport>('/attendance/reports/trend?days=60&bySection=1'),
    enabled: overview && wantHistory,
  });
  const sms = useQuery({
    queryKey: ['sms-today', tenantId],
    queryFn: () => client.api<SmsDailyStatus>('/attendance/sms/today'),
    enabled: overview,
  });
  // The next setup step (the attention list): owners' and admins' overview only, and after the
  // first screen's own data (five requests that would otherwise queue ahead of it on a phone).
  const checklist = useSetupChecklist(context, overview && Boolean(report.data));
  const [classId, setClassId] = useState<string | null>(null);
  const [boardPeriod, setBoardPeriod] = useState<BoardPeriod>('today');
  const [trendPeriod, setTrendPeriod] = useState<'week' | 'month'>('month');
  // Attendance kept on this phone that the server doesn't have yet.
  const [unsent] = useState(() =>
    session?.tenant ? listDrafts(session.user.id, session.tenant.id).length : 0,
  );

  const studentLabel = label('student', 'Student', { inText: true });
  const classLabel = label('class_level', 'Class', { inText: true });
  const sectionLabel = label('section', 'Section', { inText: true });

  // Today's figures, from the report (owners, admins) or the summary (everyone else).
  const day = overview
    ? report.data && {
        counts: report.data.totals.counts,
        percent: report.data.totals.percent,
        sectionsTaken: report.data.totals.sectionsTaken,
        sectionsTotal: report.data.totals.sectionsTotal,
      }
    : todaySummary.data;
  const dayLoading = overview ? report.isPending : todaySummary.isPending;
  const counted = day
    ? day.counts.present + day.counts.absent + day.counts.late + day.counts.leave
    : 0;
  const present = day ? day.counts.present + day.counts.late : 0;
  const longAway = (report.data?.sections ?? []).flatMap((s) =>
    (s.register?.absent ?? []).filter((st) => st.streak >= LONG_ABSENCE_DAYS),
  );
  const longAbsent = longAway.length;
  const dayFailed = overview
    ? report.isError && !report.data
    : todaySummary.isError && !todaySummary.data;

  const total = isAdmin
    ? summary.data && Object.values(summary.data.byStatus).reduce((a, n) => a + n, 0)
    : students.data?.total;
  const addedNow = summary.data?.addedByMonth.at(-1)?.count ?? 0;

  const studentsTile = canSeeStudents && (
    <KpiTile
      label={t('totalStudents', { student: studentLabel })}
      icon={UsersIcon}
      count={total === undefined ? null : { to: total, format: f }}
      loading={isAdmin ? summary.isPending : students.isPending}
      failed={isAdmin ? summary.isError && !summary.data : students.isError && !students.data}
      href="/students"
      delta={
        addedNow > 0 && (
          <DeltaPill
            change={addedNow}
            display={f(addedNow)}
            better="up"
            label={t('addedChangeLabel', { count: f(addedNow) })}
          />
        )
      }
      compare={addedNow > 0 ? t('thisMonth') : undefined}
      hint={t('totalStudentsHint', { classLevel: classLabel })}
    />
  );

  if (!overview) {
    return (
      <>
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <Greeting
            subtitle={t('subtitle', { institute: context.tenant.name })}
            today={context.today}
          />
          <QuickActions context={context} />
        </div>
        <UnsentBanner count={unsent} />
        {/* A teacher's day first: today's classes, then their class and subjects. */}
        {isTeacher && <RoutineTodayCard />}
        {isTeacher && <TeacherHome context={context} />}
        {canSeeFees && <PendingFeeSubmissions />}
        {(isAdmin || (context.roles.includes('ACCOUNTANT') && canSeeFees)) && (
          <TodayWork context={context} />
        )}
        {canSeeStudentsAttention && <StudentsAttentionCard context={context} />}
        <ul className="grid grid-cols-2 gap-(--gap) md:grid-cols-3" aria-label={t('figures')}>
          {studentsTile}
          {canSeeAttendance && (
            <KpiTile
              testId="module-card-attendance"
              label={t('presentToday')}
              icon={UserCheckIcon}
              href="/attendance/today"
              loading={dayLoading}
              failed={dayFailed}
              count={day && counted > 0 ? { to: present, format: f } : null}
              suffix={day && counted > 0 ? `/ ${f(counted)}` : undefined}
              hint={
                !day ? (
                  t('presentTodayHint')
                ) : counted === 0 ? (
                  t('presentTodayNone')
                ) : (
                  <>
                    {day.percent !== null && (
                      <span className="text-foreground block font-medium">
                        {t('presentTodayPercent', { percent: f(Math.round(day.percent)) })}
                      </span>
                    )}
                    {t('presentTodaySectionsOf', {
                      taken: f(day.sectionsTaken),
                      total: f(day.sectionsTotal),
                      section: sectionLabel,
                    })}
                  </>
                )
              }
            />
          )}
          {/* Money needs the room of two tiles: a lakh in Bangla digits is wide. */}
          {canSeeFees && <FeesTile className="col-span-2" />}
        </ul>
        {context.modules.includes('EXAMS') && (context.roles.includes('TEACHER') || isAdmin) && (
          <ExamDutyCard />
        )}
        {isAdmin && <GettingStarted context={context} />}
        <ExamsCard context={context} />
      </>
    );
  }

  // The last 7 days against the 7 before (the hero), and today against the last 7 days' average
  // (the KPIs).
  const r = recent.data;
  const leave = r?.leaveCountsAsAbsent ?? false;
  const weeks = r ? splitPeriods(r.days, r.today, 7) : null;
  const weekNow = weeks ? periodPercent(weeks.current, leave) : null;
  const weekBefore = weeks ? periodPercent(weeks.previous, leave) : null;
  const lastWeek = r
    ? periodPercent(
        r.days.filter((d) => d.date < r.today && d.date >= addDays(r.today, -7)),
        leave,
      )
    : null;
  const todayChange =
    day?.percent !== null && day?.percent !== undefined ? pointChange(day.percent, lastWeek) : null;
  const schoolDays = (weeks?.current ?? []).filter((d) => !d.nonWorkingDay);
  // The hatched week's scale starts under its lowest day (at 80 at most), so a 93 % day and a
  // 97 % day look different and no day looks like none.
  const lowestDay = Math.min(100, ...schoolDays.map((d) => d.percent ?? 100));
  const weekFloor = Math.max(0, Math.min(80, Math.floor(lowestDay / 10) * 10 - 10));

  const offDay = report.data?.nonWorkingDay ?? null;
  const facts = report.data
    ? dashboardInsight({
        sectionsTotal: report.data.totals.sectionsTotal,
        sectionsTaken: report.data.totals.sectionsTaken,
        counts: report.data.totals.counts,
        longAbsent,
        week: { now: weekNow, before: weekBefore },
        dayOff: offDay
          ? {
              name:
                offDay.reason === 'HOLIDAY'
                  ? locale === 'bn'
                    ? offDay.nameBn
                    : offDay.nameEn
                  : null,
            }
          : null,
      })
    : null;

  const sectionNames = new Map(
    (report.data?.sections ?? []).map((s) => [
      s.section.id,
      `${displayName(s.section.classLevel.nameBn, s.section.classLevel.nameEn, locale)} ${s.section.name}`,
    ]),
  );
  const nextStep = checklist.loading ? undefined : checklist.steps.find((s) => !s.done);
  // Off only once the setting has loaded as off (not while it is on its way, nor if it failed).
  const smsOff = checklist.absentSms === false;
  // "Call their guardian": one student opens their record (the guardian, a call button and the
  // number to dial from a desk phone); more go to today's absentees.
  const callHref = longAway.length === 1 ? `/students/${longAway[0]!.id}` : '/attendance/today';
  const h = history.data;
  const attention = report.data
    ? attentionItems({
        absent: report.data.sections.flatMap((s) =>
          (s.register?.absent ?? []).map((st) => ({
            id: st.id,
            sectionId: s.section.id,
            streak: st.streak,
          })),
        ),
        notTaken: offDay
          ? []
          : report.data.sections.filter((s) => !s.register).map((s) => s.section.id),
        heldSms: sms.data?.held ?? 0,
        week: h
          ? h.sections.map((l) => ({
              sectionId: l.section.id,
              percent: periodPercent(
                splitPeriods(l.days, h.today, 7).current,
                h.leaveCountsAsAbsent,
              ),
            }))
          : [],
        // "Getting started" is on this page and says it already.
        nextSetupStep: null,
      })
    : [];

  // The date is the server's (phones often have the wrong one); the greeting's hour the device's.
  const todayDate = dateToDb(context.today);
  const hijri = hijriOf(context.today);
  return (
    <>
      <DashboardHero
        date={
          <>
            <span className="flex items-center gap-1.5">
              <CalendarDaysIcon aria-hidden className="size-4" />
              {formatDate(todayDate, locale, 'full')}
            </span>
            <span
              className="border-hero-foreground/30 inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium"
              title={t('banglaDate')}
            >
              {formatBanglaCalendarDate(todayDate, locale)}
              <span className="sr-only"> ({t('banglaDate')})</span>
            </span>
            {hijri && (
              <span
                className="border-hero-foreground/30 inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium"
                data-testid="hijri-date"
              >
                {hijri}
              </span>
            )}
          </>
        }
        greeting={t(GREETING[dayPeriod(dhakaHour(new Date()))], {
          name: displayUserName(session?.user, locale),
        })}
        insight={
          facts ? (
            <Suspense fallback={t('subtitle', { institute: context.tenant.name })}>
              <InsightText facts={facts} callHref={callHref} />
            </Suspense>
          ) : (
            t('subtitle', { institute: context.tenant.name })
          )
        }
        week={{
          percent: weekNow,
          change: pointChange(weekNow, weekBefore),
          loading: recent.isPending,
        }}
        actions={<QuickActions context={context} onHero />}
      />

      <UnsentBanner count={unsent} />
      {(sms.data?.held ?? 0) > 0 && <HeldSmsBanner />}
      <DeviceAlertsBanner ready={Boolean(report.data)} />
      {canSeeFees && <PendingFeeSubmissions />}
      {!report.isPending && <TodayWork context={context} />}

      <ul
        className="grid grid-cols-2 gap-(--gap) md:grid-cols-3 xl:grid-cols-5"
        aria-label={t('figures')}
      >
        {studentsTile}
        <KpiTile
          testId="module-card-attendance"
          label={t('presentToday')}
          icon={UserCheckIcon}
          href="/attendance/today"
          loading={dayLoading}
          failed={dayFailed}
          count={day && counted > 0 ? { to: present, format: f } : null}
          suffix={day && counted > 0 ? `/ ${f(counted)}` : undefined}
          delta={
            todayChange !== null && (
              <DeltaPill
                change={todayChange}
                display={`${formatCount(Math.abs(todayChange), locale)}%`}
                better="up"
                label={t('todayChangeLabel', {
                  change: formatCount(Math.abs(todayChange), locale),
                  more: todayChange > 0 ? 'true' : 'false',
                })}
              />
            )
          }
          compare={todayChange !== null ? t('vsLastWeekAverage') : undefined}
          // The last 7 days' school days hatched, today solid, beside the figure.
          aside={
            schoolDays.length > 1 && (
              <HatchedColumns
                decorative
                min={weekFloor}
                height={KPI_COLUMNS_HEIGHT}
                title={t('presentToday')}
                highlight={r?.today}
                items={schoolDays.map((d) => ({
                  key: d.date,
                  label: d.date,
                  value: d.percent,
                  display: d.percent === null ? '' : pct(d.percent),
                }))}
                className={KPI_COLUMNS_CLASS}
              />
            )
          }
          hint={
            !day
              ? t('presentTodayHint')
              : counted === 0
                ? t('presentTodayNone')
                : day.percent !== null &&
                  t('presentTodayPercent', { percent: f(Math.round(day.percent)) })
          }
        />
        <KpiTile
          testId="kpi-absent"
          label={t('absentToday')}
          icon={UserXIcon}
          href="/attendance/today"
          loading={dayLoading}
          failed={dayFailed}
          count={day && counted > 0 ? { to: day.counts.absent, format: f } : null}
          hint={
            day && counted > 0 ? (
              longAbsent > 0 ? (
                <Pill tone="destructive" className="whitespace-normal">
                  {t('absentRun', { count: f(longAbsent), days: f(LONG_ABSENCE_DAYS) })}
                </Pill>
              ) : (
                t('absentRunNone', { days: f(LONG_ABSENCE_DAYS) })
              )
            ) : (
              t('presentTodayHint')
            )
          }
        />
        <KpiTile
          testId="kpi-registers"
          label={t('registersTaken')}
          icon={ClipboardCheckIcon}
          href="/attendance/today"
          loading={dayLoading}
          failed={dayFailed}
          count={day && day.sectionsTotal > 0 ? { to: day.sectionsTaken, format: f } : null}
          suffix={day && day.sectionsTotal > 0 ? `/ ${f(day.sectionsTotal)}` : undefined}
          aside={
            day &&
            day.sectionsTotal > 0 && (
              <HalfGauge
                size={KPI_GAUGE_SIZE}
                value={day.sectionsTaken}
                max={day.sectionsTotal}
                display={pct((day.sectionsTaken / day.sectionsTotal) * 100)}
                label={t('registersMeter', {
                  taken: f(day.sectionsTaken),
                  total: f(day.sectionsTotal),
                  section: sectionLabel,
                  sectionOf: locale === 'bn' ? bnGenitive(sectionLabel) : sectionLabel,
                })}
              />
            )
          }
          hint={
            day && day.sectionsTotal > 0
              ? day.sectionsTaken < day.sectionsTotal
                ? t('registersLeft', {
                    count: f(day.sectionsTotal - day.sectionsTaken),
                    n: day.sectionsTotal - day.sectionsTaken,
                    section: sectionLabel,
                  })
                : t('registersDone', { section: sectionLabel })
              : t('boardEmpty', { section: sectionLabel })
          }
        />
        <KpiTile
          testId="kpi-sms"
          // The fifth tile: the whole row on a phone (two columns there).
          className="col-span-2 md:col-span-1"
          label={t('smsToday')}
          icon={MessageSquareTextIcon}
          href="/attendance/settings#settings-sms"
          loading={sms.isPending}
          failed={sms.isError && !sms.data}
          value={smsOff ? t('smsOffValue') : undefined}
          count={sms.data && !smsOff ? { to: sms.data.used, format: f } : null}
          suffix={sms.data && !smsOff ? `/ ${f(sms.data.cap)}` : undefined}
          aside={
            sms.data &&
            !smsOff &&
            sms.data.cap > 0 && (
              <HalfGauge
                size={KPI_GAUGE_SIZE}
                value={sms.data.used}
                max={sms.data.cap}
                tone={sms.data.held > 0 || sms.data.used >= sms.data.cap ? 'warning' : 'accent'}
                display={pct((sms.data.used / sms.data.cap) * 100)}
                label={t('smsMeter', { used: f(sms.data.used), cap: f(sms.data.cap) })}
              />
            )
          }
          hint={
            sms.data &&
            (smsOff
              ? t('smsOff')
              : sms.data.held > 0
                ? t('smsHeld', { count: f(sms.data.held) })
                : t('smsLeft', { count: f(Math.max(0, sms.data.cap - sms.data.used)) }))
          }
        />
      </ul>

      <div className="grid items-start gap-(--gap) xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-(--gap)">
          {report.isError && !report.data ? (
            <LoadError error={report.error} onRetry={() => void report.refetch()} />
          ) : report.data ? (
            <TodayBoard
              report={report.data}
              history={history.data}
              historyFailed={history.isError && !history.data}
              onRetryHistory={() => void history.refetch()}
              period={boardPeriod}
              onPeriodChange={(p) => {
                setBoardPeriod(p);
                if (p !== 'today') loadHistory();
              }}
              classId={classId}
              onClassChange={setClassId}
            />
          ) : (
            <Skeleton className="rounded-card h-64" />
          )}
          {report.data && (
            <Deferred height={300} onVisible={loadHistory}>
              {history.isError && !history.data ? (
                <LoadError error={history.error} onRetry={() => void history.refetch()} />
              ) : history.data ? (
                <AttendanceTrend
                  report={history.data}
                  classId={classId}
                  period={trendPeriod}
                  onPeriodChange={setTrendPeriod}
                />
              ) : (
                <Skeleton className="rounded-card h-72" />
              )}
            </Deferred>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-(--gap)">
          {report.data ? (
            <AttentionCard
              items={attention}
              sectionName={(id) => sectionNames.get(id) ?? ''}
              setupStep={nextStep?.href ? { title: nextStep.title, href: nextStep.href } : null}
              target={ATTENDANCE_TARGET}
            />
          ) : (
            !report.isError && <Skeleton className="rounded-card h-40" />
          )}
          {/* Per student, after today's report so its requests never queue ahead of it. */}
          {!report.isPending && <StudentsAttentionCard context={context} />}
          {canSeeFees && (
            <ul aria-label={t('feesFigures')}>
              <FeesTile />
            </ul>
          )}
          {report.isError && !report.data ? null : report.data ? (
            <TodayAbsentees report={report.data} classId={classId} />
          ) : (
            <Skeleton className="rounded-card h-48" />
          )}
          {/* Beside the trend, so the right column does not end halfway down the page. */}
          {canSeeStudents && (
            <Deferred height={220}>
              {summary.data ? (
                <StudentsByClass summary={summary.data} />
              ) : (
                <Skeleton className="rounded-card h-56" />
              )}
            </Deferred>
          )}
        </div>
      </div>

      <Deferred height={200}>
        <TermTimeline context={context} />
      </Deferred>

      <GettingStarted context={context} after={Boolean(report.data)} />
      <ExamsCard context={context} />
    </>
  );
}

/** Attendance kept on this phone that the server doesn't have yet. */
function UnsentBanner({ count }: { count: number }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  if (count <= 0) return null;
  return (
    <div
      className="border-warning/40 bg-warning-soft rounded-card flex flex-wrap items-center justify-between gap-3 border px-4 py-3"
      data-testid="unsent-banner"
    >
      <span className="flex items-center gap-2 font-medium">
        <CloudOffIcon aria-hidden className="text-warning size-5" />
        {t('unsentBanner', { count: formatCount(count, locale) })}
      </span>
      <ButtonLink size="sm" variant="outline" href="/attendance">
        {t('unsentOpen')}
      </ButtonLink>
    </div>
  );
}

/**
 * The exams card: the exam whose marks are being entered, its sheets locked of all (and the
 * caller's own); beside it, while HIFZ is on, today's sabaq heard (madrasa pack 1b).
 */
function ExamsCard({ context }: { context: MeContext }) {
  const t = useTranslations('dashboard');
  const exams = canSee(navItem('exams'), context);
  const hifz = canSee(navItem('hifz'), context);
  if (!exams && !hifz) return null;
  return (
    <ul className="grid gap-(--gap) sm:grid-cols-2" aria-label={t('examsFigures')}>
      {exams && <ExamsTile />}
      {hifz && <HifzTile />}
    </ul>
  );
}

/** The exams tile (exams-tile.tsx) as it is while its figures load. */
function ExamsTileLoading() {
  const t = useTranslations('dashboard');
  return (
    <KpiTile
      testId="module-card-exams"
      label={t('upcomingExam')}
      icon={BookOpenCheckIcon}
      href="/exams"
      loading
      value={null}
    />
  );
}

/** The Hifz tile (hifz-tile.tsx) as it is while its figures load. */
function HifzTileLoading() {
  const t = useTranslations('hifz.dashboard');
  return (
    <KpiTile
      testId="module-card-hifz"
      label={t('tileLabel')}
      icon={BookMarkedIcon}
      href="/hifz"
      loading
      value={null}
    />
  );
}

/** The fee card's figures (OWNER/ADMIN/ACCOUNTANT): one request for the tile and the reminder. */
function useFeeSummary() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['fees', 'summary', session?.tenant?.id],
    queryFn: () => client.api<FeeSummary>('/fees/summary'),
  });
}

/**
 * Collected this month, against the same days of last month (more is better), with what is
 * overdue under it. Opens this month's collections.
 */
function FeesTile({ className }: { className?: string }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const summary = useFeeSummary();
  const s = summary.data;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const now = s?.month.collectedPaisa ?? 0;
  const before = s?.previousMonthToDate.collectedPaisa ?? 0;
  // A percentage needs something to compare with: none when last month had nothing by now.
  const change = s && before > 0 ? Math.round(((now - before) / before) * 100) : null;
  return (
    <KpiTile
      testId="module-card-fees"
      className={className}
      label={t('feesThisMonth')}
      icon={WalletIcon}
      href="/fees/reports?tab=collections"
      loading={summary.isPending}
      failed={summary.isError && !summary.data}
      // Counting up in whole taka; the paisa only in the final figure.
      count={s ? { to: now, format: (n) => taka(n === now ? n : Math.round(n / 100) * 100) } : null}
      delta={
        change !== null && (
          <DeltaPill
            change={change}
            display={`${formatCount(Math.abs(change), locale)}%`}
            better="up"
            label={t('feesChangeLabel', {
              change: formatCount(Math.abs(change), locale),
              more: change > 0 ? 'true' : 'false',
              amount: taka(before),
            })}
          />
        )
      }
      compare={
        s
          ? before > 0
            ? t('feesVsLastMonth', { amount: taka(before) })
            : t('feesVsLastMonthNone')
          : undefined
      }
      hint={
        s &&
        (s.overdue.paisa > 0
          ? t('feesOverdue', {
              amount: taka(s.overdue.paisa),
              count: formatCount(s.overdue.students, locale),
              n: s.overdue.students,
              student: label('student', 'Student', { inText: true }),
            })
          : t('feesOverdueNone'))
      }
    />
  );
}

/**
 * Payments waiting for a person ("to check"), from the fee card's figures: the card (pending-fees.tsx)
 * loads only when there are any.
 */
function PendingFeeSubmissions() {
  const summary = useFeeSummary();
  const pending = summary.data?.pendingSubmissions ?? 0;
  const online = summary.data?.onlineToReview ?? 0;
  if (pending + online === 0) return null;
  return <PendingFeesCard pending={pending} online={online} />;
}

/** A part of the dashboard that could not be loaded: why, and a way to try again. */
function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const tCommon = useTranslations('common');
  const describe = useErrorMessage();
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {describe(error)}
        <Button size="sm" variant="outline" onClick={onRetry}>
          {tCommon('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The day's main jobs, beside the greeting: taking attendance first. `onHero`: drawn on the
 * hero (its text colour as the fill, outlines in it), every pair tested on both gradient stops.
 */
function QuickActions({ context, onHero = false }: { context: MeContext; onHero?: boolean }) {
  const t = useTranslations('dashboard');
  const label = useLabel();
  const isAdmin = context.roles.some((r) => r === 'OWNER' || r === 'ADMIN');
  const main = onHero ? 'bg-hero-foreground text-hero-from hover:bg-hero-foreground/90' : undefined;
  const other = onHero
    ? 'border-hero-foreground/40 text-hero-foreground hover:bg-hero-foreground/10 hover:text-hero-foreground bg-transparent'
    : undefined;
  return (
    <div className="flex flex-wrap gap-2" aria-label={t('quickActions')} role="group">
      {canSee(navItem('attendance'), context) && (
        <ButtonLink href="/attendance" data-testid="quick-attendance" className={main}>
          <CalendarCheckIcon aria-hidden />
          {t('takeAttendance')}
        </ButtonLink>
      )}
      {isAdmin && canSee(navItem('students'), context) && (
        <ButtonLink
          href="/students/new"
          variant="outline"
          data-testid="quick-add-student"
          className={other}
        >
          <UserPlusIcon aria-hidden />
          {t('addStudent', { student: label('student', 'Student', { inText: true }) })}
        </ButtonLink>
      )}
      {canSee(navItem('fees'), context) && !navItem('fees').soon && (
        <ButtonLink href="/fees" variant="outline" data-testid="quick-fees" className={other}>
          <WalletIcon aria-hidden />
          {t('collectFee')}
        </ButtonLink>
      )}
    </div>
  );
}

// ───────────────────────────── Guardian ─────────────────────────────

function GuardianDashboard({ context }: { context: MeContext }) {
  const t = useTranslations('guardian');
  const tCommon = useTranslations('common');
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const children = useQuery({
    queryKey: ['my-children', session?.tenant?.id],
    queryFn: () => client.api<GuardianChild[]>('/me/children'),
  });
  // The cards' code comes in beside the children's list, not after it.
  useEffect(() => {
    void loadChildCards();
  }, []);

  return (
    <>
      <Greeting
        subtitle={t('subtitle', { institute: context.tenant.name })}
        today={context.today}
      />
      <section className="flex flex-col gap-3" aria-labelledby="my-children">
        <SectionTitle>
          <span id="my-children">{t('childrenTitle')}</span>
        </SectionTitle>
        {children.isPending ? (
          <ChildCardsLoading />
        ) : children.isError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              {describe(children.error)}
              <Button size="sm" variant="outline" onClick={() => void children.refetch()}>
                {tCommon('retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <ChildCards items={children.data} modules={context.modules} />
        )}
      </section>
    </>
  );
}

/** The children's cards while they load: their list's data, then their code (ChildCards). */
function ChildCardsLoading() {
  const tCommon = useTranslations('common');
  return (
    <div className="grid gap-4 md:grid-cols-2" aria-busy="true" aria-label={tCommon('loading')}>
      <Skeleton className="h-48" />
      <Skeleton className="h-48" />
    </div>
  );
}
