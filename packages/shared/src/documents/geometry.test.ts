import { describe, expect, it } from 'vitest';
import {
  A4_PAPER,
  cropMarks,
  defaultSheet,
  pageSize,
  parseLayout,
  printOrder,
  sheetFits,
  sheetPositions,
  type Sheet,
} from '../index.js';

// Sprint 1 P8, review focus 3: exact geometry, in 0.1 mm. A4 paper is 2100 × 2970.

const sheet = (over: Partial<Sheet> = {}): Sheet => ({
  paper: 'A4',
  cols: 2,
  rows: 5,
  gapX: 0,
  gapY: 0,
  cropMarks: true,
  duplex: 'long',
  ...over,
});

describe('pages', () => {
  it('has the exact page sizes', () => {
    expect(pageSize('CR80', 'LANDSCAPE')).toEqual({ w: 856, h: 540 });
    expect(pageSize('CR80', 'PORTRAIT')).toEqual({ w: 540, h: 856 });
    expect(pageSize('A4', 'PORTRAIT')).toEqual({ w: 2100, h: 2970 });
    expect(pageSize('A5', 'PORTRAIT')).toEqual({ w: 1480, h: 2100 });
    expect(pageSize('A5', 'LANDSCAPE')).toEqual({ w: 2100, h: 1480 });
    expect(A4_PAPER).toEqual({ w: 2100, h: 2970 });
  });
});

describe('sheetPositions', () => {
  const inside = (positions: { x: number; y: number }[], w: number, h: number, margin: number) =>
    positions.every(
      (p) =>
        p.x >= margin &&
        p.y >= margin &&
        p.x + w <= A4_PAPER.w - margin &&
        p.y + h <= A4_PAPER.h - margin,
    );

  it('places landscape CR80 cards 2 × 5 on A4, butting, with margins of at least 5 mm', () => {
    const fronts = sheetPositions('CR80', 'LANDSCAPE', sheet(), 'front');
    expect(fronts).toHaveLength(10);
    expect(fronts[0]).toEqual({ x: 194, y: 135 });
    expect(fronts[1]).toEqual({ x: 1050, y: 135 });
    expect(fronts[9]).toEqual({ x: 1050, y: 2295 });
    expect(inside(fronts, 856, 540, 50)).toBe(true);
    expect(sheetFits('CR80', 'LANDSCAPE', sheet())).toBe(true);
  });

  it('places them with 4 mm gaps likewise', () => {
    const gapped = sheet({ gapX: 40, gapY: 40 });
    const fronts = sheetPositions('CR80', 'LANDSCAPE', gapped, 'front');
    expect(fronts[0]).toEqual({ x: 174, y: 55 });
    expect(fronts[1]).toEqual({ x: 174 + 856 + 40, y: 55 });
    expect(fronts[2]).toEqual({ x: 174, y: 55 + 540 + 40 });
    expect(inside(fronts, 856, 540, 50)).toBe(true);
    expect(sheetFits('CR80', 'LANDSCAPE', gapped)).toBe(true);
  });

  it('places portrait CR80 cards 3 × 3', () => {
    const fronts = sheetPositions('CR80', 'PORTRAIT', sheet({ cols: 3, rows: 3 }), 'front');
    expect(fronts).toHaveLength(9);
    expect(fronts[0]).toEqual({ x: 240, y: 201 });
    expect(fronts[8]).toEqual({ x: 240 + 2 * 540, y: 201 + 2 * 856 });
    expect(inside(fronts, 540, 856, 50)).toBe(true);
  });

  it('places landscape A5 pages 1 × 2 with no margin (their own safe area takes that role)', () => {
    const a5 = sheet({ cols: 1, rows: 2, cropMarks: false });
    expect(sheetPositions('A5', 'LANDSCAPE', a5, 'front')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 1480 },
    ]);
    expect(sheetFits('A5', 'LANDSCAPE', a5)).toBe(true);
  });

  it('keeps an element 4 mm from an A5 edge off the page; a CR80 background may reach its edge', () => {
    const el = (x: number, y: number, w: number, h: number) => ({
      id: 'r',
      type: 'rect',
      x,
      y,
      w,
      h,
      rotate: 0,
      opacity: 100,
      layer: 'normal',
      fill: '#eeeeee',
      stroke: null,
      strokeWidth: 0,
      radius: 0,
    });
    const side = (e: unknown) => ({ v: 1, background: null, bands: null, elements: [e] });
    expect(parseLayout('ADMIT_CARD', 'A5', 'LANDSCAPE', side(el(40, 100, 200, 200))).ok).toBe(
      false,
    );
    expect(parseLayout('ID_CARD', 'CR80', 'LANDSCAPE', side(el(0, 0, 856, 540))).ok).toBe(true);
  });

  describe('backs', () => {
    const fronts = sheetPositions('CR80', 'LANDSCAPE', sheet(), 'front');

    it('mirror x on a long-edge flip (2100 − x − w), same y', () => {
      const backs = sheetPositions('CR80', 'LANDSCAPE', sheet({ duplex: 'long' }), 'back');
      expect(backs[0]).toEqual({ x: 2100 - 194 - 856, y: 135 });
      backs.forEach((b, i) => {
        expect(b).toEqual({ x: A4_PAPER.w - fronts[i]!.x - 856, y: fronts[i]!.y });
      });
      // The back of the first card sits where the front of the second column is.
      expect(backs[0]).toEqual(fronts[1]);
    });

    it('mirror y on a short-edge flip, same x', () => {
      const backs = sheetPositions('CR80', 'LANDSCAPE', sheet({ duplex: 'short' }), 'back');
      backs.forEach((b, i) => {
        expect(b).toEqual({ x: fronts[i]!.x, y: A4_PAPER.h - fronts[i]!.y - 540 });
      });
    });

    it('stay in place when not mirrored', () => {
      expect(sheetPositions('CR80', 'LANDSCAPE', sheet({ duplex: 'none' }), 'back')).toEqual(
        fronts,
      );
    });
  });
});

