'use client';

import {
  LESSON_EVAL_EDIT_DAYS,
  formatCount,
  formatDate,
  type IsoDate,
  type LessonEvalStudent,
} from '@jantrik/shared';
import { CloudOffIcon, SendIcon, TriangleAlertIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import type { LessonSheetController } from '@/lib/lesson-eval/sheet-controller';
import { useLabel } from '@/lib/hooks';
import { displayName, displayUserName } from '@/lib/names';
import { useMarkWords } from './text';

/** A student's name in the UI language, else their code. */
export const studentName = (s: LessonEvalStudent, locale: Locale): string =>
  displayName(s.nameBn, s.nameEn, locale) || s.studentCode;

/** Marks on this phone the server does not have yet, with a way to send them now. */
export function UnsentBanner({
  controller,
  unsent,
}: {
  controller: LessonSheetController;
  unsent: number;
}) {
  const t = useTranslations('lessonEval.sheet');
  const locale = useLocale() as Locale;
  if (unsent === 0) return null;
  return (
    <div
      className="border-warning/40 bg-warning-soft flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm"
      data-testid="lesson-unsent"
      role="status"
    >
      <CloudOffIcon aria-hidden className="text-warning size-5 shrink-0" />
      <span className="min-w-0 flex-1 font-medium">
        {t('unsent', { count: formatCount(unsent, locale) })}
      </span>
      <Button size="sm" variant="outline" onClick={() => void controller.retryAll()}>
        <SendIcon aria-hidden />
        {t('sendNow')}
      </Button>
    </div>
  );
}

const KNOWN_ERRORS = [
  'FUTURE_DATE',
  'OUTSIDE_YEAR',
  'EDIT_WINDOW_CLOSED',
  'NOT_ASSIGNED',
  'NOT_IN_SECTION',
  'SECTION_INACTIVE',
  'SUBJECT_INACTIVE',
  'BOOK_INACTIVE',
  'BOOK_REQUIRED',
] as const;

/**
 * Days someone else changed meanwhile (keep mine or keep theirs), changes the server refused
 * (shown with the reason), and marks kept for a student or day no longer on the sheet: each kept
 * on the phone until dropped. Nothing is lost silently.
 */
export function ProblemsList({ controller }: { controller: LessonSheetController }) {
  const t = useTranslations('lessonEval.sheet');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { word } = useMarkWords();
  const sheet = controller.sheet;
  const items = controller.problems();
  if (items.length === 0) return null;
  const markText = (m: Parameters<typeof word>[0] | null) => (m ? word(m) : tCommon('notMarked'));
  return (
    <section
      className="border-destructive/40 bg-destructive-soft flex flex-col gap-2 rounded-xl border px-4 py-3"
      aria-labelledby="lesson-problems"
      data-testid="lesson-problems"
    >
      <h3 id="lesson-problems" className="flex items-center gap-2 text-sm font-semibold">
        <TriangleAlertIcon aria-hidden className="text-destructive size-4" />
        {t('problemsTitle')}
      </h3>
      <ul className="flex flex-col divide-y">
        {items.map(({ studentId, date }) => {
          const c = controller.cell(studentId, date);
          const student = sheet.students.find((x) => x.id === studentId);
          const name = student
            ? studentName(student, locale)
            : t('goneStudent', { student: label('student', 'Student', { inText: true }) });
          const day = formatDate(date, locale);
          let body: string;
          if (c.status.kind === 'gone') {
            body = t('goneBody', { name, date: day });
          } else if (c.status.kind === 'conflict') {
            body = t('conflictBody', {
              name,
              date: day,
              mine: markText(c.mark),
              who: c.status.theirs ? displayUserName(c.status.theirs.savedBy, locale) : '—',
              theirs: markText(c.status.theirs?.mark ?? null),
            });
          } else {
            const error = c.status.kind === 'error' ? c.status.error : null;
            const code =
              error instanceof ApiError &&
              (KNOWN_ERRORS as readonly string[]).includes(error.code ?? '')
                ? (error.code as (typeof KNOWN_ERRORS)[number])
                : 'other';
            body = t('errorBody', { name, date: day, reason: t(`errors.${code}`) });
          }
          return (
            <li
              key={`${studentId}:${date}`}
              className="flex flex-wrap items-center gap-2 py-2 text-sm"
              data-testid="lesson-problem"
            >
              <span className="min-w-0 flex-1">{body}</span>
              {c.status.kind === 'conflict' ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void controller.keepMine(studentId, date)}
                  >
                    {t('keepMine')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => controller.keepTheirs(studentId, date)}
                  >
                    {t('keepTheirs')}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => controller.keepTheirs(studentId, date)}
                >
                  {t('discard')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Why a day cannot be marked (or null when it can). */
export function useClosedReason() {
  const t = useTranslations('lessonEval.sheet');
  const locale = useLocale() as Locale;
  return (controller: LessonSheetController, date: IsoDate): string | null => {
    const sheet = controller.sheet;
    if (controller.canWrite(date)) return null;
    if (date > sheet.today) return t('futureDay');
    if (date < sheet.year.start || date > sheet.year.end) return t('outsideYear');
    if (sheet.writable === null) return null; // the read-only notice says it once
    return t('closedDay', { days: formatCount(LESSON_EVAL_EDIT_DAYS, locale) });
  };
}
