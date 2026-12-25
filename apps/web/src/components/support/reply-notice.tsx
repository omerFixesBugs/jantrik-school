'use client';

import { formatCount, type SupportUnread } from '@jantrik/shared';
import { LifeBuoyIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useSupportQuery } from '@/lib/support';

/**
 * For the institute's owners and admins: a Jantrik reply waits unread (P2-7b.6, in-app only; the
 * billing notice's pattern). Gone once the ticket is read.
 */
export function SupportReplyNotice() {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const q = useSupportQuery<SupportUnread>('/support/unread');
  const count = q.data?.tickets ?? 0;
  if (count === 0) return null;
  return (
    <div
      className="border-info/40 bg-info-soft mb-4 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3"
      role="status"
      data-testid="support-reply-notice"
    >
      <LifeBuoyIcon aria-hidden className="text-info size-5 shrink-0" />
      <span className="min-w-0 flex-1 font-medium">
        {count === 1
          ? t('supportReplyOne')
          : t('supportReplyMany', { count: formatCount(count, locale) })}
      </span>
      <ButtonLink size="sm" variant="outline" href="/support">
        {t('supportReplyOpen')}
      </ButtonLink>
    </div>
  );
}
