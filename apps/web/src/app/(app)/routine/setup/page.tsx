'use client';

import { Suspense } from 'react';
import { ContextGate } from '@/components/page-gate';
import { RoutineSetupScreen } from '@/components/routine/setup-screen';

/** The routine's versions, bells and class rooms (OWNER/ADMIN; the API enforces it too). */
export default function RoutineSetupPage() {
  return (
    <ContextGate allow={(ctx) => ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')}>
      <Suspense>
        <RoutineSetupScreen />
      </Suspense>
    </ContextGate>
  );
}
