import { describe, expect, it } from 'vitest';
import { createDeviceSchema } from './devices-api.js';
import { deviceConnection } from './devices.js';
import {
  KIOSK_MAX_TAPS,
  kioskDirection,
  kioskRepeatOf,
  kioskTapTime,
  type KioskPriorPunch,
} from './kiosk.js';
import { kioskPhotoTicketSchema, kioskTapsSchema } from './kiosk-schema.js';

const at = (time: string) => new Date(`2026-10-21T${time}+06:00`);

describe('kioskDirection (P2-9.8)', () => {
  it('an IN or OUT kiosk records its own direction at any time', () => {
    for (const time of ['06:00:00', '12:00:00', '18:00:00']) {
      expect(kioskDirection('IN', time, '12:00')).toBe('IN');
      expect(kioskDirection('OUT', time, '12:00')).toBe('OUT');
    }
  });

  it('a BOTH kiosk records IN before kiosk_out_from and OUT from it on', () => {
    expect(kioskDirection('BOTH', '07:50:00', '12:00')).toBe('IN');
    expect(kioskDirection('BOTH', '11:59:59', '12:00')).toBe('IN');
    expect(kioskDirection('BOTH', '12:00:00', '12:00')).toBe('OUT');
    expect(kioskDirection('BOTH', '13:29:59', '13:30')).toBe('IN');
    expect(kioskDirection('BOTH', '16:00:00', '13:30')).toBe('OUT');
  });
});

describe('kioskRepeatOf (P2-9.7)', () => {
  const punch = (time: string, more: Partial<KioskPriorPunch> = {}): KioskPriorPunch => ({
    punchedAt: at(time),
    direction: 'IN',
    flags: [],
    review: null,
    ...more,
  });
  const tap = (time: string, direction: 'IN' | 'OUT' = 'IN') => ({ at: at(time), direction });

  it('the latest counted punch in the same direction within the minutes before the tap', () => {
    const early = punch('07:46:00');
    const late = punch('07:48:30');
    expect(kioskRepeatOf(tap('07:50:00'), [early, late], 5)).toBe(late);
    // Exactly the minutes before counts; a second more does not.
    expect(kioskRepeatOf(tap('07:51:00'), [early], 5)).toBe(early);
    expect(kioskRepeatOf(tap('07:51:01'), [early], 5)).toBeNull();
    // The same second (a double read) repeats.
    expect(kioskRepeatOf(tap('07:46:00'), [early], 1)).toBe(early);
  });

  it('another direction, a later punch or one that does not count is no repeat', () => {
    expect(kioskRepeatOf(tap('07:50:00', 'OUT'), [punch('07:49:00')], 5)).toBeNull();
    // A queued tap older than a punch already stored is stored (processing takes the first IN).
    expect(kioskRepeatOf(tap('07:50:00'), [punch('07:52:00')], 5)).toBeNull();
    for (const more of [
      { review: 'REJECTED' as const },
      { flags: ['BURST' as const] },
      { flags: ['STALE' as const] },
    ]) {
      expect(kioskRepeatOf(tap('07:50:00'), [punch('07:49:00', more)], 5)).toBeNull();
    }
    // An accepted burst and a flagged one that counts do repeat.
    const accepted = punch('07:49:00', { flags: ['BURST'], review: 'ACCEPTED' });
    expect(kioskRepeatOf(tap('07:50:00'), [accepted], 5)).toBe(accepted);
    const outside = punch('07:49:00', { flags: ['OUTSIDE_HOURS'] });
    expect(kioskRepeatOf(tap('07:50:00'), [outside], 5)).toBe(outside);
  });
});

describe('kioskTapTime (P2-9.9)', () => {
  const now = new Date('2026-10-21T02:00:00.700Z');

  it('a live tap is now, a queued one its own time, floored to the second', () => {
    expect(kioskTapTime(null, now)).toEqual({ ok: true, at: new Date('2026-10-21T02:00:00Z') });
    expect(kioskTapTime(new Date('2026-10-21T01:45:10.999Z'), now)).toEqual({
      ok: true,
      at: new Date('2026-10-21T01:45:10Z'),
    });
  });

  it('up to a minute ahead is taken as now; further ahead is refused', () => {
    const asNow = { ok: true, at: new Date('2026-10-21T02:00:00Z') };
    expect(kioskTapTime(now, now)).toEqual(asNow);
    expect(kioskTapTime(new Date(now.getTime() + 1), now)).toEqual(asNow);
    expect(kioskTapTime(new Date(now.getTime() + 60_000), now)).toEqual(asNow);
    expect(kioskTapTime(new Date(now.getTime() + 60_001), now)).toEqual({
      ok: false,
      reason: 'FUTURE',
    });
  });

  it('up to 12 hours in the past', () => {
    // Within 12 hours once floored: kept. 12 hours to the millisecond floors to a second
    // more than 12 hours ago: refused, as kiosk_store_punches would refuse it.
    const edge = new Date(now.getTime() - 12 * 3600_000);
    expect(kioskTapTime(new Date('2026-10-20T14:00:01Z'), now).ok).toBe(true);
    expect(kioskTapTime(edge, now)).toEqual({ ok: false, reason: 'TOO_OLD' });
    expect(kioskTapTime(new Date(now.getTime() - 13 * 3600_000), now)).toEqual({
      ok: false,
      reason: 'TOO_OLD',
    });
  });
});

