'use client';

import {
  HIFZ_LESSON_KINDS,
  formatCount,
  formatDate,
  formatIdentifier,
  isoWeekday,
  type HifzLessonView,
  type HifzWeek,
  type HifzWeekStudent,
  type IsoDate,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { daySheetStudents, sheetDate } from '@/lib/hifz/print';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import {
  PrintFacts,
  PrintInstituteHeader,
  PrintedOn,
  SignatureLines,
  personName,
  useHijriText,
} from './print-kit';
import { useHifzWeek } from './queries';
import { HifzLoadError } from './text';

// The Hifz printouts (HR-9): a day's and a week's sheet for a halaqa, A4 landscape, students by
// roll, blank by default (the "blank Hifz form") or filled with what was saved, with the ustad's
// signature line. (verify against a real madrasa's register)

type Sheet = 'day' | 'week';

/** `/hifz/print/day?section&date[&filled=1]` and `/hifz/print/week?section&weekOf[&filled=1]`. */
export function HifzPrintSheet({ sheet }: { sheet: Sheet }) {
  const params = useSearchParams();
  const sectionId = params.get('section') ?? '';
  // A real calendar date or none (the server's today): a malformed one is never formatted.
  const date = sheetDate(params.get(sheet === 'day' ? 'date' : 'weekOf'));
  const q = useHifzWeek(sectionId, date);
  if (q.isError) return <HifzLoadError onRetry={() => void q.refetch()} />;
  if (q.isPending) return <Skeleton className="h-96" />;
  const day = date ?? q.data.today;
  return (
    <PrintFrame sheet={sheet} week={q.data} date={day} filled={params.get('filled') === '1'}>
      {sheet === 'day' ? (
        <DayTable week={q.data} date={day} filled={params.get('filled') === '1'} />
      ) : (
        <WeekTable week={q.data} filled={params.get('filled') === '1'} />
      )}
    </PrintFrame>
  );
}

function PrintFrame({
  sheet,
  week,
  date,
  filled,
  children,
}: {
  sheet: Sheet;
  week: HifzWeek;
  /** The day sheet's day: the validated parameter, else the server's today. */
  date: IsoDate;
  filled: boolean;
  children: React.ReactNode;
}) {
  const t = useTranslations('hifz.print');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const hijri = useHijriText();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const halaqa = `${displayName(week.section.classLevel.nameBn, week.section.classLevel.nameEn, locale)}, ${week.section.name}`;
  const setFilled = (on: boolean) => {
    const next = new URLSearchParams(params);
    if (on) next.set('filled', '1');
    else next.delete('filled');
    router.replace(`${pathname}?${next}`);
  };
  const when =
    sheet === 'day'
      ? [formatDate(date, locale), hijri.date(date)].filter(Boolean).join(' · ')
      : [
          tCommon('dateRange', {
            from: formatDate(week.weekStart, locale),
            to: formatDate(week.weekEnd, locale),
          }),
          hijri.date(week.weekStart) && hijri.date(week.weekEnd)
            ? tCommon('dateRange', {
                from: hijri.date(week.weekStart)!,
                to: hijri.date(week.weekEnd)!,
              })
            : null,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={
            sheet === 'day'
              ? `/hifz?section=${week.section.id}&date=${date}`
              : `/hifz/week?section=${week.section.id}&weekOf=${week.weekStart}`
          }
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('back')}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label={t('modeLabel')} className="flex rounded-md border">
            {[false, true].map((on) => (
              <button
                key={String(on)}
                type="button"
                role="radio"
                aria-checked={filled === on}
                onClick={() => setFilled(on)}
                className={cn(
                  'min-h-11 px-3 text-sm font-medium first:rounded-s-md last:rounded-e-md',
                  filled === on ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
                )}
                data-testid={`hifz-print-${on ? 'filled' : 'blank'}`}
              >
                {on ? t('filled') : t('blank')}
              </button>
            ))}
          </div>
          <Button
            onClick={() => window.print()}
            className="min-h-11"
            data-testid="hifz-print-button"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
      </div>
      <article
        className="hifz-print hifz-landscape print-area bg-card flex flex-col gap-3 rounded-xl border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none"
        data-testid={`hifz-print-${sheet}`}
      >
        <PrintInstituteHeader
          header={week.print}
          title={sheet === 'day' ? t('dayTitle') : t('weekTitle')}
        >
          <PrintFacts
            facts={[
              { term: tCommon('halaqa'), value: halaqa },
              {
                term: sheet === 'day' ? t('date') : t('week'),
                value: <span data-testid="hifz-print-when">{when}</span>,
              },
            ]}
          />
        </PrintInstituteHeader>
        <div className="overflow-x-auto print:overflow-visible">{children}</div>
        <SignatureLines
          lines={[{ role: t('ustad'), name: personName(week.print.ustad, locale) }]}
        />
        <PrintedOn date={week.today} />
      </article>
    </div>
  );
}

