'use client';

import { ChevronRightIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api/errors';
import { useChildLessonEval, useGuardianLessonEvalOn } from './queries';
import { LessonLoadError, TotalsLine } from './text';

// Apart from the child's page (child-view.tsx), so the dashboard loads only this.

/** The child card's line: this month's marks over every subject, and the way to the details. */
export function ChildLessonEvalLine({ childId }: { childId: string }) {
  const t = useTranslations('lessonEval.guardian');
  const on = useGuardianLessonEvalOn();
  const q = useChildLessonEval(childId, undefined, on === true);
  if (!on) return null;
  if (q.error instanceof ApiError && q.error.status === 404) return null;
  // Only a child in a section this year, or one with marks, gets the line.
  if (q.data && !q.data.section && q.data.subjects.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-2 border-t px-4 py-4 sm:px-5"
      aria-labelledby={`child-lesson-${childId}`}
      data-testid="child-lesson-line"
    >
      <h4 id={`child-lesson-${childId}`} className="font-semibold">
        {t('lineThisMonth')}
      </h4>
      {q.isPending ? (
        <Skeleton className="h-10" />
      ) : q.isError ? (
        <LessonLoadError onRetry={() => void q.refetch()} />
      ) : (
        <>
          {q.data.monthTotals.marked === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noneThisMonth')}</p>
          ) : (
            <TotalsLine totals={q.data.monthTotals} testId="child-lesson-month" />
          )}
          <ButtonLink
            variant="outline"
            size="sm"
            className="min-h-11 w-fit"
            href={`/children/${childId}/lesson-eval`}
          >
            {t('open')}
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </ButtonLink>
        </>
      )}
    </section>
  );
}
