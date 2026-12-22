import type { PersonRef } from './attendance.js';
import type { DevicePersonKind, DevicePersonRef } from './devices-api.js';
import { toAsciiDigits } from './digits.js';
import { importStudentCode, parseImportPhone } from './import.js';
import type { StaffRole } from './staff.js';

/**
 * RFID cards for students and staff (phase 2 item 9b-1, docs/plans/phase2.md → P2-9.2 to P2-9.5,
 * P2-9.16): how a number read from a card or typed is normalised, the limits, the views, and what
 * a CSV of cards would do. Pure rules; the API loads the people and holds the lock. Request
 * schemas: person-cards-schema.ts.
 */

/** How the institute's USB readers type a card: decimal digits, or hexadecimal (P2-9.3). */
export const KIOSK_CARD_FORMATS = ['DECIMAL', 'HEX'] as const;
export type KioskCardFormat = (typeof KIOSK_CARD_FORMATS)[number];

/** Why a card stopped being used (the row stays: who held it on a day remains answerable). */
export const CARD_END_REASONS = ['LOST', 'REPLACED', 'RETURNED', 'MISTAKE', 'OTHER'] as const;
export type CardEndReason = (typeof CARD_END_REASONS)[number];

/** A stored card number: 3 to 20 digits, no leading zero (the CHECK on person_cards). */
export const CARD_NO_RE = /^[1-9][0-9]{2,19}$/;

/** At most this many active cards per person (a spare, or a replacement before the old is found). */
export const CARD_MAX_ACTIVE = 3;
/** A card's note (person_cards.note CHECK). */
export const CARD_NOTE_MAX = 200;
/** The card CSV upload's limits (as the device-ID CSV's). */
export const CARD_IMPORT_MAX_ROWS = 5000;
export const CARD_IMPORT_MAX_BYTES = 1024 * 1024;
/** GET /attendance/cards: cards a page. */
export const CARDS_PAGE_SIZE = 50;

/** The kiosk's settings on attendance_settings (9b-2 uses the first two). */
export interface KioskSettings {
  /** A tap within this many minutes of the same person's last punch in that direction repeats. */
  kioskRepeatMinutes: number;
  /** A BOTH kiosk records IN before this time ("HH:MM") and OUT from it. */
  kioskOutFrom: string;
  kioskCardFormat: KioskCardFormat;
}

/** The database defaults (attendance_settings), also used for institutes without a row. */
export const KIOSK_SETTINGS_DEFAULTS: KioskSettings = {
  kioskRepeatMinutes: 5,
  kioskOutFrom: '12:00',
  kioskCardFormat: 'DECIMAL',
};
/** kioskRepeatMinutes's range (the CHECK). */
export const KIOSK_REPEAT_MINUTES_MIN = 1;
export const KIOSK_REPEAT_MINUTES_MAX = 60;

/**
 * At most this many hex digits once leading zeros are gone: a reader types at most 16 (64 bits),
 * and 17 read back any stored number (20 decimal digits), e.g. one typed in decimal before the
 * institute switched to HEX, so a downloaded CSV always uploads unchanged.
 */
const HEX_MAX = 17;

/**
 * A card number as a reader typed it or a person wrote it → the stored number, or null when it
 * cannot be one (CARD_FORMAT). Trimmed; Bangla digits made ASCII; spaces, `-` and `:` dropped;
 * DECIMAL: digits only; HEX: 0-9 and a-f (either case), turned into decimal; leading zeros
 * dropped (some readers pad to 10 digits, others do not); then 3 to 20 digits. Anything else is
 * refused, e.g. the Wiegand-26 print form `078,22016` (facility, card).
 */
export function normalizeCardNo(raw: string, format: KioskCardFormat): string | null {
  const s = toAsciiDigits(raw).replace(/[\s:-]/g, '');
  let digits: string;
  if (format === 'HEX') {
    if (!/^[0-9a-fA-F]+$/.test(s)) return null;
    const significant = s.replace(/^0+/, '');
    if (significant.length > HEX_MAX) return null;
    digits = BigInt(`0x${significant || '0'}`).toString(10);
  } else {
    if (!/^[0-9]+$/.test(s)) return null;
    digits = s;
  }
  const n = digits.replace(/^0+/, '');
  return CARD_NO_RE.test(n) ? n : null;
}

/**
 * A stored number as the institute's readers type it, for the CSV download: DECIMAL as stored;
 * HEX in upper case without leading zeros. `normalizeCardNo` reads it back as the same number, so
 * a downloaded file uploads unchanged.
 */
export function formatCardNo(cardNo: string, format: KioskCardFormat): string {
  return format === 'HEX' ? BigInt(cardNo).toString(16).toUpperCase() : cardNo;
}

