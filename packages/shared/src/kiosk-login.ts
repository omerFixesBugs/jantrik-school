/**
 * A kiosk's own login (phase 2 item 9c, Tier C; docs/plans/phase2.md → P2-9.18; docs/devices.md →
 * Kiosk login): a tablet at the gate runs the card kiosk without anyone's session. An OWNER or
 * ADMIN makes a one-time pairing code on the kiosk's device; the tablet types it at /kiosk/pair
 * and gets its own login, a random token in the `jantrik_kiosk` cookie (Path=/api/kiosk) that
 * reaches only that kiosk's four routes under /api/kiosk. Revoked from the devices screen at once.
 */
import { z } from 'zod';
import type { PersonRef } from './attendance.js';
import { toAsciiDigits } from './digits.js';
import type { KioskConfig } from './kiosk.js';

/** The kiosk login's cookie: `<institute id>.<token>` (HttpOnly, Secure, SameSite=Strict). */
export const KIOSK_LOGIN_COOKIE = 'jantrik_kiosk';
/** Every /api/kiosk request sends `X-Jantrik-Client: kiosk` (as the platform's sends `platform`). */
export const KIOSK_LOGIN_CLIENT = 'kiosk';
/** A pairing code: 8 digits. */
export const KIOSK_PAIR_CODE_LENGTH = 8;
export const KIOSK_PAIR_CODE_RE = /^\d{8}$/;
/** A pairing code lives this long and works once. */
export const KIOSK_PAIR_CODE_SEC = 600;
/**
 * Wrong codes for one institute (the tablet names it) within KIOSK_PAIR_WINDOW_SEC: then all its
 * pending codes end (make a new one). Never another institute's.
 */
export const KIOSK_PAIR_TRIES = 5;
/**
 * Wrong codes from one address within KIOSK_PAIR_WINDOW_SEC, whatever institute they name, before
 * it waits (429): an IPv4 address or an IPv6 /64, and an IPv6 address's /56 and /48 together.
 */
export const KIOSK_PAIR_ADDRESS_TRIES = { 64: 10, 56: 30, 48: 100 } as const;
export const KIOSK_PAIR_WINDOW_SEC = 600;
/** Active logins a kiosk may have (409 KIOSK_LOGIN_LIMIT): revoke one to pair another tablet. */
export const KIOSK_LOGIN_MAX = 5;
/** Taps a login may send (P2-9.18), beside the kiosk's own request limit. */
export const KIOSK_LOGIN_TAPS_PER_MIN = 60;
export const KIOSK_LOGIN_TAPS_PER_HOUR = 600;
/** Unknown cards from one login (KIOSK_UNKNOWN_LIMIT in its window) lock it this long. */
export const KIOSK_LOGIN_LOCK_SEC = 600;
/** GET …/kiosk-logins lists at most this many, newest first (`truncated` says when cut). */
export const KIOSK_LOGIN_LIST_MAX = 50;

/** No control characters and no direction marks (kiosk_credentials_name). */
const PLAIN_LINE =
  /^[^\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]*$/;

/** A tablet's name, as the devices screen shows it: one plain line, 1 to 60 characters. */
export const kioskLoginNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(PLAIN_LINE, 'One plain line');

/** POST /attendance/devices/:id/kiosk-pairing (OWNER/ADMIN): a code for one tablet. */
export const kioskPairingSchema = z.object({ name: kioskLoginNameSchema }).strict();
export type KioskPairingInput = z.input<typeof kioskPairingSchema>;

/** An institute's slug, as tenants_slug_format allows it (no lookup: a shape only). */
const INSTITUTE_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * POST /kiosk/pair (the tablet, no session): the institute's slug (from the link, or typed: any
 * case, spaces around) and the code as typed (Bangla digits and spaces are fine).
 */
export const kioskPairSchema = z
  .object({
    institute: z
      .string()
      .max(80)
      .transform((v) => v.trim().toLowerCase())
      .pipe(z.string().min(3).max(63).regex(INSTITUTE_SLUG_RE, "The institute's short name")),
    code: z
      .string()
      .max(40)
      .transform((v) => toAsciiDigits(v).replace(/[\s-]/g, ''))
      .pipe(z.string().regex(KIOSK_PAIR_CODE_RE, 'The code is 8 digits')),
  })
  .strict();
export type KioskPairInput = z.input<typeof kioskPairSchema>;

// ─────────────────────────── Views ───────────────────────────

/** POST /attendance/devices/:id/kiosk-pairing: shown once; a new code replaces the kiosk's last. */
export interface KioskPairingView {
  code: string;
  /** ISO: KIOSK_PAIR_CODE_SEC after it was made. */
  expiresAt: string;
  /** The tablet's name, as the login will carry it. */
  name: string;
  /** The institute's slug, which the tablet names when it pairs (`/kiosk/pair?i=<slug>`). */
  institute: string;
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
}

/** GET /attendance/devices/:id/kiosk-logins: newest first, at most KIOSK_LOGIN_LIST_MAX. */
export interface KioskLoginList {
  logins: KioskLoginView[];
  /** More than KIOSK_LOGIN_LIST_MAX: the oldest are left out. */
  truncated: boolean;
}

/** GET /kiosk/config: the kiosk's settings (as a person's kiosk page gets them) and the login. */
export interface KioskLoginConfig extends KioskConfig {
  login: { id: string; name: string };
}
