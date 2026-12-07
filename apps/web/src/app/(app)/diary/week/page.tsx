'use client';

import { Suspense } from 'react';
import { DiaryWeekView } from '@/components/diary/week-view';
import { PageGate } from '@/components/page-gate';

/** A section's week of the diary, and its print (A4 portrait). */
export default function DiaryWeekPage() {
  return (
    <PageGate page="diary">
      <Suspense>
        <DiaryWeekView />
      </Suspense>
    </PageGate>
  );
}
