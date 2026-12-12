'use client';

import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  formatDate,
  formatTaka,
  type AccountRef,
  type AccountsSetup,
  type AccountsSettingsView,
  type PostingStatusView,
} from '@jantrik/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { TextField } from '@/components/form-kit';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { AuthClient } from '@/lib/auth/auth-client';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** Query keys: everything starts with 'accounts', so one invalidation refreshes the area. */
export const accountKeys = {
  setup: (tenant: string | undefined) => ['accounts', 'setup', tenant] as const,
  overview: (tenant: string | undefined) => ['accounts', 'overview', tenant] as const,
  voucher: (tenant: string | undefined, id: string) => ['accounts', 'voucher', tenant, id] as const,
  vouchers: (tenant: string | undefined, query: string) =>
    ['accounts', 'vouchers', tenant, query] as const,
  report: (tenant: string | undefined, name: string, query: string) =>
    ['accounts', 'report', tenant, name, query] as const,
  postings: (tenant: string | undefined) => ['accounts', 'postings', tenant] as const,
};

/**
 * The overview's and every report's answer carries what still waits to be posted, as of it (3b):
 * the banner shows that one, so the page (and its print) never shows an older read.
 */
export function keepPostingStatus<T extends { posting?: PostingStatusView }>(
  queryClient: QueryClient,
  tenant: string | undefined,
  answer: T,
): T {
  if (answer.posting) queryClient.setQueryData(accountKeys.postings(tenant), answer.posting);
  return answer;
}

/** OWNER/ADMIN set up and void (AC-9); the lock date is the OWNER's (AC-7). The API checks too. */
export function useAccountsRoles(): { manages: boolean; owns: boolean } {
  const { data } = useMeContext();
  const roles = data?.roles ?? [];
  return {
    manages: roles.includes('OWNER') || roles.includes('ADMIN'),
    owns: roles.includes('OWNER'),
  };
}

/** A name (account, fund, group) in the UI language. */
export function useName() {
  const locale = useLocale() as Locale;
  return useCallback(
    (x: { nameBn: string; nameEn: string | null }) =>
      pick(locale, { nameBn: x.nameBn, nameEn: x.nameEn }),
    [locale],
  );
}

/** An account as people see it in a list: its code (ASCII, an identifier) and its name. */
export function useAccountLabel() {
  const name = useName();
  return useCallback(
    (a: Pick<AccountRef, 'code' | 'nameBn' | 'nameEn'>) => `${a.code} · ${name(a)}`,
    [name],
  );
}

/** The chart, the funds and the settings (every screen of the area needs some of them). */
export function useSetup() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: accountKeys.setup(session?.tenant?.id),
    queryFn: () => client.api<AccountsSetup>('/accounts/setup'),
  });
}

/** An API error in words: the books' codes first (with the fund, its money, a date), then the usual. */
export function useAccountsError() {
  const t = useTranslations('accounts.errors');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  const name = useName();
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError && error.code && t.has(error.code)) {
        const body = error.body as
          | {
              balancePaisa?: number;
              fund?: { nameBn: string; nameEn: string | null };
              account?: { nameBn: string; nameEn: string | null };
              lockDate?: string;
              booksStartDate?: string;
              onDate?: string;
            }
          | undefined;
        return t(error.code, {
          balance: formatTaka(body?.balancePaisa ?? 0, locale),
          fund: body?.fund ? name(body.fund) : '',
          account: body?.account ? name(body.account) : '',
          date: formatDate(body?.onDate ?? body?.lockDate ?? body?.booksStartDate ?? '', locale),
        });
      }
      return describe(error);
    },
    [t, describe, locale, name],
  );
}

