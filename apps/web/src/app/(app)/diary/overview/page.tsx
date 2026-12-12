'use client';

import { Suspense } from 'react';
import { DiaryOverviewView } from '@/components/diary/overview-view';
import { ContextGate } from '@/components/page-gate';
import { canSee, navItem } from '@/lib/navigation';

/** Which classes got nothing on a day (OWNER/ADMIN; the API refuses anyone else). */
export default function DiaryOverviewPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('diary'), ctx) && ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')
      }
    >
      <Suspense>
        <DiaryOverviewView />
      </Suspense>
    </ContextGate>
  );
}
