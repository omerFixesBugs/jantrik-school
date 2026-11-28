import { z } from 'zod';
import { fieldAllowed } from './fields.js';
import {
  DOCUMENT_BLOCKS,
  DOCUMENT_FONTS,
  FONT_WEIGHTS,
  IMAGE_FITS,
  IMAGE_SOURCES,
  LAYERS,
  LAYOUT_LIMITS as L,
  LINE_DASHES,
  ROTATIONS,
  SHEET_DUPLEX,
  SHEET_LIMITS,
  TEXT_ALIGNS,
  TEXT_FITS,
  TEXT_VALIGNS,
  isPlainText,
  staticText,
  type Layout,
  type LayoutElement,
  type LayoutIssue,
  type Sheet,
} from './layout.js';
import {
  SAFE_MARGIN,
  isRegisteredKind,
  pageSize,
  type DocumentKind,
  type DocumentOrientation,
  type DocumentPage,
} from './pages.js';

// The layout schema (sprint 1 P8, review focus 1): every object strict, so an unknown key anywhere
// (`style`, `html`, `src`, `url`) is refused; colours only `#rrggbb`, fonts one of four names,
// every number an integer in range. Text is plain strings and whitelisted fields. The API runs it
// on every save; nothing a template holds ever reaches the page as markup, CSS or a URL.

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const hex = z.string().regex(L.hex);

/** The largest coordinate any page has (A4's 297 mm); the page check is in the refinement. */
const COORD = 2970;

const base = {
  id: z.string().regex(L.id),
  x: int(0, COORD),
  y: int(0, COORD),
  w: int(1, COORD),
  h: int(1, COORD),
  rotate: z.literal(ROTATIONS),
  opacity: int(L.opacity.min, L.opacity.max),
  layer: z.enum(LAYERS),
};

/** A field key's shape; whether the kind may print it is checked with the page. */
const fieldKey = z.string().regex(/^[a-z]+\.[a-z0-9_]{1,40}$/);

const segment = z.union([
  z.strictObject({
    s: z
      .string()
      .max(L.staticChars)
      .refine((v) => isPlainText(v, true), { message: 'invalid_characters' }),
  }),
  z.strictObject({ f: fieldKey }),
]);

const textElement = z.strictObject({
  ...base,
  type: z.literal('text'),
  content: z.array(segment).min(1).max(L.segments),
  font: z.enum(DOCUMENT_FONTS),
  size: int(L.fontSize.min, L.fontSize.max),
  weight: z.literal(FONT_WEIGHTS),
  color: hex,
  align: z.enum(TEXT_ALIGNS),
  valign: z.enum(TEXT_VALIGNS),
  lineHeight: int(L.lineHeight.min, L.lineHeight.max),
  fit: z.enum(TEXT_FITS),
});

const imageElement = z.strictObject({
  ...base,
  type: z.literal('image'),
  source: z.union([z.enum(IMAGE_SOURCES), z.strictObject({ asset: z.uuid() })]),
  fit: z.enum(IMAGE_FITS),
  border: z.strictObject({ color: hex, width: int(L.border.min, L.border.max) }).nullable(),
  radius: int(0, L.radius.max),
});

const qrElement = z.strictObject({
  ...base,
  type: z.literal('qr'),
  showCode: z.boolean(),
});

const rectElement = z.strictObject({
  ...base,
  type: z.literal('rect'),
  fill: hex.nullable(),
  stroke: hex.nullable(),
  strokeWidth: int(0, L.strokeWidth.max),
  radius: int(0, L.radius.max),
});

const lineElement = z.strictObject({
  ...base,
  type: z.literal('line'),
  stroke: hex,
  strokeWidth: int(1, L.strokeWidth.max),
  dash: z.enum(LINE_DASHES),
});

const blockElement = z.strictObject({
  ...base,
  type: z.literal('block'),
  block: z.enum(DOCUMENT_BLOCKS),
});

const element = z.discriminatedUnion('type', [
  textElement,
  imageElement,
  qrElement,
  rectElement,
  lineElement,
  blockElement,
]);

/** The shape of a side, whatever its kind and page (the refinement adds those rules). */
const layoutShape = z.strictObject({
  v: z.literal(1),
  background: hex.nullable(),
  bands: z.strictObject({ header: int(0, COORD), footer: int(0, COORD) }).nullable(),
  elements: z.array(element).max(L.elements),
});

/** Bytes of a JSON value as PostgreSQL prints a jsonb (`{"a": 1, "b": [1, 2]}`), in UTF-8. */
export function jsonbTextBytes(value: unknown): number {
  const utf8 = (text: string): number => {
    let n = 0;
    // Code points; JSON.stringify escapes lone surrogates, so none is left here.
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    }
    return n;
  };
  const size = (v: unknown): number => {
    if (Array.isArray(v)) {
      return 2 + v.reduce<number>((n, x) => n + size(x), 0) + Math.max(0, v.length - 1) * 2;
    }
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v);
      return (
        2 +
        entries.reduce<number>((n, [k, x]) => n + size(k) + 2 + size(x), 0) +
        Math.max(0, entries.length - 1) * 2
      );
    }
    return utf8(JSON.stringify(v) ?? 'null');
  };
  return size(value);
}

