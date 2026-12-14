'use client';

import { formatBdPhone, formatTime, type DemoInboxMessage } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, RefreshCwIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { Logo } from '@/components/brand';
import { LanguageToggle } from '@/components/language-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { NetworkError, toApiError } from '@/lib/api/errors';
import { API_URL } from '@/lib/auth/auth-client';

async function fetchInbox(): Promise<DemoInboxMessage[]> {
  const res = await fetch(`${API_URL}/public/demo/inbox`, { cache: 'no-store' }).catch(() => {
    throw new NetworkError();
  });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as DemoInboxMessage[];
}

/**
 * The demo inbox (docs/deploy-demo.md): what the demo "sent" to its seeded people in the last
 * 15 minutes, sign-in codes included. Nothing in it reached a real phone. Refreshes every 5 s.
 */
export default function DemoInboxPage() {
  const t = useTranslations('demo');
  const locale = useLocale() as Locale;
  const inbox = useQuery({ queryKey: ['demo-inbox'], queryFn: fetchInbox, refetchInterval: 5000 });

  return (
    <main className="bg-canvas flex min-h-svh flex-1 flex-col">
      <div className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 py-3 sm:px-6">
          <Logo inverted />
          <LanguageToggle onBrand />
        </div>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-2 pb-8 sm:px-6">
          <h1 className="font-heading text-2xl font-semibold">{t('inbox.title')}</h1>
          <p className="opacity-90">{t('inbox.subtitle')}</p>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            href="/demo"
            className="text-link flex items-center gap-2 text-sm underline-offset-4 hover:underline"
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
            {t('inbox.back')}
          </Link>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void inbox.refetch()}
            disabled={inbox.isFetching}
          >
            <RefreshCwIcon aria-hidden className="size-4" />
            {t('inbox.refresh')}
          </Button>
        </div>
        {inbox.isError && (
          <Alert variant="destructive">
            <AlertDescription>{t('unavailable')}</AlertDescription>
          </Alert>
        )}
        {inbox.data && inbox.data.length === 0 && (
          <p className="text-muted-foreground rounded-2xl border border-dashed p-6 text-center text-sm">
            {t('inbox.empty')}
          </p>
        )}
        {inbox.data && inbox.data.length > 0 && (
          <ul className="flex flex-col gap-2" aria-live="polite">
            {inbox.data.map((m) => (
              <li
                key={`${m.at}-${m.to}-${m.text}`}
                className="bg-card rounded-xl border p-3 sm:p-4"
              >
                <div className="text-muted-foreground mb-1 flex justify-between gap-3 text-xs">
                  <span className="font-mono" dir="ltr">
                    {formatBdPhone(m.to)}
                  </span>
                  <time dateTime={m.at}>{formatTime(m.at, locale)}</time>
                </div>
                <p className="text-sm break-words whitespace-pre-wrap">{m.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
