import { localDateOf, localTimeOf } from './dates.js';
import { DEVICE_USER_ID_RE } from './devices.js';

// Hikvision access-control terminals posting their events by ISAPI HTTP Listening (phase 2 item
// 10; docs/devices.md → Hikvision terminals). Pure rules: what an event body means, the time and
// the direction. The receiver (apps/api/src/ingest) does the HTTP, the digest and the database.

/** The digest realm (P2-10.14): fixed, so the HA1 kept for a device stays valid. */
export const HIK_REALM = 'Jantrik';

/** A terminal's key in its URL: 128 random bits, base64url (P2-10.3). */
export const HIK_KEY_RE = /^[A-Za-z0-9_-]{22}$/;

/** The digest user name Jantrik makes: `jt` and 8 lower-case letters and digits (P2-10.14). */
export const HIK_USER_RE = /^[a-z0-9]{4,32}$/;

/** The URL a terminal posts to: `/hik/<key>`, 27 characters. */
export const hikPath = (key: string): string => `/hik/${key}`;

/** HTTPS through the proxy on the receiver's host (10b): fixed, the API has no setting for it. */
export const HIK_HTTPS_PORT = 443;

/** A person counts as on a Hikvision terminal once it sent an event with their ID this recently. */
export const HIK_ON_DEVICE_DAYS = 60;

/** ISAPI's major event type for access events. */
export const HIK_ACCESS_MAJOR = 5;

/**
 * Minor codes of access events that are punches (P2-10.6): 1 card, 38 (0x26) fingerprint and 75
 * face passes, as HCNetSDK's minor table and third parties report them. The sources disagree (one
 * third party reads 38 as a card), so the first terminal confirms them. 113 (0x71) is not a known
 * pass code, and may be a failure that still names the person: it is not a punch. Anything not
 * listed is counted per code and dropped, so the first terminal's codes show on its page.
 */
export const HIK_PUNCH_MINORS: readonly number[] = [1, 38, 75];

/** Jantrik's verify codes (verifyKind: 1 fingerprint, 4 card, 15 face) by minor code (P2-10.20). */
const VERIFY_BY_MINOR: Readonly<Record<number, number>> = { 1: 4, 38: 1, 75: 15 };

/**
 * `attendanceStatus` as the ZKTeco state code (punchDirection reads it on a BOTH device): check in
 * 0, check out 1, break out 2, break in 3, overtime in 4, overtime out 5. Anything else is none
 * (IN on a BOTH device, as an unknown ZKTeco state).
 */
const STATE_BY_STATUS: Readonly<Record<string, number>> = {
  checkin: 0,
  checkout: 1,
  breakout: 2,
  breakin: 3,
  overtimein: 4,
  overtimeout: 5,
};

export function hikState(status: string | null | undefined): number | null {
  if (typeof status !== 'string') return null;
  return STATE_BY_STATUS[status.toLowerCase()] ?? null;
}

/** An event's `dateTime`: the wall clock it shows, and its offset in minutes when it has one. */
export interface HikTime {
  wallClock: string;
  offsetMinutes: number | null;
}

/**
 * ISAPI's `dateTime` (`2026-12-28T07:45:10+06:00`, `…Z`, or no offset; a fraction is dropped).
 * Null when it is not one, or names a date or time that does not exist.
 */
