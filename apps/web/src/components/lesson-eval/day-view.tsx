'use client';

import {
  LESSON_MARKS,
  addDays,
  formatDate,
  formatIdentifier,
  type IsoDate,
  type LessonMark,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useHijri } from '@/lib/hooks';
import type { LessonSheetController } from '@/lib/lesson-eval/sheet-controller';
import { cn } from '@/lib/utils';
import { studentName, useClosedReason } from './sheet-kit';
import { MARK_TONE, useMarkWords } from './text';

/**
 * One day on a phone (390 px): a row per student by roll, the four marks as 44 px buttons with
 * their words (tapping the chosen one clears it). Days move one at a time, never past today.
 */
export function DayView({
  controller,
  date,
  onDate,
}: {
  controller: LessonSheetController;
  date: IsoDate;
  /** Another day (it may be in another month: the page loads that month). */
  onDate: (date: IsoDate) => void;
}) {
  const t = useTranslations('lessonEval.sheet');
  const locale = useLocale() as Locale;
  const hijriOf = useHijri();
  const { word } = useMarkWords();
  const closedReason = useClosedReason();
  const sheet = controller.sheet;
  const prev = addDays(date, -1);
  const next = addDays(date, 1);
  const hijri = hijriOf(date);
  const closed = closedReason(controller, date);
  const writable = controller.canWrite(date);
  return (
    <div className="flex flex-col gap-3" data-testid="lesson-day">
      <nav className="flex items-center justify-between gap-2" aria-label={t('dayNav')}>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={t('prevDay')}
          disabled={prev < sheet.year.start}
          onClick={() => onDate(prev)}
          data-testid="lesson-prev-day"
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <p className="flex min-w-0 flex-col items-center text-center" aria-live="polite">
          <span className="font-semibold" data-testid="lesson-day-date">
            {date === sheet.today ? `${t('today')} · ` : ''}
            {formatDate(date, locale, 'full')}
          </span>
          {hijri && <span className="text-muted-foreground text-xs">{hijri}</span>}
        </p>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={t('nextDay')}
          disabled={next > sheet.today}
          onClick={() => onDate(next)}
          data-testid="lesson-next-day"
        >
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </Button>
      </nav>
      {closed && (
        <p className="bg-muted rounded-xl px-4 py-3 text-sm" role="status">
          {closed}
        </p>
      )}
      <ul className="flex flex-col gap-2" data-testid="lesson-day-students">
        {sheet.students.map((s) => {
          const c = controller.cell(s.id, date);
          const name = studentName(s, locale);
          const choose = (m: LessonMark) => controller.set(s.id, date, c.mark === m ? null : m);
          return (
            <li
              key={s.id}
              data-slot="card"
              className="bg-card rounded-card flex flex-col gap-2 border p-3"
              data-testid="lesson-day-row"
              data-student-id={s.id}
            >
              <div className="flex items-baseline gap-2">
                {s.roll !== null && (
                  <span className="text-muted-foreground font-numeric text-sm">
                    {formatIdentifier(s.roll)}
                  </span>
                )}
                <span className="min-w-0 flex-1 font-medium break-words">{name}</span>
                {c.status.kind !== 'idle' && (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-xs',
                      c.status.kind === 'conflict' || c.status.kind === 'error'
                        ? 'bg-destructive-soft text-destructive'
                        : 'bg-warning-soft text-warning',
                    )}
                    data-testid="lesson-day-status"
                  >
                    {t(`status.${c.status.kind}`)}
                  </span>
                )}
              </div>
              <div role="group" aria-label={name} className="grid grid-cols-4 gap-1.5">
                {LESSON_MARKS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={c.mark === m}
                    disabled={!writable}
                    onClick={() => choose(m)}
                    className={cn(
                      'flex min-h-11 min-w-0 items-center justify-center rounded-md border px-1 text-center text-sm leading-tight font-medium break-words',
                      'focus-visible:ring-ring outline-none focus-visible:ring-3',
                      'disabled:cursor-not-allowed disabled:opacity-60',
                      c.mark === m ? MARK_TONE[m] : 'bg-card hover:border-primary/40',
                      c.mark === m && 'border-2',
                    )}
                    data-testid={`lesson-day-${m}`}
                  >
                    {word(m)}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
