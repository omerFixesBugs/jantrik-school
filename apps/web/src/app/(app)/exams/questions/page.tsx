'use client';

import { ExamsTabs } from '@/components/exams/kit';
import { QuestionBank } from '@/components/exams/question-bank';
import { PageGate } from '@/components/page-gate';

/**
 * The question bank (phase 2 item 2a, exam tools part 1): a subject's chapters and its MCQ and
 * creative questions, which 2b's papers are built from. Staff only (P2-2.11).
 */
export default function QuestionsPage() {
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <ExamsTabs />
        <QuestionBank />
      </div>
    </PageGate>
  );
}
