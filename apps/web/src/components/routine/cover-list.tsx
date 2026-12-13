'use client';

import { formatDate, type RoutineCoverView } from '@jantrik/shared';
import { UserRoundCheckIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { displayName } from '@/lib/names';
import { personName, usePeriodWords, useSectionText } from './text';

// Substitutions on a teacher's week and day (workload item 8, SB-2): the periods they take for
// someone away, and their own periods someone else takes. In-app only, no SMS.

/** One line: "সকাল ৯:০০–৯:৪৫ · বাংলা · ৬ষ্ঠ শ্রেণি, ক — রহিমের বদলে". */
export function CoverLine({ cover, withDate }: { cover: RoutineCoverView; withDate?: boolean }) {
  const t = useTranslations('routine.common.cover');
  const locale = useLocale() as Locale;
  const period = usePeriodWords();
  const sectionText = useSectionText();
  const other = personName(cover.other, locale);
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-sm"
      data-testid="routine-cover"
    >
      {withDate && <span className="font-medium">{formatDate(cover.date, locale)}</span>}
      <span className="text-muted-foreground font-numeric">
        {period.time(cover.startTime, cover.endTime)}
      </span>
      <span className="font-medium">
        {[
          cover.subject ? displayName(cover.subject.nameBn, cover.subject.nameEn, locale) : null,
          sectionText(cover.section),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      <span className={cover.role === 'COVERING' ? 'text-primary-ink' : 'text-muted-foreground'}>
        {cover.role === 'COVERING' ? t('covering', { name: other }) : t('covered', { name: other })}
      </span>
    </li>
  );
}

/** The week's substitutions under the grid ("my week", a teacher's week). */
export function CoverList({ cover }: { cover: RoutineCoverView[] }) {
  const t = useTranslations('routine.common.cover');
  if (cover.length === 0) return null;
  return (
    <section className="flex flex-col gap-1" aria-labelledby="routine-cover-title">
      <h2 id="routine-cover-title" className="flex items-center gap-2 font-semibold">
        <UserRoundCheckIcon aria-hidden className="text-primary size-5" />
        {t('title')}
      </h2>
      <ul className="flex flex-col divide-y">
        {cover.map((c) => (
          <CoverLine key={c.id} cover={c} withDate />
        ))}
      </ul>
    </section>
  );
}
