'use client';

import { formatDayMonth, formatTime, localDateOf } from '@jantrik/shared';
import type { LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useErrorMessage } from '@/lib/hooks';

/*
 * Small pieces of the kiosk's picker and tap to assign, with only the root's and the kiosk's
 * texts (the fees and devices kits would bring theirs along).
 */

/** "07:40" today, "21 Oct, 07:40" another day (Asia/Dhaka). */
export function seenText(iso: string, locale: Locale, now = new Date()): string {
  const time = formatTime(iso, locale);
  return localDateOf(new Date(iso), 'Asia/Dhaka') === localDateOf(now, 'Asia/Dhaka')
    ? time
    : `${formatDayMonth(iso, locale)}, ${time}`;
}

/** Nothing to list: an icon tile, what is missing and what to do. */
export function KioskEmpty({
  icon: Icon,
  title,
  hint,
  action,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  hint?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-slot="card"
      className="bg-card rounded-card shadow-card flex flex-col items-center gap-3 border px-6 py-12 text-center"
      data-testid={testId}
    >
      <span className="bg-primary-soft text-primary-ink flex size-14 items-center justify-center rounded-xl">
        <Icon aria-hidden className="size-7" />
      </span>
      <p className="text-lg font-medium">{title}</p>
      {hint && <p className="text-muted-foreground max-w-md text-sm">{hint}</p>}
      {action}
    </div>
  );
}

/** A part that could not be loaded: why, and a way to try again. */
export function KioskLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const tCommon = useTranslations('common');
  const describe = useErrorMessage();
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {describe(error)}
        <Button size="sm" variant="outline" onClick={onRetry}>
          {tCommon('retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
