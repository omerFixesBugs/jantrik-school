'use client';

import {
  ATTENTION_SCHOOL_DAYS,
  FALLING_DROP_H,
  formatCount,
  toCsv,
  type AttentionReason,
  type AttentionRow,
  type MeContext,
} from '@jantrik/shared';
import { DownloadIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SectionCard, SelectField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import {
  AttentionStudentItem,
  canSeeAttention,
  percentText,
  useStudentsAttention,
} from '@/components/students/attention';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

// Every student needing attention (docs/plans/phase1-workload.md, item d), with filters by class
// and reason and a CSV of what is shown. The dashboard card shows the first ten.

export default function StudentsAttentionPage() {
  return (
    <ContextGate allow={canSeeAttention}>
      <StudentsAttention />
    </ContextGate>
  );
}

function StudentsAttention() {
  const { data: context } = useMeContext();
  // The gate renders this only with the context loaded.
  return context ? <AttentionList context={context} /> : null;
}

function AttentionList({ context }: { context: MeContext }) {
  const t = useTranslations('studentsAttention');
  const tCommon = useTranslations('common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const student = label('student', 'Student', { inText: true });
  const classLevel = label('class_level', 'Class', { inText: true });
  const { low, falling, rows, loading, failed, retry } = useStudentsAttention(context);
  const [classId, setClassId] = useState('');
  const [reason, setReason] = useState<'' | AttentionReason>('');

  // The classes on the list, in the order the reports gave them.
  const classes = new Map<string, string>();
  for (const r of rows) {
    const c = r.student.classLevel;
    if (!classes.has(c.id)) classes.set(c.id, displayName(c.nameBn, c.nameEn, locale));
  }
  const shown = rows.filter(
    (r) =>
      (!classId || r.student.classLevel.id === classId) && (!reason || r.reasons.includes(reason)),
  );

  const rules: string[] = [];
  if (low) {
    rules.push(
      t('ruleAttendance', {
        threshold: formatCount(low.thresholdPercent, locale),
        days: formatCount(ATTENTION_SCHOOL_DAYS, locale),
      }),
    );
  }
  if (context.modules.includes('EXAMS')) {
    rules.push(t('ruleMarks', { points: formatCount(FALLING_DROP_H / 100, locale) }));
  }

  const download = () => {
    const header = [
      t('csvCode', { student: label('student', 'Student') }),
      t('csvName'),
      classLevel,
      label('section', 'Section'),
      t('csvRoll'),
      t('csvPhone'),
      t('csvAttendance'),
      t('csvPrevious'),
      t('csvLatest'),
      t('csvNewlyFailed'),
    ];
    const line = (r: AttentionRow) => {
      const s = r.student;
      return [
        s.studentCode,
        displayName(s.nameBn, s.nameEn, locale),
        displayName(s.classLevel.nameBn, s.classLevel.nameEn, locale),
        s.section.name,
        s.roll,
        // 01…, as the other exports: a leading + would be read as a formula (csvCell).
        s.guardianPhone?.replace(/^\+88/, '') ?? '',
        r.attendance ? percentText(r.attendance.percent, 'en') : '',
        r.marks ? percentText(r.marks.previous.percentH / 100, 'en') : '',
        r.marks ? percentText(r.marks.latest.percentH / 100, 'en') : '',
        r.marks?.newlyFailed.map((x) => x.code).join(' ') ?? '',
      ];
    };
    saveCsv(toCsv([header, ...shown.map(line)]), `students-attention-${context.today}.csv`);
  };

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard
        id="students-attention-page"
        title={t('title', { student })}
        hint={rules.join(' ')}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={download}
            disabled={shown.length === 0}
            data-testid="students-attention-csv"
          >
            <DownloadIcon aria-hidden />
            {t('csv')}
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            id="attention-class"
            label={classLevel}
            value={classId}
            onChange={setClassId}
            placeholder={t('allClasses', { classLevel })}
            options={[...classes].map(([value, text]) => ({ value, label: text }))}
          />
          <SelectField
            id="attention-reason"
            label={t('reason')}
            value={reason}
            onChange={(v) => setReason(v as '' | AttentionReason)}
            placeholder={t('allReasons')}
            options={[
              ...(context.modules.includes('ATTENDANCE')
                ? [{ value: 'attendance', label: t('reasonAttendance') }]
                : []),
              ...(context.modules.includes('EXAMS')
                ? [{ value: 'marks', label: t('reasonMarks') }]
                : []),
            ]}
          />
        </div>

        {falling && falling.classes.length > 0 && (
          <div className="text-muted-foreground flex flex-col gap-0.5 text-sm">
            <span>{t('compared')}</span>
            <ul className="flex flex-col gap-0.5">
              {falling.classes.map((c) => (
                <li key={c.classLevel.id}>
                  {t('comparedClass', {
                    classLevel: displayName(c.classLevel.nameBn, c.classLevel.nameEn, locale),
                    previous: displayName(c.previous.nameBn, c.previous.nameEn, locale),
                    latest: displayName(c.latest.nameBn, c.latest.nameEn, locale),
                  })}
                </li>
              ))}
            </ul>
          </div>
        )}

        {loading && rows.length === 0 ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-2/3 rounded-xl" />
          </div>
        ) : shown.length === 0 ? (
          !failed && (
            <p className="text-muted-foreground text-sm" data-testid="students-attention-empty">
              {rows.length === 0 ? t('none', { student }) : t('noneFiltered')}
            </p>
          )
        ) : (
          <>
            <p className="text-muted-foreground text-sm" aria-live="polite">
              {t('count', { n: shown.length, count: formatCount(shown.length, locale), student })}
            </p>
            <ul className="flex flex-col divide-y" data-testid="students-attention-list">
              {shown.map((row) => (
                <AttentionStudentItem key={row.student.id} row={row} />
              ))}
            </ul>
          </>
        )}
        {!loading && failed && (
          <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
            {t('failed')}
            <Button size="sm" variant="outline" onClick={retry}>
              {tCommon('retry')}
            </Button>
          </p>
        )}
      </SectionCard>
    </div>
  );
}

function saveCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