/** "৭", "৭–৮": a lesson's paras; "১২–১৩": its pages (empty for whole paras). */
function useShort(locale: Locale) {
  const f = (n: number) => formatCount(n, locale);
  return {
    paras: (l: { paraFrom: number; paraTo: number }) =>
      l.paraFrom === l.paraTo ? f(l.paraFrom) : `${f(l.paraFrom)}–${f(l.paraTo)}`,
    pages: (l: { pageFrom: number | null; pageTo: number | null }) =>
      l.pageFrom === null && l.pageTo === null
        ? ''
        : l.pageFrom === l.pageTo || l.pageTo === null
          ? f(l.pageFrom ?? 1)
          : l.pageFrom === null
            ? f(l.pageTo)
            : `${f(l.pageFrom)}–${f(l.pageTo)}`,
    count: (n: number | null) => (n === null ? '—' : f(n)),
  };
}

const studentName = (s: HifzWeekStudent, locale: Locale) => displayName(s.nameBn, s.nameEn, locale);

/** The day: per student সবক, সবকি, আমুখতা (para, page, ভুল, লোকমা each), তিলাওয়াত, মন্তব্য. */
function DayTable({ week, date, filled }: { week: HifzWeek; date: IsoDate; filled: boolean }) {
  const t = useTranslations('hifz.print');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const short = useShort(locale);
  const cols = [t('colPara'), t('colPage'), tCommon('mistakes'), tCommon('lokma')];
  return (
    <table
      className="hifz-sheet w-full min-w-[56rem] border-collapse text-xs"
      data-testid="hifz-print-table"
    >
      <thead>
        <tr>
          <th rowSpan={2} scope="col" className="hs-roll border px-1 py-1">
            {tCommon('roll')}
          </th>
          <th rowSpan={2} scope="col" className="hs-name border px-2 py-1 text-start">
            {tCommon('name')}
          </th>
          {HIFZ_LESSON_KINDS.map((k) => (
            <th key={k} colSpan={4} scope="colgroup" className="border px-1 py-1">
              {tCommon(`kind.${k}`)}
            </th>
          ))}
          <th rowSpan={2} scope="col" className="hs-wide border px-1 py-1">
            {tCommon('tilawat')}
          </th>
          <th rowSpan={2} scope="col" className="hs-wide border px-1 py-1">
            {tCommon('remark')}
          </th>
        </tr>
        <tr>
          {HIFZ_LESSON_KINDS.map((k) =>
            cols.map((c) => (
              <th key={`${k}${c}`} scope="col" className="hs-num border px-0.5 py-0.5 font-normal">
                {c}
              </th>
            )),
          )}
        </tr>
      </thead>
      <tbody>
        {daySheetStudents(week.students, date).map((s) => {
          const tilawat = filled ? s.tilawat.find((x) => x.date === date) : undefined;
          return (
            <tr key={s.id} className="h-10" data-testid="hifz-print-row">
              <td className="hs-roll font-numeric border px-1 text-center">
                {s.roll !== null ? formatIdentifier(s.roll) : ''}
              </td>
              <td className="hs-name border px-2">{studentName(s, locale)}</td>
              {HIFZ_LESSON_KINDS.map((k) => {
                const l = filled
                  ? s.lessons.find((x) => x.kind === k && x.date === date)
                  : undefined;
                return <LessonCells key={k} lesson={l} short={short} />;
              })}
              <td className="hs-wide border px-1">
                {tilawat && tilawat.paraFrom !== null && tilawat.paraTo !== null
                  ? `${short.paras({ paraFrom: tilawat.paraFrom, paraTo: tilawat.paraTo })} ${short.pages(tilawat)}`.trim()
                  : ''}
              </td>
              <td className="hs-wide border px-1 break-words">{tilawat?.remark ?? ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function LessonCells({
  lesson: l,
  short,
}: {
  lesson: HifzLessonView | undefined;
  short: ReturnType<typeof useShort>;
}) {
  return (
    <>
      <td className="hs-num font-numeric border px-0.5 text-center">{l ? short.paras(l) : ''}</td>
      <td className="hs-num font-numeric border px-0.5 text-center">{l ? short.pages(l) : ''}</td>
      <td className="hs-num font-numeric border px-0.5 text-center">
        {l ? short.count(l.mistakes) : ''}
      </td>
      <td className="hs-num font-numeric border px-0.5 text-center">
        {l ? short.count(l.lokma) : ''}
      </td>
    </>
  );
}

/** The week: three lines a student (সবক, সবকি, আমুখতা) by the seven days, then শবিনা, মন্তব্য. */
function WeekTable({ week, filled }: { week: HifzWeek; filled: boolean }) {
  const t = useTranslations('hifz.print');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const short = useShort(locale);
  const weekdays = tCommon('weekdays').split(',');
  const f = (n: number) => formatCount(n, locale);
  return (
    <table
      className="hifz-sheet w-full min-w-[60rem] border-collapse text-xs"
      data-testid="hifz-print-table"
    >
      <thead>
        <tr>
          <th rowSpan={2} scope="col" className="hs-roll border px-1 py-1">
            {tCommon('roll')}
          </th>
          <th rowSpan={2} scope="col" className="hs-name border px-2 py-1 text-start">
            {tCommon('name')}
          </th>
          <th rowSpan={2} scope="col" className="hs-kind border px-1 py-1">
            {t('colLesson')}
          </th>
          {week.dates.map((d) => (
            <th key={d} rowSpan={2} scope="col" className="hs-day border px-0.5 py-0.5">
              <span className="block">{weekdays[(isoWeekday(d) + 1) % 7]}</span>
              <span className="font-numeric block font-normal">{formatDate(d, locale)}</span>
            </th>
          ))}
          <th colSpan={3} scope="colgroup" className="border px-1 py-1">
            {tCommon('shabina')}
          </th>
          <th rowSpan={2} scope="col" className="hs-wide border px-1 py-1">
            {tCommon('remark')}
          </th>
        </tr>
        <tr>
          {[t('colSet'), t('colRecited'), tCommon('lokma')].map((c) => (
            <th key={c} scope="col" className="hs-num border px-0.5 py-0.5 font-normal">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      {week.students.map((s) => {
        const w = filled ? s.shabina : null;
        return (
          <tbody key={s.id} className="hifz-print-keep" data-testid="hifz-print-row">
            {HIFZ_LESSON_KINDS.map((k, i) => (
              <tr key={k} className="h-8">
                {i === 0 && (
                  <>
                    <td rowSpan={3} className="hs-roll font-numeric border px-1 text-center">
                      {s.roll !== null ? formatIdentifier(s.roll) : ''}
                    </td>
                    <td rowSpan={3} className="hs-name border px-2">
                      {studentName(s, locale)}
                    </td>
                  </>
                )}
                <th scope="row" className="hs-kind border px-1 font-medium">
                  {tCommon(`kind.${k}`)}
                </th>
                {week.dates.map((d) => {
                  const l = filled
                    ? s.lessons.find((x) => x.kind === k && x.date === d)
                    : undefined;
                  return (
                    <td
                      key={d}
                      className="hs-day font-numeric border px-0.5 text-center leading-tight"
                    >
                      {l && (
                        <>
                          <span className="block">
                            {short.paras(l)}
                            {short.pages(l) && ` (${short.pages(l)})`}
                          </span>
                          <span className="hs-small text-muted-foreground block text-[0.65rem] print:text-black">
                            {tCommon('mistakes')} {short.count(l.mistakes)} · {tCommon('lokma')}{' '}
                            {short.count(l.lokma)}
                          </span>
                        </>
                      )}
                    </td>
                  );
                })}
                {i === 0 && (
                  <>
                    <td rowSpan={3} className="hs-num font-numeric border px-0.5 text-center">
                      {w ? f(w.parasSet) : ''}
                    </td>
                    <td rowSpan={3} className="hs-num font-numeric border px-0.5 text-center">
                      {w ? f(w.parasRecited) : ''}
                    </td>
                    <td rowSpan={3} className="hs-num font-numeric border px-0.5 text-center">
                      {w ? f(w.lokma) : ''}
                    </td>
                    <td rowSpan={3} className="hs-wide border px-1 break-words">
                      {w?.remark ?? ''}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        );
      })}
    </table>
  );
}
