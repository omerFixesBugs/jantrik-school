'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  dateToDb,
  formatCount,
  formatDate,
  type IsoDate,
  type LeaveBalance,
  type StaffLeaveApplicationView,
  type StaffLeaveBalanceView,
  type StaffLeaveStatus,
} from '@jantrik/shared';
import {
  BanIcon,
  CalendarCheckIcon,
  CalendarClockIcon,
  CalendarXIcon,
  CheckIcon,
  Undo2Icon,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { Pill } from '@/components/kit/pill';
import { ContextGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { AuthClient } from '@/lib/auth/auth-client';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { canSee, navItem } from '@/lib/navigation';
import { LEAVE_STATUS_TONE, leaveKeys, leaveTypeName } from '@/lib/staff-leave';
import { cn } from '@/lib/utils';

/*
 * Pieces the leave screens share (build program item 10a): who decides, error words, the tabs,
 * a status as icon and word, dates, balances, and an empty or failed part.
 */

/** OWNER or ADMIN: decides others' applications, keeps the types and reads the register. */
export function useLeaveRoles(): { isDecider: boolean } {
  const { data } = useMeContext();
  const roles = data?.roles ?? [];
  return { isDecider: roles.includes('OWNER') || roles.includes('ADMIN') };
}

/** A page only deciders use (the requests, the register, the types); the API refuses the rest. */
export function DeciderGate({ children }: { children: ReactNode }) {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('leave'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      {children}
    </ContextGate>
  );
}

/** After any change: every leave screen (and the staff attendance views) asked again. */
export function useInvalidateLeave() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const key of [leaveKeys.all, ['staff-attendance-day'], ['staff-attendance-month']]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, [queryClient]);
}

const CODES = [
  'NOT_ELIGIBLE',
  'TYPE_RETIRED',
  'UNKNOWN_TYPE',
  'NO_WORKING_DAYS',
  'DATE_ORDER',
  'TOO_LONG',
  'TOO_OLD',
  'TOO_FAR',
  'IDEMPOTENCY_MISMATCH',
  'NAME_TAKEN',
  'OVERLAP',
  'NOT_PENDING',
  'NOT_APPROVED',
  'LEAVE_STARTED',
  'NO_CANCEL_REQUEST',
  'CANCEL_REQUEST_OPEN',
  'TYPES_EXIST',
  'OWN_APPLICATION',
  'NOT_ALLOWED',
  'ON_BEHALF_NOT_ALLOWED',
] as const;

/** Error words for the leave API's codes; other errors as everywhere. */
export function useLeaveError() {
  const t = useTranslations('staffLeave.errors');
  const describe = useErrorMessage();
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError && (CODES as readonly string[]).includes(error.code ?? '')) {
        return t(error.code as (typeof CODES)[number]);
      }
      return describe(error);
    },
    [t, describe],
  );
}

const TABS = [
  { key: 'mine', href: '/leave', decidersOnly: false },
  { key: 'requests', href: '/leave/requests', decidersOnly: true },
  { key: 'register', href: '/leave/register', decidersOnly: true },
  { key: 'types', href: '/leave/types', decidersOnly: true },
] as const;

