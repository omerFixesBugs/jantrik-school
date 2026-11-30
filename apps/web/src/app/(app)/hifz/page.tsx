'use client';

import { isIsoDate } from '@jantrik/shared';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DayView, HalaqaPicker, useHalaqas } from '@/components/hifz/day-view';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import { useMeContext } from '@/lib/hooks';

export default function HifzPage() {
  return (
    <PageGate page="hifz">
      <Suspense>
        <Hifz />
      </Suspense>
    </PageGate>
  );
}

/**
 * `/hifz` picks a halaqa (a teacher with one goes straight to it); `/hifz?section=…[&date=…]`
 * is that halaqa's day.
 */
function Hifz() {
  const params = useSearchParams();
  const { data: context } = useMeContext();
  const isAdmin = context?.roles.some((r) => r === 'OWNER' || r === 'ADMIN') ?? false;
  const halaqas = useHalaqas();
  const sectionId = params.get('section');
  const rawDate = params.get('date');
  const date = rawDate && isIsoDate(rawDate) ? rawDate : undefined;
  if (!sectionId) {
    if (halaqas.isPending) return <Skeleton className="h-32" />;
    const only = !isAdmin && halaqas.data?.halaqas.length === 1 ? halaqas.data.halaqas[0] : null;
    if (only) return <DayView sectionId={only.section.id} date={date} showBack={false} />;
    return <HalaqaPicker isAdmin={isAdmin} />;
  }
  return (
    <DayView
      key={`${sectionId}:${date ?? 'today'}`}
      sectionId={sectionId}
      date={date}
      showBack={isAdmin || (halaqas.data?.halaqas.length ?? 0) !== 1}
    />
  );
}
