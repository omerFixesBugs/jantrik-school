'use client';

import {
  LESSON_MARKS,
  addMonths,
  formatCount,
  formatDayMonth,
  formatMonth,
  type ChildLessonEval,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useChildLessonEval, useGuardianLessonEvalOn } from './queries';
import {
  LessonLoadError,
  MarkCode,
  TotalsLine,
  subjectBookName,
  useMarkWords,
  useSubjectWord,
} from './text';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `/children/[id]/lesson-eval`: the month per subject (marks by day, totals) and the year. */
export function ChildLessonEvalView({ childId }: { childId: string }) {
  const t = useTranslations('lessonEval.guardian');
  const tCommon = useTranslations('lessonEval.common');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('month');
  const month = raw && MONTH_RE.test(raw) ? raw : undefined;
  const on = useGuardianLessonEvalOn();
  const q = useChildLessonEval(childId, month, on === true);
  if (on === undefined) return null;
  return (
    <div className="flex flex-col gap-4" data-testid="child-lesson">
      <Link
        href="/dashboard"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>
      {!on ? (
        <p
          className="bg-card rounded-card border px-6 py-10 text-center"
          data-testid="child-lesson-unavailable"
        >
          {tCommon('unavailable')}
        </p>
      ) : q.isPending ? (
        <Skeleton className="h-96" />
      ) : q.isError ? (
        <LessonLoadError onRetry={() => void q.refetch()} />
      ) : (
        <ChildMonth
          report={q.data}
          onMonth={(m) =>
            router.replace(m === q.data.today.slice(0, 7) ? pathname : `${pathname}?month=${m}`, {
              scroll: false,
            })
          }
          title={t('title')}
        />
      )}
    </div>
  );
}

function ChildMonth({
  report,
  onMonth,
  title,
}: {
  report: ChildLessonEval;
  onMonth: (month: string) => void;
  title: string;
}) {
  const t = useTranslations('lessonEval.guardian');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const subjectWord = useSubjectWord();
  const { word } = useMarkWords();
  const thisMonth = report.today.slice(0, 7);
  const prev = addMonths(report.month, -1);
  const next = addMonths(report.month, 1);
  const subject = subjectWord({ inText: true });
  return (
    <section className="flex flex-col gap-4" aria-labelledby="child-lesson-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="child-lesson-title" className="text-lg font-semibold">
          {title}
        </h2>
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label={formatMonth(report.month, locale)}
        >
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={tCommon('prevMonth')}
            disabled={!report.year || prev < report.year.start.slice(0, 7)}
            onClick={() => onMonth(prev)}
          >
            <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
          </Button>
          <span className="min-w-32 px-2 text-center font-medium" aria-live="polite">
            {formatMonth(report.month, locale)}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={tCommon('nextMonth')}
            disabled={report.month >= thisMonth}
            onClick={() => onMonth(next)}
          >
            <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
          </Button>
        </div>
      </div>
      {report.subjects.length === 0 ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">{t('noData')}</p>
      ) : (
        <>
          <div className="bg-card rounded-card flex flex-col gap-2 border p-4">
            <h3 className="text-sm font-semibold">{t('monthSummary', { subject })}</h3>
            <TotalsLine totals={report.monthTotals} testId="child-lesson-month-totals" />
          </div>
          <ul className="grid gap-3 lg:grid-cols-2" data-testid="child-lesson-subjects">
            {report.subjects.map((x) => (
              <li
                key={`${x.subject.id}:${x.book?.id ?? '-'}`}
                data-slot="card"
                className="bg-card rounded-card flex flex-col gap-3 border p-4"
                data-testid="child-lesson-subject"
              >
                <h3 className="font-semibold">
                  {subjectBookName(x.subject, x.book, locale)}
                  {(x.book?.nameAr ?? x.subject.nameAr) && (
                    <span lang="ar" dir="rtl" className="text-muted-foreground ms-2 font-normal">
                      {x.book?.nameAr ?? x.subject.nameAr}
                    </span>
                  )}
                </h3>
                {x.marks.length === 0 ? (
                  <p className="text-muted-foreground text-sm">{t('noMarksThisMonth')}</p>
                ) : (
                  <>
                    <TotalsLine totals={x.month} />
                    <div className="flex flex-col gap-1">
                      <h4 className="text-muted-foreground text-xs font-medium">{t('byDate')}</h4>
                      <ul className="flex flex-wrap gap-1.5">
                        {x.marks.map((m) => (
                          <li
                            key={m.date}
                            className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs"
                            title={t('markOn', {
                              date: formatDayMonth(m.date, locale),
                              mark: word(m.mark),
                            })}
                          >
                            <span className="font-numeric">{formatDayMonth(m.date, locale)}</span>
                            <MarkCode mark={m.mark} className="h-6 min-w-6" />
                            <span className="sr-only">{word(m.mark)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </>
                )}
                <p className="text-muted-foreground text-xs">
                  {tCommon('thisYear')}:{' '}
                  {LESSON_MARKS.map((k) =>
                    tCommon('totalsLine', { mark: word(k), count: formatCount(x.year[k], locale) }),
                  ).join(' · ')}
                </p>
              </li>
            ))}
          </ul>
          <div className="bg-card rounded-card flex flex-col gap-2 border p-4">
            <h3 className="text-sm font-semibold">{t('yearSummary', { subject })}</h3>
            <TotalsLine totals={report.yearTotals} testId="child-lesson-year-totals" />
          </div>
        </>
      )}
    </section>
  );
}
