'use client';

import { ChevronRightIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { displayName } from '@/lib/names';
import { todayClasses } from '@/lib/routine/week';
import { useChildRoutine } from './queries';
import { usePeriodWords } from './text';

// Apart from the child's page (child-view.tsx), so the dashboard loads only this.

/** The child card's line: today's classes of the child's section, and the way to the week. */
export function ChildRoutineLine({ childId }: { childId: string }) {
  const t = useTranslations('routine.guardian');
  const locale = useLocale() as Locale;
  const period = usePeriodWords();
  const q = useChildRoutine(childId);
  if (q.error instanceof ApiError && q.error.status === 404) return null;
  if (q.isError) return null;
  // Only a child in a section with a routine gets the line.
  if (q.data && (!q.data.section || !q.data.version || q.data.cells.length === 0)) return null;
  const today = q.data ? todayClasses(q.data) : [];
  return (
    <section
      className="flex flex-col gap-2 border-t px-4 py-4 sm:px-5"
      aria-labelledby={`child-routine-${childId}`}
      data-testid="child-routine-line"
    >
      <h4 id={`child-routine-${childId}`} className="font-semibold">
        {t('lineToday')}
      </h4>
      {q.isPending ? (
        <Skeleton className="h-10" />
      ) : (
        <>
          {today.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {q.data.todayOff ? t('noClassesOff') : t('noClassesToday')}
            </p>
          ) : (
            <ol className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
              {today.map(({ column, cells }) => (
                <li key={column.period.id}>
                  <span className="text-muted-foreground">
                    {period.ordinal(column.ordinal, column.period.label)}:
                  </span>{' '}
                  <span className="font-medium">
                    {cells
                      .map((c) =>
                        c.subject
                          ? displayName(c.subject.nameBn, c.subject.nameEn, locale)
                          : c.note,
                      )
                      .join(', ')}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <ButtonLink
            variant="outline"
            size="sm"
            className="min-h-11 w-fit"
            href={`/children/${childId}/routine`}
          >
            {t('open')}
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </ButtonLink>
        </>
      )}
    </section>
  );
}
