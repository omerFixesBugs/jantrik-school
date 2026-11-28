// Print geometry (sprint 1 P8, review focus 3), in 0.1 mm: where each card sits on an A4 sheet,
// where its back goes for the printer's duplex edge, the crop marks, and the order of the pages.
// Pure functions: the print page draws exactly these numbers.

import type { Sheet } from './layout.js';
import {
  PAGE_SIZES,
  SAFE_MARGIN,
  pageSize,
  type DocumentOrientation,
  type DocumentPage,
  type PageSize,
} from './pages.js';

/** The sheet's paper: A4 portrait. */
export const A4_PAPER: PageSize = PAGE_SIZES.A4;

/** Paper a CR80 sheet keeps free on every side: 5 mm (office printers cannot print there). */
export const SHEET_MIN_MARGIN = 50;
/** Crop marks: 3 mm long, 2 mm from the cards. */
export const CROP_MARK = { length: 30, offset: 20 } as const;

export interface SheetPoint {
  x: number;
  y: number;
}

/** A crop mark: a horizontal or vertical segment. */
export interface CropMark {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The sheet's grid: where its first card sits and how much of the paper the cards take. */
function grid(page: DocumentPage, orientation: DocumentOrientation, sheet: Sheet) {
  const card = pageSize(page, orientation);
  const used = {
    w: sheet.cols * card.w + (sheet.cols - 1) * sheet.gapX,
    h: sheet.rows * card.h + (sheet.rows - 1) * sheet.gapY,
  };
  // Cards without a safe area of their own (CR80) are centred, with paper around them; a page
  // with one (A5) starts at the corner, its own 5 mm margin taking that role.
  const centred = SAFE_MARGIN[page] === 0;
  const origin = centred
    ? { x: Math.floor((A4_PAPER.w - used.w) / 2), y: Math.floor((A4_PAPER.h - used.h) / 2) }
    : { x: 0, y: 0 };
  return { card, used, origin, centred };
}

/**
 * Whether the sheet fits its paper: pages smaller than A4 only, every card on the paper, and a
 * CR80 sheet with at least 5 mm of paper on every side.
 */
export function sheetFits(
  page: DocumentPage,
  orientation: DocumentOrientation,
  sheet: Sheet,
): boolean {
  if (page === 'A4' || sheet.cols < 1 || sheet.rows < 1) return false;
  const { used, origin, centred } = grid(page, orientation, sheet);
  if (used.w > A4_PAPER.w || used.h > A4_PAPER.h) return false;
  if (!centred) return true;
  const right = A4_PAPER.w - origin.x - used.w;
  const bottom = A4_PAPER.h - origin.y - used.h;
  return Math.min(origin.x, origin.y, right, bottom) >= SHEET_MIN_MARGIN;
}

/**
 * Each slot's top-left corner on the paper, row by row. For the back of the sheet, a slot moves to
 * where the paper brings it after the printer flips it: mirrored left to right on a long-edge
 * flip, top to bottom on a short-edge one, unchanged when backs are not mirrored.
 */
export function sheetPositions(
  page: DocumentPage,
  orientation: DocumentOrientation,
  sheet: Sheet,
  side: 'front' | 'back',
): SheetPoint[] {
  const { card, origin } = grid(page, orientation, sheet);
  const out: SheetPoint[] = [];
  for (let row = 0; row < sheet.rows; row++) {
    for (let col = 0; col < sheet.cols; col++) {
      const x = origin.x + col * (card.w + sheet.gapX);
      const y = origin.y + row * (card.h + sheet.gapY);
      if (side === 'front' || sheet.duplex === 'none') out.push({ x, y });
      else if (sheet.duplex === 'long') out.push({ x: A4_PAPER.w - x - card.w, y });
      else out.push({ x, y: A4_PAPER.h - y - card.h });
    }
  }
  return out;
}

/**
 * Crop marks for the front: at both ends of every cut line, 3 mm long, starting 2 mm outside the
 * cards, only where the margin has room (never over a card). Lines are drawn 0.1 mm wide.
 */
export function cropMarks(
  page: DocumentPage,
  orientation: DocumentOrientation,
  sheet: Sheet,
): CropMark[] {
  if (!sheet.cropMarks) return [];
  const { card, used, origin } = grid(page, orientation, sheet);
  const { length, offset } = CROP_MARK;
  const room = length + offset;
  const left = origin.x;
  const top = origin.y;
  const right = origin.x + used.w;
  const bottom = origin.y + used.h;
  const xs = new Set<number>();
  const ys = new Set<number>();
  for (let col = 0; col < sheet.cols; col++) {
    const x = origin.x + col * (card.w + sheet.gapX);
    xs.add(x).add(x + card.w);
  }
  for (let row = 0; row < sheet.rows; row++) {
    const y = origin.y + row * (card.h + sheet.gapY);
    ys.add(y).add(y + card.h);
  }
  const marks: CropMark[] = [];
  for (const x of xs) {
    if (top >= room) marks.push({ x1: x, y1: top - room, x2: x, y2: top - offset });
    if (A4_PAPER.h - bottom >= room) {
      marks.push({ x1: x, y1: bottom + offset, x2: x, y2: bottom + room });
    }
  }
  for (const y of ys) {
    if (left >= room) marks.push({ x1: left - room, y1: y, x2: left - offset, y2: y });
    if (A4_PAPER.w - right >= room) {
      marks.push({ x1: right + offset, y1: y, x2: right + room, y2: y });
    }
  }
  return marks;
}

/**
 * The sheet a template of this page gets unless it has its own (decision P8-K): landscape cards
 * 2 × 5, portrait 3 × 3, butting, crop marks on, flipped on the long edge; landscape A5 1 × 2
 * (two admit cards). Null when the page does not go on a sheet (A4, portrait A5).
 */
export function defaultSheet(page: DocumentPage, orientation: DocumentOrientation): Sheet | null {
  const base = { paper: 'A4', gapX: 0, gapY: 0, duplex: 'long' } as const;
  if (page === 'CR80') {
    return orientation === 'LANDSCAPE'
      ? { ...base, cols: 2, rows: 5, cropMarks: true }
      : { ...base, cols: 3, rows: 3, cropMarks: true };
  }
  if (page === 'A5' && orientation === 'LANDSCAPE') {
    return { ...base, cols: 1, rows: 2, cropMarks: false };
  }
  return null;
}

/** One printed page: which side, which sheet, which cards. */
export interface PrintPage {
  side: 'front' | 'back';
  /** The sheet's number from 0 (or the card's, without a sheet). */
  sheet: number;
  /** The first card's index and how many cards the page holds. */
  from: number;
  count: number;
}

/**
 * The pages in print order. `both`: front sheet, its back, the next front sheet… (a duplex
 * printer, or a card printer printing both sides); `front` and `back` for printers without
 * duplex. Without a sheet, one card per page.
 */
export function printOrder(
  count: number,
  sheet: Pick<Sheet, 'cols' | 'rows'> | null,
  sides: 'both' | 'front' | 'back',
): PrintPage[] {
  const perSheet = sheet ? sheet.cols * sheet.rows : 1;
  const pages: PrintPage[] = [];
  for (let i = 0; i * perSheet < count; i++) {
    const from = i * perSheet;
    const n = Math.min(perSheet, count - from);
    if (sides !== 'back') pages.push({ side: 'front', sheet: i, from, count: n });
    if (sides !== 'front') pages.push({ side: 'back', sheet: i, from, count: n });
  }
  return pages;
}
