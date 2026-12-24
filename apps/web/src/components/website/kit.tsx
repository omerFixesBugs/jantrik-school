'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, type BiText } from '@jantrik/shared';
import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { Field, TextField } from '@/components/form-kit';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

/** The query key every website query starts with (a write reads them all again). */
export const WEBSITE_KEY = 'website';

/** A website query: keyed by the institute, so another institute's answer is never shown. */
export function useWebsiteQuery<T>(path: string | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: [WEBSITE_KEY, session?.tenant?.id, path],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/** After a write: every website query is read again. */
export function useWebsiteRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: [WEBSITE_KEY] }),
    [queryClient],
  );
}

/** The error's API code, if any. */
export const websiteErrorCode = (e: unknown): string | null =>
  e instanceof ApiError ? ((e.body as { code?: string } | null)?.code ?? e.code ?? null) : null;

/** An API error in words: the website's own codes, then the app's (forbidden, network …). */
export function useWebsiteError() {
  const t = useTranslations('website.errors');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (e: unknown): string => {
      const code = websiteErrorCode(e);
      const body = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      if (code && t.has(code)) {
        const max = typeof body?.['max'] === 'number' ? formatCount(body['max'], locale) : '';
        return t(code, { max });
      }
      if (e instanceof ApiError && e.status === 404) return t('notFound');
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) return t('checkForm');
      return describe(e);
    },
    [t, describe, locale],
  );
}

/** "Nothing here is public yet" (the brief's rule: the overview and the preview say so). */
export function NotPublicNotice({ className }: { className?: string }) {
  const t = useTranslations('website.common');
  return (
    <Alert className={className} data-testid="website-not-public">
      <AlertTitle>{t('notPublicTitle')}</AlertTitle>
      <AlertDescription>{t('notPublic')}</AlertDescription>
    </Alert>
  );
}

/** "← Website" (or another page) above a page's content. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {label}
    </Link>
  );
}

/** A text box of several lines, kept as typed (line breaks are the only formatting). */
export function TextArea({
  id,
  label,
  value,
  onChange,
  maxLength,
  hint,
  error,
  rows = 4,
  lang,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  hint?: string;
  error?: string | null;
  rows?: number;
  lang?: 'bn' | 'en';
  className?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error} className={className}>
      <textarea
        id={id}
        dir="auto"
        lang={lang}
        rows={rows}
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-24 w-full rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
      />
    </Field>
  );
}

/**
 * A text in both languages, side by side (one under the other on a phone): Bangla first, English
 * optional (left empty, the English page shows the Bangla, P2-8c.6).
 */
export function BiField({
  id,
  label,
  value,
  onChange,
  maxLength,
  multiline,
  error,
  testId,
}: {
  id: string;
  label: string;
  value: BiText;
  onChange: (v: BiText) => void;
  maxLength: number;
  multiline?: boolean;
  error?: string | null;
  testId?: string;
}) {
  const t = useTranslations('website.common');
  const one = (lang: 'bn' | 'en') => {
    const props = {
      id: `${id}-${lang}`,
      label: `${label} (${t(lang === 'bn' ? 'bangla' : 'english')})`,
      value: value[lang],
      onChange: (v: string) => onChange({ ...value, [lang]: v }),
      maxLength,
      error: lang === 'bn' ? error : null,
    };
    return multiline ? (
      <TextArea {...props} lang={lang} />
    ) : (
      <TextField {...props} lang={lang} dir="auto" autoComplete="off" />
    );
  };
  return (
    <div className="@container" data-testid={testId}>
      <div className="grid gap-3 @xl:grid-cols-2">
        {one('bn')}
        {one('en')}
      </div>
    </div>
  );
}

/** A card linking to a part of the builder (the overview). */
export function PartCard({
  href,
  title,
  hint,
  children,
  testId,
  className,
}: {
  href: string;
  title: string;
  hint: string;
  children?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      data-testid={testId}
      className={cn(
        'bg-card rounded-card shadow-card hover:bg-muted flex min-h-11 flex-col gap-1 border p-(--panel-p) transition-colors',
        className,
      )}
    >
      <span className="font-semibold">{title}</span>
      <span className="text-muted-foreground text-sm">{hint}</span>
      {children}
    </Link>
  );
}
