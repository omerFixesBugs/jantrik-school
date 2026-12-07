'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatDate,
  type BoardingChangeResult,
  type BoardingEndPreview,
  type BoardingStudentRef,
  type CancelledBoardingDue,
  type StudentsPage,
} from '@jantrik/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick, usePeriodLabel } from '@/lib/fees';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** A form's error line (announced). */
export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="text-destructive text-sm" role="alert" data-testid="boarding-error">
      {error}
    </p>
  );
}

/**
 * What an end on `toDate` would do (`path`: the end-preview route), asked before the office
 * confirms: the unpaid fees it cancels, and the paid ones that refuse it.
 */
export function useEndPreview(path: string, toDate: string) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['boarding', 'end-preview', session?.tenant?.id, path, toDate],
    queryFn: () => client.api<BoardingEndPreview>(`${path}?toDate=${encodeURIComponent(toDate)}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(toDate),
  });
}

/**
 * The preview in words: the fees an end cancels, or the touched ones that block it. If the
 * preview itself failed, its error is shown (the end may still be sent: the API checks again).
 */
export function EndPreviewNote({
  preview,
  error,
}: {
  preview: BoardingEndPreview | undefined;
  error?: unknown;
}) {
  const t = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const period = usePeriodLabel();
  const describe = useBoardingError();
  if (error) return <FormError error={describe(error)} />;
  if (!preview) return null;
  const line = (d: CancelledBoardingDue) =>
    `${pick(locale, d.head)} · ${period(d)} (${formatDate(d.dueDate, locale)})`;
  if (preview.blockedBy.length > 0) {
    return (
      <div
        className="text-destructive flex flex-col gap-1 text-sm"
        role="alert"
        data-testid="end-preview-blocked"
      >
        <span>{t('previewBlocked')}</span>
        <ul className="list-disc ps-5">
          {preview.blockedBy.map((d) => (
            <li key={d.id}>{line(d)}</li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="end-preview">
      <span className="font-medium">
        {preview.cancels.length > 0 ? t('previewCancels') : t('previewNone')}
      </span>
      {preview.cancels.length > 0 && (
        <ul className="list-disc ps-5">
          {preview.cancels.map((d) => (
            <li key={d.id}>{line(d)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Query keys: everything starts with 'boarding', so one invalidation refreshes the area. */
export const boardingKeys = {
  rooms: (tenant: string | undefined) => ['boarding', 'rooms', tenant] as const,
  plans: (tenant: string | undefined) => ['boarding', 'meal-plans', tenant] as const,
  members: (tenant: string | undefined, plan: string) =>
    ['boarding', 'members', tenant, plan] as const,
  sheet: (tenant: string | undefined, date: string) => ['boarding', 'sheet', tenant, date] as const,
  kitchen: (tenant: string | undefined, date: string) =>
    ['boarding', 'kitchen', tenant, date] as const,
  boarder: (tenant: string | undefined, id: string) => ['boarding', 'boarder', tenant, id] as const,
};

/** OWNER/ADMIN manage boarding (MB-13); an accountant reads. The API checks it too. */
export function useBoardingRoles(): { manages: boolean } {
  const { data } = useMeContext();
  const roles = data?.roles ?? [];
  return { manages: roles.includes('OWNER') || roles.includes('ADMIN') };
}

/** A student's name in the UI language (the ID when there is none). */
export function useStudentName() {
  const locale = useLocale() as Locale;
  return (s: Pick<BoardingStudentRef, 'nameBn' | 'nameEn' | 'studentCode'>) =>
    pick(locale, s) || s.studentCode;
}

/** An API error in words: the boarding codes first, then the usual messages. */
export function useBoardingError() {
  const t = useTranslations('boarding.errors');
  const describe = useErrorMessage();
  return useCallback(
    (error: unknown): string =>
      error instanceof ApiError && error.code && t.has(error.code)
        ? t(error.code)
        : describe(error),
    [t, describe],
  );
}

/** After a seat or a membership changed: say which dues fees cancelled, or which stay uncharged. */
export function useChangeNotice() {
  const t = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  return (result: BoardingChangeResult<unknown>, done: string) => {
    toast.success(done);
    if (result.cancelledDues.length > 0) {
      toast.info(t('cancelledDues', { count: result.cancelledDues.length }));
    }
    if (result.unchargedDues.length > 0) {
      const months = result.unchargedDues
        .map((d) => formatDate(d.dueDate, locale, 'medium'))
        .join(', ');
      toast.warning(t('unchargedDues', { months }), { duration: 12_000 });
    }
  };
}

type Tab = 'rooms' | 'meals' | 'bazar' | 'setup';
const TABS: { key: Tab; href: string; managersOnly?: boolean }[] = [
  { key: 'rooms', href: '/boarding' },
  { key: 'meals', href: '/boarding/meals' },
  // The bazar ledger (build program item 8): an accountant records there too.
  { key: 'bazar', href: '/boarding/bazar' },
  { key: 'setup', href: '/boarding/setup', managersOnly: true },
];

/** The boarding area's sections as a scrollable row of pills; never printed. */
export function BoardingTabs() {
  const t = useTranslations('boarding.tabs');
  const pathname = usePathname();
  const { manages } = useBoardingRoles();
  const current = (href: string) =>
    href === '/boarding'
      ? pathname === '/boarding' || pathname.startsWith('/boarding/students')
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label={t('label')} className="-mx-1 overflow-x-auto px-1 print:hidden">
      <ul className="flex w-max gap-2 py-1">
        {TABS.filter((tab) => !tab.managersOnly || manages).map((tab) => (
          <li key={tab.key}>
            <Link
              href={tab.href}
              aria-current={current(tab.href) ? 'page' : undefined}
              data-testid={`boarding-tab-${tab.key}`}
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

/** Find an active student by name or ID (the students search), then show who was chosen. */
export function StudentPicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: { id: string; name: string } | null;
  onChange: (student: { id: string; name: string } | null) => void;
}) {
  const t = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const [q, setQ] = useState('');
  const term = q.trim();
  const students = useQuery({
    queryKey: ['boarding', 'students', session?.tenant?.id, term],
    queryFn: () =>
      client.api<StudentsPage>(`/students?q=${encodeURIComponent(term)}&pageSize=8&status=ACTIVE`),
    enabled: !value && term.length >= 2,
  });
  if (value) {
    return (
      <p className="flex flex-wrap items-center gap-2" data-testid={`${id}-chosen`}>
        {t('chosen', { name: value.name })}
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
          {t('back')}
        </Button>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <TextField
        id={id}
        label={t('studentSearch')}
        value={q}
        onChange={setQ}
        autoComplete="off"
        required
      />
      {students.data && students.data.items.length > 0 && (
        <ul className="divide-y rounded-md border">
          {students.data.items.map((s) => {
            const label = pick(locale, s) || s.studentCode;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="hover:bg-muted flex min-h-(--control-h) w-full flex-col items-start px-3 py-2 text-start"
                  onClick={() => onChange({ id: s.id, name: label })}
                  data-testid={`${id}-option`}
                >
                  <span className="font-medium">{label}</span>
                  <span className="text-muted-foreground font-mono text-sm">{s.studentCode}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
