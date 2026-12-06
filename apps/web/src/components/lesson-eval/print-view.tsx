'use client';

import {
  LESSON_MARKS,
  formatCount,
  formatIdentifier,
  formatDate,
  formatHijriMonthSpan,
  formatMonth,
  isoWeekday,
  lessonMarkTotals,
  type IsoDate,
  type LessonEvalSheet,
  type LessonMark,
  type MeContext,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { NO_BOOK, useLessonSheet, type SheetParams } from './queries';
import { studentName } from './sheet-kit';
import {
  LessonLoadError,
  MarkCode,
  MarkLegend,
  useBookWord,
  useMarkWords,
  useSubjectWord,
} from './text';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/lesson-eval/print?sectionId&subjectId[&bookId]&month`: the sheet as the paper register. */
export function LessonEvalPrint() {
  const t = useTranslations('lessonEval.common');
  const params = useSearchParams();
  const sectionId = params.get('sectionId') ?? '';
  const subjectId = params.get('subjectId') ?? '';
  const bookId = params.get('bookId');
  const month = params.get('month') ?? '';
  const valid =
    UUID_RE.test(sectionId) &&
    UUID_RE.test(subjectId) &&
    (bookId === null || UUID_RE.test(bookId)) &&
    MONTH_RE.test(month);
  const p: SheetParams | null = valid ? { sectionId, subjectId, bookId, month } : null;
  const q = useLessonSheet(p);
  if (!p) {
    return (
      <Link href="/lesson-eval" className="text-link inline-flex min-h-11 items-center">
        {t('back')}
      </Link>
    );
  }
  if (q.isError) return <LessonLoadError onRetry={() => void q.refetch()} />;
  if (q.isPending) return <Skeleton className="rounded-card h-96" />;
  return <PrintSheet sheet={q.data} p={p} />;
}

function PrintSheet({ sheet, p }: { sheet: LessonEvalSheet; p: SheetParams }) {
  const t = useTranslations('lessonEval.print');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const subjectWord = useSubjectWord();
  const bookWord = useBookWord();
  const { word } = useMarkWords();
  const { data: context } = useMeContext();
  // An older API's context has no calendar: no Hijri line then.
  const calendar = (context as Partial<MeContext> | undefined)?.calendar;
  const hijri = calendar?.showHijri
    ? formatHijriMonthSpan(sheet.month, calendar.hijriAdjustDays, locale)
    : null;
  const f = (n: number) => formatCount(n, locale);
  const weekdayNames = tCommon('weekdays').split(',');
  const weekdayShort = (d: IsoDate) => weekdayNames[(isoWeekday(d) + 1) % 7]!;
  const marks = new Map<string, LessonMark>();
  for (const e of sheet.entries) if (e.mark) marks.set(`${e.studentId}:${e.date}`, e.mark);
  const i = sheet.institute;
  const instituteName =
    (locale === 'bn' ? (i.nameBn ?? i.nameEn) : (i.nameEn ?? i.nameBn)) ?? i.name;
  const headTitle = (locale === 'bn' ? i.headTitleBn : i.headTitleEn) ?? t('head');
  const teacher = sheet.classTeacher
    ? locale === 'bn'
      ? (sheet.classTeacher.nameBn ?? sheet.classTeacher.name)
      : sheet.classTeacher.name
    : null;
  const back = `/lesson-eval?${new URLSearchParams({
    section: p.sectionId,
    subject: p.subjectId,
    book: p.bookId ?? NO_BOOK,
    month: p.month,
    view: 'month',
  })}`;
  const facts = [
    {
      term: label('class_level', 'Class'),
      value: displayName(sheet.section.classLevel.nameBn, sheet.section.classLevel.nameEn, locale),
    },
    { term: label('section', 'Section'), value: sheet.section.name },
    {
      term: subjectWord(),
      value: displayName(sheet.subject.nameBn, sheet.subject.nameEn, locale),
      ar: sheet.subject.nameAr,
    },
    ...(sheet.book
      ? [
          {
            term: bookWord(),
            value: displayName(sheet.book.nameBn, sheet.book.nameEn, locale),
            ar: sheet.book.nameAr,
          },
        ]
      : sheet.readOnly === 'BOOK_REQUIRED'
        ? [
            {
              term: bookWord(),
              value: tCommon('noBookEarlier', { book: bookWord({ inText: true }) }),
            },
          ]
        : []),
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={back}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('backToSheet')}
        </Link>
        <Button onClick={() => window.print()} data-testid="lesson-print-button">
          <PrinterIcon aria-hidden />
          {t('printButton')}
        </Button>
      </div>
      <article
        className="lesson-eval-print print-area bg-card flex flex-col gap-3 rounded-xl border p-6 shadow-xs print:rounded-none print:border-0 print:p-0 print:shadow-none"
        data-testid="lesson-print"
      >
        <header className="flex flex-col items-center gap-1 text-center">
          <p className="text-xl font-semibold" data-testid="lesson-print-institute">
            {instituteName}
          </p>
          <h1 className="text-lg font-semibold">{t('title')}</h1>
          <dl className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm">
            {facts.map((x) => (
              <div key={x.term} className="flex gap-1">
                <dt className="text-muted-foreground">{x.term}:</dt>
                <dd className="font-medium">
                  {x.value}
                  {x.ar ? (
                    <span lang="ar" dir="rtl" className="ms-1">
                      ({x.ar})
                    </span>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-sm" data-testid="lesson-print-month">
            {t('monthLine', { month: formatMonth(sheet.month, locale) })}
            {hijri && <span data-testid="lesson-print-hijri"> · {hijri}</span>}
          </p>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="lesson-print-table w-max min-w-full border-collapse text-xs">
            <thead>
              <tr>
                <th rowSpan={2} scope="col" className="lp-roll border px-1 py-1">
                  {t('colRoll')}
                </th>
                <th rowSpan={2} scope="col" className="lp-name border px-2 py-1 text-left">
                  {t('colName')}
                </th>
                {sheet.dates.map((d) => (
                  <th key={d} rowSpan={2} scope="col" className="lp-day border px-0.5 py-0.5">
                    <span className="font-numeric block">{f(Number(d.slice(8)))}</span>
                    <span className="lp-weekday block font-normal">{weekdayShort(d)}</span>
                  </th>
                ))}
                <th colSpan={4} scope="colgroup" className="border px-1 py-0.5">
                  {tCommon('thisMonth')}
                </th>
                <th colSpan={4} scope="colgroup" className="border px-1 py-0.5">
                  {tCommon('thisYear')}
                </th>
              </tr>
              <tr>
                {[0, 1].map((g) =>
                  LESSON_MARKS.map((m) => (
                    <th key={`${g}${m}`} scope="col" className="lp-total border px-0.5 py-0.5">
                      <span aria-hidden>
                        <MarkCode mark={m} className="lesson-code h-5 min-w-5 border-0" />
                      </span>
                      <span className="sr-only">{word(m)}</span>
                    </th>
                  )),
                )}
              </tr>
            </thead>
            <tbody>
              {sheet.students.map((s) => {
                const month = lessonMarkTotals(
                  sheet.dates.map((d) => marks.get(`${s.id}:${d}`) ?? null),
                );
                const year = sheet.yearTotals[s.id] ?? month;
                return (
                  <tr key={s.id} data-testid="lesson-print-row">
                    <td className="lp-roll font-numeric border px-1 text-center">
                      {s.roll !== null ? formatIdentifier(s.roll) : ''}
                    </td>
                    <td className="lp-name border px-2 py-0.5">{studentName(s, locale)}</td>
                    {sheet.dates.map((d) => {
                      const mark = marks.get(`${s.id}:${d}`);
                      return (
                        <td key={d} className="lp-day border p-0 text-center">
                          {mark ? (
                            <MarkCode mark={mark} className="lesson-code h-5 min-w-5 border-0" />
                          ) : null}
                        </td>
                      );
                    })}
                    {[month, year].map((totals, g) =>
                      LESSON_MARKS.map((m) => (
                        <td
                          key={`${g}${m}`}
                          className="lp-total font-numeric border px-0.5 text-center"
                        >
                          {f(totals[m])}
                        </td>
                      )),
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <MarkLegend className="lesson-print-legend" />

        <div className="lesson-print-signatures mt-10 grid grid-cols-2 gap-16 text-sm">
          {[
            { role: t('classTeacher'), name: teacher },
            { role: headTitle, name: null },
          ].map((x) => (
            <div
              key={x.role}
              className="flex flex-col items-center gap-0.5 border-t border-current pt-1 text-center"
              data-testid="lesson-print-signature"
            >
              <span className="font-medium">{x.role}</span>
              {x.name && <span>{x.name}</span>}
              <span className="text-muted-foreground text-xs">{t('signature')}</span>
            </div>
          ))}
        </div>
        <p className="text-muted-foreground text-right text-xs">
          {t('printedOn', { date: formatDate(sheet.today, locale) })}
        </p>
      </article>
    </div>
  );
}
