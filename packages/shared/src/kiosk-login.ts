/**
 * A kiosk's own login (phase 2 item 9c, Tier C; docs/plans/phase2.md → P2-9.18; docs/devices.md →
 * Kiosk login): a tablet at the gate runs the card kiosk without anyone's session. An OWNER or
 * ADMIN makes a one-time pairing code on the kiosk's device; the tablet types it at /kiosk/pair
 * and gets its own login, a random token in the `jantrik_kiosk` cookie (Path=/api/kiosk) that
 * reaches only that kiosk's four routes under /api/kiosk. Revoked from the devices screen at once.
 */
import type { PersonRef } from './attendance.js';
import { toAsciiDigits } from './digits.js';
import type { KioskConfig } from './kiosk.js';

/** The kiosk login's cookie: `<institute id>.<token>` (HttpOnly, Secure, SameSite=Strict). */
export const KIOSK_LOGIN_COOKIE = 'jantrik_kiosk';
/** Every /api/kiosk request sends `X-Jantrik-Client: kiosk` (as the platform's sends `platform`). */
export const KIOSK_LOGIN_CLIENT = 'kiosk';
/**
 * A pairing code (review of 9c, round 3; P2-9.12 said 8 digits): 12 characters of Crockford
 * base32, about 60 bits, so no counter of wrong codes needs to end or refuse a code (8 digits
 * needed one: a global cap is a lockout across institutes, ending codes after wrong tries a
 * targeted denial of service). Shown and typed in three groups of four.
 */
export const KIOSK_PAIR_CODE_LENGTH = 12;
/** Crockford base32: digits and upper-case letters without I, L, O and U. */
export const KIOSK_PAIR_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const KIOSK_PAIR_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{12}$/;
/** A pairing code lives this long and works once. */
export const KIOSK_PAIR_CODE_SEC = 600;
/** The devices screen can ask about a code (used, expired) this long after it was made. */
export const KIOSK_PAIR_STATE_SEC = 24 * 3600;
/**
 * Wrong codes from one address within KIOSK_PAIR_WINDOW_SEC before it waits (429): an IPv4
 * address or an IPv6 /64, and an IPv6 address's /56 and /48 together. Wrong codes never end or
 * refuse a code.
 */
export const KIOSK_PAIR_ADDRESS_TRIES = { 64: 10, 56: 30, 48: 100 } as const;
export const KIOSK_PAIR_WINDOW_SEC = 600;
/** Active logins a kiosk may have (409 KIOSK_LOGIN_LIMIT): revoke one to pair another tablet. */
export const KIOSK_LOGIN_MAX = 5;
/**
 * A login unused this many days stops working (the owner's answer of 23 Dec 2026), refused as a
 * revoked one (401: the tablet asks to pair again). Its last use is last_used_at, or created_at
 * when it was never used; a tablet in use writes its use at most every 5 minutes, so it never
 * expires. The database's kiosk_credential_active() says the same number (a test ties them); the
 * state is computed, never written.
 */
export const KIOSK_LOGIN_IDLE_DAYS = 30;
/** Taps a login may send (P2-9.18), beside the kiosk's own request limit. */
export const KIOSK_LOGIN_TAPS_PER_MIN = 60;
export const KIOSK_LOGIN_TAPS_PER_HOUR = 600;
/** Unknown cards from one login (KIOSK_UNKNOWN_LIMIT in its window) lock it this long. */
export const KIOSK_LOGIN_LOCK_SEC = 600;
/** GET …/kiosk-logins lists at most this many, newest first (`truncated` says when cut). */
export const KIOSK_LOGIN_LIST_MAX = 50;

/** No control characters and no direction marks (kiosk_credentials_name). */
export const KIOSK_LOGIN_NAME_RE =
  // eslint-disable-next-line no-control-regex
  /^[^\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]*$/;
export const KIOSK_LOGIN_NAME_MAX = 60;

