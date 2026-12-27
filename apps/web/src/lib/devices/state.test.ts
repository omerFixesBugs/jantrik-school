import { DEVICE_STATES, type DeviceView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { deviceStateShown } from './state';

describe('deviceStateShown', () => {
  it('shows a terminal as it is: offline in red', () => {
    expect(deviceStateShown({ kind: 'TERMINAL', state: 'ONLINE' })).toEqual({
      shown: 'ONLINE',
      tone: 'success',
    });
    expect(deviceStateShown({ kind: 'TERMINAL', state: 'OFFLINE' })).toEqual({
      shown: 'OFFLINE',
      tone: 'destructive',
    });
    expect(deviceStateShown({ kind: 'TERMINAL', state: 'NEVER_CONNECTED' })).toEqual({
      shown: 'NEVER_CONNECTED',
      tone: 'info',
    });
  });

  it('never shows a card kiosk in red: closed after the gate hours is "not open now"', () => {
    expect(deviceStateShown({ kind: 'KIOSK', state: 'OFFLINE' })).toEqual({
      shown: 'KIOSK_CLOSED',
      tone: 'neutral',
    });
    expect(deviceStateShown({ kind: 'KIOSK', state: 'NEVER_CONNECTED' })).toEqual({
      shown: 'KIOSK_NEVER_OPENED',
      tone: 'neutral',
    });
    expect(deviceStateShown({ kind: 'KIOSK', state: 'ONLINE' })).toEqual({
      shown: 'ONLINE',
      tone: 'success',
    });
    for (const state of DEVICE_STATES) {
      const device = { kind: 'KIOSK', state } satisfies Pick<DeviceView, 'kind' | 'state'>;
      expect(deviceStateShown(device).tone).not.toBe('destructive');
    }
  });

  it('never shows a Hikvision terminal offline: it posts only when something happens', () => {
    expect(deviceStateShown({ kind: 'TERMINAL', brand: 'HIKVISION', state: 'OFFLINE' })).toEqual({
      shown: 'HIK_QUIET',
      tone: 'neutral',
    });
    expect(deviceStateShown({ kind: 'TERMINAL', brand: 'HIKVISION', state: 'ONLINE' })).toEqual({
      shown: 'ONLINE',
      tone: 'success',
    });
    expect(deviceStateShown({ kind: 'TERMINAL', brand: 'ZKTECO', state: 'OFFLINE' }).tone).toBe(
      'destructive',
    );
  });
});
