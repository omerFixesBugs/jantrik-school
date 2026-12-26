'use client';

import { ExamsTabs } from '@/components/exams/kit';
import { OmrScreen } from '@/components/exams/omr';
import { PageGate } from '@/components/page-gate';

/** An exam subject's OMR sheets (exam tools part 3a): answer keys, results and the print. */
export default function OmrPage() {
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <ExamsTabs />
        <OmrScreen />
      </div>
    </PageGate>
  );
}
