'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatMonth,
  formatTaka,
  type PayrollAdvanceStatus,
  type PayrollPayState,
  type PayrollPayslipView,
  type PayrollSetupView,
} from '@jantrik/shared';
import { CircleCheckIcon, CircleDashedIcon, CircleMinusIcon, CircleXIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { Pill, type PillTone } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { AuthClient } from '@/lib/auth/auth-client';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** Query keys: everything starts with 'payroll', so one invalidation refreshes the area. */
export const payrollKeys = {
  setup: (tenant: string | undefined) => ['payroll', 'setup', tenant] as const,
  runs: (tenant: string | undefined) => ['payroll', 'runs', tenant] as const,
  run: (tenant: string | undefined, id: string) => ['payroll', 'run', tenant, id] as const,
  sheet: (tenant: string | undefined, id: string) => ['payroll', 'sheet', tenant, id] as const,
  employees: (tenant: string | undefined) => ['payroll', 'employees', tenant] as const,
  employee: (tenant: string | undefined, id: string) =>
    ['payroll', 'employee', tenant, id] as const,
  staff: (tenant: string | undefined) => ['payroll', 'staff', tenant] as const,
  payslip: (tenant: string | undefined, id: string) => ['payroll', 'payslip', tenant, id] as const,
  mine: (tenant: string | undefined) => ['payroll', 'mine', tenant] as const,
  myPayslip: (tenant: string | undefined, id: string) =>
    ['payroll', 'my-payslip', tenant, id] as const,
  // 4b
  payments: (tenant: string | undefined, runId: string) =>
    ['payroll', 'payments', tenant, runId] as const,
  advice: (tenant: string | undefined, runId: string) =>
    ['payroll', 'advice', tenant, runId] as const,
  wallet: (tenant: string | undefined, runId: string, method: string) =>
    ['payroll', 'wallet', tenant, runId, method] as const,
  advances: (tenant: string | undefined) => ['payroll', 'advances', tenant] as const,
  advance: (tenant: string | undefined, id: string) => ['payroll', 'advance', tenant, id] as const,
  payouts: (tenant: string | undefined, from: string, to: string) =>
    ['payroll', 'payouts', tenant, from, to] as const,
  myAdvances: (tenant: string | undefined) => ['payroll', 'my-advances', tenant] as const,
};

/** Settings, components and what the person may do (every payroll screen needs some of it). */
export function usePayrollSetup() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: payrollKeys.setup(session?.tenant?.id),
    queryFn: () => client.api<PayrollSetupView>('/payroll/setup'),
  });
}

/** OWNER/ADMIN set up and keep payout accounts (PY-6, PY-29); voids are the OWNER's (PY-16). */
export function usePayrollRoles(): { manages: boolean; owns: boolean } {
  const { data } = useMeContext();
  const roles = data?.roles ?? [];
  return {
    manages: roles.includes('OWNER') || roles.includes('ADMIN'),
    owns: roles.includes('OWNER'),
  };
}

/** An API error in words: payroll's codes first, then the usual. */
export function usePayrollError() {
  const t = useTranslations('payroll.errors');
  const describe = useErrorMessage();
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError && error.code && t.has(error.code)) return t(error.code);
      return describe(error);
    },
    [t, describe],
  );
}

/** A person's name in the UI language (staff profiles keep a Bangla name when there is one). */
export function usePersonName() {
  const locale = useLocale() as Locale;
  return useCallback(
    (p: { name: string; nameBn: string | null }) =>
      locale === 'bn' ? (p.nameBn ?? p.name) : p.name,
    [locale],
  );
}

/** A label (component, line, designation) in the UI language. */
export function useLabel() {
  const locale = useLocale() as Locale;
  return useCallback(
    (bn: string, en: string | null | undefined) => (locale === 'bn' ? bn : (en ?? bn)),
    [locale],
  );
}

/** Taka with the locale's digits, a real minus below zero. */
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

/** A month (YYYY-MM) in words. */
export function useMonth() {
  const locale = useLocale() as Locale;
  return useCallback((month: string) => formatMonth(month, locale), [locale]);
}

