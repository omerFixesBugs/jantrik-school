'use client';

import { useQuery } from '@tanstack/react-query';
import type { ExamDetail, MyTeaching } from '@jantrik/shared';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ExamHeader } from '@/components/exams/exam-header';
import { ExamSetupPanel } from '@/components/exams/exam-setup-panel';
import { ExamsTabs, LoadError } from '@/components/exams/kit';
import { ProgressPanel } from '@/components/exams/progress-panel';
import { ResultsPanel } from '@/components/exams/results-panel';
import { ResultsSummaryPanel } from '@/components/exams/results-summary-panel';
import { SheetsGrid } from '@/components/exams/sheets-grid';
import { StudentsPanel } from '@/components/exams/students-panel';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamQuery, useExamRoles } from '@/lib/exams/api';

const TABS = ['sheets', 'progress', 'setup', 'students', 'results', 'summary'] as const;
type Tab = (typeof TABS)[number];
/** A class teacher whose class sits the exam: their sheets, and their section's summary. */
const TEACHER_TABS = ['sheets', 'summary'] as const satisfies readonly Tab[];

/**
 * One exam: its sheets, marks progress, setup, roster and seats, results and the results summary
 * (admins); teachers see their sheets, and a class teacher their section's summary (item c).
 */
export function ExamPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('exams.detail');
  const router = useRouter();
  const params = useSearchParams();
  const { isAdmin, isTeacher, ready } = useExamRoles();
  const { client, session } = useAuth();
  const { data: exam, isLoading, error, refetch } = useExamQuery<ExamDetail>(`/exams/${id}`);
  // Shared with the teacher's home (cached): the sections they are class teacher of.
  const teaching = useQuery({
    queryKey: ['staff-me-teaching', session?.tenant?.id],
    queryFn: () => client.api<MyTeaching>('/staff/me/teaching'),
    enabled: ready && !isAdmin && isTeacher,
  });
  const myClass = exam
    ? teaching.data?.classTeacherOf.find(
        (c) =>
          teaching.data?.year?.id === exam.academicYearId &&
          exam.classes.some((x) => x.classLevel.id === c.section.classLevel.id),
      )?.section
    : undefined;
  const tabs: readonly Tab[] = isAdmin ? TABS : myClass ? TEACHER_TABS : ['sheets'];
  const tab = (tabs.includes(params.get('tab') as Tab) ? params.get('tab') : 'sheets') as Tab;
  const setTab = (next: Tab) => router.replace(`/exams/${id}?tab=${next}`, { scroll: false });

  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <ExamsTabs />
        {isLoading || !ready ? (
          <Skeleton className="h-64 rounded-card" />
        ) : error || !exam ? (
          <LoadError error={error} onRetry={() => void refetch()} />
        ) : (
          <>
            <ExamHeader exam={exam} />
            {tabs.length > 1 && (
              // Scrolls sideways on the narrowest phones rather than pushing a tab off screen.
              <div className="-mx-1 overflow-x-auto px-1 print:hidden">
                <SegmentedControl
                  label={t('sections')}
                  value={tab}
                  onChange={setTab}
                  options={tabs.map((k) => ({ value: k, label: t(`tab.${k}`) }))}
                  testId="exam-tabs"
                />
              </div>
            )}
            {tab === 'sheets' ? (
              <SheetsGrid exam={exam} />
            ) : tab === 'summary' ? (
              <ResultsSummaryPanel exam={exam} sectionId={isAdmin ? undefined : myClass?.id} />
            ) : tab === 'progress' ? (
              <ProgressPanel exam={exam} />
            ) : tab === 'setup' ? (
              <ExamSetupPanel exam={exam} />
            ) : tab === 'students' ? (
              <StudentsPanel exam={exam} />
            ) : (
              <ResultsPanel exam={exam} />
            )}
          </>
        )}
      </div>
    </PageGate>
  );
}
