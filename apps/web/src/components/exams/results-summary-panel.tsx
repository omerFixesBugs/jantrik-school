'use client';

import {
  formatCount,
  formatMarks,
  formatPercentH,
  formatIdentifier,
  toCsv,
  type ExamDetail,
  type ExamResultsSummary,
  type ResultCounts,
} from '@jantrik/shared';
import { DownloadIcon, PrinterIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { useExamQuery } from '@/lib/exams/api';
import { displayName } from '@/lib/names';
import { saveCsv } from './exam-links';
import { LoadError, useName } from './kit';

// Results summary (docs/plans/phase1-workload.md, item c): per class, how each section did, each
// subject's pass rate (and grade spread), and the students who failed with their failed subjects.
// Counted by the API from the tabulation; before publish it is marked provisional. Admins see
// every class; a class teacher their own section (`sectionId`).

type ClassSummary = ExamResultsSummary['classes'][number];

export function ResultsSummaryPanel({ exam, sectionId }: { exam: ExamDetail; sectionId?: string }) {
  const t = useTranslations('exams.summary');
  const locale = useLocale() as Locale;
  const name = useName();
  const { data, isLoading, error, refetch } = useExamQuery<ExamResultsSummary>(
    `/exams/${exam.id}/results-summary${sectionId ? `?sectionId=${sectionId}` : ''}`,
  );
  if (isLoading) return <Skeleton className="rounded-card h-64" />;
  if (error || !data) return <LoadError error={error} onRetry={() => void refetch()} />;

  const subjectName = (c: ClassSummary, examSubjectId: string) => {
    const s = c.subjectNames.find((x) => x.examSubjectId === examSubjectId);
    return s ? name(s.subject) : '';
  };
  const csv = () =>
    saveCsv(
      toCsv([
        ['Class', 'Section', 'Roll', 'Student ID', 'Name', 'Failed subjects'],
        ...data.classes.flatMap((c) =>
          c.failing.map((st) => [
            name(c.classLevel),
            st.section.name,
            st.roll ?? '',
            st.studentCode,
            displayName(st.nameBn, st.nameEn, locale),
            st.failed.length === 0
              ? t('failedOnTotal')
              : st.failed
                  .map(
                    (x) =>
                      `${subjectName(c, x.examSubjectId)} ${
                        x.status === 'ABSENT'
                          ? t('absentShort')
                          : `${formatMarks(x.obtainedH, 'en')}/${x.fullMarks}`
                      }`,
                  )
                  .join('; '),
          ]),
        ),
      ]),
      `fail-list-${exam.id.slice(0, 8)}.csv`,
    );

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="results-summary">
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        <Button variant="outline" onClick={() => window.print()}>
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
        <Button variant="outline" onClick={csv}>
          <DownloadIcon aria-hidden />
          {t('csv')}
        </Button>
      </div>
      {data.classes.length === 0 && <p className="text-muted-foreground">{t('noClasses')}</p>}
      {data.classes.map((c) => (
        <ClassBlock key={c.examClassId} summary={c} subjectName={subjectName} />
      ))}
    </div>
  );
}

