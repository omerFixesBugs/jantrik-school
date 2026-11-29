'use client';

import { formatTaka, type DonationFundRef } from '@jantrik/shared';
import { LockIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { AuthClient } from '@/lib/auth/auth-client';
import { pick } from '@/lib/fees';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** Query keys: everything starts with 'donations', so one invalidation refreshes the area. */
export const donationKeys = {
  funds: (tenant: string | undefined) => ['donations', 'funds', tenant] as const,
  receipt: (tenant: string | undefined, id: string) =>
    ['donations', 'receipt', tenant, id] as const,
  day: (tenant: string | undefined, date: string) => ['donations', 'day', tenant, date] as const,
  statement: (tenant: string | undefined, id: string, from: string, to: string) =>
    ['donations', 'statement', tenant, id, from, to] as const,
  donors: (tenant: string | undefined, q: string) => ['donations', 'donors', tenant, q] as const,
  closing: (tenant: string | undefined, date: string) =>
    ['donations', 'closing', tenant, date] as const,
};

/** OWNER/ADMIN set up, void, pay out and move money (MD-15); the API checks it too. */
export function useDonationRoles(): { manages: boolean } {
  const { data } = useMeContext();
  const roles = data?.roles ?? [];
  return { manages: roles.includes('OWNER') || roles.includes('ADMIN') };
}

/** A fund's name in the UI language. */
export function useFundName() {
  const locale = useLocale() as Locale;
  return (fund: Pick<DonationFundRef, 'nameBn' | 'nameEn'>) =>
    pick(locale, { nameBn: fund.nameBn, nameEn: fund.nameEn });
}

/** An API error in words: the donation codes first, then the usual messages. */
export function useDonationError() {
  const t = useTranslations('donations.errors');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError && error.code && t.has(error.code)) {
        const body = error.body as { balancePaisa?: number } | undefined;
        return t(error.code, { balance: formatTaka(body?.balancePaisa ?? 0, locale) });
      }
      return describe(error);
    },
    [t, describe, locale],
  );
}

/** "Restricted": a lock and the word, never colour alone. */
export function RestrictedBadge({ className }: { className?: string }) {
  const t = useTranslations('donations.common');
  return (
    <span
      className={cn(
        'bg-warning-soft text-warning inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold',
        className,
      )}
      data-testid="fund-restricted"
    >
      <LockIcon aria-hidden className="size-3.5" />
      {t('restricted')}
    </span>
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

type Tab = 'overview' | 'receive' | 'donors' | 'closing' | 'setup';
const TABS: { key: Tab; href: string; managersOnly?: boolean }[] = [
  { key: 'overview', href: '/donations' },
  { key: 'receive', href: '/donations/receive' },
  { key: 'donors', href: '/donations/donors' },
  { key: 'closing', href: '/donations/closing' },
  { key: 'setup', href: '/donations/setup', managersOnly: true },
];

/** The donations area's sections as a scrollable row of pills; never printed. */
export function DonationsTabs() {
  const t = useTranslations('donations.tabs');
  const pathname = usePathname();
  const { manages } = useDonationRoles();
  const current = (href: string) =>
    href === '/donations'
      ? pathname === '/donations' ||
        pathname.startsWith('/donations/funds') ||
        pathname.startsWith('/donations/disburse') ||
        pathname.startsWith('/donations/transfer')
      : pathname === href ||
        pathname.startsWith(`${href}/`) ||
        (href === '/donations/receive' && pathname.startsWith('/donations/receipts'));
  return (
    <nav aria-label={t('label')} className="-mx-1 overflow-x-auto px-1 print:hidden">
      <ul className="flex w-max gap-2 py-1">
        {TABS.filter((tab) => !tab.managersOnly || manages).map((tab) => (
          <li key={tab.key}>
            <Link
              href={tab.href}
              aria-current={current(tab.href) ? 'page' : undefined}
              data-testid={`donations-tab-${tab.key}`}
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
