'use client';

import {
  pageSize,
  type DocumentData,
  type IdCardPrintData,
  type IssuedDocumentPrint,
  type PrintTemplate,
  type SnapshotImages,
  type UiLocale,
} from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useFitZoom } from '@/lib/documents/api';
import { ImageCache } from '@/lib/documents/image-cache';
import { loadFaces } from '@/lib/documents/load-faces';
import { usedFaces } from '@/lib/documents/print-assets';
import { usePrintAssets } from '@/lib/documents/use-print-assets';
import { DocumentSide, type SideImages } from './document-side';
import { namedPage } from './print-sheet';

// One A4 paper (sprint 1 P9b: a transfer certificate or a testimonial), on screen and in print:
// an issued document exactly as issued (its snapshot, its template version, its QR; an image only
// while it is the same file it was at issue, P9-J), or a preview of one not issued yet (the QR
// box empty). The browser prints it (P8-D); Print waits for the faces and the images.

/** The print data shape the image loader takes, for the people of one template's papers. */
function asPrintData(template: PrintTemplate, papers: DocumentData[]): IdCardPrintData {
  const data = papers[0]!;
  return {
    template,
    common: {
      institute: data.institute,
      labels: data.labels,
      document: data.document,
      images: {
        logo: data.images.logo,
        signature: data.images.signature,
        seal: data.images.seal,
      },
    },
    students: papers.map((d) => ({
      student: d.student,
      enrolment: d.enrolment,
      guardian: d.guardian,
      photo: d.images.photo,
      card: null,
    })),
    versions: {},
    elsewhere: [],
    total: papers.length,
    part: 1,
    parts: 1,
  };
}

const mm = (tenths: number) => `${tenths / 10}mm`;

