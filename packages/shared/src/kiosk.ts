import type { DeviceDirection, PunchDirection, PunchFlag, PunchReview } from './devices.js';
import { countsOnDay } from './devices.js';
import type { KioskCardFormat } from './person-cards.js';
import type { StaffRole } from './staff.js';

/**
 * The card kiosk (phase 2 item 9b-2, docs/plans/phase2.md → P2-9.6 to P2-9.14; docs/devices.md →
 * Card kiosk): a full-screen page with a USB card reader, run by an OWNER, ADMIN or STAFF session.
 * Each tap becomes a punch of the kiosk's device (kind KIOSK) and is processed as a received
 * punch. Pure rules and the API's shapes; request schemas: kiosk-schema.ts.
 */

/** At most this many taps a request (kiosk_store_punches takes 50 rows). */
export const KIOSK_MAX_TAPS = 50;
/** A queued tap's `at` may be this old at most (kiosk_store_punches: p_now − 12 hours). */
export const KIOSK_TAP_MAX_AGE_MS = 12 * 3600_000;
/**
 * A tap's `at` may be this far ahead of the server's now (a browser clock corrected by the last
 * answer can still drift a little; kiosk_store_punches allows a minute): taken as now.
 */
export const KIOSK_TAP_MAX_AHEAD_MS = 60_000;
/** POST …/taps: requests a minute per kiosk (P2-9.13), beside the per-user limit. */
export const KIOSK_TAPS_PER_MIN = 120;
/** This many unknown cards on one kiosk within KIOSK_UNKNOWN_WINDOW_SEC pause it (P2-9.13). */
export const KIOSK_UNKNOWN_LIMIT = 30;
export const KIOSK_UNKNOWN_WINDOW_SEC = 600;
/** How long a paused kiosk answers 429 KIOSK_SLOW_DOWN. */
export const KIOSK_PAUSE_SEC = 120;
/** A photo ticket's life (P2-9.11): one person, the user and the institute that got it. */
export const KIOSK_PHOTO_TICKET_SEC = 120;
/** A photo ticket: 32 random bytes, base64url. */
export const KIOSK_PHOTO_TICKET_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * What a tap did (P2-9.11). IN, OUT: stored as a punch in that direction. REPEAT: the same person
 * punched in that direction within the repeat minutes (nothing stored). UNKNOWN_CARD: no active
 * card here has the number. NOT_ACTIVE: a student not active, deleted or not enrolled this year,
 * or a staff member without an active staff role (nothing stored). REFUSED: see `reason`.
 */
export const KIOSK_TAP_OUTCOMES = [
  'IN',
  'OUT',
  'REPEAT',
  'UNKNOWN_CARD',
  'NOT_ACTIVE',
  'REFUSED',
] as const;
export type KioskTapOutcome = (typeof KIOSK_TAP_OUTCOMES)[number];

/**
 * Why a tap was REFUSED: CARD_FORMAT (not a card number in the institute's format), NO_DEVICE_ID
 * (the holder has no device ID: set one on the people page), TOO_OLD (`at` more than 12 hours ago),
 * FUTURE (`at` more than a minute after the server's now), DROPPED (over five times the kiosk's punches-a-minute cap:
 * not stored, as the receiver drops a flood).
 */
export const KIOSK_REFUSALS = [
  'CARD_FORMAT',
  'NO_DEVICE_ID',
  'TOO_OLD',
  'FUTURE',
  'DROPPED',
] as const;
export type KioskRefusal = (typeof KIOSK_REFUSALS)[number];

/**
 * IN or OUT for a tap (P2-9.8): an IN kiosk records IN, an OUT kiosk OUT; a BOTH kiosk IN before
 * `outFrom` ("HH:MM", the institute's kiosk_out_from) and OUT from it on, by the tap's wall-clock
 * time in the institute's zone (`localTime`, "HH:MM:SS"), as a device's automatic state by time.
 */
export function kioskDirection(
  device: DeviceDirection,
  localTime: string,
  outFrom: string,
): PunchDirection {
  if (device !== 'BOTH') return device;
  return localTime >= `${outFrom}:00` ? 'OUT' : 'IN';
}

/** One of a person's stored punches, as the repeat check reads it. */
export interface KioskPriorPunch {
  punchedAt: Date;
  direction: PunchDirection;
  flags: readonly PunchFlag[];
  review: PunchReview | null;
}

/**
 * The punch a tap repeats (P2-9.7), or null: the person's latest punch that counts (`countsOnDay`:
 * not rejected, not a held BURST, not STALE), on any device, in the same direction, made from
 * `minutes` before the tap up to the tap itself. A punch made after the tap (a queued tap sent
 * late) is not one it repeats: the earlier tap is stored, and processing takes the first IN.
 */
