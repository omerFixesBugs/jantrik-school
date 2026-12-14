'use client';

import {
  A4_PAPER,
  admitCardData,
  bandLabel,
  formatCount,
  formatGpa,
  formatIdentifier,
  formatMarks,
  formatPercentH,
  layoutTemplate,
  pageSize,
  type AdmitCards,
  type DocumentFont,
  type IdCardPrintData,
  type SeatPlan,
  type Tabulation,
} from '@jantrik/shared';
import { ChevronLeftIcon, DownloadIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PrintPages, printSheet } from '@/components/documents/print-sheet';
import { downloadFile } from '@/components/fees/reports/kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useFitZoom } from '@/lib/documents/fit-zoom';
import { ImageCache } from '@/lib/documents/image-cache';
import { loadFaces } from '@/lib/documents/load-faces';
import { usedFaces } from '@/lib/documents/print-assets';
import { usePrintAssets } from '@/lib/documents/use-print-assets';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

/**
 * Back to the exam, and Print (the browser's own "Save as PDF" makes the PDF). Never printed. A
 * print through a template keeps Print off until its faces and images are ready.
 */
export function PrintToolbar({
  examId,
  children,
  disabled = false,
}: {
  examId: string;
  children?: ReactNode;
  disabled?: boolean;
}) {
  const t = useTranslations('exams.print');
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <Link
        href={`/exams/${examId}?tab=results`}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('back')}
      </Link>
      <span className="flex-1" />
      {children}
      <Button onClick={() => window.print()} disabled={disabled} data-testid="print">
        <PrinterIcon aria-hidden />
        {t('print')}
      </Button>
    </div>
  );
}

