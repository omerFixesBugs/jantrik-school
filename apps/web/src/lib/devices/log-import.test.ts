import type { DeviceLogPreview, DeviceView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  draftFromMapping,
  importDevices,
  initialImportDevice,
  logImportQuery,
  mappingFromDraft,
  previewCounts,
  sampleInstant,
  type MappingDraft,
} from './log-import';

const ID = '018f0000-0000-7000-8000-000000000001';
const OTHER = '018f0000-0000-7000-8000-000000000002';
const OFF = '018f0000-0000-7000-8000-000000000003';
const KIOSK = '018f0000-0000-7000-8000-000000000004';
const device = (id: string, isActive = true, kind: DeviceView['kind'] = 'TERMINAL') =>
  ({ id, isActive, kind }) as DeviceView;

describe('logImportQuery', () => {
  it('sends only the device when the columns are detected', () => {
    expect(logImportQuery(ID, null)).toBe(`deviceId=${ID}`);
  });

  it('sends a whole mapping: one date-time column, the state when chosen', () => {
    const q = new URLSearchParams(
      logImportQuery(ID, {
        header: true,
        id: 0,
        dateTime: 2,
        date: null,
        time: null,
        state: 3,
      }),
    );
    expect(Object.fromEntries(q)).toEqual({
      deviceId: ID,
      header: '1',
      id: '0',
      dateTime: '2',
      state: '3',
    });
  });

  it('sends a date and a time column, and no header', () => {
    const q = new URLSearchParams(
      logImportQuery(ID, { header: false, id: 1, dateTime: null, date: 0, time: 4, state: null }),
    );
    expect(Object.fromEntries(q)).toEqual({
      deviceId: ID,
      header: '0',
      id: '1',
      date: '0',
      time: '4',
    });
  });
});

describe('the mapping step', () => {
  const draft = (over: Partial<MappingDraft> = {}): MappingDraft => ({
    header: true,
    split: false,
    id: '0',
    dateTime: '1',
    date: '',
    time: '',
    state: '',
    ...over,
  });

  it('starts from the detected mapping, or empty with a header', () => {
    expect(
      draftFromMapping({ header: false, id: 2, dateTime: null, date: 0, time: 1, state: 3 }),
    ).toEqual({
      header: false,
      split: true,
      id: '2',
      dateTime: '',
      date: '0',
      time: '1',
      state: '3',
    });
    expect(draftFromMapping(null)).toEqual(draft({ id: '', dateTime: '' }));
  });

  it('gives a mapping only when the ID and the time are chosen', () => {
    expect(mappingFromDraft(draft())).toEqual({
      header: true,
      id: 0,
      dateTime: 1,
      date: null,
      time: null,
      state: null,
    });
    expect(mappingFromDraft(draft({ id: '' }))).toBeNull();
    expect(mappingFromDraft(draft({ dateTime: '' }))).toBeNull();
    // Split: the date and the time; the date-time column chosen before is not sent.
    expect(mappingFromDraft(draft({ split: true, date: '1' }))).toBeNull();
    expect(mappingFromDraft(draft({ split: true, date: '1', time: '2', state: '3' }))).toEqual({
      header: true,
      id: 0,
      dateTime: null,
      date: 1,
      time: 2,
      state: 3,
    });
  });

  it('refuses a column chosen twice', () => {
    expect(mappingFromDraft(draft({ dateTime: '0' }))).toBeNull();
    expect(mappingFromDraft(draft({ state: '1' }))).toBeNull();
    expect(mappingFromDraft(draft({ split: true, date: '2', time: '2' }))).toBeNull();
  });
});

describe('importDevices', () => {
  it('lists the active terminals, with or without ADMS; never a card kiosk', () => {
    const devices = [device(ID), device(OFF, false), device(KIOSK, true, 'KIOSK'), device(OTHER)];
    expect(importDevices(devices).map((d) => d.id)).toEqual([ID, OTHER]);
  });
});

describe('initialImportDevice', () => {
  const devices = [device(ID), device(OTHER), device(OFF, false), device(KIOSK, true, 'KIOSK')];

  it('takes the linked device when it is active here', () => {
    expect(initialImportDevice(devices, OTHER)).toBe(OTHER);
    expect(initialImportDevice(devices, OFF)).toBe('');
    expect(initialImportDevice(devices, KIOSK)).toBe('');
    expect(initialImportDevice(devices, 'nope')).toBe('');
  });

  it('takes the only active device, else none', () => {
    expect(initialImportDevice([device(ID), device(OFF, false)], null)).toBe(ID);
    expect(initialImportDevice([device(ID), device(KIOSK, true, 'KIOSK')], null)).toBe(ID);
    expect(initialImportDevice([device(KIOSK, true, 'KIOSK')], null)).toBe('');
    expect(initialImportDevice(devices, null)).toBe('');
    expect(initialImportDevice([], null)).toBe('');
  });
});

describe('previewCounts', () => {
  it('splits the rows into stored, already there, and skipped', () => {
    const totals = {
      NEW: 4,
      UNKNOWN_ID: 1,
      DUPLICATE_STORED: 2,
      DUPLICATE_FILE: 1,
      FUTURE: 1,
      OUTSIDE_WINDOW: 3,
      INVALID: 1,
    };
    expect(previewCounts({ totals } as DeviceLogPreview)).toEqual({
      store: 4,
      already: 2,
      skipped: 7,
    });
  });
});

describe('sampleInstant', () => {
  it('reads a sample time as Dhaka time; raw text stays unread', () => {
    expect(sampleInstant('2026-12-11 08:05:09')).toBe('2026-12-11T08:05:09+06:00');
    expect(new Date(sampleInstant('2026-12-11 08:05:09')!).toISOString()).toBe(
      '2026-12-11T02:05:09.000Z',
    );
    expect(sampleInstant('11/12/2026 8:05')).toBeNull();
    expect(sampleInstant('')).toBeNull();
  });
});