function ClassBlock({
  summary: c,
  subjectName,
}: {
  summary: ClassSummary;
  subjectName: (c: ClassSummary, examSubjectId: string) => string;
}) {
  const t = useTranslations('exams.summary');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const name = useName();
  const f = (n: number) => formatCount(n, locale);
  const pct = (h: number | null) => (h === null ? '—' : `${formatPercentH(h, locale)}%`);
  const sectionWord = label('section', 'Section', { inText: true });
  const subjectWord = label('subject', t('subject'));
  const th = 'px-2 py-2 text-start font-medium';
  const td = 'px-2 py-2 font-numeric';
  const countCells = (x: ResultCounts) => (
    <>
      <td className={td}>{f(x.candidates)}</td>
      <td className={td}>{f(x.absent)}</td>
      <td className={td}>{f(x.passed)}</td>
      <td className={td}>{f(x.failed)}</td>
      <td className={td}>{pct(x.passPercentH)}</td>
    </>
  );

  return (
    <SectionCard
      id={`summary-${c.examClassId}`}
      title={name(c.classLevel)}
      hint={t('hint', { passed: pct(c.total.passPercentH) })}
      actions={
        c.source === 'PREVIEW' ? (
          <Pill tone="warning">{t('provisional')}</Pill>
        ) : c.stale ? (
          <Pill tone="warning">{t('stale')}</Pill>
        ) : (
          <Pill tone="success">{t('published')}</Pill>
        )
      }
    >
      <div className="flex flex-col gap-5" data-testid="summary-class">
        {c.source === 'PREVIEW' && (
          <Alert>
            <AlertDescription>{t('provisionalText')}</AlertDescription>
          </Alert>
        )}
        {c.total.incomplete > 0 && (
          <p className="text-muted-foreground text-sm">
            {t('incomplete', { count: f(c.total.incomplete) })}
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-max text-sm" data-testid="summary-sections">
            <caption className="text-muted-foreground pb-2 text-start text-sm">
              {t('bySection', { section: sectionWord })}
            </caption>
            <thead>
              <tr className="text-muted-foreground border-b">
                <th scope="col" className={th}>
                  {label('section', t('section'))}
                </th>
                <th scope="col" className={th}>
                  {t('candidates')}
                </th>
                <th scope="col" className={th}>
                  {t('absent')}
                </th>
                <th scope="col" className={th}>
                  {t('passed')}
                </th>
                <th scope="col" className={th}>
                  {t('failed')}
                </th>
                <th scope="col" className={th}>
                  {t('passRate')}
                </th>
              </tr>
            </thead>
            <tbody>
              {c.sections.map((s) => (
                <tr key={s.section.id} className="border-b">
                  <th scope="row" className={th}>
                    {s.section.name}
                  </th>
                  {countCells(s)}
                </tr>
              ))}
              {c.sections.length > 1 && (
                <tr className="font-semibold">
                  <th scope="row" className={th}>
                    {t('total')}
                  </th>
                  {countCells(c.total)}
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-max text-sm" data-testid="summary-subjects">
            <caption className="text-muted-foreground pb-2 text-start text-sm">
              {t('bySubject', { subject: subjectWord })}
            </caption>
            <thead>
              <tr className="text-muted-foreground border-b">
                <th scope="col" className={th}>
                  {subjectWord}
                </th>
                <th scope="col" className={th}>
                  {t('candidates')}
                </th>
                <th scope="col" className={th}>
                  {t('absent')}
                </th>
                <th scope="col" className={th}>
                  {t('passed')}
                </th>
                <th scope="col" className={th}>
                  {t('failed')}
                </th>
                <th scope="col" className={th}>
                  {t('passRate')}
                </th>
                {c.subjects.some((x) => x.grades.length > 0) && (
                  <th scope="col" className={th}>
                    {t('grades')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {c.subjects.map((x) => (
                <tr key={x.examSubjectId} className="border-b last:border-b-0">
                  <th scope="row" className={th}>
                    {subjectName(c, x.examSubjectId)}
                  </th>
                  {countCells(x)}
                  {c.subjects.some((y) => y.grades.length > 0) && (
                    <td className={td}>
                      {x.grades.map((g) => `${g.letter} ${f(g.count)}`).join(' · ')}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t('failList', { count: f(c.failing.length) })}</h3>
          {c.failing.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noneFailed')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-max text-sm" data-testid="summary-failing">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th scope="col" className={th}>
                      {t('roll')}
                    </th>
                    <th scope="col" className={th}>
                      {t('student')}
                    </th>
                    <th scope="col" className={th}>
                      {label('section', t('section'))}
                    </th>
                    <th scope="col" className={th}>
                      {t('failedSubjects')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {c.failing.map((st) => (
                    <tr
                      key={st.studentId}
                      className="border-b last:border-b-0"
                      data-testid="failing-row"
                    >
                      {/* Rolls and IDs stay in ASCII digits (people copy them). */}
                      <td className={td}>{st.roll ?? '—'}</td>
                      <td className="px-2 py-2">
                        <span className="block font-medium">
                          {displayName(st.nameBn, st.nameEn, locale)}
                        </span>
                        <span className="text-muted-foreground font-numeric text-xs">
                          {formatIdentifier(st.studentCode)}
                        </span>
                      </td>
                      <td className="px-2 py-2">{st.section.name}</td>
                      <td className="px-2 py-2">
                        {st.failed.length === 0
                          ? t('failedOnTotal')
                          : st.failed
                              .map(
                                (x) =>
                                  `${subjectName(c, x.examSubjectId)} ${
                                    x.status === 'ABSENT'
                                      ? t('absentShort')
                                      : `${formatMarks(x.obtainedH, locale)}/${f(x.fullMarks)}`
                                  }`,
                              )
                              .join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </SectionCard>
  );
}