/** The tabulation sheet: one row per student, every subject's marks and grade (A4 landscape). */
export function TabulationSheet({
  data,
  examId,
  examClassId,
}: {
  data: Tabulation;
  examId: string;
  examClassId: string;
}) {
  const t = useTranslations('exams.print');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client } = useAuth();
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  const gpa = data.exam.resultMode === 'GPA';
  const division = data.exam.resultMode === 'DIVISION';
  // GPA and DIVISION grade every subject; a division shows its name (মুমতায), a GPA its letter.
  const graded = gpa || division;
  const grade = (letter: string | null) => bandLabel(letter, data.bands ?? [], locale);
  const query = new URLSearchParams({
    locale,
    ...(data.section ? { sectionId: data.section.id } : {}),
  });
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <PrintToolbar examId={examId}>
        <Button
          variant="outline"
          onClick={() =>
            void downloadFile(
              client,
              `/exams/${examId}/classes/${examClassId}/tabulation/csv?${query}`,
              `tabulation-${data.classLevel.code}.csv`,
            )
          }
          data-testid="tabulation-csv"
        >
          <DownloadIcon aria-hidden />
          {t('csv')}
        </Button>
        {data.schemeBreakdown && (
          <Button
            variant="outline"
            onClick={() =>
              void downloadFile(
                client,
                `/exams/${examId}/classes/${examClassId}/scheme-breakdown/csv?${query}`,
                `breakdown-${data.classLevel.code}.csv`,
              )
            }
            data-testid="scheme-breakdown-csv"
          >
            <DownloadIcon aria-hidden />
            {t('schemeCsv')}
          </Button>
        )}
      </PrintToolbar>
      <section
        className="print-area bg-card rounded-card flex flex-col gap-3 border p-(--panel-p) print:border-0 print:p-0"
        data-testid="tabulation"
      >
        <header>
          <h2 className="text-lg font-semibold">
            {t('tabulationTitle')} · {name(data.exam)} · {name(data.classLevel)}
            {data.section && ` ${data.section.name}`}
          </h2>
          <p
            className="text-muted-foreground text-sm print:text-black"
            data-testid="tabulation-source"
          >
            {data.source === 'PREVIEW'
              ? t('preview')
              : data.stale
                ? t('stale', { version: formatCount(data.publishedVersion, locale) })
                : t('publishedVersion', { version: formatCount(data.publishedVersion, locale) })}
          </p>
        </header>
        <div className="print-unbound overflow-x-auto">
          <table className="tabulation-table w-full min-w-max border-collapse text-sm">
            <thead>
              <tr className="border-b">
                <th scope="col" className="sticky start-0 bg-card px-2 py-1.5 text-start">
                  {t('position')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-start">
                  {label('roll', t('roll'))}
                </th>
                <th scope="col" className="px-2 py-1.5 text-start">
                  {t('name')}
                </th>
                {data.subjects.map((s) => (
                  <th
                    key={s.examSubjectId}
                    scope="col"
                    className="px-2 py-1.5 text-end"
                    title={name(s.subject)}
                  >
                    {s.subject.code}
                  </th>
                ))}
                <th scope="col" className="px-2 py-1.5 text-end">
                  {t('total')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-end">
                  %
                </th>
                {gpa && (
                  <th scope="col" className="px-2 py-1.5 text-end">
                    {t('gpa')}
                  </th>
                )}
                {division && (
                  <th scope="col" className="px-2 py-1.5 text-center">
                    {t('division')}
                  </th>
                )}
                <th scope="col" className="px-2 py-1.5 text-center">
                  {t('result')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.studentId} className="border-b" data-testid="tabulation-row">
                  <td className="font-numeric sticky start-0 bg-card px-2 py-1">
                    {r.classPosition != null ? formatCount(r.classPosition, locale) : '—'}
                  </td>
                  <td className="px-2 py-1 font-mono">
                    {r.roll != null ? formatIdentifier(r.roll) : '—'}
                    {!data.section && ` ${r.section.name}`}
                  </td>
                  <td className="max-w-48 truncate px-2 py-1">{name(r)}</td>
                  {data.subjects.map((s) => {
                    const cell = r.subjects.find((x) => x.examSubjectId === s.examSubjectId);
                    return (
                      <td
                        key={s.examSubjectId}
                        className={cn(
                          'font-numeric px-2 py-1 text-end',
                          cell &&
                            !cell.passed &&
                            'text-destructive print:font-bold print:text-black',
                        )}
                      >
                        {!cell
                          ? ''
                          : cell.status === 'ABSENT'
                            ? t('absentShort')
                            : formatMarks(cell.obtainedH, locale)}
                        {cell && graded && cell.letter && (
                          <span className="text-muted-foreground ms-1 text-xs print:text-black">
                            {grade(cell.letter)}
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <td className="font-numeric px-2 py-1 text-end font-semibold">
                    {formatMarks(r.totalH, locale)}
                  </td>
                  <td className="font-numeric px-2 py-1 text-end">
                    {formatPercentH(r.percentH, locale)}
                  </td>
                  {gpa && (
                    <td className="font-numeric px-2 py-1 text-end font-semibold">
                      {r.gpaH != null
                        ? `${formatGpa(r.gpaH, data.gpaDecimals, locale)} ${r.letter ?? ''}`
                        : '—'}
                    </td>
                  )}
                  {division && (
                    <td
                      className="px-2 py-1 text-center font-semibold whitespace-nowrap"
                      data-testid="tabulation-division"
                    >
                      {grade(r.letter) ?? '—'}
                    </td>
                  )}
                  <td className="px-2 py-1 text-center">
                    {!r.complete ? t('incomplete') : r.passed ? t('pass') : t('fail')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** The faces the routine block draws with (the template's own text faces come from its layout). */
const ROUTINE_FACES: { font: DocumentFont; weight: number }[] = [
  { font: 'body', weight: 400 },
  { font: 'body', weight: 600 },
  { font: 'latin', weight: 400 },
  { font: 'latin', weight: 600 },
];

/**
 * Admit cards (sprint 1 P9b, Task 13; P9-V): through the institute's ADMIT_CARD template, else the
 * preset that reproduces the old card, two per A4 sheet: who, the class they sit the exam in, where
 * they sit and their own routine. Printed, never registered (P9-F): no serial, no QR. Print waits
 * for the faces and the images, as the ID card print does.
 */
export function AdmitCardsPrint({ data, examId }: { data: AdmitCards; examId: string }) {
  const t = useTranslations('exams.print');
  const locale = useLocale() as Locale;
  const template = useMemo(() => layoutTemplate(data.layout), [data.layout]);
  const people = useMemo(
    () =>
      data.cards.map((c) => {
        const d = admitCardData(data, c);
        return {
          student: d.student,
          enrolment: d.enrolment,
          guardian: null,
          photo: c.photo,
          card: null,
          data: d,
        };
      }),
    [data],
  );
  const printData = useMemo<IdCardPrintData>(
    () => ({
      template,
      common: data.common,
      students: people,
      versions: {},
      elsewhere: [],
      total: people.length,
      part: 1,
      parts: 1,
    }),
    [template, data.common, people],
  );
  const [cache] = useState(() => new ImageCache());
  useEffect(() => () => cache.clear(), [cache]);
  const assets = usePrintAssets(printData, cache);
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let live = true;
    void loadFaces([...usedFaces([template.front, template.back]), ...ROUTINE_FACES]).then(() => {
      if (live) setFontsReady(true);
    });
    return () => {
      live = false;
    };
  }, [template]);
  const [overflowing, setOverflowing] = useState<ReadonlySet<string>>(new Set());
  const onFit = useCallback((key: string, over: boolean) => {
    setOverflowing((prev) => {
      if (prev.has(key) === over) return prev;
      const next = new Set(prev);
      if (over) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const sheet = printSheet(template, null);
  const [fitRef, zoom] = useFitZoom(
    (sheet ? A4_PAPER.w : pageSize(template.page, template.orientation).w) / 10,
  );
  const ready = assets.done && fontsReady;
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <PrintToolbar examId={examId} disabled={!ready} />
      <div className="flex flex-col gap-1 text-sm print:hidden">
        <p aria-live="polite" data-testid="admit-print-status">
          {ready
            ? t('admitReady', { count: formatCount(people.length, locale) })
            : t('admitPreparing')}
        </p>
        <p className="text-muted-foreground" data-testid="admit-design">
          {data.layout.templateId
            ? t('admitDesign', { name: data.layout.name })
            : t('admitPresetDesign')}
        </p>
        {overflowing.size > 0 && fontsReady && (
          <p className="text-destructive">
            {t('admitOverflow', { count: formatCount(overflowing.size, locale) })}
          </p>
        )}
        {assets.failed && <p className="text-warning">{t('admitImagesFailed')}</p>}
      </div>
      {people.length === 0 ? (
        <p className="text-muted-foreground">{t('admitNone')}</p>
      ) : (
        <div ref={fitRef} className="w-full min-w-0" data-testid="admit-cards">
          <PrintPages
            template={template}
            common={data.common}
            people={people}
            paper="sheet"
            sides="front"
            duplex={null}
            institute={assets.institute}
            photos={assets.photos}
            fontsReady={fontsReady}
            onFit={onFit}
            zoom={zoom}
            cardTestId="admit-card"
          />
        </div>
      )}
    </div>
  );
}

/** The seat plan: per room, the benches as a grid (row by row) and a door list by class. */
export function SeatPlanPrint({ data, examId }: { data: SeatPlan; examId: string }) {
  const t = useTranslations('exams.print');
  const locale = useLocale() as Locale;
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <PrintToolbar examId={examId} />
      <div className="print-area flex flex-col gap-6" data-testid="seat-plan">
        {data.rooms.length === 0 && <p className="text-muted-foreground">{t('noSeats')}</p>}
        {data.rooms.map((r) => (
          <section
            key={r.room.id}
            className="seat-room bg-card rounded-card flex flex-col gap-3 border p-(--panel-p) print:border-0 print:p-0"
          >
            <h2 className="text-lg font-semibold">
              {r.room.name} ·{' '}
              {t('seatsCount', {
                count: formatCount(r.seats.length, locale),
                capacity: formatCount(r.room.capacity, locale),
              })}
            </h2>
            <ol
              className="grid gap-1.5"
              style={{ gridTemplateColumns: `repeat(${r.room.cols}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: r.room.capacity }, (_, i) => {
                const seat = r.seats.find((s) => s.seatNo === i + 1);
                return (
                  <li
                    key={i}
                    className={cn(
                      'flex min-h-14 flex-col rounded-md border p-1.5 text-xs',
                      !seat && 'border-dashed opacity-60',
                    )}
                  >
                    <span className="font-numeric text-muted-foreground print:text-black">
                      {formatCount(i + 1, locale)}
                    </span>
                    {seat && (
                      <>
                        <span className="font-semibold">
                          {name(seat.classLevel)} {seat.sectionName} ·{' '}
                          {seat.roll != null ? formatIdentifier(seat.roll) : '—'}
                        </span>
                        <span className="truncate">{seat.name}</span>
                      </>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
