'use client';

import { Suspense } from 'react';
import { PageGate } from '@/components/page-gate';
import { RoutineScreen } from '@/components/routine/routine-screen';

/** The class routine: one's own week, a section's, a teacher's, a room's, the master routine. */
export default function RoutinePage() {
  return (
    <PageGate page="routine">
      <Suspense>
        <RoutineScreen />
      </Suspense>
    </PageGate>
  );
}