/** The leave area's sections; only "my leave" for someone who does not decide. Never printed. */
export function LeaveTabs() {
  const t = useTranslations('staffLeave.tabs');
  const pathname = usePathname();
  const { isDecider } = useLeaveRoles();
  if (!isDecider) return null;
  const current = (href: string) =>
    href === '/leave'
      ? pathname === '/leave' || pathname === '/leave/apply'
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label={t('label')} className="-mx-1 overflow-x-auto px-1 print:hidden">
      <ul className="flex w-max gap-2 py-1">
        {TABS.filter((tab) => !tab.decidersOnly || isDecider).map((tab) => (
          <li key={tab.key}>
            <Link
              href={tab.href}
              aria-current={current(tab.href) ? 'page' : undefined}
              data-testid={`leave-tab-${tab.key}`}
              className={cn(
                'inline-flex min-h-(--control-h) items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap transition-colors',
                'focus-visible:ring-ring focus-visible:ring-3 focus-visible:outline-none',
                current(tab.href)
                  ? 'border-primary-ink bg-primary-soft text-accent-foreground'
                  : 'bg-card hover:bg-muted',
              )}
            >
              {t(tab.key)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const STATUS_ICON: Record<StaffLeaveStatus, LucideIcon> = {
  PENDING: CalendarClockIcon,
  APPROVED: CheckIcon,
  REFUSED: BanIcon,
  CANCELLED: CalendarXIcon,
  WITHDRAWN: Undo2Icon,
};

/** A status as icon and word, never colour alone. */
export function LeaveStatusPill({ status }: { status: StaffLeaveStatus }) {
  const t = useTranslations('staffLeave.status');
  const Icon = STATUS_ICON[status];
  return (
    <Pill tone={LEAVE_STATUS_TONE[status]} className="text-sm">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {t(status)}
    </Pill>
  );
}

/** "৯ ডিসে, ২০২৬ – ১৪ ডিসে, ২০২৬", or one date. */
export function useLeaveDates() {
  const t = useTranslations('staffLeave.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (from: IsoDate, to: IsoDate): string => {
      const f = formatDate(dateToDb(from), locale, 'medium');
      return from === to
        ? f
        : t('range', { from: f, to: formatDate(dateToDb(to), locale, 'medium') });
    },
    [t, locale],
  );
}

/** "৫ কর্মদিবস". */
export function useWorkingDays() {
  const t = useTranslations('staffLeave.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (n: number) => t('workingDays', { count: formatCount(n, locale), n }),
    [t, locale],
  );
}

/** A balance in words: what is left (or how far over), or what was taken without a limit. */
export function useBalanceText() {
  const t = useTranslations('staffLeave.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (b: LeaveBalance): string => {
      const f = (n: number) => formatCount(n, locale);
      if (b.allowance === null) return t('noLimitTaken', { taken: f(b.taken) });
      if (b.over > 0) return t('overBy', { over: f(b.over) });
      return t('leftOf', { left: f(b.left ?? 0), allowance: f(b.allowance) });
    },
    [t, locale],
  );
}

/** A card per type: what is left of the year's allowance, taken and waiting. */
export function BalanceCards({ balances }: { balances: StaffLeaveBalanceView[] }) {
  const t = useTranslations('staffLeave.common');
  const locale = useLocale() as Locale;
  const text = useBalanceText();
  const f = (n: number) => formatCount(n, locale);
  if (balances.length === 0) return null;
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="leave-balances">
      {balances.map((b) => (
        <li
          key={b.typeId}
          className="bg-card rounded-card shadow-card flex flex-col gap-2 border p-(--panel-p)"
          data-testid="leave-balance"
        >
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">{leaveTypeName(b.type, locale)}</span>
            {!b.type.paid && <Pill tone="neutral">{t('unpaid')}</Pill>}
          </span>
          <span className={cn('font-numeric text-2xl font-semibold', b.over > 0 && 'text-warning')}>
            {text(b)}
          </span>
          <span className="text-muted-foreground font-numeric text-sm">
            {t('takenPending', { taken: f(b.taken), pending: f(b.pending) })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One application's people and notes, as every list shows them. */
export function ApplicationFacts({
  a,
  showPerson,
}: {
  a: StaffLeaveApplicationView;
  showPerson: boolean;
}) {
  const t = useTranslations('staffLeave.common');
  const locale = useLocale() as Locale;
  const dates = useLeaveDates();
  const days = useWorkingDays();
  const name = (p: { name: string; nameBn: string | null }) =>
    (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || '—';
  const when = (iso: string) => formatDate(iso, locale, 'medium');
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        {showPerson && <span className="font-semibold">{name(a.person)}</span>}
        <span className={cn(!showPerson && 'font-semibold')}>{leaveTypeName(a.type, locale)}</span>
        <LeaveStatusPill status={a.status} />
        {a.unseen && <Pill tone="accent">{t('new')}</Pill>}
      </span>
      <span className="font-numeric">
        {dates(a.from, a.to)} · {days(a.workingDays)}
      </span>
      <span className="text-muted-foreground break-words">{t('reason', { reason: a.reason })}</span>
      {a.appliedBy.id !== a.person.id && (
        <span className="text-muted-foreground">{t('enteredBy', { name: name(a.appliedBy) })}</span>
      )}
      {a.decidedBy && a.decidedAt && (
        <span className="text-muted-foreground break-words">
          {t(a.status === 'REFUSED' ? 'refusedBy' : 'approvedBy', {
            name: name(a.decidedBy),
            date: when(a.decidedAt),
          })}
          {a.decisionNote && ` · ${t('note', { note: a.decisionNote })}`}
        </span>
      )}
      {a.cancelRequest && (
        <span className="text-muted-foreground break-words">
          {t('cancelAsked', { date: when(a.cancelRequest.at) })}
          {a.cancelRequest.reason && ` · ${t('reason', { reason: a.cancelRequest.reason })}`}
          {a.cancelRequest.declined &&
            ` · ${t('cancelDeclined', {
              name: name(a.cancelRequest.declined.by),
              note: a.cancelRequest.declined.note,
            })}`}
        </span>
      )}
      {a.closedBy && a.closedAt && (
        <span className="text-muted-foreground break-words">
          {t(a.status === 'WITHDRAWN' ? 'withdrawnBy' : 'cancelledBy', {
            name: name(a.closedBy),
            date: when(a.closedAt),
          })}
          {a.closeReason && ` · ${t('reason', { reason: a.closeReason })}`}
        </span>
      )}
    </div>
  );
}

/** What is empty, what to do, and the action when there is one. */
export function LeaveEmpty({
  title,
  text,
  action,
  testId,
}: {
  title: string;
  text?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-slot="card"
      data-testid={testId}
      className="bg-card rounded-card shadow-card flex flex-col items-center gap-3 border px-6 py-10 text-center"
    >
      <span className="bg-primary-soft text-primary-ink flex size-14 items-center justify-center rounded-xl">
        <CalendarCheckIcon aria-hidden className="size-7" />
      </span>
      <p className="text-lg font-medium">{title}</p>
      {text && <p className="text-muted-foreground max-w-md text-sm">{text}</p>}
      {action}
    </div>
  );
}

/** A part that failed to load: what happened, and a retry. */
export function LeaveLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useTranslations('staffLeave.common');
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{message}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** A form's error line (announced). */
export function LeaveFormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="text-destructive text-sm" role="alert" data-testid="leave-error">
      {error}
    </p>
  );
}

/** A CSV from the API, saved under `filename` (the browser's download). */
export async function downloadLeaveFile(client: AuthClient, path: string, filename: string) {
  const blob = await client.download(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** A person's name in the UI language (staff profiles keep an optional Bangla name). */
export const leavePersonName = (p: { name: string; nameBn: string | null }, locale: Locale) =>
  (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || '—';
