// The layout model (sprint 1 P8, docs/documents.md): a template side is data, never markup. Every
// number is an integer: positions and sizes in 0.1 mm, font sizes in 0.1 pt. The zod schema that
// enforces these shapes is layout-schema.ts (the API on every save); this module has the types
// and the limits only, so the print page never loads zod.

import type { Hex } from '../color.js';
import type { DocumentFieldKey } from './fields.js';
import type { DocumentKind } from './pages.js';

/** The layout schema's version (`schema_version` in the tables). */
export const LAYOUT_VERSION = 1;

export const ELEMENT_TYPES = ['text', 'image', 'qr', 'rect', 'line', 'block'] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];

/**
 * The four faces a document may use, all the app's own (decision P8-G): Noto Sans Bengali,
 * Anek Bangla (600 only), Plus Jakarta Sans, Noto Naskh Arabic.
 */
export const DOCUMENT_FONTS = ['body', 'display', 'latin', 'arabic'] as const;
export type DocumentFont = (typeof DOCUMENT_FONTS)[number];

export const FONT_WEIGHTS = [400, 500, 600, 700] as const;
export type FontWeight = (typeof FONT_WEIGHTS)[number];

export const ROTATIONS = [0, 90, 180, 270] as const;
export type Rotation = (typeof ROTATIONS)[number];

export const TEXT_ALIGNS = ['start', 'center', 'end', 'justify'] as const;
export const TEXT_VALIGNS = ['top', 'middle', 'bottom'] as const;
export const TEXT_FITS = ['wrap', 'shrink'] as const;
export const IMAGE_FITS = ['contain', 'cover'] as const;
export const LINE_DASHES = ['solid', 'dashed', 'dotted'] as const;
export const LAYERS = ['normal', 'watermark'] as const;

/** Images a layout may name; its own artwork is `{ asset: <id> }` (P8b). */
export const IMAGE_SOURCES = [
  'student.photo',
  'institute.logo',
  'institute.signature',
  'institute.seal',
] as const;
export type NamedImageSource = (typeof IMAGE_SOURCES)[number];

/** Data-driven blocks P9 fills (the admit card's routine). */
export const DOCUMENT_BLOCKS = ['exam_routine'] as const;
export type DocumentBlock = (typeof DOCUMENT_BLOCKS)[number];

/** The bounds the schema enforces (and the database's CHECKs back). */
export const LAYOUT_LIMITS = {
  /** Elements per side. */
  elements: 80,
  /** Segments per text element. */
  segments: 40,
  /** Static characters per text element, all segments together. */
  staticChars: 500,
  /** A side as the database stores it (octet_length(front::text), the CHECK). */
  sideBytes: 65_536,
  /** A sheet likewise. */
  sheetBytes: 2048,
  /** Smallest width and height of an element (lines excepted): 1 mm. */
  minBox: 10,
  /** Font size in 0.1 pt. */
  fontSize: { min: 50, max: 720 },
  /** "Shrink to fit" stops here: 6 pt (decision P8-I). */
  shrinkMin: 60,
  lineHeight: { min: 100, max: 200 },
  opacity: { min: 10, max: 100 },
  watermarkOpacity: 30,
  /** QR width in 0.1 mm (12–80 mm; the designer warns under 16 mm), and its code's row. */
  qr: { min: 120, max: 800, warn: 160, codeRow: 40 },
  border: { min: 1, max: 20 },
  radius: { max: 100 },
  strokeWidth: { max: 50 },
  /** Element ids: short, lower-case letters and digits. */
  id: /^[a-z0-9]{1,12}$/,
  /** Colours: `#rrggbb` only. */
  hex: /^#[0-9a-f]{6}$/i,
} as const;

/** What every element has: a box in 0.1 mm, a rotation about its centre, an opacity. */
export interface ElementBase {
  /** Unique within the side. */
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotate: Rotation;
  /** 10–100 (%). */
  opacity: number;
  /** A watermark sits behind everything, at most 30 % opaque. */
  layer: (typeof LAYERS)[number];
}

/** A run of static text or one field's value. */
export type TextSegment = { s: string } | { f: DocumentFieldKey };

export interface TextElement extends ElementBase {
  type: 'text';
  content: TextSegment[];
  font: DocumentFont;
  /** 0.1 pt. */
  size: number;
  /** The display face has 600 only. */
  weight: FontWeight;
  color: Hex;
  align: (typeof TEXT_ALIGNS)[number];
  valign: (typeof TEXT_VALIGNS)[number];
  /** 100–200 (%). */
  lineHeight: number;
  fit: (typeof TEXT_FITS)[number];
}

