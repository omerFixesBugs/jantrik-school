'use client';

import { formatCount } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { DeltaPill } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';

/**
 * The top of the principal's day: the date in both calendars, the greeting by name, today in one
 * line, the main jobs, and this week's present % against last week's. On the theme's hero (a
 * gradient in the accent, or English medium's soft tint); the madrasa's pattern shows through.
 * The first screen, so it loads with the page (today's line, insight.tsx, comes with its data).
 */
export function DashboardHero({
  date,
  greeting,
  insight,
  week,
  actions,
}: {
  date: ReactNode;
  greeting: string;
  insight: ReactNode;
  /** This week's present % and its change against last week, in points (null: not known). */
  week: { percent: number | null; change: number | null; loading?: boolean };
  actions: ReactNode;
}) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const f = (n: number) => formatCount(n, locale);
  return (
    <section
      aria-labelledby="dashboard-greeting"
      data-testid="dashboard-hero"
      className="from-hero-from to-hero-to text-hero-foreground rounded-card shadow-card girih grid items-end gap-x-8 gap-y-5 bg-linear-to-br p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_auto]"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="text-hero-muted flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {date}
        </div>
        <h2 id="dashboard-greeting" className="font-heading text-2xl sm:text-3xl">
          {greeting}
        </h2>
        <p className="text-hero-muted max-w-prose text-base" data-testid="dashboard-insight">
          {insight}
        </p>
        <div className="mt-1">{actions}</div>
      </div>
      {week.loading && (
        <div aria-hidden className="flex flex-col gap-2 lg:items-end">
          <span className="bg-hero-foreground/15 h-4 w-28 rounded-full" />
          <span className="bg-hero-foreground/15 h-12 w-24 rounded-xl" />
        </div>
      )}
      {!week.loading && week.percent !== null && (
        <div className="flex flex-col gap-1.5 lg:items-end lg:text-end" data-testid="hero-week">
          <span className="text-hero-muted text-sm">{t('heroWeek')}</span>
          <span className="font-numeric text-5xl leading-none font-light">
            {f(Math.round(week.percent))}%
          </span>
          {week.change !== null && (
            <span className="flex flex-wrap items-center gap-2 lg:justify-end">
              <DeltaPill
                change={week.change}
                display={`${formatCount(Math.abs(week.change), locale)}%`}
                better="up"
                label={t('weekChangeLabel', {
                  change: formatCount(Math.abs(week.change), locale),
                  more: week.change > 0 ? 'true' : 'false',
                })}
              />
              <span className="text-hero-muted text-xs">{t('vsLastWeek')}</span>
            </span>
          )}
        </div>
      )}
    </section>
  );
}
