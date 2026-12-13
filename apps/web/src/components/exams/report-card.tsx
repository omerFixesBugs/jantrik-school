'use client';

import {
  bandLabel,
  formatCount,
  formatDate,
  formatGpa,
  formatIdentifier,
  formatMarks,
  formatPercentH,
  layoutTemplate,
  marksheetData,
  pageSize,
  type DocumentCommon,
  type DocumentData,
  type IssuedDocumentPrint,
  type Layout,
  type MarksheetPaper,
  type PrintTemplate,
  type ReportCard,
  type ReportCards,
  type SnapshotImages,
  type UiLocale,
} from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { ArabicName } from '@/components/arabic-name';
import { DocumentSide, type SideImages } from '@/components/documents/document-side';
import { StudentPhoto } from '@/components/student-photo';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuthedImage } from '@/lib/authed-image';
import { useFitZoom } from '@/lib/documents/fit-zoom';
import { loadFaces } from '@/lib/documents/load-faces';
import { usedFaces } from '@/lib/documents/print-assets';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

/** Columns a phone has no room for (parts, the class highest); always printed. */
const WIDE = 'hidden sm:table-cell print:table-cell';

const mm = (tenths: number) => `${tenths / 10}mm`;

const NO_IMAGES: DocumentCommon['images'] = { logo: null, signature: null, seal: null };

/**
 * The MARKSHEET layout around a card (sprint 1 P9b, S29): its version, the values its header and
 * footer print, the institute's images as object URLs, the QR of an issued marksheet.
 */
interface MarksheetBands {
  template: PrintTemplate;
  data: DocumentData;
  images: SideImages;
  qr: string | null;
  fontsReady: boolean;
}

/**
 * The institute's logo, signature and seal for the bands, through their own routes (the signature
 * and seal are OWNER/ADMIN's: the API sends their ids to no one else, F1). An issued marksheet's
 * image prints only while it is the file it was at issue (P9-J).
 */
function useBandImages(images: DocumentCommon['images'], keep: SnapshotImages | null): SideImages {
  const path = (slot: 'logo' | 'signature' | 'seal') =>
    images[slot] && (!keep || keep[slot]) ? `/institute/profile/${slot}` : null;
  const logo = useAuthedImage(path('logo'), images.logo?.fileId ?? null);
  const signature = useAuthedImage(path('signature'), images.signature?.fileId ?? null);
  const seal = useAuthedImage(path('seal'), images.seal?.fileId ?? null);
  return useMemo(
    () => ({ 'institute.logo': logo, 'institute.signature': signature, 'institute.seal': seal }),
    [logo, signature, seal],
  );
}

/** Whether the faces a layout's text uses have loaded (true at once without a layout). */
export function useFacesReady(template: PrintTemplate | null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!template) return;
    let live = true;
    void loadFaces(usedFaces([template.front, template.back])).then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, [template]);
  return !template || ready;
}

/**
 * Printed report cards (A4 portrait, one per page: the `exam-print` named page in globals.css),
 * Bangla first. What a card may show is decided by the API (parents' names only under decision
 * #19). Black on white in print whatever the theme. With the institute's MARKSHEET template
 * (sprint 1 P9b, S29) its header, footer and watermark frame each card on an exact A4 page.
 */
export function ReportCardsPrint({
  data,
  as = 'staff',
}: {
  data: ReportCards;
  /** Whose view: a guardian's photos come from their own route (/me/children/:id/photo). */
  as?: 'staff' | 'guardian';
}) {
  const template = useMemo(() => (data.layout ? layoutTemplate(data.layout) : null), [data.layout]);
  // Today's header needs none of the institute's images: fetched only for a layout's bands.
  const images = useBandImages(template ? data.common.images : NO_IMAGES, null);
  const fontsReady = useFacesReady(template);
  return (
    <div className="exam-print print-area flex flex-col gap-6" data-testid="report-cards">
      {data.cards.map((card) => (
        <ReportCardPage
          key={card.student.id}
          data={data}
          card={card}
          as={as}
          bands={
            template
              ? { template, data: marksheetData(data, card), images, qr: null, fontsReady }
              : null
          }
        />
      ))}
    </div>
  );
}

