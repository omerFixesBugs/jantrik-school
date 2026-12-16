'use client';

import {
  formatCount,
  toCsv,
  type ExamDetail,
  type ExamSheetsGrid,
  type PersonRef,
} from '@jantrik/shared';
import { DownloadIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SectionCard, SelectField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { useExamQuery } from '@/lib/exams/api';
import { saveCsv, sheetHref } from './exam-links';
import { LoadError, SheetStatusPill, useName } from './kit';

// Marks progress (docs/plans/phase1-workload.md, item c): every sheet of the exam with its stage,
// grouped by teacher or by class, from the same grid as the sheets tab (one cached request); the
// office sees who still owes marks and opens the sheet from here.

const STAGES = ['NOT_STARTED', 'DRAFT', 'SUBMITTED', 'LOCKED'] as const;
type Stage = (typeof STAGES)[number];
type Cell = ExamSheetsGrid['classes'][number]['cells'][number];

/** Not started: no sheet yet, or a draft with nothing entered. */
const stageOf = (cell: Cell): Stage =>
  cell.status === 'DRAFT' && (cell.sheetId === null || cell.entered === 0)
    ? 'NOT_STARTED'
    : cell.status;

interface Row {
  key: string;
  classLevel: ExamSheetsGrid['classes'][number]['classLevel'];
  sectionId: string;
  sectionName: string;
  examSubjectId: string;
  subject: ExamSheetsGrid['classes'][number]['subjects'][number]['subject'];
  teachers: PersonRef[];
  stage: Stage;
  cell: Cell;
}

export function ProgressPanel({ exam }: { exam: ExamDetail }) {
  const t = useTranslations('exams.progress');
  const tStage = useTranslations('exams.progress.stage');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const name = useName();
  const f = (n: number) => formatCount(n, locale);
  const [groupBy, setGroupBy] = useState<'teacher' | 'class'>('teacher');
  const [only, setOnly] = useState<Stage | 'ALL'>('ALL');
  // The sheets tab's grid (cached between the tabs).
  const { data, isLoading, error, refetch } = useExamQuery<ExamSheetsGrid>(
    `/exams/${exam.id}/sheets`,
  );
  if (isLoading) return <Skeleton className="rounded-card h-64" />;
  if (error || !data) return <LoadError error={error} onRetry={() => void refetch()} />;

  const teacherName = (p: PersonRef) => (locale === 'bn' ? (p.nameBn ?? p.name) : p.name);
  const rows: Row[] = data.classes.flatMap((c) =>
    c.cells
      .filter((cell) => cell.total > 0)
      .map((cell) => ({
        key: `${cell.examSubjectId}:${cell.sectionId}`,
        classLevel: c.classLevel,
        sectionId: cell.sectionId,
        sectionName: c.sections.find((s) => s.id === cell.sectionId)?.name ?? '',
        examSubjectId: cell.examSubjectId,
        subject: c.subjects.find((s) => s.examSubjectId === cell.examSubjectId)!.subject,
        teachers: cell.teachers,
        stage: stageOf(cell),
        cell,
      })),
  );
  const counts = Object.fromEntries(
    STAGES.map((s) => [s, rows.filter((r) => r.stage === s).length]),
  ) as Record<Stage, number>;
  const shown = only === 'ALL' ? rows : rows.filter((r) => r.stage === only);
  const where = (r: Row) => `${name(r.classLevel)}, ${r.sectionName}`;

  // Groups: a sheet with two teachers shows under each; one with none under "no teacher".
  const groups = new Map<string, { title: string; rows: Row[] }>();
  const add = (key: string, title: string, row: Row) => {
    const g = groups.get(key) ?? { title, rows: [] };
    g.rows.push(row);
    groups.set(key, g);
  };
  for (const row of shown) {
    if (groupBy === 'class') add(`${row.classLevel.id}:${row.sectionId}`, where(row), row);
    else if (row.teachers.length === 0) add('', t('noTeacher'), row);
    else for (const p of row.teachers) add(p.id, teacherName(p), row);
  }
  const ordered = [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : 0))
    .map(([key, g]) => ({ key, ...g }));

  const csv = () =>
    saveCsv(
      toCsv([
        ['Class', 'Section', 'Subject', 'Teachers', 'Status', 'Entered', 'Students'],
        // Names as on screen; numbers in ASCII digits (spreadsheets read them).
        ...rows.map((r) => [
          name(r.classLevel),
          r.sectionName,
          name(r.subject),
          r.teachers.map(teacherName).join('; '),
          tStage(r.stage),
          r.cell.entered,
          r.cell.total,
        ]),
      ]),
      `marks-progress-${exam.id.slice(0, 8)}.csv`,
    );

  return (
    <SectionCard
      id="exam-progress"
      title={t('title')}
      hint={t('hint', {
        done: f(counts.LOCKED + counts.SUBMITTED),
        total: f(rows.length),
      })}
      actions={
        <Button variant="outline" onClick={csv} disabled={rows.length === 0}>
          <DownloadIcon aria-hidden />
          {t('csv')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-wrap gap-2" aria-label={t('counts')}>
          {STAGES.map((s) => (
            <li key={s} data-testid={`progress-count-${s}`}>
              <Pill
                tone={s === 'NOT_STARTED' ? 'destructive' : s === 'DRAFT' ? 'warning' : 'neutral'}
              >
                {tStage(s)}: {f(counts[s])}
              </Pill>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-end gap-3">
          <SegmentedControl
            label={t('groupBy')}
            value={groupBy}
            onChange={setGroupBy}
            options={[
              { value: 'teacher', label: t('byTeacher') },
              {
                value: 'class',
                label: t('byClass', {
                  classLevel: label('class_level', 'Class', { inText: true }),
                }),
              },
            ]}
            testId="progress-group"
          />
          <SelectField
            id="progress-stage"
            label={t('show')}
            value={only}
            onChange={(v) => setOnly(v as Stage | 'ALL')}
            options={[
              { value: 'ALL', label: t('all') },
              ...STAGES.map((s) => ({ value: s, label: tStage(s) })),
            ]}
            className="min-w-44"
          />
        </div>
        {ordered.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('none')}</p>
        ) : (
          ordered.map((g) => (
            <section key={g.key} className="flex flex-col gap-1" data-testid="progress-group-block">
              <h3 className="text-sm font-semibold wrap-break-word">
                {g.title}{' '}
                <span className="text-muted-foreground font-normal">({f(g.rows.length)})</span>
              </h3>
              <ul className="flex flex-col divide-y">
                {g.rows.map((r) => (
                  <li key={r.key}>
                    <Link
                      href={sheetHref(exam.id, r.examSubjectId, r.sectionId)}
                      className="hover:bg-muted focus-visible:ring-ring -mx-2 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 outline-none focus-visible:ring-2"
                      data-testid="progress-row"
                    >
                      <span className="flex min-w-0 flex-[1_1_12rem] flex-col">
                        <span className="text-sm font-medium wrap-break-word">
                          {name(r.subject)}
                        </span>
                        <span className="text-muted-foreground text-xs wrap-break-word">
                          {groupBy === 'class'
                            ? r.teachers.map(teacherName).join(', ') || t('noTeacher')
                            : where(r)}
                        </span>
                      </span>
                      <span className="font-numeric text-muted-foreground text-xs">
                        {t('entered', { done: f(r.cell.entered), total: f(r.cell.total) })}
                      </span>
                      {r.stage === 'NOT_STARTED' ? (
                        <Pill tone="destructive">{tStage('NOT_STARTED')}</Pill>
                      ) : (
                        <SheetStatusPill status={r.cell.status} />
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </SectionCard>
  );
}