describe('sheetFits', () => {
  it('refuses a 3 × 6 landscape CR80 sheet (off the paper)', () => {
    expect(sheetFits('CR80', 'LANDSCAPE', sheet({ cols: 3, rows: 6 }))).toBe(false);
  });

  it('refuses a CR80 sheet that leaves under 5 mm of paper', () => {
    // 5 rows with 4.5 mm gaps: 2700 + 180 = 2880 of 2970, 4.5 mm above and below.
    expect(sheetFits('CR80', 'LANDSCAPE', sheet({ gapY: 45 }))).toBe(false);
    expect(sheetFits('CR80', 'LANDSCAPE', sheet({ gapY: 40 }))).toBe(true);
  });

  it('refuses a sheet of A4 pages and A5 pages that leave the paper', () => {
    expect(sheetFits('A4', 'PORTRAIT', sheet({ cols: 1, rows: 1 }))).toBe(false);
    expect(sheetFits('A5', 'LANDSCAPE', sheet({ cols: 1, rows: 3 }))).toBe(false);
    expect(sheetFits('A5', 'PORTRAIT', sheet({ cols: 2, rows: 1 }))).toBe(false);
  });

  it('accepts every default sheet', () => {
    expect(defaultSheet('CR80', 'LANDSCAPE')).toMatchObject({ cols: 2, rows: 5, cropMarks: true });
    expect(defaultSheet('CR80', 'PORTRAIT')).toMatchObject({ cols: 3, rows: 3, cropMarks: true });
    expect(defaultSheet('A5', 'LANDSCAPE')).toMatchObject({ cols: 1, rows: 2, cropMarks: false });
    expect(defaultSheet('A5', 'PORTRAIT')).toBeNull();
    expect(defaultSheet('A4', 'PORTRAIT')).toBeNull();
    for (const [page, orientation] of [
      ['CR80', 'LANDSCAPE'],
      ['CR80', 'PORTRAIT'],
      ['A5', 'LANDSCAPE'],
    ] as const) {
      expect(sheetFits(page, orientation, defaultSheet(page, orientation)!)).toBe(true);
    }
  });
});

