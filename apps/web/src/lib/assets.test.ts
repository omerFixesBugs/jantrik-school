import type { AssetDetail } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_ASSET_FORM,
  LABELS_PER_SHEET,
  assetEdits,
  assetFormOf,
  assetProblems,
  assetQuery,
  labelSheets,
  labelsHref,
  typedCount,
} from './assets';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('the list query from the address', () => {
  it('keeps only values the API takes', () => {
    const q = assetQuery(
      new URLSearchParams({
        q: '  chair ',
        categoryId: A.toUpperCase(),
        locationId: 'not-an-id',
        condition: 'BROKEN',
        status: 'GONE',
        ids: `${A},x,${B},${A}`,
        page: '2',
      }),
    );
    expect(Object.fromEntries(q)).toEqual({
      q: 'chair',
      categoryId: A,
      condition: 'BROKEN',
      ids: `${A},${B}`,
    });
  });

  it('a selection over 200 is cut to 200 ids', () => {
    const ids = Array.from(
      { length: 250 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const href = labelsHref(ids);
    expect(href.startsWith('/assets/labels?ids=')).toBe(true);
    expect(new URLSearchParams(href.split('?')[1]).get('ids')!.split(',')).toHaveLength(200);
  });
});

describe('label sheets', () => {
  it('skips used places and fills the last sheet', () => {
    const sheets = labelSheets([1, 2, 3], 22);
    expect(sheets).toHaveLength(2);
    expect(sheets[0]!.slice(22)).toEqual([1, 2]);
    expect(sheets[1]![0]).toBe(3);
    expect(sheets[1]).toHaveLength(LABELS_PER_SHEET);
  });
});

describe('typed counts', () => {
  it('reads Bangla digits and refuses anything else', () => {
    expect(typedCount('৩')).toBe(3);
    expect(typedCount(' 12 ')).toBe(12);
    expect(typedCount('1.5')).toBeNull();
    expect(typedCount('')).toBeNull();
  });
});

describe('the asset form', () => {
  const detail = {
    name: 'Projector',
    category: { id: A, nameBn: 'ক', nameEn: null },
    location: null,
    brandModel: null,
    serialNo: 'SN-1',
    acquiredOn: '2026-01-05',
    custodian: null,
    note: null,
    condition: 'GOOD',
    status: 'IN_USE',
    nextServiceOn: null,
  } as unknown as AssetDetail;

  it('an edit sends only what changed', () => {
    const was = assetFormOf(detail);
    expect(assetEdits(was, { ...was })).toBeNull();
    expect(
      assetEdits(was, { ...was, locationId: B, serialNo: ' SN-১ ', condition: 'POOR' }),
    ).toEqual({ locationId: B, condition: 'POOR' });
    expect(assetEdits(was, { ...was, categoryId: '' })).toEqual({ categoryId: null });
  });

  it('says what is wrong', () => {
    expect(
      assetProblems(
        { ...EMPTY_ASSET_FORM, serialNo: 'সিরিয়াল', acquiredOn: '2027-01-01' },
        '2026-12-19',
      ),
    ).toEqual({ name: 'required', serialNo: 'serial', acquiredOn: 'future' });
    expect(assetProblems({ ...EMPTY_ASSET_FORM, name: 'Desk' }, '2026-12-19')).toEqual({});
  });

  it('dates inside the CHECKs: came on from 1900, next service 2000 to 2100', () => {
    const at = (f: Partial<typeof EMPTY_ASSET_FORM>) =>
      assetProblems({ ...EMPTY_ASSET_FORM, name: 'Desk', ...f }, '2026-12-19');
    expect(at({ acquiredOn: '1899-12-31' })).toEqual({ acquiredOn: 'acquiredRange' });
    expect(at({ acquiredOn: '0202-01-01' })).toEqual({ acquiredOn: 'acquiredRange' });
    expect(at({ acquiredOn: '1900-01-01' })).toEqual({});
    expect(at({ nextServiceOn: '1999-12-31' })).toEqual({ nextServiceOn: 'serviceRange' });
    expect(at({ nextServiceOn: '2101-01-01' })).toEqual({ nextServiceOn: 'serviceRange' });
    expect(at({ nextServiceOn: '2000-01-01', acquiredOn: '2026-12-19' })).toEqual({});
    expect(at({ nextServiceOn: '2100-12-31' })).toEqual({});
  });
});
