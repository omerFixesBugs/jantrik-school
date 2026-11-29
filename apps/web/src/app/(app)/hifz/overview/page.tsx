'use client';

import { formatCount, formatDate } from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { HifzLoadError } from '@/components/hifz/text';
import { useHifzOverview } from '@/components/hifz/queries';
import { ContextGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { displayName } from '@/lib/names';
import { canSee, navItem } from '@/lib/navigation';

/** OWNER/ADMIN: every halaqa's sabaq today, weak paras and amukhta overdue. */
export default function HifzOverviewPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('hifz'), ctx) && ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')
      }
    >
      <Overview />
    </ContextGate>
  );
}

function Overview() {
  const t = useTranslations('hifz.overview');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const q = useHifzOverview();
  const f = (n: number) => formatCount(n, locale);
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <HifzLoadError onRetry={() => void q.refetch()} />;
  const o = q.data;
  const card = 'bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)';
  return (
    <div className="flex flex-col gap-4" data-testid="hifz-overview">
      <Link
        href="/hifz"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>
      <h2 className="text-xl font-semibold">
        {t('title')} · {formatDate(o.date, locale)}
      </h2>
      <section data-slot="card" className={card} aria-labelledby="hifz-ov-halaqas">
        <h3 id="hifz-ov-halaqas" className="font-semibold">
          {t('halaqasTitle')}
        </h3>
        <ul className="flex flex-col divide-y">
          {o.halaqas.map((h) => (
            <li key={h.section.id}>
              <Link
                href={`/hifz?section=${h.section.id}`}
                className="flex min-h-12 items-center gap-3 py-2"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">
                    {name(h.section.classLevel)}, {h.section.name}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {t('heard', { heard: f(h.sabaqHeard), total: f(h.students) })} ·{' '}
                    {h.missing > 0 ? t('missing', { count: f(h.missing) }) : t('allHeard')}
                  </span>
                </span>
                <ChevronRightIcon aria-hidden className="size-5 shrink-0 rtl:rotate-180" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <div className="grid gap-4 md:grid-cols-2">
        <section data-slot="card" className={card} aria-labelledby="hifz-ov-weak">
          <h3 id="hifz-ov-weak" className="font-semibold">
            {t('weakTitle')}
          </h3>
          {o.weakParas.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('weakNone')}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {o.weakParas.map((w) => (
                <li key={w.student.id}>
                  <Link
                    href={`/hifz/students/${w.student.id}`}
                    className="flex min-h-11 flex-col justify-center py-2"
                  >
                    <span className="font-medium">{name(w.student)}</span>
                    <span className="text-muted-foreground text-sm">
                      {t('paras', { paras: w.paras.map(f).join(', ') })}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section data-slot="card" className={card} aria-labelledby="hifz-ov-overdue">
          <h3 id="hifz-ov-overdue" className="font-semibold">
            {t('overdueTitle')}
          </h3>
          {o.amukhtaOverdue.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('overdueNone')}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {o.amukhtaOverdue.map((x) => (
                <li key={x.student.id}>
                  <Link
                    href={`/hifz/students/${x.student.id}`}
                    className="flex min-h-11 flex-col justify-center py-2"
                  >
                    <span className="font-medium">{name(x.student)}</span>
                    <span className="text-muted-foreground text-sm">
                      {x.lastAmukhtaOn
                        ? t('lastAmukhta', { date: formatDate(x.lastAmukhtaOn, locale) })
                        : t('neverAmukhta')}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
