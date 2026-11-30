'use client';

import {
  LAYOUT_LIMITS,
  ROUTINE_HEADINGS,
  admitRoutineRows,
  groupVerifyCode,
  pageSize,
  resolveText,
  type DocumentData,
  type DocumentFont,
  type DocumentKind,
  type DocumentOrientation,
  type DocumentPage,
  type BlockElement,
  type LayoutElement,
  type Layout,
  type TextElement,
  type UiLocale,
} from '@jantrik/shared';
import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { fitSize } from '@/lib/documents/fit';
import { isObjectUrl } from '@/lib/documents/print-assets';
import { QrCodeSvg } from './qr-code';

// The document renderer (sprint 1 P8, review focus 1). A side is drawn from validated data only:
// every element an absolutely placed box with numeric styles (millimetres, points) built here,
// colours checked again as #rrggbb, faces from a fixed map, text as React children (escaped),
// images only from object URLs this page made. No HTML, CSS or address from a template reaches
// the page. ESLint's react/no-danger and template-safety.test.ts guard this folder.

/** The four faces (decision P8-G): the app's own, through its CSS variables. */
const FONT_STACK: Record<DocumentFont, string> = {
  body: 'var(--font-body), var(--font-latin), var(--font-arabic), sans-serif',
  display: 'var(--font-display), var(--font-body), var(--font-latin), sans-serif',
  latin: 'var(--font-latin), var(--font-body), var(--font-arabic), sans-serif',
  arabic: 'var(--font-arabic), var(--font-body), var(--font-latin), sans-serif',
};

const JUSTIFY = { top: 'flex-start', middle: 'center', bottom: 'flex-end' } as const;
const ALIGN = { start: 'start', center: 'center', end: 'end', justify: 'justify' } as const;

/** A length in 0.1 mm as CSS millimetres (a finite number, or 0). */
const mm = (tenths: number): string => `${Number.isFinite(tenths) ? tenths / 10 : 0}mm`;
/** A validated colour, or the fallback: never a string the template made up. */
const hex = (value: string | null | undefined, fallback: string | null): string | undefined =>
  typeof value === 'string' && LAYOUT_LIMITS.hex.test(value) ? value : (fallback ?? undefined);
const between = (v: number, min: number, max: number) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;

/** Where a side's images come from: object URLs keyed by source (`student.photo`, `asset:<id>`). */
export type SideImages = Partial<Record<string, string | null>>;

export interface DocumentSideProps {
  /** The template's kind: a field it may not print stays empty. */
  kind: DocumentKind;
  layout: Layout;
  page: DocumentPage;
  orientation: DocumentOrientation;
  data: DocumentData;
  locale: UiLocale;
  images: SideImages;
  /** The fonts have arrived: shrink-to-fit runs (again). */
  fontsReady?: boolean;
  /** Called after fitting with whether any text still does not fit. */
  onFit?: (overflowing: boolean) => void;
  /** The verification QR's address (an issued document, P9a); without it the box stays empty. */
  qr?: string | null;
  className?: string;
  testId?: string;
}

/** One side of a document at its exact size in millimetres. */
export function DocumentSide({
  kind,
  layout,
  page,
  orientation,
  data,
  locale,
  images,
  fontsReady = false,
  onFit,
  qr = null,
  className,
  testId,
}: DocumentSideProps) {
  const size = pageSize(page, orientation);
  const ref = useRef<HTMLDivElement>(null);
  // Watermarks first (behind everything), then the rest in their order.
  const ordered = [
    ...layout.elements.filter((e) => e.layer === 'watermark'),
    ...layout.elements.filter((e) => e.layer !== 'watermark'),
  ];

  const reported = useRef<boolean | null>(null);
  // What the fitting depends on: the faces, the layout and the printed words (not the images, so
  // a photo arriving does not measure every text again).
  const words = layout.elements
    .map((e) => (e.type === 'text' ? resolveText(e.content, data, locale, kind) : ''))
    .join('\u0000');
  const onFitRef = useRef(onFit);
  useLayoutEffect(() => {
    onFitRef.current = onFit;
  });
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let overflowing = false;
    for (const box of root.querySelectorAll<HTMLElement>('[data-doc-text]')) {
      if (fitText(box, fontsReady)) overflowing = true;
    }
    root.toggleAttribute('data-overflow', overflowing);
    // Told once per change, so a parent that keeps the count does not render in a loop.
    if (reported.current !== overflowing) {
      reported.current = overflowing;
      onFitRef.current?.(overflowing);
    }
  }, [fontsReady, layout, words]);

  return (
    <div
      ref={ref}
      className={['doc-side', className].filter(Boolean).join(' ')}
      data-testid={testId}
      style={{
        position: 'relative',
        width: mm(size.w),
        height: mm(size.h),
        overflow: 'hidden',
        background: hex(layout.background, '#ffffff'),
        color: '#000000',
      }}
    >
      {ordered.map((e, i) => (
        <Element
          key={e.id}
          element={e}
          z={i + 1}
          kind={kind}
          data={data}
          locale={locale}
          images={images}
          qr={qr}
        />
      ))}
    </div>
  );
}

