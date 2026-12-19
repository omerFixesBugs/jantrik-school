import { describe, expect, it } from 'vitest';
import {
  assetChanges,
  assetTag,
  assetTagPath,
  isOnHand,
  isSerialNo,
  logDateProblem,
  normalizeAssetTag,
  normalizeSerialNo,
  serviceState,
  type AssetTracked,
} from './assets.js';
import {
  addAssetLogSchema,
  assetListQuerySchema,
  assetSettingsSchema,
  createAssetSchema,
  updateAssetSchema,
  updateAssetListNameSchema,
} from './assets-schema.js';

// The asset register's rules (phase 2 item 6, docs/plans/phase2.md → P2-6).

const ID = '0190f3c0-0000-7000-8000-000000000001';
const SEEN = '2026-12-19T06:00:00.000Z';

describe('tags (P2-6.4)', () => {
  it('typed, scanned or from the QR: Bangla digits, lower case and spaces around are normalised', () => {
    expect(normalizeAssetTag('A-000123')).toBe('A-000123');
    expect(normalizeAssetTag(' a-০০০১২৩ ')).toBe('A-000123');
    expect(normalizeAssetTag('old.2019-7')).toBe('OLD.2019-7');
  });

  it('refuses what is not a tag: a slash, spaces inside, a leading dash, over 18', () => {
    for (const bad of ['', ' ', 'A/1', 'A 1', '-A1', '.A', 'A_1', 'চেয়ার', 'A'.repeat(19)]) {
      expect(normalizeAssetTag(bad), bad).toBeNull();
    }
    expect(normalizeAssetTag('A'.repeat(18))).toBe('A'.repeat(18));
  });

  it('auto tags carry the prefix and six digits; no prefix is just the digits', () => {
    expect(assetTag('A', 123)).toBe('A-000123');
    expect(assetTag('FUR', 1)).toBe('FUR-000001');
    expect(assetTag('', 42)).toBe('000042');
    expect(assetTag('A', 1_234_567)).toBe('A-1234567');
    // The longest prefix still fits the CHECK.
    expect(normalizeAssetTag(assetTag('ABCDEFGH', 999_999))).toBe('ABCDEFGH-999999');
  });

  it("the QR's address is the app's own path, nothing else", () => {
    expect(assetTagPath('A-000123')).toBe('/assets/tag/A-000123');
  });
});

describe('serial numbers (P2-6.3)', () => {
  it('Bangla digits become ASCII; printable ASCII only', () => {
    expect(normalizeSerialNo(' SN-১২৩ ')).toBe('SN-123');
    expect(normalizeSerialNo('   ')).toBeNull();
    expect(isSerialNo('SN-12 ab/9')).toBe(true);
    expect(isSerialNo('এসএন১')).toBe(false);
    expect(isSerialNo(' SN')).toBe(false);
    expect(isSerialNo('x'.repeat(61))).toBe(false);
  });
});

describe('the log (P2-6.6)', () => {
  const today = '2026-12-19';

  it('a day is today or up to 60 days back, never ahead', () => {
    expect(logDateProblem(today, today)).toBeNull();
    expect(logDateProblem('2026-10-20', today)).toBeNull();
    expect(logDateProblem('2026-10-19', today)).toBe('LOG_DATE');
    expect(logDateProblem('2026-12-20', today)).toBe('LOG_DATE');
  });

  it('service is due within 7 days, overdue before today', () => {
    expect(serviceState(null, today)).toBeNull();
    expect(serviceState('2026-12-18', today)).toBe('OVERDUE');
    expect(serviceState(today, today)).toBe('DUE');
    expect(serviceState('2026-12-26', today)).toBe('DUE');
    expect(serviceState('2026-12-27', today)).toBeNull();
  });

  it('an edit of the location, condition, status or custodian is a CHANGE, from → to', () => {
    const before: AssetTracked = {
      locationId: 'room-1',
      condition: 'GOOD',
      status: 'IN_USE',
      custodianUserId: null,
    };
    expect(assetChanges(before, { ...before })).toBeNull();
    expect(
      assetChanges(before, { ...before, locationId: 'room-2', custodianUserId: 'u-1' }),
    ).toEqual({
      location: { from: 'room-1', to: 'room-2' },
      custodian: { from: null, to: 'u-1' },
    });
    expect(assetChanges(before, { ...before, condition: 'BROKEN', status: 'IN_REPAIR' })).toEqual({
      condition: { from: 'GOOD', to: 'BROKEN' },
      status: { from: 'IN_USE', to: 'IN_REPAIR' },
    });
  });

  it('LOST and DISPOSED are not on hand', () => {
    expect(isOnHand('IN_USE')).toBe(true);
    expect(isOnHand('IN_REPAIR')).toBe(true);
    expect(isOnHand('LOST')).toBe(false);
    expect(isOnHand('DISPOSED')).toBe(false);
  });
});