export function parseHikDateTime(text: unknown): HikTime | null {
  if (typeof text !== 'string' || text.length > 40) return null;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      text.trim(),
    );
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (
    h > 23 ||
    mi > 59 ||
    s > 59 ||
    real.getUTCFullYear() !== y ||
    real.getUTCMonth() !== mo - 1 ||
    real.getUTCDate() !== d
  ) {
    return null;
  }
  let offsetMinutes: number | null = null;
  const zone = m[7];
  if (zone === 'Z') offsetMinutes = 0;
  else if (zone) {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(-2));
    if (oh > 14 || om > 59) return null;
    offsetMinutes = (zone.startsWith('-') ? -1 : 1) * (oh * 60 + om);
  }
  return { wallClock: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`, offsetMinutes };
}

/**
 * The event's `device_time` (the dedupe key, P2-10.7): with an offset, the exact instant's wall
 * clock in the institute's zone; without one, the wall clock as sent (read in that zone).
 */
export function hikDeviceTime(time: HikTime, timeZone: string): string {
  if (time.offsetMinutes === null) return time.wallClock;
  const asUtc = Date.parse(`${time.wallClock.replace(' ', 'T')}Z`);
  const instant = new Date(asUtc - time.offsetMinutes * 60_000);
  return `${localDateOf(instant, timeZone)} ${localTimeOf(instant, timeZone)}`;
}

/** Why an event was dropped (P2-10.19): `<major>/<minor>`, or one of these, or `event:<type>`. */
export const HIK_DROP_CODES = ['BAD_ID', 'BAD_TIME', 'UNREADABLE'] as const;

/**
 * ISAPI event types a terminal may post that are not punches, in ISAPI's spelling: only these are
 * named in the dropped counts (`event:<type>`, matched in any case); any other is `event:other`,
 * so a sender cannot write its own words into what admins see.
 */
export const HIK_EVENT_TYPES = [
  'AccessControllerEvent',
  'IDCardInfoEvent',
  'AlarmResult',
  'videoloss',
  'VMD',
  'tamperdetection',
  'shelteralarm',
  'diskfull',
  'diskerror',
  'nicbroken',
  'ipconflict',
  'illaccess',
] as const;

const EVENT_TYPE_BY_LOWER = new Map<string, string>(
  HIK_EVENT_TYPES.map((t) => [t.toLowerCase(), t]),
);

/** What one event body means. Null: an empty body (it only marks the terminal seen). */
export type HikEvent =
  | { kind: 'heartbeat' }
  | {
      kind: 'punch';
      deviceUserId: string;
      time: HikTime;
      minor: number;
      /** The ZKTeco state code from `attendanceStatus` (hikState). */
      state: number | null;
      verify: number | null;
    }
  | { kind: 'dropped'; code: string };

/** The fields of an event the rules read; everything else (names, cards, pictures…) is ignored. */
interface EventFields {
  eventType: string | null;
  eventState: string | null;
  dateTime: string | null;
  access: boolean;
  major: unknown;
  minor: unknown;
  employeeNoString: unknown;
  employeeNo: unknown;
  attendanceStatus: unknown;
}

const asText = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function jsonFields(text: string): EventFields | null {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof root !== 'object' || root === null || Array.isArray(root)) return null;
  const r = root as Record<string, unknown>;
  const raw = r['AccessControllerEvent'];
  const ace =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  return {
    eventType: asText(r['eventType']),
    eventState: asText(r['eventState']),
    dateTime: asText(r['dateTime']),
    access: ace !== null,
    major: ace?.['majorEventType'] ?? ace?.['major'],
    minor: ace?.['subEventType'] ?? ace?.['minor'],
    employeeNoString: ace?.['employeeNoString'],
    employeeNo: ace?.['employeeNo'],
    attendanceStatus: ace?.['attendanceStatus'],
  };
}

/** One element's text, with or without a namespace prefix; null when absent. Bounded, linear. */
function xmlValue(text: string, name: string): string | null {
  const m = new RegExp(
    `<(?:[A-Za-z_][\\w.-]{0,20}:)?${name}(?:\\s[^<>]{0,200})?>([^<]{0,200})</(?:[A-Za-z_][\\w.-]{0,20}:)?${name}>`,
  ).exec(text);
  return m ? m[1]!.trim() : null;
}

function xmlFields(text: string): EventFields | null {
  if (!/<(?:[A-Za-z_][\w.-]{0,20}:)?EventNotificationAlert[\s>]/.test(text)) return null;
  const access = /<(?:[A-Za-z_][\w.-]{0,20}:)?AccessControllerEvent[\s>]/.test(text);
  return {
    eventType: xmlValue(text, 'eventType'),
    eventState: xmlValue(text, 'eventState'),
    dateTime: xmlValue(text, 'dateTime'),
    access,
    major: access ? (xmlValue(text, 'majorEventType') ?? xmlValue(text, 'major')) : undefined,
    minor: access ? (xmlValue(text, 'subEventType') ?? xmlValue(text, 'minor')) : undefined,
    employeeNoString: access ? xmlValue(text, 'employeeNoString') : undefined,
    employeeNo: access ? xmlValue(text, 'employeeNo') : undefined,
    attendanceStatus: access ? xmlValue(text, 'attendanceStatus') : undefined,
  };
}

/** A small whole number (an event code), as a JSON number or digits. */
function code(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 9999 ? v : null;
  if (typeof v === 'string' && /^\d{1,4}$/.test(v.trim())) return Number(v.trim());
  return null;
}

/** The person's ID: `employeeNoString`, else `employeeNo`; null when neither is a Jantrik ID. */
function personId(fields: EventFields): string | null {
  for (const v of [fields.employeeNoString, fields.employeeNo]) {
    const text =
      typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v : '';
    if (text.trim() !== '') return DEVICE_USER_ID_RE.test(text.trim()) ? text.trim() : null;
  }
  return null;
}

/**
 * One event body (JSON or XML, the first part of a multipart post) as the rules read it
 * (P2-10.4, P2-10.6): a heartbeat (`heartBeat`, or `videoloss` with `eventState` inactive); a
 * punch (an access event, major 5, a minor in the allow-list, a Jantrik device ID and a time); or
 * dropped with its code. Only the ID, the time, the codes and `attendanceStatus` are read: names,
 * card numbers, pictures and anything else never leave this function.
 */
export function parseHikEvent(body: string): HikEvent | null {
  const text = body.trim();
  if (text === '') return null;
  const fields = text.startsWith('{')
    ? jsonFields(text)
    : text.startsWith('<')
      ? xmlFields(text)
      : null;
  if (!fields) return { kind: 'dropped', code: 'UNREADABLE' };
  const type = fields.eventType?.trim() ?? '';
  const lower = type.toLowerCase();
  if (lower === 'heartbeat') return { kind: 'heartbeat' };
  if (lower === 'videoloss' && fields.eventState?.trim().toLowerCase() === 'inactive') {
    return { kind: 'heartbeat' };
  }
  if (type !== 'AccessControllerEvent' || !fields.access) {
    return { kind: 'dropped', code: `event:${EVENT_TYPE_BY_LOWER.get(lower) ?? 'other'}` };
  }
  const major = code(fields.major);
  const minor = code(fields.minor);
  if (major === null || minor === null) return { kind: 'dropped', code: 'UNREADABLE' };
  if (major !== HIK_ACCESS_MAJOR || !HIK_PUNCH_MINORS.includes(minor)) {
    return { kind: 'dropped', code: `${major}/${minor}` };
  }
  const deviceUserId = personId(fields);
  if (deviceUserId === null) return { kind: 'dropped', code: 'BAD_ID' };
  const time = parseHikDateTime(fields.dateTime);
  if (time === null) return { kind: 'dropped', code: 'BAD_TIME' };
  return {
    kind: 'punch',
    deviceUserId,
    time,
    minor,
    state: hikState(asText(fields.attendanceStatus)),
    verify: VERIFY_BY_MINOR[minor] ?? null,
  };
}
