'use client';

import { Suspense } from 'react';
import { ContextGate } from '@/components/page-gate';
import { RoutineEditorScreen } from '@/components/routine/editor-screen';

/** A section's week in the routine editor (OWNER/ADMIN; the API enforces it too). */
export default function RoutineEditPage() {
  return (
    <ContextGate allow={(ctx) => ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')}>
      <Suspense>
        <RoutineEditorScreen />
      </Suspense>
    </ContextGate>
  );
}
