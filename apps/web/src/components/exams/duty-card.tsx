'use client';

import { formatDate, formatWallClock, type MyInvigilationDuty } from '@jantrik/shared';
import { ClipboardListIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { useExamQuery } from '@/lib/exams/api';
import { useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

// The dashboard's exam duty card (workload item 9: the roster on a teacher's "my day"): the
// caller's invigilation duties for the next two weeks. Nothing when there are none.

export function ExamDutyCard() {
  const t = useTranslations('exams.duty');
  const locale = useLocale() as Locale;
  const { data: context } = useMeContext();
  const q = useExamQuery<MyInvigilationDuty[]>('/exams/invigilation/mine');
  if (!q.data || q.data.length === 0) return null;
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
      aria-labelledby="exam-duty-title"
      data-testid="exam-duty-card"
    >
      <div className="flex flex-col gap-1">
        <h2 id="exam-duty-title" className="flex items-center gap-2 text-base font-semibold">
          <ClipboardListIcon aria-hidden className="text-muted-foreground size-4" />
          {t('title')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('hint')}</p>
      </div>
      <ul className="divide-y">
        {q.data.map((d) => (
          <li key={d.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">
                {d.date === context?.today ? t('today') : formatDate(d.date, locale, 'full')}
              </span>
              <span className="font-numeric text-sm">{formatWallClock(d.startTime, locale)}</span>
            </div>
            <span>
              {t('line', { room: d.room.name, role: t(`role.${d.role}`) })}
              <span className="text-muted-foreground">
                {' · '}
                {displayName(d.exam.nameBn, d.exam.nameEn, locale)}
              </span>
            </span>
            {d.colleagues.length > 0 && (
              <span className="text-muted-foreground text-sm">
                {t('with', {
                  names: d.colleagues.map((c) => displayName(c.nameBn, c.name, locale)).join(', '),
                })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
