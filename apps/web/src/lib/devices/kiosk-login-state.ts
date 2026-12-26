import type { KioskLoginView } from '@jantrik/shared';

/*
 * A tablet login's state pill in a kiosk's list (phase 2 item 9c). A login unused for
 * KIOSK_LOGIN_IDLE_DAYS no longer works (the owner's answer of 23 Dec 2026): it is shown
 * "Expired", never "Active", and can still be revoked. A revoked one is revoked, whatever else.
 */

export type KioskLoginStateShown = 'ACTIVE' | 'EXPIRED' | 'REVOKED';
export type KioskLoginStateTone = 'success' | 'warning' | 'neutral';

const SHOWN: Record<
  KioskLoginStateShown,
  { tone: KioskLoginStateTone; label: 'stateActive' | 'stateExpired' | 'stateRevoked' }
> = {
  ACTIVE: { tone: 'success', label: 'stateActive' },
  EXPIRED: { tone: 'warning', label: 'stateExpired' },
  REVOKED: { tone: 'neutral', label: 'stateRevoked' },
};

/** What the pill says (its message key under devices.devices.kioskLogins) and its tone. */
export function kioskLoginStateShown(login: Pick<KioskLoginView, 'revokedAt' | 'expired'>) {
  const shown: KioskLoginStateShown =
    login.revokedAt !== null ? 'REVOKED' : login.expired ? 'EXPIRED' : 'ACTIVE';
  return { shown, ...SHOWN[shown] };
}