describe('kioskTapsSchema', () => {
  it('1 to 50 taps of an id, a number, an optional format and an optional time', () => {
    const parsed = kioskTapsSchema.parse({
      taps: [
        { id: 't1', cardNo: '0002785713557' },
        { id: 't2', cardNo: '2785713557', at: '2026-10-21T07:50:00+06:00' },
        { id: 't3', cardNo: '2785713557', format: 'DECIMAL' },
        { id: 't4', cardNo: 'A60A0B95', format: 'HEX' },
      ],
    });
    expect(parsed.taps[0]).toEqual({ id: 't1', cardNo: '0002785713557' });
    expect(parsed.taps[1]!.at).toEqual(at('07:50:00'));
    expect(parsed.taps.map((t) => t.format)).toEqual([undefined, undefined, 'DECIMAL', 'HEX']);
    const many = Array.from({ length: KIOSK_MAX_TAPS + 1 }, (_, i) => ({
      id: `t${i}`,
      cardNo: '123',
    }));
    for (const body of [
      { taps: [] },
      { taps: many },
      { taps: [{ id: '', cardNo: '123' }] },
      { taps: [{ id: 'x'.repeat(65), cardNo: '123' }] },
      { taps: [{ id: 't', cardNo: '1'.repeat(101) }] },
      { taps: [{ id: 't', cardNo: '123', at: 'yesterday' }] },
      { taps: [{ id: 't', cardNo: '123', name: 'x' }] },
      { taps: [{ id: 't', cardNo: '123', format: 'OCTAL' }] },
      { taps: [{ id: 't', cardNo: '123', format: 'decimal' }] },
      { taps: [], deviceId: 'x' },
    ]) {
      expect(kioskTapsSchema.safeParse(body).success, JSON.stringify(body).slice(0, 80)).toBe(
        false,
      );
    }
  });

  it('a photo ticket is 43 base64url characters', () => {
    expect(kioskPhotoTicketSchema.safeParse('A'.repeat(43)).success).toBe(true);
    for (const t of ['A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}/`]) {
      expect(kioskPhotoTicketSchema.safeParse(t).success).toBe(false);
    }
  });
});

describe('a kiosk device', () => {
  const kiosk = { kind: 'KIOSK', name: 'Office kiosk', direction: 'BOTH' } as const;

  it('is added without a serial number (left out or null) or brand; either sent is refused', () => {
    expect(createDeviceSchema.parse(kiosk)).toEqual({
      kind: 'KIOSK',
      brand: 'ZKTECO',
      serialNo: null,
      name: 'Office kiosk',
      gate: null,
      direction: 'BOTH',
    });
    expect(createDeviceSchema.parse({ ...kiosk, serialNo: null }).serialNo).toBeNull();
    const refused = createDeviceSchema.safeParse({ ...kiosk, serialNo: 'ABC123456' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => i.path.join('.'))).toEqual(['serialNo']);
    const branded = createDeviceSchema.safeParse({ ...kiosk, brand: 'ZKTECO' });
    expect(branded.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['brand', 'A card kiosk has no brand'],
    ]);
  });

  it('a terminal still needs its serial number or null', () => {
    const terminal = { name: 'Gate', direction: 'IN' };
    expect(createDeviceSchema.safeParse(terminal).success).toBe(false);
    expect(createDeviceSchema.parse({ ...terminal, serialNo: null })).toMatchObject({
      kind: 'TERMINAL',
      serialNo: null,
    });
  });

  it('deviceConnection reads the kind, never a missing serial number alone', () => {
    expect(deviceConnection({ kind: 'TERMINAL', brand: 'ZKTECO', serialNo: 'ABC123456' })).toBe(
      'ADMS',
    );
    expect(deviceConnection({ kind: 'TERMINAL', brand: 'ZKTECO', serialNo: null })).toBe('FILE');
    expect(deviceConnection({ kind: 'KIOSK', brand: 'ZKTECO', serialNo: null })).toBe('KIOSK');
    // A Hikvision terminal has no serial number either: the brand tells it apart (item 10a).
    expect(deviceConnection({ kind: 'TERMINAL', brand: 'HIKVISION', serialNo: null })).toBe(
      'HIKVISION',
    );
  });
});