// ─────────────────────────── Views ───────────────────────────

export interface PersonCardView {
  id: string;
  /** ASCII digits (shown with formatIdentifier, never translated). */
  cardNo: string;
  note: string | null;
  holder: DevicePersonRef;
  /** A student's class and section this year; null for staff or when not enrolled. */
  classLevel: { id: string; nameBn: string; nameEn: string } | null;
  section: { id: string; name: string } | null;
  createdAt: string;
  createdBy: PersonRef | null;
  /** Ended: all three set (or none). */
  endedAt: string | null;
  endedBy: PersonRef | null;
  endReason: CardEndReason | null;
  /** Send back to end the card; an older copy is 409 STALE. */
  updatedAt: string;
}

export const CARD_LIST_STATUSES = ['ACTIVE', 'ENDED', 'ALL'] as const;
export type CardListStatus = (typeof CARD_LIST_STATUSES)[number];

/** GET /attendance/cards: newest first. */
export interface PersonCardsList {
  cards: PersonCardView[];
  /** Every card the filters match (the pages together). */
  total: number;
  page: number;
  pageSize: number;
  cardFormat: KioskCardFormat;
}

/**
 * Why someone can hold no new card: a deleted student; a student without a device ID outside this
 * year's roster (not ACTIVE, or not enrolled this year: no default ID can be given, and the people
 * page lists only the roster); someone without an active staff role here.
 */
export const CARD_HOLD_REFUSALS = ['DELETED', 'NOT_IN_ROSTER', 'NOT_STAFF'] as const;
export type CardHoldRefusal = (typeof CARD_HOLD_REFUSALS)[number];

/** GET /attendance/cards/person */
export interface PersonCards {
  person: DevicePersonRef;
  /** Their device ID; a card added to someone without one gives them the default. */
  deviceUserId: string | null;
  /** Whether a card can be added; when not, `cannotHold` says why. */
  canHold: boolean;
  cannotHold: CardHoldRefusal | null;
  /** Oldest first. */
  active: PersonCardView[];
  /** Newest ending first. */
  ended: PersonCardView[];
  cardFormat: KioskCardFormat;
  maxActive: number;
}

/** A section on the tap-to-assign picker: this year's, in class and section order. */
export interface CardAssignSection {
  id: string;
  name: string;
  classLevel: { id: string; nameBn: string; nameEn: string };
}

/** One person on the tap-to-assign list (the kiosk's "tap Rahim's card", P2-9.5 (3)). */
export interface CardAssignPerson {
  person: DevicePersonRef;
  /** A student's roll in the section this year (null without one); null for staff. */
  roll: number | null;
  /** A staff member's active staff roles; empty for a student. */
  roles: StaffRole[];
  /** Their device ID; the first card gives someone without one the default ID. */
  deviceUserId: string | null;
  /** Their active cards, oldest first (`updatedAt` to end one). */
  cards: { id: string; cardNo: string; updatedAt: string }[];
}

/** GET /attendance/cards/assign-list (P2-9.17) */
export interface CardAssignList {
  /** This year's active sections, for the picker. */
  sections: CardAssignSection[];
  /**
   * The section's active students in roll order (then by code), or the active staff as the
   * people screen lists them; empty when neither was asked for.
   */
  people: CardAssignPerson[];
  cardFormat: KioskCardFormat;
  maxActive: number;
}

/** POST /attendance/cards */
export interface AddCardResult {
  card: PersonCardView;
  deviceUserId: string;
  /** They had no device ID and got the default one now. */
  deviceIdGiven: boolean;
  /** USER_UPSERT commands queued for that new ID (one per active device). */
  queued: number;
}

/** Error codes of the cards API (4xx bodies `{ statusCode, code, message }`). */
export type PersonCardsErrorCode =
  /** 422: not a card number in the institute's format. */
  | 'CARD_FORMAT'
  /** 409: the number has an active holder here (`holder: DevicePersonRef`, maybe themselves). */
  | 'CARD_TAKEN'
  /** 409: the person has CARD_MAX_ACTIVE active cards (`max`). */
  | 'CARD_LIMIT'
  /** 409: no device ID and the default one is not free: set an ID on the people screen. */
  | 'DEVICE_ID_NEEDED'
  /** 409: a student without a device ID outside this year's roster: enrol them first. */
  | 'NOT_IN_ROSTER'
  /** 409: the card was ended already. */
  | 'CARD_ENDED'
  | 'STALE'
  /** 422: the user has no active staff role (or no profile) here. */
  | 'NOT_STAFF'
  /** 422: the CSV has the other format's card column (`fileFormat`, `format`): download anew. */
  | 'CARD_FORMAT_MISMATCH';