export function PaperPrint({
  template,
  data,
  verifyUrl,
  unchanged,
  serial = null,
  actions,
}: {
  template: PrintTemplate;
  data: DocumentData;
  /** The QR's address of an issued document; null for a preview (the box stays empty). */
  verifyUrl: string | null;
  /** An issued document: which of its images are still the files of the issue; null: a preview. */
  unchanged: SnapshotImages | null;
  serial?: string | null;
  /** Buttons before Print (the wizard's Back, Issue). */
  actions?: ReactNode;
}) {
  const t = useTranslations('documents.print');
  const tl = useTranslations('documents.leaving');
  const [cache] = useState(() => new ImageCache());
  useEffect(() => () => cache.clear(), [cache]);
  const printData = useMemo(() => asPrintData(template, [data]), [template, data]);
  const assets = usePrintAssets(printData, cache);

  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let live = true;
    void loadFaces(usedFaces([template.front, template.back])).then(() => {
      if (live) setFontsReady(true);
    });
    return () => {
      live = false;
    };
  }, [template]);

  const [overflow, setOverflow] = useState(false);
  const size = pageSize(template.page, template.orientation);
  const [fitRef, zoom] = useFitZoom(size.w / 10);
  const ready = assets.done && fontsReady;
  const keep = (slot: keyof SnapshotImages) => !unchanged || unchanged[slot];
  const images: SideImages = {
    'institute.logo': keep('logo') ? (assets.institute['institute.logo'] ?? null) : null,
    'institute.signature': keep('signature')
      ? (assets.institute['institute.signature'] ?? null)
      : null,
    'institute.seal': keep('seal') ? (assets.institute['institute.seal'] ?? null) : null,
    'student.photo': keep('photo') ? (assets.photos.get(data.student.id) ?? null) : null,
  };
  const locale = template.locale as UiLocale;
  const sides = [template.front, template.back].filter((s) => !!s);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {actions}
        <span className="flex-1" />
        <Button onClick={() => window.print()} disabled={!ready} data-testid="print">
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <div className="flex flex-col gap-1 text-sm print:hidden">
        <p aria-live="polite" data-testid="doc-print-status">
          {ready ? t('hundredPercent') : t('preparingFonts')}
        </p>
        {overflow && fontsReady && (
          <p className="text-destructive" data-testid="doc-print-overflow">
            {tl('overflow')}
          </p>
        )}
        {assets.failed && <p className="text-warning">{t('photosFailed')}</p>}
      </div>
      <div ref={fitRef} className="w-full min-w-0">
        <div className="doc-print print-area flex flex-col items-center gap-6" style={{ zoom }}>
          {sides.map((layout, i) => (
            <section
              key={i}
              className="doc-page"
              data-testid="doc-page"
              data-page={namedPage(template.page, template.orientation)}
              data-side={i === 0 ? 'front' : 'back'}
              style={{ width: mm(size.w), height: mm(size.h) }}
            >
              <div
                className="doc-card"
                data-testid="doc-card"
                data-side={i === 0 ? 'front' : 'back'}
                data-student={data.student.id}
                data-serial={serial ?? undefined}
              >
                <DocumentSide
                  kind={template.kind}
                  layout={layout}
                  page={template.page}
                  orientation={template.orientation}
                  data={data}
                  locale={locale}
                  images={images}
                  qr={verifyUrl}
                  fontsReady={fontsReady}
                  onFit={setOverflow}
                />
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Loads the faces a template uses; true once they are in. */
function useFacesReady(template: PrintTemplate): boolean {
  const [ready, setReady] = useState<PrintTemplate | null>(null);
  useEffect(() => {
    let live = true;
    void loadFaces(usedFaces([template.front, template.back])).then(() => {
      if (live) setReady(template);
    });
    return () => {
      live = false;
    };
  }, [template]);
  return ready === template;
}

/**
 * Many issued papers of one template (a batch of testimonials, workload item 3): every page in
 * one print, behind one Print button that waits for the faces and all the images. The pages are
 * the same as one paper's ({@link PaperPrint}), each with its own serial and QR.
 */
export function PapersPrint({ papers }: { papers: IssuedDocumentPrint[] }) {
  const t = useTranslations('documents.print');
  const tl = useTranslations('documents.leaving');
  const [cache] = useState(() => new ImageCache());
  useEffect(() => () => cache.clear(), [cache]);
  const template = papers[0]!.template;
  const printData = useMemo(
    () =>
      asPrintData(
        template,
        papers.map((p) => p.data),
      ),
    [template, papers],
  );
  const assets = usePrintAssets(printData, cache);
  const fontsReady = useFacesReady(template);
  const [overflowing, setOverflowing] = useState<ReadonlySet<string>>(new Set());
  const fits = useCallback(
    (id: string, over: boolean) =>
      setOverflowing((prev) => {
        if (prev.has(id) === over) return prev;
        const next = new Set(prev);
        if (over) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const size = pageSize(template.page, template.orientation);
  const [fitRef, zoom] = useFitZoom(size.w / 10);
  const ready = assets.done && fontsReady;
  const locale = template.locale as UiLocale;
  const sides = [template.front, template.back].filter((side) => !!side);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <span className="flex-1" />
        <Button onClick={() => window.print()} disabled={!ready} data-testid="print">
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <div className="flex flex-col gap-1 text-sm print:hidden">
        <p aria-live="polite" data-testid="doc-print-status">
          {ready ? t('hundredPercent') : t('preparingFonts')}
        </p>
        {overflowing.size > 0 && fontsReady && (
          <p className="text-destructive" data-testid="doc-print-overflow">
            {tl('overflow')}
          </p>
        )}
        {assets.failed && <p className="text-warning">{t('photosFailed')}</p>}
      </div>
      <div ref={fitRef} className="w-full min-w-0">
        <div className="doc-print print-area flex flex-col items-center gap-6" style={{ zoom }}>
          {papers.map((paper) => {
            const keep = (slot: keyof SnapshotImages) => paper.unchanged[slot];
            const images: SideImages = {
              'institute.logo': keep('logo') ? (assets.institute['institute.logo'] ?? null) : null,
              'institute.signature': keep('signature')
                ? (assets.institute['institute.signature'] ?? null)
                : null,
              'institute.seal': keep('seal') ? (assets.institute['institute.seal'] ?? null) : null,
              'student.photo': keep('photo')
                ? (assets.photos.get(paper.data.student.id) ?? null)
                : null,
            };
            return sides.map((layout, i) => (
              <section
                key={`${paper.id}:${i}`}
                className="doc-page"
                data-testid="doc-page"
                data-page={namedPage(template.page, template.orientation)}
                data-side={i === 0 ? 'front' : 'back'}
                style={{ width: mm(size.w), height: mm(size.h) }}
              >
                <div
                  className="doc-card"
                  data-testid="doc-card"
                  data-side={i === 0 ? 'front' : 'back'}
                  data-student={paper.data.student.id}
                  data-serial={paper.serial}
                >
                  <DocumentSide
                    kind={template.kind}
                    layout={layout}
                    page={template.page}
                    orientation={template.orientation}
                    data={paper.data}
                    locale={locale}
                    images={images}
                    qr={paper.verifyUrl}
                    fontsReady={fontsReady}
                    onFit={(over) => fits(`${paper.id}:${i}`, over)}
                  />
                </div>
              </section>
            ));
          })}
        </div>
      </div>
    </div>
  );
}