/**
 * Issued marksheets as printed (sprint 1 P9b, Task 14): each one's snapshot, the card exactly as
 * it was at its published version, in its template version's bands, with its serial and QR.
 */
export function MarksheetPapers({
  template,
  papers,
}: {
  template: PrintTemplate;
  papers: MarksheetPaper[];
}) {
  const fontsReady = useFacesReady(template);
  return (
    <div className="exam-print print-area flex flex-col gap-6" data-testid="marksheets">
      {papers.map((p) => (
        <IssuedMarksheet key={p.id} template={template} paper={p} fontsReady={fontsReady} />
      ))}
    </div>
  );
}

/**
 * An issued marksheet printed again (the register's Print again, P9-J): exactly as issued, its
 * serial and QR; Print waits for the faces.
 */
export function MarksheetReprint({ print }: { print: IssuedDocumentPrint }) {
  const t = useTranslations('exams.print');
  const ready = useFacesReady(print.template);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end print:hidden">
        <Button onClick={() => window.print()} disabled={!ready} data-testid="print">
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <MarksheetPapers
        template={print.template}
        papers={[
          {
            id: print.id,
            studentId: print.data.student.id,
            serial: print.serial,
            data: print.data,
            verifyUrl: print.verifyUrl,
            unchanged: print.unchanged,
          },
        ]}
      />
    </div>
  );
}

function IssuedMarksheet({
  template,
  paper,
  fontsReady,
}: {
  template: PrintTemplate;
  paper: MarksheetPaper;
  fontsReady: boolean;
}) {
  const images = useBandImages(paper.data.images, paper.unchanged);
  const snapshot = paper.data.marksheet;
  if (!snapshot) return null;
  const report: ReportCards = {
    ...snapshot.report,
    layout: null,
    common: {
      institute: paper.data.institute,
      labels: paper.data.labels,
      document: paper.data.document,
      images: paper.data.images,
    },
    academicYear: paper.data.enrolment?.year ?? '',
    cards: [snapshot.card],
  };
  // The photo prints only while it is the file it was at issue (P9-J).
  const card: ReportCard = paper.unchanged.photo
    ? snapshot.card
    : { ...snapshot.card, student: { ...snapshot.card.student, photoId: null } };
  return (
    <ReportCardPage
      data={report}
      card={card}
      as="staff"
      serial={paper.serial}
      bands={{ template, data: paper.data, images, qr: paper.verifyUrl, fontsReady }}
    />
  );
}

/** Whether an element lies in the header band (above `header`) or the footer band. */
function inBand(
  e: Layout['elements'][number],
  part: 'header' | 'footer',
  bands: { header: number; footer: number },
  pageHeight: number,
): boolean {
  const turned = e.rotate === 90 || e.rotate === 270;
  const half = (turned ? e.w : e.h) / 2;
  const middle = e.y + e.h / 2;
  return part === 'header'
    ? middle + half <= bands.header
    : middle - half >= pageHeight - bands.footer;
}

/**
 * One band of the layout at its exact size: the page clipped to the band, scaled to the card's
 * width on screen (a phone shows a strip), at 100 % in print.
 */
function MarksheetBand({ part, bands: b }: { part: 'header' | 'footer'; bands: MarksheetBands }) {
  const { template } = b;
  const size = pageSize(template.page, template.orientation);
  const front = template.front;
  const height = part === 'header' ? (front.bands?.header ?? 0) : (front.bands?.footer ?? 0);
  const [fitRef, zoom] = useFitZoom(size.w / 10);
  const layout = useMemo<Layout>(
    () => ({
      ...front,
      elements: front.elements.filter(
        (e) =>
          e.layer !== 'watermark' &&
          inBand(e, part, front.bands ?? { header: 0, footer: 0 }, size.h),
      ),
    }),
    [front, part, size.h],
  );
  if (height <= 0) return null;
  return (
    <div
      ref={fitRef}
      className="marksheet-band w-full min-w-0 flex-none"
      data-testid={`marksheet-${part}`}
    >
      <div
        className="marksheet-band-box"
        style={{
          zoom,
          position: 'relative',
          overflow: 'hidden',
          width: mm(size.w),
          height: mm(height),
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: part === 'header' ? 0 : mm(height - size.h),
          }}
        >
          <DocumentSide
            kind="MARKSHEET"
            layout={layout}
            page={template.page}
            orientation={template.orientation}
            data={b.data}
            locale={template.locale as UiLocale}
            images={b.images}
            qr={b.qr}
            fontsReady={b.fontsReady}
          />
        </div>
      </div>
    </div>
  );
}

