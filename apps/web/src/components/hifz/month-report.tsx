'use client';

import {
  HIFZ_LESSON_KINDS,
  HIFZ_QUALITIES,
  addMonths,
  formatCount,
  formatDate,
  formatIdentifier,
  formatMonth,
  hifzWeekEnd,
  type HifzKindTotals,
  type HifzMonthDay,
  type HifzMonthLesson,
  type HifzMonthReport,
  type HifzShabinaView,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import {
  PrintFacts,
  PrintInstituteHeader,
  PrintedOn,
  SignatureLines,
  personName,
  useHijri,
} from './print-kit';
import { isGuardianViewOff, useHifzMonth } from './queries';
import { HifzLoadError, useSpanText } from './text';

/**
 * The monthly Hifz report (HR-7, HR-8): the figures, the day-by-day table, the shabina weeks and
 * the remarks, on screen and on A4 portrait paper with the institute header and the ustad's and
 * the head's signature lines. Staff (the halaqa's ustad, OWNER/ADMIN) and, while the madrasa
 * shows it, the guardian (HR-12).
 */
export function MonthReportView({
  studentId,
  as,
  month,
  hrefFor,
  backHref,
}: {
  studentId: string;
  as: 'staff' | 'guardian';
  month?: string;
  /** The page of another month. */
  hrefFor: (month: string) => string;
  backHref: string;
}) {
  const t = useTranslations('hifz.month');
  const tCommon = useTranslations('hifz.common');
  const tGuardian = useTranslations('hifz.guardian');
  const locale = useLocale() as Locale;
  const q = useHifzMonth(studentId, as, month);
  const r = q.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={backHref}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {tCommon('back')}
        </Link>
        {r && (
          <div className="flex flex-wrap items-center gap-2">
            <nav className="flex shrink-0 items-center gap-1" aria-label={t('month')}>
              {r.month > r.firstMonth ? (
                <Link
                  href={hrefFor(addMonths(r.month, -1))}
                  className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
                  aria-label={t('prev')}
                >
                  <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
                </Link>
              ) : (
                <span className="size-11 shrink-0" aria-hidden />
              )}
              <span className="min-w-28 px-2 text-center text-sm font-medium">
                {formatMonth(r.month, locale)}
              </span>
              {r.month < r.today.slice(0, 7) ? (
                <Link
                  href={hrefFor(addMonths(r.month, 1))}
                  className="hover:bg-muted inline-flex size-11 shrink-0 items-center justify-center rounded-md border"
                  aria-label={t('next')}
                >
                  <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
                </Link>
              ) : (
                <span className="size-11 shrink-0" aria-hidden />
              )}
            </nav>
            <Button
              onClick={() => window.print()}
              className="min-h-11"
              data-testid="hifz-month-print"
            >
              <PrinterIcon aria-hidden />
              {t('print')}
            </Button>
          </div>
        )}
      </div>
      {isGuardianViewOff(q.error) ? (
        <p
          className="bg-card rounded-card border px-6 py-10 text-center"
          data-testid="child-hifz-unavailable"
        >
          {tGuardian('viewOff')}
        </p>
      ) : q.isError ? (
        <HifzLoadError onRetry={() => void q.refetch()} />
      ) : !r ? (
        <Skeleton className="h-96" />
      ) : (
        <MonthArticle report={r} locale={locale} />
      )}
    </div>
  );
}

