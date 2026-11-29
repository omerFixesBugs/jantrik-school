'use client';

import { formatCount, type HifzHalaqasResponse } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { BookMarkedIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { KpiTile } from '@/components/dashboard/kpi';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/** The staff dashboard's Hifz tile: sabaq heard today in the caller's halaqas (or all). */
export function HifzTile() {
  const t = useTranslations('hifz.dashboard');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['hifz-halaqas', session?.tenant?.id],
    queryFn: () => client.api<HifzHalaqasResponse>('/hifz/halaqas'),
  });
  const f = (n: number) => formatCount(n, locale);
  const halaqas = q.data?.halaqas ?? [];
  const heard = halaqas.reduce((n, h) => n + h.heardToday.SABAQ, 0);
  const total = halaqas.reduce((n, h) => n + h.studentCount, 0);
  return (
    <KpiTile
      testId="module-card-hifz"
      label={t('tileLabel')}
      icon={BookMarkedIcon}
      href="/hifz"
      loading={q.isPending}
      failed={q.isError && !q.data}
      value={q.data && halaqas.length > 0 ? f(heard) : null}
      suffix={q.data && halaqas.length > 0 ? `/ ${f(total)}` : undefined}
      hint={
        q.data && (halaqas.length > 0 ? t('tileHint', { count: f(halaqas.length) }) : t('tileNone'))
      }
    />
  );
}