export interface ImageElement extends ElementBase {
  type: 'image';
  source: NamedImageSource | { asset: string };
  fit: (typeof IMAGE_FITS)[number];
  border: { color: Hex; width: number } | null;
  radius: number;
}

/**
 * The verification QR (P9 supplies its address per document; never in the layout). `h` = `w`, or
 * `w` + 4 mm with `showCode` (the code on one line under the QR).
 */
export interface QrElement extends ElementBase {
  type: 'qr';
  showCode: boolean;
}

export interface RectElement extends ElementBase {
  type: 'rect';
  fill: Hex | null;
  stroke: Hex | null;
  strokeWidth: number;
  radius: number;
}

/** A line across its box's middle; rotate it 90° for a vertical one. */
export interface LineElement extends ElementBase {
  type: 'line';
  stroke: Hex;
  strokeWidth: number;
  dash: (typeof LINE_DASHES)[number];
}

/** A data-driven block: the admit card's exam routine (P9 fills it). */
export interface BlockElement extends ElementBase {
  type: 'block';
  block: DocumentBlock;
}

export type LayoutElement =
  TextElement | ImageElement | QrElement | RectElement | LineElement | BlockElement;

/** One side of a template (schema version 1). */
export interface Layout {
  v: 1;
  background: Hex | null;
  /** MARKSHEET only: the header and footer bands' heights in 0.1 mm (S29). */
  bands: { header: number; footer: number } | null;
  /** At most 80; drawn in order (later on top), watermarks first. */
  elements: LayoutElement[];
}

/** Several cards on one A4 sheet (decision P8-K); only for pages smaller than A4. */
export interface Sheet {
  paper: 'A4';
  /** 1–6 each. */
  cols: number;
  rows: number;
  /** 0–100 (0.1 mm); 0 = cards butt, one cut per line. */
  gapX: number;
  gapY: number;
  /** 3 mm marks in the margins, 2 mm from the cards. */
  cropMarks: boolean;
  /** Which edge the printer flips on; `none`: backs are not mirrored. */
  duplex: 'long' | 'short' | 'none';
}

export const SHEET_DUPLEX = ['long', 'short', 'none'] as const;
export const SHEET_LIMITS = { cols: 6, rows: 6, gap: 100 } as const;

/** An issue found in a layout: where (`front.elements.3.color`) and what (a short code). */
export interface LayoutIssue {
  path: string;
  code: string;
}

// Characters a document never holds (review rounds 1 and 2 of #41): C0 controls, DEL and the C1
// controls U+0080–U+009F (PostgreSQL refuses a NUL in text and jsonb; the others only hide or
// break what prints; NEL U+0085 is a line break no text shows), a surrogate without its pair
// (not valid Unicode; jsonb refuses it), and the bidi embeddings, overrides and isolates
// (U+202A–202E, U+2066–2069), which reorder what is shown. Text may keep line breaks and tabs.
// eslint-disable-next-line no-control-regex
const CONTROLS_IN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Whether a string is plain, printable text: no control characters (line breaks and tabs only
 * where `breaks` allows them), no lone surrogates, no bidi controls.
 */
export function isPlainText(value: string, breaks: boolean): boolean {
  return (
    !(breaks ? CONTROLS_IN_TEXT : CONTROLS).test(value) &&
    !LONE_SURROGATE.test(value) &&
    !BIDI_CONTROLS.test(value)
  );
}

/**
 * JSON with its object keys sorted: two values are the same document when these are equal (a
 * jsonb read back has its own key order). Used to tell an unchanged save from a change.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Every static text of an element, joined (for the 500-character limit). */
export const staticText = (content: readonly TextSegment[]): string =>
  content.map((c) => ('s' in c ? c.s : '')).join('');

/** The artwork ids a side names (`{ asset }` image sources). */
export function layoutAssetIds(layout: Layout | null | undefined): string[] {
  return (layout?.elements ?? []).flatMap((e) =>
    e.type === 'image' && typeof e.source === 'object' ? [e.source.asset] : [],
  );
}

/** A side with no elements; a marksheet's gets header and footer bands of 45 and 35 mm. */
export function blankLayout(kind: DocumentKind, pageHeight: number): Layout {
  return {
    v: 1,
    background: null,
    bands:
      kind === 'MARKSHEET'
        ? {
            header: Math.min(450, Math.floor(pageHeight / 3)),
            footer: Math.min(350, Math.floor(pageHeight / 3)),
          }
        : null,
    elements: [],
  };
}
