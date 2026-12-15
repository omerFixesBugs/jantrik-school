'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  type MeContext,
  type MySectionsResponse,
  type MySheet,
  type MyTeaching,
  type TeachingSection,
} from '@jantrik/shared';
import {
  BookOpenTextIcon,
  ClipboardCheckIcon,
  MessageSquareTextIcon,
  NotebookPenIcon,
  PencilLineIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { registerHref } from '@/lib/attendance/register-href';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { canSee, navItem } from '@/lib/navigation';

// The teacher's home (docs/plans/phase1-workload.md, item b): their class with today's register,
// the subjects they teach with the way to each one's marks and diary, and the day's buttons. The
// register and the open sheets come from the modules that own them (attendance, exams), the class
// and its students from the teaching rows; the card shows nothing until the caller's teaching is
// in, and nothing at all for staff who teach nothing.

const sectionText = (s: TeachingSection, locale: Locale) =>
  `${displayName(s.classLevel.nameBn, s.classLevel.nameEn, locale)}, ${s.name}`;

/** A sheet still to fill: the same rule as the exams summary's `myPendingSheets`. */
const pending = (s: MySheet) => s.status === 'DRAFT' && s.total > 0;
const sheetHref = (s: MySheet) =>
  `/exams/${s.exam.id}/sheet?subject=${s.examSubjectId}&section=${s.section.id}`;

export function TeacherHome({ context }: { context: MeContext }) {
  const t = useTranslations('dashboard.teacherHome');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const f = (n: number) => formatCount(n, locale);
  const canAttend = canSee(navItem('attendance'), context);
  const canExams = canSee(navItem('exams'), context);
  const canDiary = canSee(navItem('diary'), context);

  const teaching = useQuery({
    queryKey: ['staff-me-teaching', tenantId],
    queryFn: () => client.api<MyTeaching>('/staff/me/teaching'),
  });
  // Shared with the routine card and the attendance pages (cached): today's registers.
  const mine = useQuery({
    queryKey: ['attendance-my-sections', tenantId],
    queryFn: () => client.api<MySectionsResponse>('/attendance/my-sections'),
    enabled: canAttend,
  });
  // Shared with the exams page's "My sheets" (cached); only for subject teachers, after their
  // teaching is in (it is not on the first screen's path).
  const sheets = useQuery({
    queryKey: ['exams', tenantId, '/exams/my-sheets'],
    queryFn: () => client.api<MySheet[]>('/exams/my-sheets'),
    enabled: canExams && (teaching.data?.subjects.length ?? 0) > 0,
  });

  const data = teaching.data;
  if (!data || (data.classTeacherOf.length === 0 && data.subjects.length === 0)) return null;

  const studentWord = label('student', 'Student', { inText: true });
  const classWord = label('class_level', 'Class', { inText: true });
  const open = (sheets.data ?? []).filter(pending);
  const sheetFor = (sectionId: string, subjectId: string) =>
    open.find((s) => s.section.id === sectionId && s.subject.id === subjectId);
  const register = (sectionId: string) => mine.data?.sections.find((s) => s.id === sectionId);
  // TH-1: the first class's diary (a teacher with two classes reaches the other from its row).
  const myClass = data.classTeacherOf[0]?.section;
  const showMarks = canExams && data.subjects.length > 0;
  // DAILY: one register a day, "taken" or not. PER_SESSION: each period has its own, from 1.
  const mode = mine.data?.mode;
  const dayOff = mine.data?.nonWorkingDay ?? false;

  return (
    <section
      data-slot="card"
      data-testid="teacher-home"
      aria-labelledby="teacher-home-title"
      className="bg-card rounded-card shadow-card flex flex-col gap-4 border p-(--panel-p)"
    >
      <h2 id="teacher-home-title" className="text-lg font-semibold">
        {t('title')}
      </h2>

      {(showMarks || canDiary) && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('actions')}>
          {showMarks && (
            <ButtonLink
              href={open.length === 1 ? sheetHref(open[0]!) : '/exams#my-sheets'}
              variant="outline"
              data-testid="teacher-enter-marks"
            >
              <PencilLineIcon aria-hidden />
              {t('enterMarks')}
              {open.length > 0 && (
                <Pill tone="warning" className="ms-1">
                  {f(open.length)}
                </Pill>
              )}
            </ButtonLink>
          )}
          {canDiary && (
            <ButtonLink href="/diary" variant="outline" data-testid="teacher-diary">
              <NotebookPenIcon aria-hidden />
              {t('diary')}
            </ButtonLink>
          )}
          {/* TH-1: guardians are reached through the class's diary (its evening SMS carries it). */}
          {canDiary && myClass && (
            <ButtonLink
              href={`/diary?section=${myClass.id}`}
              variant="outline"
              data-testid="teacher-message-guardians"
            >
              <MessageSquareTextIcon aria-hidden />
              {t('messageGuardians')}
            </ButtonLink>
          )}
        </div>
      )}

      {data.classTeacherOf.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-muted-foreground text-sm font-medium">
            {t('myClass', { classLevel: classWord })}
          </h3>
          <ul className="flex flex-col gap-2">
            {data.classTeacherOf.map(({ section, studentCount }) => {
              const today = register(section.id);
              const taken = today && mode === 'DAILY' ? today.sessions.length > 0 : null;
              const where = sectionText(section, locale);
              return (
                <li
                  key={section.id}
                  data-testid="teacher-class"
                  className="bg-muted/40 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl p-3"
                >
                  <span className="flex min-w-0 flex-[1_1_10rem] flex-col">
                    <span className="font-medium wrap-break-word">{where}</span>
                    <span className="text-muted-foreground text-sm">
                      {t('students', {
                        n: studentCount,
                        count: f(studentCount),
                        student: studentWord,
                      })}
                    </span>
                  </span>
                  {taken !== null && (
                    // The pill takes no test id of its own.
                    <span data-testid="teacher-class-register">
                      <Pill tone={dayOff && !taken ? 'neutral' : taken ? 'success' : 'warning'}>
                        {dayOff && !taken ? t('dayOff') : taken ? t('taken') : t('notTaken')}
                      </Pill>
                    </span>
                  )}
                  {/* A day off blocks a teacher's register: only a taken one is worth opening. */}
                  {canAttend && mine.data && (taken || !dayOff) && (
                    <ButtonLink
                      href={registerHref(section.id, mode === 'PER_SESSION' ? 1 : 0)}
                      size="sm"
                      variant={taken === false && !dayOff ? 'default' : 'outline'}
                      data-testid="teacher-take-attendance"
                      aria-label={t('classAction', {
                        action: taken ? t('openRegister') : t('takeAttendance'),
                        section: where,
                      })}
                    >
                      <ClipboardCheckIcon aria-hidden />
                      {taken ? t('openRegister') : t('takeAttendance')}
                    </ButtonLink>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {data.subjects.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-muted-foreground text-sm font-medium">{t('mySubjects')}</h3>
          <ul className="flex flex-col divide-y">
            {data.subjects.map(({ section, subject }) => {
              const sheet = canExams ? sheetFor(section.id, subject.id) : undefined;
              const subjectName = displayName(subject.nameBn, subject.nameEn, locale);
              const where = (action: string) =>
                t('rowAction', {
                  action,
                  subject: subjectName,
                  section: sectionText(section, locale),
                });
              return (
                <li
                  key={`${section.id}:${subject.id}`}
                  data-testid="teacher-subject"
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2"
                >
                  <span className="flex min-w-0 flex-[1_1_10rem] items-center gap-3">
                    <span className="bg-info-soft text-info flex size-9 shrink-0 items-center justify-center rounded-xl">
                      <BookOpenTextIcon aria-hidden className="size-4.5" />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm font-medium wrap-break-word">{subjectName}</span>
                      <span className="text-muted-foreground text-xs">
                        {sectionText(section, locale)}
                      </span>
                    </span>
                  </span>
                  <span className="ms-auto flex shrink-0 gap-2">
                    {sheet && (
                      <ButtonLink
                        href={sheetHref(sheet)}
                        size="sm"
                        data-testid="teacher-subject-marks"
                        aria-label={where(t('marks'))}
                      >
                        {t('marks')}
                      </ButtonLink>
                    )}
                    {canDiary && (
                      <ButtonLink
                        href={`/diary?section=${section.id}`}
                        size="sm"
                        variant="outline"
                        data-testid="teacher-subject-diary"
                        aria-label={where(t('diary'))}
                      >
                        {t('diary')}
                      </ButtonLink>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
