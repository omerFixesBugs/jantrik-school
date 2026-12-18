'use client';

import { ExamsTabs } from '@/components/exams/kit';
import { QuestionPapers } from '@/components/exams/question-papers';
import { PageGate } from '@/components/page-gate';

/**
 * Question papers (phase 2 item 2b, exam tools part 1): an exam's subjects and their papers, built
 * from the bank by the subject's teachers and locked by OWNER/ADMIN. Staff only (P2-2.13).
 */
export default function PapersPage() {
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <ExamsTabs />
        <QuestionPapers />
      </div>
    </PageGate>
  );
}
