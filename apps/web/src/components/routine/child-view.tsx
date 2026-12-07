'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api/errors';
import { useChildRoutine } from './queries';
import { RoutineLoadError, VersionStatePill, useSectionText, useValidity } from './text';
import { WeekView } from './week-view';

/** `/children/[id]/routine`: the child's section's week, read only (the guardian's own child). */
export function ChildRoutineView({ childId }: { childId: string }) {
  const t = useTranslations('routine.guardian');
  const tCommon = useTranslations('routine.common');
  const sectionText = useSectionText();
  const validity = useValidity();
  const q = useChildRoutine(childId);
  return (
    <div className="flex flex-col gap-4" data-testid="child-routine">
      <Link
        href="/dashboard"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('back')}
      </Link>
      {q.isPending ? (
        <Skeleton className="rounded-card h-96" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 404 ? (
          <p className="bg-card rounded-card border px-6 py-10 text-center">{t('notFound')}</p>
        ) : (
          <RoutineLoadError onRetry={() => void q.refetch()} />
        )
      ) : !q.data.section ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">{t('noSection')}</p>
      ) : !q.data.version ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">{tCommon('noRoutine')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">
              {t('title', { section: sectionText(q.data.section) })}
            </h2>
            <span className="flex flex-wrap items-center gap-2 text-sm">
              {validity(q.data.version)}
              <VersionStatePill state={q.data.version.state} />
            </span>
          </div>
          <WeekView week={q.data} kind="section" />
        </>
      )}
    </div>
  );
}
