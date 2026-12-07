'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Skeleton } from '@/components/ui/skeleton';
import { isGuardianViewOff, useGuardianHifzOn, useHifzStudent } from './queries';
import { StudentReport } from './student-report';
import { HifzLoadError } from './text';

/**
 * `/children/[id]/hifz`: the para map and the last 30 days, read only, with the monthly report's
 * link; while the madrasa shows Hifz to guardians (HR-10).
 */
export function ChildHifzView({ childId }: { childId: string }) {
  const t = useTranslations('hifz.guardian');
  const tCommon = useTranslations('hifz.common');
  const on = useGuardianHifzOn();
  const q = useHifzStudent(childId, 'guardian', on === true);
  if (on === undefined) return null;
  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/dashboard"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>
      {!on || isGuardianViewOff(q.error) ? (
        <p
          className="bg-card rounded-card border px-6 py-10 text-center"
          data-testid="child-hifz-unavailable"
        >
          {on ? t('viewOff') : t('unavailable')}
        </p>
      ) : q.isPending ? (
        <Skeleton className="h-96" />
      ) : q.isError ? (
        <HifzLoadError onRetry={() => void q.refetch()} />
      ) : (
        <StudentReport report={q.data} monthHref={`/children/${childId}/hifz/month`} />
      )}
    </div>
  );
}