// ─────────────────────────── CSV ───────────────────────────

/**
 * The CSV's card column, named by the format its numbers are in: `card_no` (DECIMAL) or
 * `card_no_hex` (HEX). A file downloaded before the format changed would read every held number
 * as a new, wrong one, so the upload refuses the other format's column (`readCardCsvHeader`).
 */
export const cardNoColumn = (format: KioskCardFormat): 'card_no' | 'card_no_hex' =>
  format === 'HEX' ? 'card_no_hex' : 'card_no';

/** The CSV's columns: the header in both languages (the upload reads the first three). */
export const personCardsCsvColumns = (format: KioskCardFormat): string[] => [
  'student_code',
  'staff_phone',
  cardNoColumn(format),
  'name',
  'class',
  'section',
  'role',
  'since',
];

/** Where the upload's columns are (-1: absent), or why the file is refused whole. */
export type CardCsvHeader =
  | { ok: true; studentCode: number; staffPhone: number; cardNo: number }
  /** The file has the other format's card column: download a new file. */
  | {
      ok: false;
      code: 'CARD_FORMAT_MISMATCH';
      fileFormat: KioskCardFormat;
      format: KioskCardFormat;
    }
  /** No card column for this format, or neither student_code nor staff_phone. */
  | { ok: false; code: 'MISSING_COLUMNS'; column: string; missing: string[] };

/**
 * The upload's header row (any order and case; other columns ignored). It needs the card column
 * of the institute's format now and student_code or staff_phone. A file with only the other
 * format's card column is CARD_FORMAT_MISMATCH; with both, this format's is read.
 */
export function readCardCsvHeader(
  cells: readonly string[],
  format: KioskCardFormat,
): CardCsvHeader {
  const header = cells.map((h) => h.trim().toLowerCase());
  const column = cardNoColumn(format);
  const other: KioskCardFormat = format === 'HEX' ? 'DECIMAL' : 'HEX';
  const cardNo = header.indexOf(column);
  if (cardNo < 0 && header.includes(cardNoColumn(other))) {
    return { ok: false, code: 'CARD_FORMAT_MISMATCH', fileFormat: other, format };
  }
  const studentCode = header.indexOf('student_code');
  const staffPhone = header.indexOf('staff_phone');
  if (cardNo < 0 || (studentCode < 0 && staffPhone < 0)) {
    const missing = ['student_code', 'staff_phone', column].filter((c) => !header.includes(c));
    return { ok: false, code: 'MISSING_COLUMNS', column, missing };
  }
  return { ok: true, studentCode, staffPhone, cardNo };
}

export const CARD_IMPORT_ERRORS = [
  'NO_PERSON_KEY',
  'BOTH_KEYS',
  'UNKNOWN_STUDENT',
  'UNKNOWN_STAFF',
  'CARD_FORMAT',
  'DUPLICATE_CARD',
  'CARD_TAKEN',
  'NOT_IN_ROSTER',
  'DEVICE_ID_NEEDED',
  'CARD_LIMIT',
] as const;
export type CardImportError = (typeof CARD_IMPORT_ERRORS)[number];
export type CardImportStatus = 'OK' | 'UNCHANGED' | 'ERROR';

/** One data row of the file, cells as text ('' when the column is missing). */
export interface CardImportLine {
  /** The row number in the file (the header is row 1). */
  row: number;
  studentCode: string;
  staffPhone: string;
  cardNo: string;
}

export interface CardImportLookup {
  /** Student code (as `importStudentCode` makes it) → person key. */
  students: ReadonlyMap<string, string>;
  /** E.164 phone → person key. */
  staff: ReadonlyMap<string, string>;
  /** An active card's number → its holder's key (also people the file cannot name). */
  active: ReadonlyMap<string, string>;
  /** Person key → their active cards now. */
  activeCount: ReadonlyMap<string, number>;
  /** People with a device ID. */
  hasDeviceId: ReadonlySet<string>;
  /** Person key → the default device ID they would get now (people without one). */
  defaults: ReadonlyMap<string, string>;
  /** This year's roster: active students enrolled this year, and active staff. */
  inRoster: ReadonlySet<string>;
}

export interface CardImportCheck {
  row: number;
  /** The person, when the row names one the institute has. */
  key: string | null;
  /** The normalised number, when the cell holds one. */
  cardNo: string | null;
  status: CardImportStatus;
  error?: CardImportError;
  /** CARD_TAKEN: who holds it. */
  holder?: string;
  /** An OK row of someone without a device ID: the default ID they get. */
  newDeviceId?: string;
}