/** A CSV the API makes (with the access token), saved under `filename`. */
export async function downloadCsv(client: AuthClient, path: string, filename: string) {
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

/** Money, with a real minus sign below zero (never colour alone). */
export function Money({
  paisa,
  className,
  testId,
}: {
  paisa: number;
  className?: string;
  testId?: string;
}) {
  const locale = useLocale() as Locale;
  return (
    <span
      className={cn('tabular-nums', paisa < 0 && 'text-destructive', className)}
      data-testid={testId}
    >
      {paisa < 0 ? `−${formatTaka(-paisa, locale)}` : formatTaka(paisa, locale)}
    </span>
  );
}

/** The books are not started yet: managers start them in setup, others wait for them. */
export function NotStarted() {
  const t = useTranslations('accounts.common');
  const { manages } = useAccountsRoles();
  return (
    <div
      className="bg-card rounded-card flex flex-col gap-2 border p-(--panel-p)"
      data-testid="accounts-not-started"
    >
      <p className="font-semibold">{t('notStarted')}</p>
      <p className="text-muted-foreground max-w-prose text-sm">
        {manages ? t('notStartedManager') : t('notStartedOthers')}
      </p>
      {manages && (
        <Link href="/accounts/setup" className="text-link w-fit text-sm font-medium">
          {t('goToSetup')}
        </Link>
      )}
    </div>
  );
}

/** The lock date, when there is one: shown on every entry screen. */
export function LockNote({ settings }: { settings: AccountsSettingsView | null }) {
  const t = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  if (!settings?.lockDate) return null;
  return (
    <p className="text-muted-foreground text-sm" data-testid="accounts-lock-note">
      {t('lockedUntil', { date: formatDate(settings.lockDate, locale, 'long') })}
    </p>
  );
}

/** The paper's title block (only on paper): the institute, the report and the period. */
export function PrintTitle({ title, lines = [] }: { title: string; lines?: ReactNode[] }) {
  const { data } = useMeContext();
  return (
    <div className="hidden print:block">
      <p className="text-lg font-semibold">{data?.tenant.name}</p>
      <p className="font-medium">{title}</p>
      {lines.map((line, i) => (
        <p key={i} className="text-sm">
          {line}
        </p>
      ))}
    </div>
  );
}

/** Signature lines for the paper (the accountant, the head, the committee). */
export function SignatureLines({ roles }: { roles: string[] }) {
  return (
    <div className="mt-16 hidden grid-cols-3 gap-8 print:grid" data-testid="signature-lines">
      {roles.map((role) => (
        <div key={role} className="border-foreground border-t pt-1 text-center text-sm">
          {role}
        </div>
      ))}
    </div>
  );
}

type Tab = 'overview' | 'vouchers' | 'reports' | 'setup';
const TABS: { key: Tab; href: string; managersOnly?: boolean }[] = [
  { key: 'overview', href: '/accounts' },
  { key: 'vouchers', href: '/accounts/vouchers' },
  { key: 'reports', href: '/accounts/reports' },
  { key: 'setup', href: '/accounts/setup', managersOnly: true },
];

/** The books' sections as a scrollable row of pills; never printed. */
export function AccountsTabs() {
  const t = useTranslations('accounts.tabs');
  const pathname = usePathname();
  const { manages } = useAccountsRoles();
  const current = (href: string) =>
    href === '/accounts'
      ? pathname === '/accounts' || pathname.startsWith('/accounts/transfer')
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label={t('label')} className="-mx-1 overflow-x-auto px-1 print:hidden">
      <ul className="flex w-max gap-2 py-1">
        {TABS.filter((tab) => !tab.managersOnly || manages).map((tab) => (
          <li key={tab.key}>
            <Link
              href={tab.href}
              aria-current={current(tab.href) ? 'page' : undefined}
              data-testid={`accounts-tab-${tab.key}`}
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

/** The date fields of a report's period (from, to), never after today. */
export function PeriodFields({
  idPrefix,
  from,
  to,
  today,
  onChange,
  error,
}: {
  idPrefix: string;
  from: string;
  to: string;
  today: string;
  onChange: (from: string, to: string) => void;
  error?: string | null;
}) {
  const t = useTranslations('accounts.common');
  return (
    <div className="grid max-w-md gap-(--gap) sm:grid-cols-2 print:hidden">
      <TextField
        id={`${idPrefix}-from`}
        type="date"
        label={t('from')}
        value={from}
        max={today || undefined}
        onChange={(v) => onChange(v, to)}
      />
      <TextField
        id={`${idPrefix}-to`}
        type="date"
        label={t('to')}
        value={to}
        max={today || undefined}
        error={error}
        onChange={(v) => onChange(from, v)}
      />
    </div>
  );
}