function MonthArticle({ report: r, locale }: { report: HifzMonthReport; locale: Locale }) {
  const t = useTranslations('hifz.month');
  const tCommon = useTranslations('hifz.common');
  const span = useSpanText();
  const hijri = useHijri();
  const f = (n: number) => formatCount(n, locale);
  const s = r.summary;
  const name = displayName(r.student.nameBn, r.student.nameEn, locale);
  const halaqa = r.section
    ? `${displayName(r.section.classLevel.nameBn, r.section.classLevel.nameEn, locale)}, ${r.section.name}`
    : t('noHalaqa');
  const hijriMonth = hijri.month(r.month);
  const headTitle =
    (locale === 'bn' ? r.print.institute.headTitleBn : r.print.institute.headTitleEn) ?? t('head');
  const tiles: { term: string; value: string; hint?: string; testId?: string }[] = [
    {
      term: t('daysPresent'),
      value: s.daysPresent === null ? '—' : t('days', { count: f(s.daysPresent) }),
      hint:
        s.attendance === null
          ? t('attendanceOff')
          : t('attendanceDetail', {
              absent: f(s.attendance.absent),
              late: f(s.attendance.late),
              leave: f(s.attendance.leave),
            }),
      testId: 'hifz-month-present',
    },
    {
      term: t('sabaqDays'),
      value: t('days', { count: f(s.sabaqDays) }),
      hint: `${t('lessonDays')}: ${f(s.lessonDays)} · ${t('tilawatDays')}: ${f(s.tilawatDays)}`,
      testId: 'hifz-month-sabaq-days',
    },
    { term: t('sabaqPages'), value: f(s.sabaqPages) },
    { term: tCommon('mistakes'), value: f(s.total.mistakes), testId: 'hifz-month-mistakes' },
    { term: tCommon('stumbles'), value: f(s.total.stumbles) },
    {
      term: tCommon('lokma'),
      value: f(s.total.lokma),
      ...(s.total.lokmaNotRecorded > 0
        ? { hint: t('lokmaNotRecorded', { count: f(s.total.lokmaNotRecorded) }) }
        : {}),
      testId: 'hifz-month-lokma',
    },
    {
      term: t('memorized'),
      value: t('memorizedValue', { now: f(r.memorized.now), inMonth: f(r.memorized.inMonth) }),
    },
    {
      term: t('lastSabaq'),
      value: s.lastSabaq ? span(s.lastSabaq) : t('noSabaq'),
      ...(s.lastSabaq ? { hint: formatDate(s.lastSabaq.date, locale) } : {}),
    },
  ];
  const remarks = r.days.filter((d) => d.tilawat?.remark);
  return (
    <article
      className="hifz-print hifz-portrait print-area bg-card rounded-card flex flex-col gap-4 border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none"
      data-testid="hifz-month-report"
    >
      <PrintInstituteHeader header={r.print} title={t('title')}>
        <PrintFacts
          facts={[
            { term: t('student'), value: name },
            ...(r.student.roll !== null
              ? [{ term: tCommon('roll'), value: formatIdentifier(r.student.roll) }]
              : []),
            { term: tCommon('halaqa'), value: halaqa },
            {
              term: t('month'),
              value: (
                <span data-testid="hifz-month-month">
                  {formatMonth(r.month, locale)}
                  {hijriMonth && <span data-testid="hifz-month-hijri"> · {hijriMonth}</span>}
                </span>
              ),
            },
          ]}
        />
      </PrintInstituteHeader>

      <dl className="hifz-print-keep grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((x) => (
          <div
            key={x.term}
            className="bg-canvas flex min-w-0 flex-col gap-0.5 rounded-xl border p-3 print:bg-transparent print:p-1.5"
            data-testid={x.testId}
          >
            <dt className="text-muted-foreground text-xs print:text-black">{x.term}</dt>
            <dd className="font-numeric text-lg font-semibold break-words">{x.value}</dd>
            {x.hint && <dd className="text-muted-foreground text-xs print:text-black">{x.hint}</dd>}
          </div>
        ))}
      </dl>

      <section className="hifz-print-keep flex flex-col gap-2" aria-labelledby="hm-kind">
        <h2 id="hm-kind" className="font-semibold">
          {t('byKindTitle')}
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-80 border-collapse text-sm">
            <thead>
              <tr className="text-muted-foreground text-xs print:text-black">
                <th scope="col" className="border px-2 py-1 text-start">
                  {t('colKind')}
                </th>
                <th scope="col" className="border px-2 py-1">
                  {t('colLessons')}
                </th>
                <th scope="col" className="border px-2 py-1">
                  {tCommon('mistakes')}
                </th>
                <th scope="col" className="border px-2 py-1">
                  {tCommon('stumbles')}
                </th>
                <th scope="col" className="border px-2 py-1">
                  {tCommon('lokma')}
                </th>
              </tr>
            </thead>
            <tbody className="font-numeric">
              {[
                ...HIFZ_LESSON_KINDS.map((k) => [tCommon(`kind.${k}`), s.byKind[k]] as const),
                [t('total'), s.total] as const,
              ].map(([label, x], i) => (
                <tr key={label} className={cn(i === HIFZ_LESSON_KINDS.length && 'font-semibold')}>
                  <th scope="row" className="border px-2 py-1 text-start font-medium">
                    {label}
                  </th>
                  <td className="border px-2 py-1 text-center">{f(x.lessons)}</td>
                  <td className="border px-2 py-1 text-center">{f(x.mistakes)}</td>
                  <td className="border px-2 py-1 text-center">{f(x.stumbles)}</td>
                  <td className="border px-2 py-1 text-center">{lokmaCell(x, f)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.total.lokmaNotRecorded > 0 && s.total.lokmaNotRecorded < s.total.lessons && (
          <p className="text-muted-foreground text-xs print:text-black">{t('lokmaStar')}</p>
        )}
        <p className="text-muted-foreground text-xs print:text-black">
          {t('qualities')}:{' '}
          {HIFZ_QUALITIES.map((q) => `${tCommon(`quality.${q}`)} ${f(s.qualities[q])}`).join(' · ')}
        </p>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="hm-days">
        <h2 id="hm-days" className="font-semibold">
          {t('daysTitle')}
        </h2>
        {r.days.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noDays')}</p>
        ) : (
          <div className="overflow-x-auto print:overflow-visible">
            <table
              className="w-full min-w-[40rem] border-collapse text-xs"
              data-testid="hifz-month-days"
            >
              <thead>
                <tr className="text-muted-foreground print:text-black">
                  <th scope="col" className="border px-1.5 py-1 text-start">
                    {t('colDate')}
                  </th>
                  {HIFZ_LESSON_KINDS.map((k) => (
                    <th key={k} scope="col" className="border px-1.5 py-1 text-start">
                      {tCommon(`kind.${k}`)}
                    </th>
                  ))}
                  <th scope="col" className="border px-1.5 py-1 text-start">
                    {tCommon('tilawat')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.days.map((d) => (
                  <DayRow key={d.date} day={d} locale={locale} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="hifz-print-keep flex flex-col gap-2" aria-labelledby="hm-shabina">
        <div className="flex flex-col">
          <h2 id="hm-shabina" className="font-semibold">
            {t('shabinaTitle')}
          </h2>
          <p className="text-muted-foreground text-xs print:text-black">{t('shabinaHint')}</p>
        </div>
        {r.shabina.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('shabinaNone')}</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] border-collapse text-xs">
                <thead>
                  <tr className="text-muted-foreground print:text-black">
                    <th scope="col" className="border px-1.5 py-1 text-start">
                      {t('colWeek')}
                    </th>
                    <th scope="col" className="border px-1.5 py-1">
                      {tCommon('parasSetShort')}
                    </th>
                    <th scope="col" className="border px-1.5 py-1">
                      {tCommon('parasRecitedShort')}
                    </th>
                    <th scope="col" className="border px-1.5 py-1">
                      {tCommon('lokma')}
                    </th>
                    <th scope="col" className="border px-1.5 py-1">
                      {tCommon('mistakes')}
                    </th>
                    <th scope="col" className="border px-1.5 py-1 text-start">
                      {tCommon('remark')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {r.shabina.map((w) => (
                    <ShabinaRow key={w.id} week={w} locale={locale} />
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm" data-testid="hifz-month-shabina">
              {t('shabinaSummary', {
                weeks: f(s.shabina.weeks),
                set: f(s.shabina.parasSet),
                recited: f(s.shabina.parasRecited),
                lokma: f(s.shabina.lokma),
                mistakes: f(s.shabina.mistakes),
              })}
            </p>
          </>
        )}
      </section>

      {remarks.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="hm-remarks">
          <h2 id="hm-remarks" className="font-semibold">
            {t('remarksTitle')}
          </h2>
          <ul className="flex flex-col gap-1 text-sm">
            {remarks.map((d) => (
              <li key={d.date} className="flex gap-2">
                <span className="text-muted-foreground w-24 shrink-0 print:text-black">
                  {formatDate(d.date, locale)}
                </span>
                <span className="min-w-0 break-words">{d.tilawat!.remark}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <SignatureLines
        className="hidden print:grid"
        lines={[
          { role: t('ustad'), name: personName(r.print.ustad, locale) },
          { role: headTitle, name: null },
        ]}
      />
      <div className="hidden print:block">
        <PrintedOn date={r.today} />
      </div>
    </article>
  );
}

/** Lokma over the lessons where it was recorded ("৭*": some were not, the note says how many). */
function lokmaCell(x: HifzKindTotals, f: (n: number) => string): string {
  if (x.lessons > 0 && x.lokmaNotRecorded === x.lessons) return '—';
  return x.lokmaNotRecorded > 0 ? `${f(x.lokma)}*` : f(x.lokma);
}

function DayRow({ day, locale }: { day: HifzMonthDay; locale: Locale }) {
  const tCommon = useTranslations('hifz.common');
  const span = useSpanText();
  const f = (n: number) => formatCount(n, locale);
  const lesson = (l: HifzMonthLesson | undefined) =>
    l ? (
      <>
        <span className="block">{span(l)}</span>
        <span className="text-muted-foreground block print:text-black">
          {tCommon(`quality.${l.quality}`)} ·{' '}
          {tCommon('countsWithLokma', {
            mistakes: f(l.mistakes),
            stumbles: f(l.stumbles),
            lokma: l.lokma === null ? '—' : f(l.lokma),
          })}
        </span>
      </>
    ) : null;
  const t = day.tilawat;
  return (
    <tr className="align-top">
      <th scope="row" className="border px-1.5 py-1 text-start font-medium whitespace-nowrap">
        {formatDate(day.date, locale)}
      </th>
      {HIFZ_LESSON_KINDS.map((k) => (
        <td key={k} className="border px-1.5 py-1">
          {lesson(day.lessons[k])}
        </td>
      ))}
      <td className="border px-1.5 py-1">
        {t && t.paraFrom !== null && t.paraTo !== null
          ? span({ paraFrom: t.paraFrom, pageFrom: t.pageFrom, paraTo: t.paraTo, pageTo: t.pageTo })
          : null}
      </td>
    </tr>
  );
}

function ShabinaRow({ week: w, locale }: { week: HifzShabinaView; locale: Locale }) {
  const tCommon = useTranslations('hifz.common');
  const f = (n: number) => formatCount(n, locale);
  return (
    <tr className="align-top">
      <th scope="row" className="border px-1.5 py-1 text-start font-medium whitespace-nowrap">
        {tCommon('dateRange', {
          from: formatDate(w.weekStart, locale),
          to: formatDate(hifzWeekEnd(w.weekStart), locale),
        })}
      </th>
      <td className="font-numeric border px-1.5 py-1 text-center">{f(w.parasSet)}</td>
      <td className="font-numeric border px-1.5 py-1 text-center">{f(w.parasRecited)}</td>
      <td className="font-numeric border px-1.5 py-1 text-center">{f(w.lokma)}</td>
      <td className="font-numeric border px-1.5 py-1 text-center">{f(w.mistakes)}</td>
      <td className="border px-1.5 py-1 break-words">{w.remark}</td>
    </tr>
  );
}
