'use client';

import { formatIdentifier, type GuardianChild, type MeContext } from '@jantrik/shared';
import { ClockIcon, HeartHandshakeIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { ChildCalendar } from '@/components/attendance/child-calendar';
import { ChildDocumentsLine } from '@/components/documents/child-documents-line';
import { ChildResultsSummary } from '@/components/exams/child-results-summary';
import { ChildFeesSummary } from '@/components/fees/guardian/child-fees-summary';
import { ChildHifzLine } from '@/components/hifz/guardian';
import { ChildLessonEvalLine } from '@/components/lesson-eval/child-line';
import { StudentAvatar } from '@/components/student-photo';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { classLevelName, displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

/*
 * A guardian's children on the dashboard, one card each (or why there are none). Its own chunk
 * (the dashboard page loads it with the guardian's first request), so staff dashboards carry none
 * of the cards' code.
 */

// A child's routine line and class diary line (build program item 10b, only where DIARY is on)
// load only where they are shown. Each shows nothing until its data is in, so nothing in its place
// meanwhile, in its own boundary: the cards never wait for them.
const ChildRoutineLine = dynamic(
  () => import('@/components/routine/child-line').then((m) => m.ChildRoutineLine),
  { loading: () => null },
);
const ChildDiaryLine = dynamic(
  () => import('@/components/diary/child-line').then((m) => m.ChildDiaryLine),
  { loading: () => null },
);
// The child's bus or van (phase 2 item 5): likewise, nothing for a child who does not ride.
const ChildTransportLine = dynamic(
  () => import('@/components/transport/child-line').then((m) => m.ChildTransportLine),
  { loading: () => null },
);

export function ChildCards({
  items,
  modules,
}: {
  items: GuardianChild[];
  modules: MeContext['modules'];
}) {
  const t = useTranslations('guardian');
  if (items.length === 0) {
    return (
      <div
        className="bg-card flex flex-col items-center gap-3 rounded-xl border px-6 py-12 text-center"
        data-testid="children-empty"
      >
        <span className="bg-primary-soft text-primary-ink flex size-14 items-center justify-center rounded-2xl">
          <HeartHandshakeIcon aria-hidden className="size-7" />
        </span>
        <p className="font-medium">{t('none')}</p>
        <p className="text-muted-foreground max-w-md text-sm">{t('noneHint')}</p>
      </div>
    );
  }
  return (
    <ul className="grid gap-4 md:grid-cols-2" data-testid="children">
      {items.map((c) => (
        <ChildCard
          key={c.id}
          child={c}
          showAttendance={modules.includes('ATTENDANCE')}
          showFees={modules.includes('FEES')}
          showExams={modules.includes('EXAMS')}
          showHifz={modules.includes('HIFZ')}
          showLessonEval={modules.includes('LESSON_EVAL')}
          showDiary={modules.includes('DIARY')}
          showTransport={modules.includes('TRANSPORT')}
          showDocuments={modules.includes('DOCUMENTS')}
        />
      ))}
    </ul>
  );
}

function ChildCard({
  child,
  showAttendance,
  showFees,
  showExams,
  showHifz,
  showLessonEval,
  showDiary,
  showTransport,
  showDocuments,
}: {
  child: GuardianChild;
  showAttendance: boolean;
  showFees: boolean;
  showExams: boolean;
  showHifz: boolean;
  showLessonEval: boolean;
  showDiary: boolean;
  showTransport: boolean;
  /** The guardian's TC and testimonial requests (module DOCUMENTS, SS-2a.1). */
  showDocuments: boolean;
}) {
  const t = useTranslations('guardian');
  const tStudents = useTranslations('students');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const name = displayName(child.nameBn, child.nameEn, locale);
  const e = child.enrolment;
  const facts = [
    {
      term: label('class_level', 'Class'),
      value: e ? classLevelName(e, locale) : tStudents('notEnrolled'),
    },
    { term: label('section', 'Section'), value: e?.section?.name ?? '—' },
    { term: t('roll'), value: e?.roll != null ? formatIdentifier(e.roll) : '—', id: true },
  ];
  return (
    <li
      data-slot="card"
      className="bg-card rounded-card shadow-card flex flex-col overflow-hidden border"
    >
      <div className="flex items-center gap-4 p-4 sm:p-5">
        <StudentAvatar
          studentId={child.id}
          photoId={child.photoId}
          name={name}
          as="guardian"
          size="xl"
        />
        <div className="flex min-w-0 flex-col">
          <h3 className="truncate text-xl font-semibold">{name}</h3>
          <span className="text-muted-foreground text-sm">
            {t('studentId')}{' '}
            <span className="text-foreground tabular-nums" dir="ltr">
              {formatIdentifier(child.studentCode)}
            </span>
          </span>
        </div>
      </div>
      <dl className="grid grid-cols-3 border-t">
        {facts.map((f) => (
          <div
            key={f.term}
            className="flex min-w-0 flex-col gap-0.5 border-l px-4 py-3 first:border-l-0 sm:px-5"
          >
            <dt className="text-muted-foreground text-xs">{f.term}</dt>
            <dd className={cn('truncate font-medium', f.id && 'tabular-nums')}>{f.value}</dd>
          </div>
        ))}
      </dl>
      {showFees && <ChildFeesSummary childId={child.id} />}
      {showExams && <ChildResultsSummary childId={child.id} />}
      <ChildRoutineLine childId={child.id} />
      {showTransport && <ChildTransportLine childId={child.id} />}
      {showHifz && <ChildHifzLine childId={child.id} />}
      {showLessonEval && <ChildLessonEvalLine childId={child.id} />}
      {showDiary && <ChildDiaryLine childId={child.id} />}
      {showDocuments && <ChildDocumentsLine childId={child.id} />}
      {showAttendance && <ChildCalendar studentId={child.id} />}
      {!showExams && (
        <p className="bg-canvas text-muted-foreground flex items-center gap-2 border-t px-4 py-3 text-sm sm:px-5">
          <ClockIcon aria-hidden className="size-4 shrink-0" />
          {showFees ? t('examsSoon') : t('comingSoon')}
        </p>
      )}
    </li>
  );
}
