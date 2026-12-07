'use client';

import { Suspense } from 'react';
import { BoardsGate } from '@/components/exam-boards/kit';
import { BoardPrintScreen } from '@/components/exam-boards/print-screen';

/** The registration forms (A4 portrait) or the candidate list (A4 landscape); build program item 7. */
export default function BoardPrintPage() {
  return (
    <BoardsGate>
      <Suspense>
        <BoardPrintScreen />
      </Suspense>
    </BoardsGate>
  );
}
