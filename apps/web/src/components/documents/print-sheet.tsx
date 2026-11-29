'use client';

import {
  A4_PAPER,
  cropMarks,
  defaultSheet,
  documentDataFor,
  formatCount,
  pageSize,
  printOrder,
  sheetPositions,
  type DocumentCommon,
  type DocumentPerson,
  type IdCardVersionLayouts,
  type IssuedCardPrint,
  type PrintTemplate,
  type Sheet,
  type UiLocale,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';
import { DocumentSide, type SideImages } from './document-side';

// The print page's paper (sprint 1 P8, review focus 3): exact millimetre pages on named @page
// rules (globals.css: doc-cr80-l … doc-a4-l). On an A4 sheet the cards sit where
// sheetPositions puts them, backs mirrored for the printer's flip, crop marks 0.1 mm wide in the
// margins. Page sizes come from this fixed set, never from template data.

export type PrintPaper = 'sheet' | 'card';
export type PrintSides = 'both' | 'front' | 'back';

/** The named @page of a page and orientation (globals.css). */
export function namedPage(
  page: PrintTemplate['page'],
  orientation: PrintTemplate['orientation'],
): string {
  const p = page === 'CR80' ? 'cr80' : page === 'A5' ? 'a5' : 'a4';
  return `doc-${p}-${orientation === 'LANDSCAPE' ? 'l' : 'p'}`;
}

const mm = (tenths: number) => `${tenths / 10}mm`;

/** The sheet a print uses: the template's own, else the page's default, with the chosen flip. */
export function printSheet(template: PrintTemplate, duplex: Sheet['duplex'] | null): Sheet | null {
  const base = template.sheet ?? defaultSheet(template.page, template.orientation);
  if (!base) return null;
  return duplex ? { ...base, duplex } : base;
}

/** A student of the print: the live data, and the live card when one was issued (P9a). */
export type PrintPerson = DocumentPerson & { card?: IssuedCardPrint | null };

export interface PrintPagesProps {
  template: PrintTemplate;
  common: DocumentCommon;
  people: PrintPerson[];
  /** The layouts of older versions issued cards were printed with (P9a). */
  versions?: IdCardVersionLayouts;
  paper: PrintPaper;
  sides: PrintSides;
  duplex: Sheet['duplex'] | null;
  /** Object URLs: the institute's images by source, the photos by student id. */
  institute: SideImages;
  photos: ReadonlyMap<string, string>;
  fontsReady: boolean;
  onFit: (key: string, overflowing: boolean) => void;
  /** Screen scale (CSS zoom) so a sheet fits a phone; print is always 1. */
  zoom: number;
}

/** Every page of the print in the order the printer takes them. */
export function PrintPages({
  template,
  common,
  people,
  versions = {},
  paper,
  sides,
  duplex,
  institute,
  photos,
  fontsReady,
  onFit,
  zoom,
}: PrintPagesProps) {
  const sheet = paper === 'sheet' ? printSheet(template, duplex) : null;
  // A one-sided template prints its front only.
  const order = printOrder(people.length, sheet, template.back ? sides : 'front');
  const card = pageSize(template.page, template.orientation);
  const locale = template.locale as UiLocale;

  const side = (person: PrintPerson, which: 'front' | 'back', style?: CSSProperties) => {
    const card = person.card ?? null;
    // An issued card prints exactly as issued: its snapshot, the layout of its version and its
    // QR; an image only while it is the same file it was at issue (P9-J).
    const source =
      card && card.version !== template.version ? versions[String(card.version)] : template;
    const layout = which === 'front' ? source?.front : source?.back;
    if (!layout) return null;
    const id = person.student.id;
    const images: SideImages = card
      ? {
          'institute.logo': card.unchanged.logo ? (institute['institute.logo'] ?? null) : null,
          'institute.signature': card.unchanged.signature
            ? (institute['institute.signature'] ?? null)
            : null,
          'institute.seal': card.unchanged.seal ? (institute['institute.seal'] ?? null) : null,
          'student.photo': card.unchanged.photo ? (photos.get(id) ?? null) : null,
        }
      : { ...institute, 'student.photo': photos.get(id) ?? null };
    return (
      <div
        key={`${id}:${which}`}
        className="doc-card"
        data-testid="doc-card"
        data-side={which}
        data-student={id}
        data-serial={card?.serial}
        style={style}
      >
        <DocumentSide
          kind={template.kind}
          layout={layout}
          page={template.page}
          orientation={template.orientation}
          data={card ? card.data : documentDataFor(common, person)}
          locale={locale}
          images={images}
          qr={card?.verifyUrl ?? null}
          fontsReady={fontsReady}
          onFit={(over) => onFit(`${id}:${which}`, over)}
        />
      </div>
    );
  };

  return (
    <div className="doc-print print-area flex flex-col items-center gap-6" style={{ zoom }}>
      {order.map((p) => {
        const cards = people.slice(p.from, p.from + p.count);
        if (!sheet) {
          return (
            <section
              key={`${p.side}-${p.sheet}`}
              className="doc-page"
              data-testid="doc-page"
              data-page={namedPage(template.page, template.orientation)}
              data-side={p.side}
              style={{ width: mm(card.w), height: mm(card.h) }}
            >
              {side(cards[0]!, p.side)}
            </section>
          );
        }
        const at = sheetPositions(template.page, template.orientation, sheet, p.side);
        const marks =
          p.side === 'front' ? cropMarks(template.page, template.orientation, sheet) : [];
        return (
          <section
            key={`${p.side}-${p.sheet}`}
            className="doc-page doc-sheet"
            data-testid="doc-page"
            data-page="doc-a4-p"
            data-side={p.side}
            style={{ width: mm(A4_PAPER.w), height: mm(A4_PAPER.h), position: 'relative' }}
          >
            {cards.map((person, i) =>
              side(person, p.side, {
                position: 'absolute',
                left: mm(at[i]!.x),
                top: mm(at[i]!.y),
              }),
            )}
            {marks.length > 0 && (
              <svg
                aria-hidden
                className="doc-crop-marks"
                data-testid="doc-crop-marks"
                viewBox={`0 0 ${A4_PAPER.w} ${A4_PAPER.h}`}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: mm(A4_PAPER.w),
                  height: mm(A4_PAPER.h),
                }}
              >
                {marks.map((m, i) => (
                  <line
                    key={i}
                    x1={m.x1}
                    y1={m.y1}
                    x2={m.x2}
                    y2={m.y2}
                    stroke="#000000"
                    strokeWidth={1}
                  />
                ))}
              </svg>
            )}
          </section>
        );
      })}
    </div>
  );
}