const SLIP_TONE: Record<
  PayrollPayslipView['status'],
  { tone: PillTone; icon: typeof CircleCheckIcon }
> = {
  DRAFT: { tone: 'info', icon: CircleDashedIcon },
  EXCLUDED: { tone: 'neutral', icon: CircleMinusIcon },
  ISSUED: { tone: 'success', icon: CircleCheckIcon },
  VOID: { tone: 'destructive', icon: CircleXIcon },
};

/** A payslip's state: icon and word, never colour alone. */
export function SlipStatus({ status }: { status: PayrollPayslipView['status'] }) {
  const t = useTranslations('payroll.common.slipStatus');
  const { tone, icon: Icon } = SLIP_TONE[status];
  return (
    <Pill tone={tone}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {t(status)}
    </Pill>
  );
}

const RUN_TONE: Record<'DRAFT' | 'APPROVED' | 'CANCELLED', PillTone> = {
  DRAFT: 'info',
  APPROVED: 'success',
  CANCELLED: 'neutral',
};

export function RunStatus({ status }: { status: 'DRAFT' | 'APPROVED' | 'CANCELLED' }) {
  const t = useTranslations('payroll.common.runStatus');
  return <Pill tone={RUN_TONE[status]}>{t(status)}</Pill>;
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

const PAY_TONE: Record<PayrollPayState, { tone: PillTone; icon: typeof CircleCheckIcon }> = {
  UNPAID: { tone: 'warning', icon: CircleDashedIcon },
  PART: { tone: 'info', icon: CircleMinusIcon },
  PAID: { tone: 'success', icon: CircleCheckIcon },
  // A net of 0 (the deductions took it all): nothing to pay, counted as paid.
  NOTHING_DUE: { tone: 'success', icon: CircleCheckIcon },
};

/** 4b: a payslip unpaid, part paid, paid, or with nothing due: icon and word. */
export function PayStatePill({ state }: { state: PayrollPayState }) {
  const t = useTranslations('payroll.payments.state');
  const { tone, icon: Icon } = PAY_TONE[state];
  return (
    <Pill tone={tone}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {t(state)}
    </Pill>
  );
}

const ADVANCE_TONE: Record<PayrollAdvanceStatus, { tone: PillTone; icon: typeof CircleCheckIcon }> =
  {
    ACTIVE: { tone: 'info', icon: CircleDashedIcon },
    SETTLED: { tone: 'success', icon: CircleCheckIcon },
    VOID: { tone: 'destructive', icon: CircleXIcon },
  };

/** 4b: an advance or loan active, settled or void. */
export function AdvanceStatusPill({ status }: { status: PayrollAdvanceStatus }) {
  const t = useTranslations('payroll.advances.status');
  const { tone, icon: Icon } = ADVANCE_TONE[status];
  return (
    <Pill tone={tone}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {t(status)}
    </Pill>
  );
}

type Tab = 'runs' | 'employees' | 'advances' | 'payouts' | 'setup';
const TABS: { key: Tab; href: string; managersOnly?: boolean }[] = [
  { key: 'runs', href: '/payroll' },
  { key: 'employees', href: '/payroll/employees' },
  { key: 'advances', href: '/payroll/advances' },
  { key: 'payouts', href: '/payroll/payouts' },
  { key: 'setup', href: '/payroll/setup', managersOnly: true },
];

/** Payroll's sections as a scrollable row of pills; never printed. */
export function PayrollTabs() {
  const t = useTranslations('payroll.tabs');
  const pathname = usePathname();
  const { manages } = usePayrollRoles();
  const current = (href: string) =>
    href === '/payroll'
      ? pathname === '/payroll' ||
        pathname.startsWith('/payroll/runs') ||
        pathname.startsWith('/payroll/payslips')
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label={t('label')} className="-mx-1 overflow-x-auto px-1 print:hidden">
      <ul className="flex w-max gap-2 py-1">
        {TABS.filter((tab) => !tab.managersOnly || manages).map((tab) => (
          <li key={tab.key}>
            <Link
              href={tab.href}
              aria-current={current(tab.href) ? 'page' : undefined}
              data-testid={`payroll-tab-${tab.key}`}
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
