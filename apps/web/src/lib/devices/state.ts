import type { DeviceView } from '@jantrik/shared';

/*
 * A device's state pill on the devices screen. A card kiosk is closed after the gate hours, so it
 * is never shown "offline" in red (it gets no OFFLINE alert either: the owner's answer of 22 Dec
 * 2026): a kiosk not heard from lately is "not open now", one never opened "not opened yet", both
 * neutral. Its last call stays in its own column. A Hikvision terminal posts only when something
 * happens (its heartbeats are not confirmed yet, P2-10.21): one not heard from lately is "no event
 * lately", neutral, never offline.
 */

export type DeviceStateShown =
  DeviceView['state'] | 'KIOSK_CLOSED' | 'KIOSK_NEVER_OPENED' | 'HIK_QUIET';
export type DeviceStateTone = 'success' | 'destructive' | 'info' | 'neutral';

const TONE: Record<DeviceStateShown, DeviceStateTone> = {
  ONLINE: 'success',
  OFFLINE: 'destructive',
  NEVER_CONNECTED: 'info',
  INACTIVE: 'neutral',
  KIOSK_CLOSED: 'neutral',
  KIOSK_NEVER_OPENED: 'neutral',
  HIK_QUIET: 'neutral',
};

/** What the pill says and its tone. */
export function deviceStateShown(
  device: Pick<DeviceView, 'kind' | 'state'> & { brand?: DeviceView['brand'] },
): {
  shown: DeviceStateShown;
  tone: DeviceStateTone;
} {
  let shown: DeviceStateShown = device.state;
  if (device.kind === 'KIOSK' && device.state === 'OFFLINE') shown = 'KIOSK_CLOSED';
  if (device.kind === 'KIOSK' && device.state === 'NEVER_CONNECTED') shown = 'KIOSK_NEVER_OPENED';
  if (device.brand === 'HIKVISION' && device.state === 'OFFLINE') shown = 'HIK_QUIET';
  return { shown, tone: TONE[shown] };
}
