'use client';

import { Suspense } from 'react';
import { PageGate } from '@/components/page-gate';
import { RoutinePrint } from '@/components/routine/print-view';

/** A week of the routine, or the master routine a page per day, on A4 landscape. */
export default function RoutinePrintPage() {
  return (
    <PageGate page="routine">
      <Suspense>
        <RoutinePrint />
      </Suspense>
    </PageGate>
  );
}
