'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AssessmentColumnEntry } from '@/components/exams/assessment-column';
import { AssessmentGrid, MyAssessments } from '@/components/exams/assessment-grid';
import { ExamsTabs } from '@/components/exams/kit';
import { PageGate } from '@/components/page-gate';

/**
 * Class tests and other small assessments (flexible assessment FA2): the teacher's subjects, then
 * one subject's columns, then one column's marks (phone-first, saved on its own like a mark sheet).
 */
export default function AssessmentsPage() {
  const params = useSearchParams();
  const t = useTranslations('exams.assessments');
  const section = params.get('section');
  const subject = params.get('subject');
  const column = params.get('column');
  const back =
    section && subject
      ? column
        ? {
            href: `/exams/assessments?section=${section}&subject=${subject}`,
            label: t('backToGrid'),
          }
        : { href: '/exams/assessments', label: t('backToList') }
      : null;
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        {back ? (
          <Link
            href={back.href}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) w-fit items-center gap-1 text-sm print:hidden"
            data-testid="assessments-back"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {back.label}
          </Link>
        ) : (
          <ExamsTabs />
        )}
        {section && subject && column ? (
          <AssessmentColumnEntry
            key={column}
            sectionId={section}
            subjectId={subject}
            assessmentId={column}
          />
        ) : section && subject ? (
          <AssessmentGrid sectionId={section} subjectId={subject} />
        ) : (
          <MyAssessments />
        )}
      </div>
    </PageGate>
  );
}