describe('request schemas', () => {
  it('a new asset: N alike (Bangla digits), or one with a typed tag', () => {
    const many = createAssetSchema.parse({ name: ' চেয়ার ', count: '৪০' });
    expect(many).toMatchObject({ name: 'চেয়ার', count: 40, condition: 'GOOD', status: 'IN_USE' });
    expect(createAssetSchema.parse({ name: 'বোর্ড', tagCode: 'old-7' })).toMatchObject({
      tagCode: 'OLD-7',
      count: 1,
    });
    expect(createAssetSchema.safeParse({ name: 'x', count: 2, tagCode: 'OLD-7' }).success).toBe(
      false,
    );
    expect(createAssetSchema.safeParse({ name: 'x', count: 201 }).success).toBe(false);
    expect(createAssetSchema.safeParse({ name: 'x', count: 0 }).success).toBe(false);
    expect(createAssetSchema.safeParse({ name: 'x', tagCode: 'A/1' }).success).toBe(false);
    expect(createAssetSchema.safeParse({ name: 'x', price: 100 }).success).toBe(false);
  });

  it('a new asset: the serial in ASCII, dates with Bangla digits, empty fields as null', () => {
    const v = createAssetSchema.parse({
      name: 'প্রজেক্টর',
      serialNo: 'SN-১২৩',
      acquiredOn: '২০২৫-০১-১৫',
      brandModel: '',
      note: null,
    });
    expect(v).toMatchObject({
      serialNo: 'SN-123',
      acquiredOn: '2025-01-15',
      brandModel: null,
      note: null,
    });
    expect(createAssetSchema.safeParse({ name: 'x', serialNo: 'এসএন' }).success).toBe(false);
  });

  it('dates inside the CHECKs: came on from 1900, next service 2000 to 2100 (a typo is a 400)', () => {
    const fails = (body: Record<string, unknown>) => {
      const r = createAssetSchema.safeParse({ name: 'x', ...body });
      return r.success ? null : r.error.issues.map((i) => i.path.join('.'));
    };
    expect(fails({ acquiredOn: '1899-12-31' })).toEqual(['acquiredOn']);
    expect(fails({ acquiredOn: '0202-01-01' })).toEqual(['acquiredOn']);
    expect(fails({ acquiredOn: '1900-01-01' })).toBeNull();
    expect(fails({ nextServiceOn: '1999-12-31' })).toEqual(['nextServiceOn']);
    expect(fails({ nextServiceOn: '2101-01-01' })).toEqual(['nextServiceOn']);
    expect(fails({ nextServiceOn: '2150-06-01' })).toEqual(['nextServiceOn']);
    expect(fails({ nextServiceOn: '2000-01-01' })).toBeNull();
    expect(fails({ nextServiceOn: '2100-12-31' })).toBeNull();
    for (const body of [
      { acquiredOn: '1899-12-31' },
      { nextServiceOn: '1999-12-31' },
      { nextServiceOn: '২১০১-০১-০১' },
    ]) {
      expect(updateAssetSchema.safeParse({ ...body, updatedAt: SEEN }).success).toBe(false);
    }
    expect(
      updateAssetSchema.safeParse({
        acquiredOn: '1900-01-01',
        nextServiceOn: '2100-12-31',
        updatedAt: SEEN,
      }).success,
    ).toBe(true);
  });

  it('an edit: only the fields sent (absent stays absent, null clears), with updatedAt', () => {
    expect(updateAssetSchema.parse({ locationId: ID, updatedAt: SEEN })).toEqual({
      locationId: ID,
      updatedAt: SEEN,
    });
    expect(updateAssetSchema.parse({ custodianUserId: null, updatedAt: SEEN })).toEqual({
      custodianUserId: null,
      updatedAt: SEEN,
    });
    expect(updateAssetSchema.safeParse({ name: 'x' }).success).toBe(false);
    expect(updateAssetSchema.safeParse({ tagCode: 'B-1', updatedAt: SEEN }).success).toBe(false);
  });

  it('a log entry: a kind a person writes and a note; the day may have Bangla digits', () => {
    expect(
      addAssetLogSchema.parse({ kind: 'PROBLEM', note: 'আলো জ্বলে না', happenedOn: '২০২৬-১২-১৮' }),
    ).toEqual({ kind: 'PROBLEM', note: 'আলো জ্বলে না', happenedOn: '2026-12-18' });
    expect(addAssetLogSchema.safeParse({ kind: 'CHANGE', note: 'x' }).success).toBe(false);
    expect(addAssetLogSchema.safeParse({ kind: 'RESOLVED', note: 'x' }).success).toBe(false);
    expect(addAssetLogSchema.safeParse({ kind: 'NOTE', note: '  ' }).success).toBe(false);
  });

  it('the list: a search, filters, and ids chosen (each once, at most 200)', () => {
    const q = assetListQuerySchema.parse({ q: ' ক্লাস ', ids: `${ID},${ID.toUpperCase()}` });
    expect(q).toEqual({ q: 'ক্লাস', ids: [ID] });
    expect(assetListQuerySchema.safeParse({ ids: 'x' }).success).toBe(false);
    expect(
      assetListQuerySchema.safeParse({
        ids: Array.from(
          { length: 201 },
          (_, i) => ID.slice(0, -3) + String(i).padStart(3, '0'),
        ).join(','),
      }).success,
    ).toBe(false);
    expect(assetListQuerySchema.safeParse({ status: 'SOLD' }).success).toBe(false);
  });

  it('the prefix: up to 8 letters or digits, upper case; empty is allowed', () => {
    expect(assetSettingsSchema.parse({ tagPrefix: ' fur ' })).toEqual({ tagPrefix: 'FUR' });
    expect(assetSettingsSchema.parse({ tagPrefix: '' })).toEqual({ tagPrefix: '' });
    expect(assetSettingsSchema.safeParse({ tagPrefix: 'A-1' }).success).toBe(false);
    expect(assetSettingsSchema.safeParse({ tagPrefix: 'ABCDEFGHI' }).success).toBe(false);
  });

  it('a list name edit: what changed, with updatedAt', () => {
    expect(updateAssetListNameSchema.parse({ isActive: false, updatedAt: SEEN })).toEqual({
      isActive: false,
      updatedAt: SEEN,
    });
    expect(updateAssetListNameSchema.safeParse({ isActive: false }).success).toBe(false);
  });
});
