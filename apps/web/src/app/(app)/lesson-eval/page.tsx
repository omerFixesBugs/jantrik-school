'use client';

import { Suspense } from 'react';
import { LessonEvalScreen } from '@/components/lesson-eval/sheet-screen';
import { PageGate } from '@/components/page-gate';

/** Daily lesson evaluation: a section's subject (or book) by month, or one day on a phone. */
export default function LessonEvalPage() {
  return (
    <PageGate page="lessonEval">
      <Suspense>
        <LessonEvalScreen />
      </Suspense>
    </PageGate>
  );
}