/** The layout's watermark behind the card's body: on paper only (its place is the A4 page's). */
function MarksheetWatermark({ bands: b }: { bands: MarksheetBands }) {
  const { template } = b;
  const marks = template.front.elements.filter((e) => e.layer === 'watermark');
  if (marks.length === 0) return null;
  return (
    <div
      aria-hidden
      className="marksheet-watermark hidden print:block"
      style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }}
    >
      <DocumentSide
        kind="MARKSHEET"
        layout={{ ...template.front, elements: marks }}
        page={template.page}
        orientation={template.orientation}
        data={b.data}
        locale={template.locale as UiLocale}
        images={b.images}
        fontsReady={b.fontsReady}
      />
    </div>
  );
}

function ReportCardPage({
  data,
  card,
  as,
  bands = null,
  serial,
}: {
  data: ReportCards;
  card: ReportCard;
  as: 'staff' | 'guardian';
  /** The MARKSHEET layout around the body (S29); null prints today's header. */
  bands?: MarksheetBands | null;
  /** An issued marksheet's serial. */
  serial?: string;
}) {
  const t = useTranslations('exams.print');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  const gpa = data.exam.resultMode === 'GPA';
  const division = data.exam.resultMode === 'DIVISION';
  // GPA and DIVISION grade each subject; only GPA has points.
  const graded = gpa || division;
  const grade = (letter: string | null) => bandLabel(letter, data.grading?.bands ?? [], locale);
  const decimals = data.grading?.gpaDecimals ?? 2;
  const father =
    locale === 'bn'
      ? (card.student.fatherNameBn ?? card.student.fatherNameEn)
      : (card.student.fatherNameEn ?? card.student.fatherNameBn);
  const mother =
    locale === 'bn'
      ? (card.student.motherNameBn ?? card.student.motherNameEn)
      : (card.student.motherNameEn ?? card.student.motherNameBn);
  const body = (
    <>
      <header className="flex flex-col items-center gap-1 border-b pb-3 text-center">
        {/* With a layout its header names the institute and the paper (S29). */}
        {!bands && <p className="text-lg font-bold">{data.institute.name}</p>}
        <p className="text-base font-semibold">{name(data.exam)}</p>
        {!bands && <p className="text-muted-foreground print:text-black">{t('reportCard')}</p>}
      </header>

      <section className="grid grid-cols-[1fr_auto] gap-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground print:text-black">{t('name')}</dt>
          <dd className="font-semibold">{name(card.student)}</dd>
          <dt className="text-muted-foreground print:text-black">{t('studentId')}</dt>
          <dd className="font-mono whitespace-nowrap">
            {formatIdentifier(card.student.studentCode)}
          </dd>
          <dt className="text-muted-foreground print:text-black">
            {label('class_level', t('class'))}
          </dt>
          <dd>
            {name(data.classLevel)}
            <ArabicName value={data.classLevel.nameAr} /> · {label('section', t('section'))}{' '}
            {card.section.name}
            {card.studyGroup && ` · ${name(card.studyGroup)}`}
          </dd>
          <dt className="text-muted-foreground print:text-black">{label('roll', t('roll'))}</dt>
          <dd className="font-mono">{card.roll != null ? formatIdentifier(card.roll) : '—'}</dd>
          {father && (
            <>
              <dt className="text-muted-foreground print:text-black">{t('father')}</dt>
              <dd>{father}</dd>
            </>
          )}
          {mother && (
            <>
              <dt className="text-muted-foreground print:text-black">{t('mother')}</dt>
              <dd>{mother}</dd>
            </>
          )}
        </dl>
        <StudentPhoto
          studentId={card.student.id}
          photoId={card.student.photoId}
          as={as}
          className="size-24 rounded-md border"
        />
      </section>

      <table className="w-full border-collapse text-sm" data-testid="report-card-subjects">
        <thead>
          <tr className="border-y">
            <th scope="col" className="py-1.5 pe-2 text-start">
              {label('subject', t('subject'))}
            </th>
            <th scope="col" className={cn(WIDE, 'px-2 py-1.5 text-start')}>
              {t('parts')}
            </th>
            <th scope="col" className="px-2 py-1.5 text-end">
              {t('obtained')}
            </th>
            <th scope="col" className={cn(WIDE, 'px-2 py-1.5 text-end')}>
              {t('highest')}
            </th>
            {graded && (
              <th scope="col" className="px-2 py-1.5 text-center">
                {division ? t('division') : t('grade')}
              </th>
            )}
            {gpa && (
              <th scope="col" className="ps-2 py-1.5 text-end">
                {t('point')}
              </th>
            )}
            {!gpa && (
              <th scope="col" className="ps-2 py-1.5 text-center">
                {t('result')}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {card.subjects.map((s) => {
            const parts = s.components
              .map(
                (c) =>
                  `${name(c)} ${c.mark ? (c.mark.absent ? t('absent') : formatMarks(c.mark.scoreH ?? 0, locale)) : '—'}`,
              )
              .join(' · ');
            return (
              <tr key={s.subject.id} className="border-b">
                <th scope="row" className="py-1.5 pe-2 text-start font-medium">
                  {name(s.subject)}
                  <ArabicName value={s.subject.nameAr} />
                  {s.optional && (
                    <span className="text-muted-foreground ms-1 text-xs print:text-black">
                      ({t('fourth')})
                    </span>
                  )}
                  {/* A phone has no room for the parts column: they go under the name. */}
                  <span className="text-muted-foreground block text-xs font-normal sm:hidden print:hidden">
                    {parts}
                  </span>
                </th>
                <td className={cn(WIDE, 'px-2 py-1.5 text-xs')}>{parts}</td>
                <td className="font-numeric px-2 py-1.5 text-end whitespace-nowrap">
                  {s.status === 'ABSENT' ? t('absent') : formatMarks(s.obtainedH, locale)}/
                  {formatCount(s.fullMarks, locale)}
                </td>
                <td className={cn(WIDE, 'font-numeric px-2 py-1.5 text-end whitespace-nowrap')}>
                  {s.highestH != null ? formatMarks(s.highestH, locale) : '—'}
                </td>
                {graded && (
                  <td
                    className={cn(
                      'px-2 py-1.5 text-center font-semibold',
                      !s.passed && 'text-destructive print:text-black',
                    )}
                  >
                    {grade(s.letter) ?? '—'}
                  </td>
                )}
                {gpa && (
                  <td className="font-numeric ps-2 py-1.5 text-end whitespace-nowrap">
                    {s.gradePoint != null
                      ? formatGpa(Math.round(s.gradePoint * 100), 2, locale)
                      : '—'}
                  </td>
                )}
                {!gpa && (
                  <td className="ps-2 py-1.5 text-center">{s.passed ? t('pass') : t('fail')}</td>
                )}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-b font-semibold">
            <th scope="row" className="py-1.5 pe-2 text-start">
              {t('total')}
            </th>
            <td className={WIDE} />
            <td className="font-numeric px-2 py-1.5 text-end whitespace-nowrap">
              {formatMarks(card.totalH, locale)}/{formatCount(card.fullMarks, locale)}
            </td>
            <td className={cn(WIDE, 'font-numeric px-2 py-1.5 text-end whitespace-nowrap')}>
              {formatPercentH(card.percentH, locale)}%
            </td>
            <td
              colSpan={gpa || division ? 2 : 1}
              className="font-numeric ps-2 py-1.5 text-end whitespace-nowrap sm:hidden print:hidden"
            >
              {formatPercentH(card.percentH, locale)}%
            </td>
            <td colSpan={gpa || division ? 2 : 1} className={WIDE} />
          </tr>
        </tfoot>
      </table>

      {/* Staff: a page of its own after the card (below), so the card keeps to one A4. */}
      {as === 'guardian' && <SchemeBreakdowns card={card} as="guardian" />}

      <section className="grid gap-3 sm:grid-cols-2 print:grid-cols-2">
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border p-3"
          data-testid="report-card-summary"
        >
          {gpa && (
            <>
              <dt>{t('gpa')}</dt>
              <dd className="font-numeric text-base font-bold">
                {card.gpaH != null ? formatGpa(card.gpaH, decimals, locale) : '—'} (
                {card.letter ?? '—'})
              </dd>
              <dt>{t('gpaWithoutFourth')}</dt>
              <dd className="font-numeric">
                {card.gpaWithoutOptionalH != null
                  ? formatGpa(card.gpaWithoutOptionalH, decimals, locale)
                  : '—'}
              </dd>
            </>
          )}
          {division && (
            <>
              <dt>{t('division')}</dt>
              <dd className="text-base font-bold" data-testid="report-card-division">
                {grade(card.letter) ?? '—'}
              </dd>
            </>
          )}
          <dt>{t('result')}</dt>
          <dd className="font-semibold">
            {card.passed
              ? t('passed')
              : t('failed', { count: formatCount(card.failedSubjects, locale) })}
          </dd>
          <dt>{t('classPosition')}</dt>
          <dd className="font-numeric">
            {card.classPosition != null
              ? t('positionOf', {
                  position: formatCount(card.classPosition, locale),
                  size: formatCount(card.classSize, locale),
                })
              : '—'}
          </dd>
          <dt>{t('sectionPosition')}</dt>
          <dd className="font-numeric">
            {card.sectionPosition != null ? formatCount(card.sectionPosition, locale) : '—'}
          </dd>
          {card.attendance && (
            <>
              <dt>{t('attendance')}</dt>
              <dd className="font-numeric">
                {t('attendanceDays', {
                  present: formatCount(card.attendance.present, locale),
                  total: formatCount(card.attendance.total, locale),
                })}
                {card.attendance.percentH != null &&
                  ` (${formatPercentH(card.attendance.percentH, locale)}%)`}
              </dd>
            </>
          )}
        </dl>
        {data.grading && (
          <table
            className="w-full rounded-lg border text-xs"
            aria-label={division ? t('divisionKey') : t('gradingKey')}
          >
            <thead>
              <tr className="border-b">
                <th scope="col" className="px-2 py-1 text-start">
                  {t('marksRange')}
                </th>
                <th scope="col" className="px-2 py-1 text-center">
                  {division ? t('division') : t('grade')}
                </th>
                {gpa && (
                  <th scope="col" className="px-2 py-1 text-end">
                    {t('point')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.grading.bands.map((b) => (
                <tr key={b.letter}>
                  <td className="font-numeric px-2 py-0.5">
                    {formatCount(b.minPercent, locale)}–{formatCount(b.maxPercent, locale)}
                  </td>
                  <td className="px-2 py-0.5 text-center">
                    {grade(b.letter)}
                    <ArabicName value={b.nameAr} />
                  </td>
                  {gpa && (
                    <td className="font-numeric px-2 py-0.5 text-end">
                      {formatGpa(Math.round(b.gradePoint * 100), 2, locale)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="rounded-lg border p-3">
        <p className="text-muted-foreground text-xs print:text-black">{t('remarks')}</p>
        <p className="min-h-10">{card.remarks ?? ''}</p>
      </section>

      {/* With a layout the signatures are its footer's (S29). */}
      {!bands && (
        <footer className="mt-6 grid grid-cols-3 gap-6 text-center text-xs">
          {(['classTeacher', 'headTeacher', 'guardian'] as const).map((who) => (
            <p key={who} className="border-t pt-1">
              {t(who)}
            </p>
          ))}
        </footer>
      )}
      <p className="text-muted-foreground text-end text-xs print:text-black">
        {t('publishedOn', { date: formatDate(data.publishedAt, locale) })}
      </p>
    </>
  );
  const article = (
    <article
      className={cn(
        'exam-page bg-card mx-auto flex w-full max-w-[210mm] flex-col gap-4 rounded-xl border p-6 text-sm print:max-w-none print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black',
        bands && 'marksheet-page relative',
      )}
      data-testid="report-card"
      data-serial={serial}
    >
      {bands ? (
        <>
          <MarksheetWatermark bands={bands} />
          <MarksheetBand part="header" bands={bands} />
          <div className="marksheet-body flex flex-col gap-4">{body}</div>
          <MarksheetBand part="footer" bands={bands} />
        </>
      ) : (
        body
      )}
    </article>
  );
  if (as === 'guardian') return article;
  return (
    <>
      {article}
      <SchemeBreakdowns card={card} as="staff" />
    </>
  );
}

/**
 * FA3c: how each subject's final mark was made by its assessment scheme, from the published
 * snapshot: each part's aggregate and its line out of its share, then the total. The office's
 * card shows it; a guardian opens it. An issued marksheet from before has none.
 */
function SchemeBreakdowns({ card, as }: { card: ReportCard; as: 'staff' | 'guardian' }) {
  const t = useTranslations('exams.print');
  const locale = useLocale() as Locale;
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  const subjects = card.subjects.filter((s) => s.scheme);
  if (subjects.length === 0) return null;
  const outOf = (h: number, share: number) =>
    `${formatMarks(h, locale)}/${formatMarks(share, locale)}`;
  const body = subjects.map((s) => (
    <table
      key={s.subject.id}
      className="w-full break-inside-avoid border-collapse text-xs"
      data-testid="scheme-breakdown"
    >
      <caption className="py-1 text-start text-sm font-medium">{name(s.subject)}</caption>
      <thead>
        <tr className="text-muted-foreground border-b print:text-black">
          <th scope="col" className="py-1 pe-2 text-start font-normal">
            {t('schemePart')}
          </th>
          <th scope="col" className="px-2 py-1 text-end font-normal">
            {t('schemeAggregate')}
          </th>
          <th scope="col" className="py-1 ps-2 text-end font-normal">
            {t('schemeLine')}
          </th>
        </tr>
      </thead>
      {/* One row group a term: its header row names the rows under it only. */}
      {s.scheme!.terms.map((term) => (
        <tbody key={term.key}>
          {s.scheme!.terms.length > 1 && (
            <tr className="border-b">
              <th scope="rowgroup" colSpan={2} className="py-1 pe-2 text-start font-medium">
                {name(term)}
              </th>
              <td className="font-numeric py-1 ps-2 text-end whitespace-nowrap">
                {outOf(term.contributionH, term.shareH)}
              </td>
            </tr>
          )}
          {term.parts.map((p) => (
            <tr key={p.key} className="border-b">
              <th scope="row" className="py-1 pe-2 text-start font-normal">
                {name(p)}
                {p.counted > 1 && (
                  <span className="text-muted-foreground ms-1 print:text-black">
                    ({t('schemeCounted', { count: formatCount(p.counted, locale) })})
                  </span>
                )}
              </th>
              <td className="font-numeric px-2 py-1 text-end whitespace-nowrap">
                {p.aggregateH === null
                  ? '—'
                  : `${formatMarks(p.aggregateH, locale)}/${formatCount(p.outOf, locale)}`}
              </td>
              <td className="font-numeric py-1 ps-2 text-end whitespace-nowrap">
                {outOf(p.contributionH, p.shareH)}
              </td>
            </tr>
          ))}
        </tbody>
      ))}
      <tfoot>
        <tr className="font-semibold">
          <th scope="row" colSpan={2} className="py-1 pe-2 text-start">
            {t('schemeFinal')}
          </th>
          <td className="font-numeric py-1 ps-2 text-end whitespace-nowrap">
            {formatMarks(s.obtainedH, locale)}/{formatCount(s.fullMarks, locale)}
          </td>
        </tr>
      </tfoot>
    </table>
  ));
  return as === 'guardian' ? (
    <details className="rounded-lg border p-3" data-testid="scheme-breakdowns">
      <summary className="min-h-(--control-h) cursor-pointer content-center font-medium">
        {t('schemeTitle')}
      </summary>
      <div className="mt-2 flex flex-col gap-2">{body}</div>
    </details>
  ) : (
    // A page of its own after the card (.exam-page breaks after each page in print).
    <section
      className="exam-page bg-card mx-auto flex w-full max-w-[210mm] flex-col gap-2 rounded-xl border p-6 text-sm print:max-w-none print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black"
      data-testid="scheme-breakdowns"
    >
      <h2 className="font-medium">
        {t('schemeTitle')}: {name(card.student)} ({card.section.name}
        {card.roll != null && `, ${formatIdentifier(card.roll)}`})
      </h2>
      {body}
    </section>
  );
}
