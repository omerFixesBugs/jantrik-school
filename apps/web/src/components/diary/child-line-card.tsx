'use client';

import {
  DIARY_KIND_LABELS,
  DIARY_KINDS,
  diaryKindLabelKey,
  formatCount,
  type ChildDiaryToday,
} from '@jantrik/shared';
import { ChevronRightIcon, NotebookPenIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';

/** "আজকের ডায়েরি: বাড়ির কাজ ৩টি, ক্লাসের পড়া ২টি" and the way to the child's diary. */
export default function ChildDiaryLineCard({
  childId,
  counts,
  unread,
}: {
  childId: string;
  counts: ChildDiaryToday;
  /** Entries of the last 7 days the guardian has not opened (DI-3c). */
  unread: number;
}) {
  const t = useTranslations('diary.line');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const parts = DIARY_KINDS.flatMap((kind) => {
    const count = kind === 'HOMEWORK' ? counts.homework : counts.classwork;
    if (count === 0) return [];
    const key = diaryKindLabelKey(kind) as keyof typeof DIARY_KIND_LABELS;
    const word = label(key, DIARY_KIND_LABELS[key][locale === 'bn' ? 0 : 1]);
    return [t('kind', { kind: word, count: formatCount(count, locale) })];
  });
  return (
    <section
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 sm:px-5"
      aria-label={t('title')}
      data-testid="child-diary-line"
    >
      <NotebookPenIcon aria-hidden className="text-primary size-5 shrink-0" />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-semibold">{t('title')}:</span>{' '}
        {parts.length ? parts.join(', ') : t('nothingToday')}
      </p>
      {unread > 0 && (
        <span data-testid="child-diary-unread">
          <Pill tone="info">{t('unread', { count: formatCount(unread, locale) })}</Pill>
        </span>
      )}
      <ButtonLink
        variant="outline"
        size="sm"
        className="min-h-11"
        href={`/children/${childId}/diary`}
      >
        {t('open')}
        <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
      </ButtonLink>
    </section>
  );
}
