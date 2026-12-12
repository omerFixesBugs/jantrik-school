'use client';

import { Suspense } from 'react';
import { DiaryScreen } from '@/components/diary/diary-screen';
import { PageGate } from '@/components/page-gate';

/** Homework and the class diary: today's sections, or one section's day on a phone. */
export default function DiaryPage() {
  return (
    <PageGate page="diary">
      <Suspense>
        <DiaryScreen />
      </Suspense>
    </PageGate>
  );
}
