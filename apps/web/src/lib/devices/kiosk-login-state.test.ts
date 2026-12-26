import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { kioskLoginStateShown } from './kiosk-login-state';

const root = path.resolve(import.meta.dirname, '../../..');
const kioskLogins = (locale: string) =>
  (
    JSON.parse(
      readFileSync(path.join(root, `messages/devices/devices.${locale}.json`), 'utf8'),
    ) as {
      devices: { kioskLogins: Record<string, string> };
    }
  ).devices.kioskLogins;

describe('a tablet login’s state on the devices screen (9c, the owner’s answer of 23 Dec)', () => {
  it('a login unused for 30 days is shown expired, never active; a revoked one revoked', () => {
    expect(kioskLoginStateShown({ revokedAt: null, expired: false })).toEqual({
      shown: 'ACTIVE',
      tone: 'success',
      label: 'stateActive',
    });
    expect(kioskLoginStateShown({ revokedAt: null, expired: true })).toEqual({
      shown: 'EXPIRED',
      tone: 'warning',
      label: 'stateExpired',
    });
    for (const expired of [false, true]) {
      expect(kioskLoginStateShown({ revokedAt: '2026-12-23T06:00:00.000Z', expired })).toEqual({
        shown: 'REVOKED',
        tone: 'neutral',
        label: 'stateRevoked',
      });
    }
  });

  it.each([
    ['en', 'Expired (not used for {days} days)'],
    ['bn', 'মেয়াদ শেষ ({days} দিন ব্যবহার হয়নি)'],
  ])('%s: the label says why, with the number of days', (locale, label) => {
    expect(kioskLogins(locale)['stateExpired']).toBe(label);
  });
});
