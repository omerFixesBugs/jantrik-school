'use client';

import { Suspense } from 'react';
import { ContextGate } from '@/components/page-gate';
import { SubstitutesScreen } from '@/components/routine/substitutes-screen';

/** Substitute teachers for a date (workload item 8; OWNER/ADMIN, the API enforces it too). */
export default function RoutineSubstitutesPage() {
  return (
    <ContextGate allow={(ctx) => ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')}>
      <Suspense>
        <SubstitutesScreen />
      </Suspense>
    </ContextGate>
  );
}
