'use client';

import { useQuery } from '@tanstack/react-query';
import {
  attentionRows,
  formatCount,
  formatIdentifier,
  type AttentionReason,
  type AttentionRow,
  type FallingMarksReport,
  type LowAttendanceReport,
  type MeContext,
} from '@jantrik/shared';
import { PhoneIcon, TrendingDownIcon, UserXIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

/*
 * Students needing attention (docs/plans/phase1-workload.md, item d): low attendance from the
 * attendance module, falling marks from the exams module, merged by student (`attentionRows`).
 * The dashboard card shows the first ten, /students/attention all of them. OWNER and ADMIN only.
 */

const isAdmin = (context: MeContext) => context.roles.some((r) => r === 'OWNER' || r === 'ADMIN');

/** Whether this person gets the list at all: an admin with either module on. */
export function canSeeAttention(context: MeContext): boolean {
  return (
    isAdmin(context) &&
    (context.modules.includes('ATTENDANCE') || context.modules.includes('EXAMS'))
  );
}

/** Both halves, each only when its module is on; shared query keys for the card and the page. */
export function useStudentsAttention(context: MeContext) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const admin = isAdmin(context);
  const low = useQuery({
    queryKey: ['students-attention', tenantId, 'low-attendance'],
    queryFn: () => client.api<LowAttendanceReport>('/attendance/reports/low-attendance'),
    enabled: admin && context.modules.includes('ATTENDANCE'),
  });
  const falling = useQuery({
    queryKey: ['students-attention', tenantId, 'falling'],
    queryFn: () => client.api<FallingMarksReport>('/exams/reports/falling'),
    enabled: admin && context.modules.includes('EXAMS'),
  });
  const queries = [low, falling];
  return {
    low: low.data,
    falling: falling.data,
    rows: attentionRows(low.data, falling.data),
    // Disabled queries never load: only those on their way count.
    loading: queries.some((q) => q.isLoading),
    /** A half that failed: its students are missing, so an empty list must not read as "none". */
    failed: queries.some((q) => q.isError && !q.data),
    retry: () => queries.forEach((q) => q.isError && void q.refetch()),
  };
}

/**
 * Percent with the locale's digits, to one decimal, rounded down: 80.95 % under a threshold of 81
 * reads 80.9, never the threshold itself.
 */
export function percentText(percent: number, locale: Locale): string {
  return formatCount(Math.floor(percent * 10) / 10, locale);
}

const REASON_ICON = { attendance: UserXIcon, marks: TrendingDownIcon } as const;

/** A reason as a chip: an icon and a word, never colour alone. */
export function ReasonChip({ reason }: { reason: AttentionReason }) {
  const t = useTranslations('studentsAttention');
  const Icon = REASON_ICON[reason];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-xs leading-6 font-medium whitespace-nowrap',
        reason === 'attendance'
          ? 'bg-warning-soft text-warning'
          : 'bg-primary-soft text-primary-ink',
      )}
      data-testid={`attention-reason-${reason}`}
    >
      <Icon aria-hidden className="size-3.5" />
      {t(reason === 'attendance' ? 'reasonAttendance' : 'reasonMarks')}
    </span>
  );
}

/** The figures behind the reasons, in one line each. */
export function useReasonDetails() {
  const t = useTranslations('studentsAttention');
  const locale = useLocale() as Locale;
  return (row: AttentionRow): string[] => {
    const out: string[] = [];
    if (row.attendance) {
      out.push(t('attendanceDetail', { percent: percentText(row.attendance.percent, locale) }));
    }
    if (row.marks) {
      const m = row.marks;
      if (m.dropH !== null) {
        out.push(
          t('marksDetail', {
            from: percentText(m.previous.percentH / 100, locale),
            to: percentText(m.latest.percentH / 100, locale),
          }),
        );
      }
      if (m.newlyFailed.length > 0) {
        out.push(
          t('newlyFailed', {
            subjects: m.newlyFailed.map((s) => displayName(s.nameBn, s.nameEn, locale)).join(', '),
          }),
        );
      }
    }
    return out;
  };
}

/** One student: the name to the profile, where they sit, the reasons and the guardian's phone. */
export function AttentionStudentItem({ row }: { row: AttentionRow }) {
  const t = useTranslations('studentsAttention');
  const tStudents = useTranslations('students');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const details = useReasonDetails()(row);
  const s = row.student;
  const name = displayName(s.nameBn, s.nameEn, locale);
  const place = [
    displayName(s.classLevel.nameBn, s.classLevel.nameEn, locale),
    `${label('section', 'Section', { inText: true })} ${s.section.name}`,
  ].join(' · ');
  return (
    <li className="flex items-center gap-2 py-1.5" data-testid="attention-student">
      <Link
        href={`/students/${s.id}`}
        className="hover:bg-muted/60 focus-visible:ring-ring -mx-1.5 flex min-h-(--control-h) min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md px-1.5 py-1 outline-none focus-visible:ring-2"
      >
        {/* The name gives way first: the chips always show whole (they wrap below it). */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate font-medium">{name}</span>
          {row.reasons.map((r) => (
            <ReasonChip key={r} reason={r} />
          ))}
        </span>
        <span className="text-muted-foreground truncate text-xs">
          {place}
          {s.roll != null && (
            <>
              {' · '}
              {tStudents('roll')} <span className="tabular-nums">{formatIdentifier(s.roll)}</span>
            </>
          )}
        </span>
        {details.length > 0 && <span className="text-xs">{details.join(' · ')}</span>}
      </Link>
      {s.guardianPhone && (
        <a
          href={`tel:${s.guardianPhone}`}
          className={buttonVariants({ variant: 'outline', size: 'icon', className: 'shrink-0' })}
          aria-label={t('callGuardian', { name })}
          data-testid="attention-call"
        >
          <PhoneIcon aria-hidden />
        </a>
      )}
    </li>
  );
}
