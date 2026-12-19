'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatBdPhone,
  formatCount,
  formatDate,
  normalizeAccessionNo,
  type IsoDate,
  type LibraryAccess,
  type LibraryCategoryView,
  type LibraryClassOption,
  type LibraryCopyState,
  type LibraryLoanView,
  type LibraryMemberRef,
} from '@jantrik/shared';
import { ChevronLeftIcon, PhoneIcon, ScanBarcodeIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState, type ReactNode } from 'react';
import { TextField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel } from '@/lib/hooks';
import { LIBRARY_KEY, STATE_TONE, memberHref, memberName } from '@/lib/library';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

/** A library query: keyed by the institute, so another institute's answer is never shown. */
export function useLibraryQuery<T>(path: string | null, ...key: unknown[]) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: [LIBRARY_KEY, session?.tenant?.id, path, ...key],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/** What the signed-in person may do in the library (P2-4.2). */
export const useLibraryAccess = () => useLibraryQuery<LibraryAccess>('/library/access');

export const useLibraryCategories = () =>
  useLibraryQuery<LibraryCategoryView[]>('/library/categories');

export const useLibraryClasses = (enabled = true) =>
  useLibraryQuery<LibraryClassOption[]>(enabled ? '/library/classes' : null);

/** After a write: every library query is read again. */
export function useLibraryRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: [LIBRARY_KEY] }),
    [queryClient],
  );
}

/** The error's API code, if any. */
export const libraryErrorCode = (e: unknown): string | null =>
  e instanceof ApiError ? ((e.body as { code?: string } | null)?.code ?? e.code ?? null) : null;

/** An API error in words: the library's own codes, then the app's (forbidden, network …). */
export function useLibraryError() {
  const t = useTranslations('library.errors');
  const tc = useTranslations('library.common');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (e: unknown): string => {
      const code = libraryErrorCode(e);
      const body = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      // A back-dated issue before the copy's last return says when it came back.
      if (code === 'ISSUE_DATE' && typeof body?.['returnedOn'] === 'string') {
        return t('ISSUE_BEFORE_RETURN', {
          date: formatDate(body['returnedOn'] as IsoDate, locale, 'medium'),
        });
      }
      if (code && t.has(code)) {
        const state = typeof body?.['state'] === 'string' ? body['state'] : '';
        const list = Array.isArray(body?.['accessionNos']) ? body['accessionNos'].join(', ') : '';
        const count = (key: string) =>
          typeof body?.[key] === 'number' ? formatCount(body[key], locale) : '';
        return t(code, {
          state: state ? tc(`state.${state}`) : '',
          list,
          limit: count('limit'),
          max: count('max'),
        });
      }
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) return t('checkForm');
      return describe(e);
    },
    [t, tc, describe, locale],
  );
}

export function StatePill({ state }: { state: LibraryCopyState }) {
  const t = useTranslations('library.common');
  return (
    <span data-testid="copy-state" data-state={state}>
      <Pill tone={STATE_TONE[state]}>{t(`state.${state}`)}</Pill>
    </span>
  );
}

/**
 * "ষষ্ঠ শ্রেণি · ক · রোল ৩" for a student (roll in the institute's word), "শিক্ষক" for staff
 * (`roles` when known).
 */
export function MemberMeta({ member, roles }: { member: LibraryMemberRef; roles?: string[] }) {
  const t = useTranslations('library.common');
  const tr = useTranslations('roles');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const parts: string[] = [];
  if (member.kind === 'STUDENT') {
    if (member.classLevel)
      parts.push(displayName(member.classLevel.nameBn, member.classLevel.nameEn, locale));
    if (member.section) parts.push(member.section.name);
    if (member.roll !== null) {
      parts.push(
        t('roll', { label: label('roll', 'Roll'), roll: formatCount(member.roll, locale) }),
      );
    }
    if (member.studentCode) parts.push(member.studentCode);
  } else {
    parts.push(
      roles?.length ? roles.map((r) => (tr.has(r) ? tr(r) : r)).join(', ') : t('kind.STAFF'),
    );
  }
  return <span className="text-muted-foreground text-sm">{parts.join(' · ')}</span>;
}

/** The member's name, a link to their page. */
export function MemberLink({ member }: { member: LibraryMemberRef }) {
  const locale = useLocale() as Locale;
  return (
    <Link href={memberHref(member)} className="text-link font-medium break-words hover:underline">
      {memberName(member, locale)}
    </Link>
  );
}

/** "ফেরত ১২ নভেম্বর" or "৬ দিন দেরি", in the warning colour when late. */
export function DueText({ loan }: { loan: Pick<LibraryLoanView, 'dueOn' | 'daysOverdue'> }) {
  const t = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const date = formatDate(loan.dueOn, locale, 'medium');
  return loan.daysOverdue > 0 ? (
    <span className="text-destructive text-sm font-medium" data-testid="loan-late">
      {t('late', { days: formatCount(loan.daysOverdue, locale), date })}
    </span>
  ) : (
    <span className="text-muted-foreground text-sm">{t('due', { date })}</span>
  );
}

/** A guardian's phone to call (tap-to-call on a phone). */
export function CallButton({ phone, name }: { phone: string; name: string }) {
  const t = useTranslations('library.common');
  const shown = formatBdPhone(phone);
  return (
    <a
      href={`tel:${phone}`}
      className={buttonVariants({ variant: 'outline', size: 'sm', className: 'font-mono' })}
      aria-label={t('call', { name, phone: shown })}
      data-testid="call-guardian"
    >
      <PhoneIcon aria-hidden />
      {shown}
    </a>
  );
}

/**
 * The accession number box (P2-4.4): a scanner types the label and presses Enter, which submits;
 * Bangla digits and lower case are read as the number. `onNumber` gets the normalised number.
 * The box is emptied and focused again at once, and stays submittable while an earlier number is
 * on its way (`pending` only shows it): a fast second scan is neither lost nor glued to the first.
 */
export function AccessionForm({
  id,
  label,
  submitLabel,
  onNumber,
  pending,
  autoFocus = true,
  children,
}: {
  id: string;
  label: string;
  submitLabel: string;
  onNumber: (accessionNo: string) => void;
  pending?: boolean;
  autoFocus?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations('library.common');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const n = normalizeAccessionNo(value);
        if (!n) {
          setError(value.trim() ? t('badNumber') : t('typeNumber'));
          return;
        }
        setError(null);
        setValue('');
        document.getElementById(id)?.focus();
        onNumber(n);
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          id={id}
          label={label}
          hint={t('scanHint')}
          value={value}
          onChange={setValue}
          error={error}
          autoFocus={autoFocus}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="go"
          className="min-w-56 flex-1 font-mono"
        />
        <Button type="submit" aria-busy={pending || undefined} data-testid={`${id}-go`}>
          <ScanBarcodeIcon aria-hidden />
          {submitLabel}
        </Button>
      </div>
      {children}
    </form>
  );
}

export function LibraryNotice({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** "← লাইব্রেরি" (or another page) above a page's content. */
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

/** A small number with its label, for the home page and the member's page. */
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
