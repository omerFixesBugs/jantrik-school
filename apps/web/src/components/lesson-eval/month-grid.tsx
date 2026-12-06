'use client';

import {
  LESSON_MARKS,
  formatCount,
  formatIdentifier,
  formatDate,
  isoWeekday,
  type IsoDate,
  type LessonMark,
} from '@jantrik/shared';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { CheckIcon, EraserIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import type { Locale } from '@/i18n/config';
import type { CellState, LessonSheetController } from '@/lib/lesson-eval/sheet-controller';
import { cn } from '@/lib/utils';
import { MARK_TONE, MarkCode, useMarkWords } from './text';
import { studentName } from './sheet-kit';

interface CellPayload {
  studentId: string;
  date: IsoDate;
}

/** A cell's work as a ring or a dot (and in words for screen readers). */
export const CELL_STATUS_STYLE: Record<CellState['status']['kind'], string> = {
  idle: '',
  draft: 'ring-2 ring-warning/60 ring-offset-1 ring-offset-card',
  sending: 'opacity-60',
  retrying: 'ring-2 ring-warning ring-offset-1 ring-offset-card',
  conflict: 'ring-2 ring-destructive ring-offset-1 ring-offset-card',
  error: 'ring-2 ring-destructive ring-offset-1 ring-offset-card',
  // Never on the grid (not on this sheet): the problems list shows it.
  gone: '',
};

/**
 * The month grid (desk, ≥ 1024 px): students by roll down, the month's days across, today
 * marked, days still to come shaded and closed; each open cell opens one shared menu of the four
 * marks and clear. Totals per student for the month or the year.
 */
export function MonthGrid({ controller }: { controller: LessonSheetController }) {
  const t = useTranslations('lessonEval.sheet');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const { word, short } = useMarkWords();
  const [handle] = useState(() => MenuPrimitive.createHandle<CellPayload>());
  const [totalsOf, setTotalsOf] = useState<'month' | 'year'>('month');
  const sheet = controller.sheet;
  const weekdayNames = tCommon('weekdays').split(',');
  const weekdayShort = (d: IsoDate) => weekdayNames[(isoWeekday(d) + 1) % 7]!;
  const f = (n: number) => formatCount(n, locale);

  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        value={totalsOf}
        onChange={setTotalsOf}
        label={t('totalsFor')}
        options={[
          { value: 'month', label: tCommon('thisMonth') },
          { value: 'year', label: tCommon('thisYear') },
        ]}
        className="self-end"
        testId="lesson-totals-of"
      />
      <div
        // relative: the headers' screen-reader labels stay inside the scrolling box.
        className="bg-card relative overflow-x-auto rounded-xl border shadow-xs"
        data-testid="lesson-grid"
      >
        <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th
                scope="col"
                className="bg-card sticky left-0 z-10 min-w-48 border-r border-b px-3 py-2 text-left font-medium"
              >
                {t('colName')}
              </th>
              {sheet.dates.map((d) => (
                <th
                  key={d}
                  scope="col"
                  className={cn(
                    'w-8 min-w-8 border-b px-0.5 py-1 text-center font-normal',
                    d === sheet.today && 'bg-primary-soft text-primary-ink',
                    d > sheet.today && 'text-muted-foreground',
                  )}
                  aria-current={d === sheet.today ? 'date' : undefined}
                >
                  <span className="font-numeric block font-medium">
                    {formatCount(Number(d.slice(8)), locale)}
                  </span>
                  <span className="block text-[0.7rem] leading-tight">{weekdayShort(d)}</span>
                </th>
              ))}
              {LESSON_MARKS.map((m) => (
                <th
                  key={m}
                  scope="col"
                  title={word(m)}
                  className="w-10 min-w-10 border-b border-l px-1 py-1 text-center font-medium"
                >
                  <MarkCode mark={m} className="h-6 min-w-6" />
                  <span className="sr-only">
                    {word(m)} ({totalsOf === 'month' ? tCommon('thisMonth') : tCommon('thisYear')})
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.students.map((s) => {
              const name = studentName(s, locale);
              const totals =
                totalsOf === 'month' ? controller.monthTotals(s.id) : controller.yearTotals(s.id);
              return (
                <tr key={s.id} className="group" data-testid="lesson-grid-row">
                  <th
                    scope="row"
                    className="bg-card group-hover:bg-muted sticky left-0 z-10 w-56 max-w-56 min-w-56 border-r border-b px-2 py-1 text-left font-normal"
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="text-muted-foreground font-numeric w-6 shrink-0 text-right text-xs">
                        {s.roll !== null ? formatIdentifier(s.roll) : ''}
                      </span>
                      <span className="line-clamp-2 min-w-0 leading-snug break-words">{name}</span>
                    </span>
                  </th>
                  {sheet.dates.map((d) => {
                    const c = controller.cell(s.id, d);
                    const open = controller.canWrite(d);
                    const label = t('cellLabel', {
                      name,
                      date: formatDate(d, locale),
                      mark: c.mark ? word(c.mark) : tCommon('notMarked'),
                    });
                    const status =
                      c.status.kind === 'idle' ? '' : `, ${t(`status.${c.status.kind}`)}`;
                    return (
                      <td
                        key={d}
                        className={cn(
                          'border-b p-0.5 text-center',
                          d === sheet.today && 'bg-primary-soft/40',
                          d > sheet.today && 'bg-muted/40',
                        )}
                      >
                        {open ? (
                          <MenuPrimitive.Trigger
                            handle={handle}
                            payload={{ studentId: s.id, date: d }}
                            aria-label={label + status}
                            title={label + status}
                            className={cn(
                              'hover:border-primary/50 focus-visible:ring-ring inline-flex size-7 items-center justify-center rounded border border-dashed outline-none focus-visible:ring-2',
                              c.mark && 'border-transparent',
                              CELL_STATUS_STYLE[c.status.kind],
                            )}
                            data-testid="lesson-cell"
                            data-date={d}
                            data-mark={c.mark ?? ''}
                          >
                            {c.mark ? <MarkCode mark={c.mark} /> : null}
                          </MenuPrimitive.Trigger>
                        ) : c.mark ? (
                          <MarkCode mark={c.mark} title={label} />
                        ) : (
                          <span className="sr-only">{label}</span>
                        )}
                      </td>
                    );
                  })}
                  {LESSON_MARKS.map((m) => (
                    <td
                      key={m}
                      className="font-numeric border-b border-l px-1 text-center"
                      data-testid={`lesson-total-${m}`}
                    >
                      {f(totals[m])}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <MenuPrimitive.Root handle={handle}>
        {({ payload }) => {
          if (!payload) return null;
          const c = controller.cell(payload.studentId, payload.date);
          const student = sheet.students.find((x) => x.id === payload.studentId);
          const choose = (mark: LessonMark | null) =>
            controller.set(payload.studentId, payload.date, mark);
          return (
            <DropdownMenuContent className="w-56" data-testid="lesson-cell-menu">
              <p className="text-muted-foreground px-2.5 py-1.5 text-xs">
                {t('chooseFor', {
                  name: student ? studentName(student, locale) : '',
                  date: formatDate(payload.date, locale),
                })}
              </p>
              {LESSON_MARKS.map((m) => (
                <DropdownMenuItem
                  key={m}
                  onClick={() => choose(m)}
                  data-testid={`lesson-menu-${m}`}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'inline-flex h-6 min-w-6 items-center justify-center rounded border px-0.5 text-xs font-semibold',
                      MARK_TONE[m],
                    )}
                  >
                    {/* The short form is shown beside its word: never colour alone. */}
                    {short(m)}
                  </span>
                  <span className="flex-1">{word(m)}</span>
                  {c.mark === m && <CheckIcon aria-hidden className="text-primary-ink" />}
                </DropdownMenuItem>
              ))}
              {c.mark && (
                <DropdownMenuItem onClick={() => choose(null)} data-testid="lesson-menu-clear">
                  <EraserIcon aria-hidden />
                  {t('clear')}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          );
        }}
      </MenuPrimitive.Root>
    </div>
  );
}