export function kioskRepeatOf<P extends KioskPriorPunch>(
  tap: { at: Date; direction: PunchDirection },
  punches: readonly P[],
  minutes: number,
): P | null {
  const from = tap.at.getTime() - minutes * 60_000;
  let latest: P | null = null;
  for (const p of punches) {
    const t = p.punchedAt.getTime();
    if (p.direction !== tap.direction || !countsOnDay(p)) continue;
    if (t < from || t > tap.at.getTime()) continue;
    if (latest === null || t > latest.punchedAt.getTime()) latest = p;
  }
  return latest;
}

/**
 * A tap's time, to the second (the punch's precision): `at` as sent (a queued tap) or the server's
 * now (a live one), floored. Up to a minute ahead of now (a drifting clock) it is taken as now;
 * further ahead it is refused (FUTURE), and so is one that, once floored, is more than 12 hours
 * before now (TOO_OLD), so kiosk_store_punches never refuses the call for one row.
 */
export function kioskTapTime(
  at: Date | null,
  now: Date,
): { ok: true; at: Date } | { ok: false; reason: 'TOO_OLD' | 'FUTURE' } {
  let t = at ?? now;
  if (t.getTime() > now.getTime() + KIOSK_TAP_MAX_AHEAD_MS) return { ok: false, reason: 'FUTURE' };
  if (t.getTime() > now.getTime()) t = now;
  const floored = new Date(Math.floor(t.getTime() / 1000) * 1000);
  if (floored.getTime() < now.getTime() - KIOSK_TAP_MAX_AGE_MS) {
    return { ok: false, reason: 'TOO_OLD' };
  }
  return { ok: true, at: floored };
}

// ─────────────────────────── Views ───────────────────────────

/** GET /attendance/kiosks: the institute's active kiosks, by name. */
export interface KioskView {
  id: string;
  name: string;
  gate: string | null;
  direction: DeviceDirection;
  /** The page's last heartbeat or tap. */
  lastSeenAt: string | null;
}

/** A word as the institute calls it, in both languages (tenant_labels, else its type's). */
export interface KioskLabel {
  bn: string;
  en: string;
}

/** GET /attendance/kiosk/:deviceId/config */
export interface KioskConfig {
  kiosk: KioskView;
  /** A tap within this many minutes of the same person's punch in that direction repeats. */
  repeatMinutes: number;
  /** A BOTH kiosk records OUT from this time ("HH:MM"). */
  outFrom: string;
  /** How the readers type a card (normalizeCardNo). */
  cardFormat: KioskCardFormat;
  /** The server's clock (ISO): the page corrects a queued tap's time by it. */
  serverTime: string;
  /** The institute's words for class, section and roll (keys class_level, section, roll). */
  labels: Partial<Record<'class_level' | 'section' | 'roll', KioskLabel>>;
}

/** Only what the kiosk's panel shows (P2-9.11): never an id, a phone or a card number. */
export type KioskPerson =
  | {
      kind: 'STUDENT';
      name: string;
      nameBn: string | null;
      /** This year's class and section; null when not enrolled. */
      classLevel: { nameBn: string; nameEn: string } | null;
      section: string | null;
      roll: number | null;
      /** A ticket for GET …/photo/:ticket (120 seconds); null when there is no photo. */
      photo: string | null;
    }
  | {
      kind: 'STAFF';
      name: string;
      nameBn: string | null;
      /** Their active staff roles here. */
      roles: StaffRole[];
    };

/** One tap's answer, in the order sent. */
export interface KioskTapAnswer {
  /** The page's own id for the tap, as sent. */
  id: string;
  outcome: KioskTapOutcome;
  /** The tap's time (ISO, to the second); REPEAT: the punch it repeats. */
  at: string;
  /** Who holds the card (not for UNKNOWN_CARD, CARD_FORMAT, TOO_OLD or FUTURE). */
  person?: KioskPerson;
  /** REFUSED only. */
  reason?: KioskRefusal;
}

/** POST /attendance/kiosk/:deviceId/taps */
export interface KioskTapsResult {
  taps: KioskTapAnswer[];
  serverTime: string;
}

/** POST /attendance/kiosk/:deviceId/seen */
export interface KioskSeenResult {
  serverTime: string;
  /** The institute's card format now: a page left open reads with it from then on. */
  cardFormat: KioskCardFormat;
}

/** Error codes of the kiosk API (4xx bodies `{ statusCode, code, message }`). */
export type KioskErrorCode =
  /** 429 (with Retry-After): too many unknown cards on this kiosk lately; it pauses. */
  'KIOSK_SLOW_DOWN';
