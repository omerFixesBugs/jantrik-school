'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  serviceState,
  type AssetAccess,
  type AssetCondition,
  type AssetListNameView,
  type AssetStaffOption,
  type AssetStatus,
  type IsoDate,
} from '@jantrik/shared';
import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { Field } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { CONDITION_TONE, STATUS_TONE, ASSETS_KEY } from '@/lib/assets';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** An asset query: keyed by the institute, so another institute's answer is never shown. */
export function useAssetsQuery<T>(path: string | null, ...key: unknown[]) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: [ASSETS_KEY, session?.tenant?.id, path, ...key],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/** What the signed-in person may do here (P2-6.2). */
export const useAssetsAccess = () => useAssetsQuery<AssetAccess>('/assets/access');

export const useAssetCategories = () => useAssetsQuery<AssetListNameView[]>('/assets/categories');

export const useAssetLocations = () => useAssetsQuery<AssetListNameView[]>('/assets/locations');

export const useAssetCustodians = (enabled = true) =>
  useAssetsQuery<AssetStaffOption[]>(enabled ? '/assets/custodians' : null);

/** After a write: every asset query is read again. */
export function useAssetsRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: [ASSETS_KEY] }),
    [queryClient],
  );
}

/** The error's API code, if any. */
export const assetErrorCode = (e: unknown): string | null =>
  e instanceof ApiError ? ((e.body as { code?: string } | null)?.code ?? e.code ?? null) : null;

/** An API error in words: the register's own codes, then the app's (forbidden, network …). */
export function useAssetsError() {
  const t = useTranslations('assets.errors');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (e: unknown): string => {
      const code = assetErrorCode(e);
      const body = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      if (code && t.has(code)) {
        const count = (key: string) =>
          typeof body?.[key] === 'number' ? formatCount(body[key], locale) : '';
        const tag = typeof body?.['tagCode'] === 'string' ? body['tagCode'] : '';
        return t(code, { max: count('max'), tag });
      }
      if (e instanceof ApiError && e.status === 404) return t('notFound');
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) return t('checkForm');
      return describe(e);
    },
    [t, describe, locale],
  );
}

export function ConditionPill({ condition }: { condition: AssetCondition }) {
  const t = useTranslations('assets.common');
  return (
    <span data-testid="asset-condition" data-condition={condition}>
      <Pill tone={CONDITION_TONE[condition]}>{t(`condition.${condition}`)}</Pill>
    </span>
  );
}

export function StatusPill({ status }: { status: AssetStatus }) {
  const t = useTranslations('assets.common');
  return (
    <span data-testid="asset-status" data-status={status}>
      <Pill tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Pill>
    </span>
  );
}

/** "Service due" or "Service overdue" when the next service is near or past; nothing otherwise. */
export function ServicePill({ on, today }: { on: IsoDate | null; today: IsoDate }) {
  const t = useTranslations('assets.common');
  const state = serviceState(on, today);
  if (!state) return null;
  return (
    <Pill tone={state === 'OVERDUE' ? 'destructive' : 'warning'}>
      {state === 'OVERDUE' ? t('serviceOverdue') : t('serviceDue')}
    </Pill>
  );
}

/** "2 open problems" when there are any. */
export function ProblemsPill({ count }: { count: number }) {
  const t = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  if (count <= 0) return null;
  return (
    <span data-testid="asset-open-problems" data-count={count}>
      <Pill tone="destructive">
        {t('openProblems', { count, shown: formatCount(count, locale) })}
      </Pill>
    </span>
  );
}

export function AssetsNotice({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** "← Assets" (or another page) above a page's content. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm print:hidden"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {label}
    </Link>
  );
}

/** A small number with its label (the summary). */
export function Stat({
  label,
  value,
  tone,
  href,
  testId,
}: {
  label: string;
  value: number;
  tone?: 'warning' | 'destructive';
  href?: string;
  testId?: string;
}) {
  const locale = useLocale() as Locale;
  const body = (
    <>
      <span className="text-muted-foreground text-sm">{label}</span>
      <span
        className={cn(
          'text-2xl font-semibold tabular-nums',
          tone === 'warning' && value > 0 && 'text-warning',
          tone === 'destructive' && value > 0 && 'text-destructive',
        )}
        data-testid={testId}
        data-value={value}
      >
        {formatCount(value, locale)}
      </span>
    </>
  );
  const cls = 'bg-card flex flex-col gap-1 rounded-xl border p-4 shadow-xs';
  return href ? (
    <Link href={href} className={cn(cls, 'hover:bg-muted transition-colors')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** A text box of several lines (an asset's note, a log entry). */
export function TextArea({
  id,
  label,
  value,
  onChange,
  maxLength,
  hint,
  error,
  rows = 3,
  className,
  required,
  autoFocus,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  hint?: string;
  error?: string | null;
  rows?: number;
  className?: string;
  required?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      className={className}
      required={required}
    >
      <textarea
        id={id}
        dir="auto"
        rows={rows}
        maxLength={maxLength}
        value={value}
        required={required}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-24 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
      />
    </Field>
  );
}
