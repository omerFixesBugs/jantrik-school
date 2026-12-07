'use client';

import { Suspense } from 'react';
import { HifzPrintSheet } from '@/components/hifz/print-sheets';
import { PageGate } from '@/components/page-gate';

/** The halaqa's day sheet, blank or filled, A4 landscape (build program item 5, HR-9). */
export default function HifzPrintDayPage() {
  return (
    <PageGate page="hifz">
      <Suspense>
        <HifzPrintSheet sheet="day" />
      </Suspense>
    </PageGate>
  );
}
