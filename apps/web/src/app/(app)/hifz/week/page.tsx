'use client';

import { isIsoDate } from '@jantrik/shared';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { WeekView } from '@/components/hifz/week-view';
import { PageGate } from '@/components/page-gate';

/** `/hifz/week?section=…[&weekOf=…]`: a halaqa's week and its shabina (build program item 5). */
export default function HifzWeekPage() {
  return (
    <PageGate page="hifz">
      <Suspense>
        <Week />
      </Suspense>
    </PageGate>
  );
}

function Week() {
  const params = useSearchParams();
  const sectionId = params.get('section') ?? '';
  const raw = params.get('weekOf');
  const weekOf = raw && isIsoDate(raw) ? raw : undefined;
  return (
    <WeekView key={`${sectionId}:${weekOf ?? 'this'}`} sectionId={sectionId} weekOf={weekOf} />
  );
}
