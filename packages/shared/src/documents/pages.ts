// Documents (sprint 1 P8, docs/documents.md): the kinds, the pages and their sizes. No zod here:
// the web's print page imports these; the schemas are in layout-schema.ts and api-schema.ts.

/** What a template prints (the database enum `document_kind`). */
export const DOCUMENT_KINDS = ['ID_CARD', 'ADMIT_CARD', 'TC', 'TESTIMONIAL', 'MARKSHEET'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/**
 * The kinds P9 registers (an issued document with a serial and a verification QR, decision
 * P9-F). Only these may place a QR or the serial and verification fields.
 */
export const REGISTERED_KINDS = [
  'ID_CARD',
  'TC',
  'TESTIMONIAL',
  'MARKSHEET',
] as const satisfies readonly DocumentKind[];

/** Kinds that belong to the exams module: their templates also need EXAMS enabled. */
export const EXAM_DOCUMENT_KINDS = [
  'ADMIT_CARD',
  'MARKSHEET',
] as const satisfies readonly DocumentKind[];

/** The page a template is laid out on (the database enum `document_page`). */
export const DOCUMENT_PAGES = ['CR80', 'A5', 'A4'] as const;
export type DocumentPage = (typeof DOCUMENT_PAGES)[number];

export const DOCUMENT_ORIENTATIONS = ['PORTRAIT', 'LANDSCAPE'] as const;
export type DocumentOrientation = (typeof DOCUMENT_ORIENTATIONS)[number];

/** A width and height in 0.1 mm. */
export interface PageSize {
  w: number;
  h: number;
}

/**
 * Portrait sizes in 0.1 mm. CR80 is ISO ID-1 (53.98 × 85.60 mm), 0.02 mm below any printer's
 * accuracy rounded away.
 */
export const PAGE_SIZES: Record<DocumentPage, PageSize> = {
  CR80: { w: 540, h: 856 },
  A5: { w: 1480, h: 2100 },
  A4: { w: 2100, h: 2970 },
};

/**
 * How far every element keeps from the page's edges, in 0.1 mm: office printers cannot print the
 * outer 5 mm of A4 and A5; card printers print a CR80 card edge to edge.
 */
export const SAFE_MARGIN: Record<DocumentPage, number> = { CR80: 0, A5: 50, A4: 50 };

/** The page's width and height in 0.1 mm; landscape swaps them. */
export function pageSize(page: DocumentPage, orientation: DocumentOrientation): PageSize {
  const { w, h } = PAGE_SIZES[page];
  return orientation === 'LANDSCAPE' ? { w: h, h: w } : { w, h };
}

export const isRegisteredKind = (kind: DocumentKind): boolean =>
  (REGISTERED_KINDS as readonly DocumentKind[]).includes(kind);

export const isExamDocumentKind = (kind: DocumentKind): boolean =>
  (EXAM_DOCUMENT_KINDS as readonly DocumentKind[]).includes(kind);