/**
 * Fits a text box: `shrink` finds the largest size on the 0.5 pt grid, down to 6 pt (decision
 * P8-I), by a binary search (a handful of measurements; review round 1 of #41). Returns whether it
 * still overflows (the preview outlines it; the print clips).
 */
function fitText(box: HTMLElement, fontsReady: boolean): boolean {
  const inner = box.firstElementChild as HTMLElement | null;
  if (!inner) return false;
  const size = Number(box.dataset['size']);
  const overflowsAt = (tenthsPt: number) => {
    inner.style.fontSize = `${tenthsPt / 10}pt`;
    return inner.scrollHeight > box.clientHeight + 0.5 || inner.scrollWidth > box.clientWidth + 0.5;
  };
  let over: boolean;
  if (box.dataset['fit'] === 'shrink' && fontsReady) {
    const fit = fitSize(size, LAYOUT_LIMITS.shrinkMin, 5, (s) => !overflowsAt(s));
    // The search leaves the last size it measured applied: set the one it found, if another,
    // without measuring again.
    if (fit.last !== fit.size) inner.style.fontSize = `${fit.size / 10}pt`;
    over = !fit.fits;
  } else {
    over = overflowsAt(size);
  }
  box.toggleAttribute('data-overflow', over);
  return over;
}

function Element({
  element: e,
  z,
  kind,
  data,
  locale,
  images,
  qr,
}: {
  element: LayoutElement;
  z: number;
  kind: DocumentKind;
  data: DocumentData;
  locale: UiLocale;
  images: SideImages;
  qr: string | null;
}) {
  const style: CSSProperties = {
    position: 'absolute',
    left: mm(e.x),
    top: mm(e.y),
    width: mm(e.w),
    height: mm(e.h),
    zIndex: z,
    opacity: between(e.opacity, 0, 100) / 100,
    transform: e.rotate ? `rotate(${between(e.rotate, 0, 270)}deg)` : undefined,
    transformOrigin: 'center',
    boxSizing: 'border-box',
  };
  switch (e.type) {
    case 'text':
      return <TextBox element={e} style={style} kind={kind} data={data} locale={locale} />;
    case 'image': {
      const key = typeof e.source === 'object' ? `asset:${e.source.asset}` : e.source;
      const url = images[key];
      const border = e.border
        ? `${mm(between(e.border.width, 0, 20))} solid ${hex(e.border.color, '#000000')}`
        : undefined;
      return (
        <div
          data-doc-image={key}
          style={{
            ...style,
            border,
            borderRadius: mm(between(e.radius, 0, 100)),
            overflow: 'hidden',
          }}
        >
          {isObjectUrl(url) && (
            // Object URLs of images this page fetched and decoded, never an address from data.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt=""
              draggable={false}
              style={{
                display: 'block',
                width: '100%',
                height: '100%',
                objectFit: e.fit === 'cover' ? 'cover' : 'contain',
              }}
            />
          )}
        </div>
      );
    }
    case 'qr': {
      // An issued document's verification QR (P9a), drawn from its module matrix; a document not
      // issued yet prints the box empty (decision P8-A). With showCode, the code in groups of four
      // on one line under it (P9-R).
      if (!qr) return <div data-doc-qr="" className="doc-placeholder" style={style} />;
      const code = e.showCode ? data.document.verifyCode : null;
      const side = code ? Math.min(e.w, e.h - 40) : Math.min(e.w, e.h);
      return (
        <div
          data-doc-qr={qr}
          style={{ ...style, display: 'flex', flexDirection: 'column', alignItems: 'center' }}
        >
          <div style={{ width: mm(side), height: mm(side) }}>
            <QrCodeSvg value={qr} />
          </div>
          {code && (
            <span
              data-doc-qr-code=""
              style={{
                display: 'block',
                fontFamily: FONT_STACK.latin,
                fontSize: '5.5pt',
                lineHeight: 1,
                marginTop: '0.6mm',
                whiteSpace: 'nowrap',
                letterSpacing: '0.02em',
              }}
            >
              {groupVerifyCode(code)}
            </span>
          )}
        </div>
      );
    }
    case 'rect':
      return (
        <div
          style={{
            ...style,
            background: hex(e.fill, null),
            border:
              e.stroke && e.strokeWidth > 0
                ? `${mm(between(e.strokeWidth, 0, 50))} solid ${hex(e.stroke, '#000000')}`
                : undefined,
            borderRadius: mm(between(e.radius, 0, 100)),
          }}
        />
      );
    case 'line':
      return (
        <div style={style}>
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: '50%',
              transform: 'translateY(-50%)',
              borderTop: `${mm(between(e.strokeWidth, 1, 50))} ${
                e.dash === 'dashed' ? 'dashed' : e.dash === 'dotted' ? 'dotted' : 'solid'
              } ${hex(e.stroke, '#000000')}`,
            }}
          />
        </div>
      );
    case 'block':
      // The admit card's routine (sprint 1 P9b): the student's own papers when the data has them;
      // without (the designer's preview of another kind), an outline on screen, nothing on paper.
      if (e.block === 'exam_routine' && data.routine) {
        return <RoutineBlock element={e} style={style} data={data} locale={locale} />;
      }
      return <div data-doc-block={e.block} className="doc-placeholder" style={style} />;
    default:
      return null;
  }
}