describe('cropMarks', () => {
  const cards = (s: Sheet, w: number, h: number) =>
    sheetPositions('CR80', 'LANDSCAPE', s, 'front').map((p) => ({ ...p, w, h }));

  it('marks every cut line at both ends, in the margins, never over a card', () => {
    const s = sheet();
    const marks = cropMarks('CR80', 'LANDSCAPE', s);
    const placed = cards(s, 856, 540);
    // 3 vertical cut lines (top and bottom) and 6 horizontal ones (left and right).
    expect(marks).toHaveLength(3 * 2 + 6 * 2);
    for (const m of marks) {
      expect(m.x1 === m.x2 || m.y1 === m.y2).toBe(true);
      expect(Math.abs(m.x2 - m.x1) + Math.abs(m.y2 - m.y1)).toBe(30); // 3 mm long
      for (const v of [m.x1, m.x2]) expect(v >= 0 && v <= A4_PAPER.w).toBe(true);
      for (const v of [m.y1, m.y2]) expect(v >= 0 && v <= A4_PAPER.h).toBe(true);
      const over = placed.some(
        (c) =>
          Math.max(m.x1, m.x2) > c.x &&
          Math.min(m.x1, m.x2) < c.x + c.w &&
          Math.max(m.y1, m.y2) > c.y &&
          Math.min(m.y1, m.y2) < c.y + c.h,
      );
      expect(over).toBe(false);
    }
    // Each card corner has its four marks: up, down (its x) and left, right (its y).
    for (const c of placed) {
      for (const x of [c.x, c.x + c.w]) {
        expect(marks.filter((m) => m.x1 === x && m.x2 === x)).toHaveLength(2);
      }
      for (const y of [c.y, c.y + c.h]) {
        expect(marks.filter((m) => m.y1 === y && m.y2 === y)).toHaveLength(2);
      }
    }
    // 2 mm from the cards: the top mark at the first column ends 2 mm above the first row.
    expect(marks).toContainEqual({ x1: 194, y1: 135 - 50, x2: 194, y2: 135 - 20 });
  });

  it('marks both edges of each gap', () => {
    const marks = cropMarks('CR80', 'LANDSCAPE', sheet({ gapX: 40, gapY: 40 }));
    expect(marks).toHaveLength(4 * 2 + 10 * 2);
  });

  it('has none when switched off', () => {
    expect(cropMarks('CR80', 'LANDSCAPE', sheet({ cropMarks: false }))).toEqual([]);
  });
});

describe('printOrder', () => {
  it('interleaves fronts and backs, sheet by sheet, for a duplex printer', () => {
    expect(printOrder(23, sheet(), 'both')).toEqual([
      { side: 'front', sheet: 0, from: 0, count: 10 },
      { side: 'back', sheet: 0, from: 0, count: 10 },
      { side: 'front', sheet: 1, from: 10, count: 10 },
      { side: 'back', sheet: 1, from: 10, count: 10 },
      { side: 'front', sheet: 2, from: 20, count: 3 },
      { side: 'back', sheet: 2, from: 20, count: 3 },
    ]);
  });

  it('prints fronts only or backs only for printers without duplex', () => {
    expect(printOrder(12, sheet(), 'front').map((p) => [p.side, p.count])).toEqual([
      ['front', 10],
      ['front', 2],
    ]);
    expect(printOrder(12, sheet(), 'back').map((p) => [p.side, p.count])).toEqual([
      ['back', 10],
      ['back', 2],
    ]);
  });

  it('prints one card per page without a sheet (a card printer)', () => {
    expect(printOrder(2, null, 'both')).toEqual([
      { side: 'front', sheet: 0, from: 0, count: 1 },
      { side: 'back', sheet: 0, from: 0, count: 1 },
      { side: 'front', sheet: 1, from: 1, count: 1 },
      { side: 'back', sheet: 1, from: 1, count: 1 },
    ]);
    expect(printOrder(0, sheet(), 'both')).toEqual([]);
  });
});