/**
 * What each row would do. Per row, the first of: NO_PERSON_KEY / BOTH_KEYS, UNKNOWN_STUDENT /
 * UNKNOWN_STAFF; an empty card cell is UNCHANGED; CARD_FORMAT. Then a card the person holds
 * already is UNCHANGED, on every row that names it (so a downloaded file uploads unchanged).
 * Across the other rows: DUPLICATE_CARD (one number on two rows) marks every such row; then one
 * someone else holds is CARD_TAKEN, someone without a device ID outside this year's roster is
 * NOT_IN_ROSTER, one on it without a free default DEVICE_ID_NEEDED, and rows past a person's CARD_MAX_ACTIVE active cards (in file order) are
 * CARD_LIMIT. A row adds a card; it never ends one.
 */
export function checkCardImport(
  lines: CardImportLine[],
  lookup: CardImportLookup,
  format: KioskCardFormat,
): CardImportCheck[] {
  const out = lines.map((l): CardImportCheck => {
    const rawCard = l.cardNo.trim();
    const cardNo = rawCard === '' ? null : normalizeCardNo(rawCard, format);
    const fail = (error: CardImportError, key: string | null = null): CardImportCheck => ({
      row: l.row,
      key,
      cardNo,
      status: 'ERROR',
      error,
    });
    const code = l.studentCode.trim();
    const phone = l.staffPhone.trim();
    if (!code && !phone) return fail('NO_PERSON_KEY');
    if (code && phone) return fail('BOTH_KEYS');
    let key: string | undefined;
    if (code) {
      key = lookup.students.get(importStudentCode(code));
      if (key === undefined) return fail('UNKNOWN_STUDENT');
    } else {
      const e164 = parseImportPhone(phone);
      key = e164 === null ? undefined : lookup.staff.get(e164);
      if (key === undefined) return fail('UNKNOWN_STAFF');
    }
    if (rawCard === '') return { row: l.row, key, cardNo: null, status: 'UNCHANGED' };
    if (cardNo === null) return fail('CARD_FORMAT', key);
    return { row: l.row, key, cardNo, status: 'OK' };
  });

  const ok = () => out.filter((r) => r.status === 'OK');
  for (const r of ok()) if (lookup.active.get(r.cardNo!) === r.key) r.status = 'UNCHANGED';
  const perCard = new Map<string, number>();
  for (const r of ok()) perCard.set(r.cardNo!, (perCard.get(r.cardNo!) ?? 0) + 1);
  const added = new Map<string, number>();
  for (const r of ok()) {
    const key = r.key!;
    const holder = lookup.active.get(r.cardNo!);
    if (perCard.get(r.cardNo!)! > 1) Object.assign(r, { status: 'ERROR', error: 'DUPLICATE_CARD' });
    else if (holder !== undefined)
      Object.assign(r, { status: 'ERROR', error: 'CARD_TAKEN', holder });
    else if (!lookup.hasDeviceId.has(key) && !lookup.inRoster.has(key))
      Object.assign(r, { status: 'ERROR', error: 'NOT_IN_ROSTER' });
    else if (!lookup.hasDeviceId.has(key) && !lookup.defaults.has(key))
      Object.assign(r, { status: 'ERROR', error: 'DEVICE_ID_NEEDED' });
    else {
      const n = (lookup.activeCount.get(key) ?? 0) + (added.get(key) ?? 0);
      if (n >= CARD_MAX_ACTIVE) Object.assign(r, { status: 'ERROR', error: 'CARD_LIMIT' });
      else {
        added.set(key, (added.get(key) ?? 0) + 1);
        if (!lookup.hasDeviceId.has(key)) r.newDeviceId = lookup.defaults.get(key)!;
      }
    }
  }
  return out;
}

export interface CardImportRow {
  /** The row number in the file (the header is row 1). */
  row: number;
  person: DevicePersonRef | null;
  /** The normalised number (null when the cell is empty or not a card number). */
  cardNo: string | null;
  status: CardImportStatus;
  error?: CardImportError;
  /** CARD_TAKEN: who holds the number. */
  holder?: DevicePersonRef;
  /** The device ID an OK row's person gets (they had none). */
  newDeviceId?: string;
}

/** POST /attendance/cards/import/preview and …/apply */
export interface CardImportResult {
  /** False for a preview. */
  applied: boolean;
  rows: CardImportRow[];
  counts: { ok: number; unchanged: number; error: number };
  /** Default device IDs given (0 for a preview). */
  deviceIdsGiven: number;
  /** USER_UPSERT commands queued for them (0 for a preview). */
  queued: number;
}

/** A person's kind in the cards API (as for device IDs). */
export type CardHolderKind = DevicePersonKind;