/**
 * The printer check: a 100 mm ruler and a CR80 outline on one A4 page. Printed at 100 % they
 * measure exactly that; anything else means the print dialog is scaling ("Fit to page").
 */
export function TestPage({ locale, zoom }: { locale: UiLocale; zoom: number }) {
  const t = useTranslations('documents.print');
  const cr80 = pageSize('CR80', 'LANDSCAPE');
  return (
    <div className="doc-print print-area flex flex-col items-center" style={{ zoom }}>
      <section
        className="doc-page"
        data-testid="doc-test-page"
        data-page="doc-a4-p"
        style={{ width: mm(A4_PAPER.w), height: mm(A4_PAPER.h), position: 'relative' }}
      >
        <p style={{ position: 'absolute', left: '20mm', top: '20mm', width: '170mm' }}>
          {t('testPageText')}
        </p>
        <div style={{ position: 'absolute', left: '20mm', top: '50mm', width: '100mm' }}>
          <div style={{ borderTop: '0.3mm solid #000000', width: '100mm' }} />
          {Array.from({ length: 11 }, (_, i) => (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: `${i * 10}mm`,
                top: 0,
                height: i % 5 === 0 ? '5mm' : '3mm',
                borderLeft: '0.2mm solid #000000',
              }}
            >
              {i % 5 === 0 && (
                <span
                  style={{ position: 'absolute', top: '5.5mm', left: '-1.5mm', fontSize: '8pt' }}
                >
                  {formatCount(i * 10, locale)}
                </span>
              )}
            </div>
          ))}
          <p style={{ position: 'absolute', top: '11mm', fontSize: '9pt' }}>{t('ruler')}</p>
        </div>
        <div
          data-testid="doc-test-cr80"
          style={{
            position: 'absolute',
            left: '20mm',
            top: '80mm',
            width: mm(cr80.w),
            height: mm(cr80.h),
            border: '0.2mm solid #000000',
            boxSizing: 'border-box',
          }}
        >
          <p style={{ padding: '3mm', fontSize: '9pt' }}>{t('cr80Outline')}</p>
        </div>
      </section>
    </div>
  );
}