/** The box an element covers on the page: a 90° or 270° turn about its centre swaps its sides. */
function coveredBox(e: LayoutElement): { x2: number; y2: number; w2: number; h2: number } {
  // Doubled, so a half unit from the centre stays an integer.
  const turned = e.rotate === 90 || e.rotate === 270;
  const w = turned ? e.h : e.w;
  const h = turned ? e.w : e.h;
  return { x2: 2 * e.x + e.w - w, y2: 2 * e.y + e.h - h, w2: 2 * w, h2: 2 * h };
}

/**
 * A side of a template of this kind on this page. Beyond the shape: every element inside the page
 * (and its 5 mm safe area on A4 and A5), at least 1 mm (lines excepted), ids unique, fields and
 * blocks the kind may print, at most one QR (registered kinds only, 12–80 mm), the marksheet's
 * bands, the size the database stores.
 */
export function layoutSchema(
  kind: DocumentKind,
  page: DocumentPage,
  orientation: DocumentOrientation,
) {
  const size = pageSize(page, orientation);
  const margin = SAFE_MARGIN[page];
  return layoutShape.superRefine((side, ctx) => {
    const issue = (code: string, path: (string | number)[]) =>
      ctx.addIssue({ code: 'custom', message: code, path });

    if (jsonbTextBytes(side) > L.sideBytes) issue('too_large', []);

    if (kind === 'MARKSHEET') {
      if (!side.bands) issue('bands_required', ['bands']);
      else if (side.bands.header + side.bands.footer > size.h) issue('bands_overlap', ['bands']);
    } else if (side.bands) {
      issue('bands_not_allowed', ['bands']);
    }

    const ids = new Set<string>();
    let qrs = 0;
    side.elements.forEach((raw, i) => {
      const e = raw as LayoutElement;
      const at = (...rest: (string | number)[]) => ['elements', i, ...rest];
      if (ids.has(e.id)) issue('duplicate_id', at('id'));
      ids.add(e.id);

      // Inside the page and its safe area.
      const box = coveredBox(e);
      if (
        box.x2 < 2 * margin ||
        box.y2 < 2 * margin ||
        box.x2 + box.w2 > 2 * (size.w - margin) ||
        box.y2 + box.h2 > 2 * (size.h - margin)
      ) {
        issue(margin > 0 ? 'outside_safe_area' : 'off_page', at());
      }
      if (e.type !== 'line' && (e.w < L.minBox || e.h < L.minBox)) issue('too_small', at());
      if (e.layer === 'watermark' && e.opacity > L.watermarkOpacity) {
        issue('watermark_opacity', at('opacity'));
      }

      switch (e.type) {
        case 'text':
          if (e.font === 'display' && e.weight !== 600) issue('font_weight', at('weight'));
          if (staticText(e.content).length > L.staticChars) issue('text_too_long', at('content'));
          e.content.forEach((c, j) => {
            if ('f' in c && !fieldAllowed(kind, c.f)) issue('unknown_field', at('content', j, 'f'));
          });
          break;
        case 'qr':
          qrs += 1;
          if (!isRegisteredKind(kind)) issue('qr_not_allowed', at());
          if (qrs > 1) issue('qr_count', at());
          if (e.w < L.qr.min || e.w > L.qr.max) issue('qr_size', at('w'));
          if (e.h !== e.w + (e.showCode ? L.qr.codeRow : 0)) issue('qr_shape', at('h'));
          break;
        case 'block':
          if (kind !== 'ADMIT_CARD') issue('block_not_allowed', at('block'));
          break;
        default:
          break;
      }

      // The marksheet's body is its own data-driven table (S29): only the bands carry design.
      if (kind === 'MARKSHEET' && side.bands && e.layer !== 'watermark') {
        const top = box.y2;
        const bottom = box.y2 + box.h2;
        const inHeader = bottom <= 2 * side.bands.header;
        const inFooter = top >= 2 * (size.h - side.bands.footer);
        if (!inHeader && !inFooter) issue('outside_bands', at());
      }
    });
  });
}

/** A sheet's shape (whether it fits its paper is `sheetFits`, geometry.ts). */
export const sheetSchema = z.strictObject({
  paper: z.literal('A4'),
  cols: int(1, SHEET_LIMITS.cols),
  rows: int(1, SHEET_LIMITS.rows),
  gapX: int(0, SHEET_LIMITS.gap),
  gapY: int(0, SHEET_LIMITS.gap),
  cropMarks: z.boolean(),
  duplex: z.enum(SHEET_DUPLEX),
});

/** Zod's issues as `{path, code}`: a refinement's code is its message, a built-in one its code. */
export function layoutIssues(error: z.ZodError, prefix: (string | number)[] = []): LayoutIssue[] {
  return error.issues.map((i) => ({
    path: [...prefix, ...i.path].map(String).join('.'),
    code: i.code === 'custom' ? i.message : i.code,
  }));
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: LayoutIssue[] };

/** A side, or its issues with their paths (422 `LAYOUT_INVALID` on the API). */
export function parseLayout(
  kind: DocumentKind,
  page: DocumentPage,
  orientation: DocumentOrientation,
  input: unknown,
  prefix: (string | number)[] = [],
): ParseResult<Layout> {
  const result = layoutSchema(kind, page, orientation).safeParse(input);
  return result.success
    ? { ok: true, value: result.data as Layout }
    : { ok: false, issues: layoutIssues(result.error, prefix) };
}

/** A sheet's shape, or its issues. */
export function parseSheet(input: unknown): ParseResult<Sheet> {
  const result = sheetSchema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, issues: layoutIssues(result.error, ['sheet']) };
}
