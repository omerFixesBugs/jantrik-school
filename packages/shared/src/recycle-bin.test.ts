import { describe, expect, it } from 'vitest';
import { recycleBinListQuerySchema } from './recycle-bin-schema.js';
import { RECYCLE_BIN_LABEL_MAX, recycleBinLabel } from './recycle-bin.js';

// The list's one line (phase 2 item 7a): what the table's CHECK recycle_bin_items_label takes.
const CHECK = (v: string) =>
  [...v].length >= 1 &&
  [...v].length <= 200 &&
  v === v.trim() &&
  /\S/u.test(v) &&
  // eslint-disable-next-line no-control-regex
  !/[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u.test(v);

describe('recycleBinLabel', () => {
  it("keeps a question's first line that has text, spaces run together", () => {
    expect(recycleBinLabel('নিউটনের প্রথম সূত্র কী?\nক. বল')).toBe('নিউটনের প্রথম সূত্র কী?');
    expect(recycleBinLabel('\n\n  Two\tcolumns  here \nnext')).toBe('Two columns here');
  });

  it('turns hidden and direction-override characters into spaces', () => {
    expect(recycleBinLabel('a\u202Eb\u0007c')).toBe('a b c');
  });

  it('cuts at whole characters with an ellipsis, within the CHECK', () => {
    const long = '😀'.repeat(300);
    const label = recycleBinLabel(long);
    expect([...label]).toHaveLength(RECYCLE_BIN_LABEL_MAX);
    expect(label.endsWith('…')).toBe(true);
    expect(CHECK(label)).toBe(true);
    for (const text of ['x', ' y ', '\t\n z', 'ক'.repeat(500), '\u202E']) {
      expect(CHECK(recycleBinLabel(text)), JSON.stringify(text)).toBe(true);
    }
  });
});

describe('recycleBinListQuerySchema', () => {
  it('takes a kind and a cursor id, nothing else of either', () => {
    expect(recycleBinListQuerySchema.parse({})).toEqual({});
    const before = '01A28E14-E4AF-7478-B940-7CD4EFDEC0A7';
    expect(recycleBinListQuerySchema.parse({ kind: 'QUESTION', before })).toEqual({
      kind: 'QUESTION',
      before: before.toLowerCase(),
    });
    expect(recycleBinListQuerySchema.safeParse({ kind: 'STUDENT' }).success).toBe(false);
    expect(recycleBinListQuerySchema.safeParse({ before: 'x' }).success).toBe(false);
  });
});
