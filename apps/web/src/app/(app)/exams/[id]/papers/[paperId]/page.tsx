'use client';

import { ExamsTabs } from '@/components/exams/kit';
import { PaperBuilderScreen } from '@/components/exams/paper-builder';
import { PageGate } from '@/components/page-gate';

/** A question paper's builder (phase 2 item 2b): the bank beside the paper; lock and unlock. */
export default function PaperPage() {
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <ExamsTabs />
        <PaperBuilderScreen />
      </div>
    </PageGate>
  );
}
