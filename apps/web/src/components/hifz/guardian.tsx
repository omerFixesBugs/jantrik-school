'use client';

import { formatCount } from '@jantrik/shared';
import { ChevronRightIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { HifzLoadError, useSpanText } from './text';
import { isGuardianViewOff, useGuardianHifzOn, useHifzStudent } from './queries';

/** The child card's Hifz line: today's sabaq ("আজ সবক: ৭ পারা, পৃষ্ঠা ১২–১৩") and the map's link. */
export function ChildHifzLine({ childId }: { childId: string }) {
  const t = useTranslations('hifz.guardian');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const span = useSpanText();
  const on = useGuardianHifzOn();
  const q = useHifzStudent(childId, 'guardian', on === true);
  if (!on) return null;
  // Not their child, or the madrasa does not show Hifz to guardians (HR-10): no line.
  if (q.error instanceof ApiError && q.error.status === 404) return null;
  if (isGuardianViewOff(q.error)) return null;
  // Only a child in a halaqa, or one with a Hifz record, gets the line.
  if (q.data && !q.data.section && q.data.recent.length === 0 && q.data.summary.memorized === 0)
    return null;
  const today = q.data?.recent.find((l) => l.date === q.data.today && l.kind === 'SABAQ');
  return (
    <section
      className="flex flex-col gap-2 border-t px-4 py-4 sm:px-5"
      aria-labelledby={`child-hifz-${childId}`}
      data-testid="child-hifz-line"
    >
      <h4 id={`child-hifz-${childId}`} className="font-semibold">
        {t('title')}
      </h4>
      {q.isPending ? (
        <Skeleton className="h-10" />
      ) : q.isError ? (
        <HifzLoadError onRetry={() => void q.refetch()} />
      ) : (
        <>
          <p className="text-sm" data-testid="child-hifz-today">
            {today ? t('todaySabaq', { span: span(today) }) : t('noSabaqToday')}
          </p>
          <p className="text-muted-foreground text-sm">
            {tCommon('memorizedParas', {
              n: q.data.summary.memorized,
              count: formatCount(q.data.summary.memorized, locale),
            })}
          </p>
          <ButtonLink
            variant="outline"
            size="sm"
            className="min-h-11 w-fit"
            href={`/children/${childId}/hifz`}
          >
            {t('open')}
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </ButtonLink>
        </>
      )}
    </section>
  );
}