/**
 * A tablet's name as the API takes it (kioskLoginNameSchema says the same): trimmed, one plain
 * line of 1 to KIOSK_LOGIN_NAME_MAX characters; null when it is not. For the browser (no zod).
 */
export function kioskLoginName(value: string): string | null {
  const name = value.trim();
  return name.length >= 1 && name.length <= KIOSK_LOGIN_NAME_MAX && KIOSK_LOGIN_NAME_RE.test(name)
    ? name
    : null;
}

/**
 * A code as typed, as the API reads it: any case, hyphens and spaces left out, Bangla digits as
 * ASCII, and Crockford's I and L as 1, O as 0. Partial input too (the pairing page cleans as it is
 * typed); anything else stays, for the schema to refuse.
 */
export function normalizeKioskPairCode(input: string): string {
  return toAsciiDigits(input)
    .replace(/[\s-]/g, '')
    .toUpperCase()
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

/** Three groups of four: ABCD-EFGH-JKMN. */
export function formatKioskPairCode(code: string): string {
  return [code.slice(0, 4), code.slice(4, 8), code.slice(8)].filter(Boolean).join('-');
}

// ─────────────────────────── Views ───────────────────────────

/** POST /attendance/devices/:id/kiosk-pairing: shown once; a new code replaces the kiosk's last. */
export interface KioskPairingView {
  /** The pairing's id, to ask about it (GET …/kiosk-pairing/:id); not the code. */
  id: string;
  /** 12 characters of KIOSK_PAIR_ALPHABET (show with formatKioskPairCode). */
  code: string;
  /** ISO: KIOSK_PAIR_CODE_SEC after it was made. */
  expiresAt: string;
  /** The tablet's name, as the login will carry it. */
  name: string;
}

/**
 * GET /attendance/devices/:id/kiosk-pairing/:pairingId (for KIOSK_PAIR_STATE_SEC): PENDING, USED
 * (when, and the login it made), EXPIRED unused, or ENDED unused before that (a newer code, the
 * kiosk switched off, or refused when used). Never the code.
 */
export interface KioskPairingStatus {
  id: string;
  name: string;
  expiresAt: string;
  state: 'PENDING' | 'USED' | 'EXPIRED' | 'ENDED';
  usedAt: string | null;
  login: { id: string; name: string } | null;
}

/** POST /kiosk/pair: the tablet is paired (the cookie is set). */
export interface KioskPairResult {
  kiosk: { name: string };
  login: { id: string; name: string };
}

/** One login of a kiosk, as GET /attendance/devices/:id/kiosk-logins lists it. Never the token. */
export interface KioskLoginView {
  id: string;
  name: string;
  createdAt: string;
  /** Who made the pairing code (the institute's name for them). */
  createdBy: PersonRef;
  lastUsedAt: string | null;
  lastIp: string | null;
  revokedAt: string | null;
  revokedBy: PersonRef | null;
  /**
   * Not revoked, but unused for KIOSK_LOGIN_IDLE_DAYS: it no longer works (401, as revoked), and
   * takes no room under KIOSK_LOGIN_MAX. It can still be revoked. False once revoked.
   */
  expired: boolean;
}

/**
 * GET /attendance/devices/:id/kiosk-logins: newest first, at most KIOSK_LOGIN_LIST_MAX. An expired,
 * unrevoked login is left out once the kiosk has a login paired after it expired (the tablet was
 * paired again; the owner's answer of 24 Dec 2026): nothing is revoked, only the list.
 */
export interface KioskLoginList {
  logins: KioskLoginView[];
  /** More than KIOSK_LOGIN_LIST_MAX: the oldest are left out. */
  truncated: boolean;
}

/** GET /kiosk/config: the kiosk's settings (as a person's kiosk page gets them) and the login. */
export interface KioskLoginConfig extends KioskConfig {
  login: { id: string; name: string };
}
