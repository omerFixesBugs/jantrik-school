'use client';

import { Suspense } from 'react';
import { LessonEvalPrint } from '@/components/lesson-eval/print-view';
import { PageGate } from '@/components/page-gate';

/** The month's sheet on A4 landscape, with the legend and the signature lines. */
export default function LessonEvalPrintPage() {
  return (
    <PageGate page="lessonEval">
      <Suspense>
        <LessonEvalPrint />
      </Suspense>
    </PageGate>
  );
}