/** Points per millimetre. */
const PT_PER_MM = 72 / 25.4;

/**
 * The admit card's routine: date, time and subject of each of the student's papers, in the
 * template's language, as a table filling the block. The type follows the rows: as large as fits
 * the box (header and rows at about 1.45 lines each), between 6 and 9 pt; rows past the box are
 * clipped (marked data-overflow).
 */
function RoutineBlock({
  element: e,
  style,
  data,
  locale,
}: {
  element: BlockElement;
  style: CSSProperties;
  data: DocumentData;
  locale: UiLocale;
}) {
  const rows = admitRoutineRows(data, locale);
  const words = ROUTINE_HEADINGS[locale] ?? ROUTINE_HEADINGS.bn;
  const rowMm = e.h / 10 / (rows.length + 1);
  const pt = between(Math.floor((rowMm * PT_PER_MM) / 1.45 / 0.5) * 0.5, 6, 9);
  const cell: CSSProperties = {
    padding: '0.3mm 1mm',
    textAlign: 'start',
    borderBottom: '0.15mm solid #9ca3af',
    whiteSpace: 'nowrap',
  };
  return (
    <div
      data-doc-block={e.block}
      data-overflow={(rows.length + 1) * pt * 1.45 > (e.h / 10) * PT_PER_MM ? '' : undefined}
      style={{ ...style, overflow: 'hidden' }}
    >
      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          fontFamily: locale === 'bn' ? FONT_STACK.body : FONT_STACK.latin,
          fontSize: `${pt}pt`,
          lineHeight: 1.3,
          color: '#000000',
        }}
      >
        <thead>
          <tr>
            {[words.date, words.time, words.subject].map((w) => (
              <th
                key={w}
                scope="col"
                style={{ ...cell, fontWeight: 600, borderBottom: '0.25mm solid #000000' }}
              >
                {w}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} data-doc-routine-row="">
              <td style={cell}>{r.date}</td>
              <td style={cell}>{r.time}</td>
              <td style={{ ...cell, whiteSpace: 'normal', width: '60%' }}>{r.subject}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TextBox({
  element: e,
  style,
  kind,
  data,
  locale,
}: {
  element: TextElement;
  style: CSSProperties;
  kind: DocumentKind;
  data: DocumentData;
  locale: UiLocale;
}) {
  const font = FONT_STACK[e.font] ?? FONT_STACK.body;
  const weight = [400, 500, 600, 700].includes(e.weight) ? e.weight : 400;
  return (
    <div
      data-doc-text={e.id}
      data-size={between(e.size, LAYOUT_LIMITS.fontSize.min, LAYOUT_LIMITS.fontSize.max)}
      data-fit={e.fit === 'shrink' ? 'shrink' : 'wrap'}
      data-font={e.font}
      className="doc-text"
      style={{
        ...style,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: JUSTIFY[e.valign] ?? 'flex-start',
        overflow: 'hidden',
      }}
    >
      <span
        style={{
          display: 'block',
          fontFamily: font,
          fontWeight: weight,
          fontSize: `${between(e.size, 50, 720) / 10}pt`,
          lineHeight: between(e.lineHeight, 100, 200) / 100,
          color: hex(e.color, '#000000'),
          textAlign: ALIGN[e.align] ?? 'start',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {resolveText(e.content, data, locale, kind)}
      </span>
    </div>
  );
}
