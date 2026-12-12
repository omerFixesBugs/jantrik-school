import { addDays, localDateOf, wallClockToUtc, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

// Device log import (docs/devices.md → Importing a log file): a file exported from a device (the
// ZKTeco USB `attlog.dat`, or a CSV / Excel table from any device's software) read into punches.
// Pure rules, used by the API (preview and confirm) and the browser (the mapping step).

/** Upload size: a device's whole `attlog.dat` (every punch it holds) is a few MB. */
export const DEVICE_LOG_MAX_BYTES = 8 * 1024 * 1024;
/** Lines (rows) read from one file; most may be outside the window. */
export const DEVICE_LOG_MAX_LINES = 200_000;
/** Rows one import may store (the database function refuses more). */
export const DEVICE_LOG_MAX_STORE = 30_000;
/**
 * How far back an import reaches (DI-3): the last 30 days in the institute's zone, today
 * included. Inside the shortest punch retention (30 days, and the database's own 30-day floor), so
 * an imported punch is never already due for deletion the next night.
 */
export const DEVICE_LOG_WINDOW_DAYS = 30;
/** A punch more than this after the upload is "in the future" (as for received punches). */
export const DEVICE_LOG_FUTURE_MS = 5 * 60_000;
/** Sample rows per group in the preview. */
export const DEVICE_LOG_SAMPLE = 5;
/** Columns a table may have (as the student import). */
export const DEVICE_LOG_MAX_COLUMNS = 60;

export const DEVICE_LOG_GROUPS = [
  'NEW',
  'UNKNOWN_ID',
  'DUPLICATE_STORED',
  'DUPLICATE_FILE',
  'FUTURE',
  'OUTSIDE_WINDOW',
  'INVALID',
] as const;
export type DeviceLogGroup = (typeof DEVICE_LOG_GROUPS)[number];

export type DeviceLogFormat = 'ATTLOG' | 'TABLE';

/** Which column holds what (0-based). Either `dateTime`, or `date` and `time`. */
export interface DeviceLogMapping {
  /** The first row is a header (not data). */
  header: boolean;
  id: number;
  dateTime: number | null;
  date: number | null;
  time: number | null;
  state: number | null;
}

/** One line of the file, read. `id` or `deviceTime` null: the row cannot be used (INVALID). */
export interface DeviceLogRow {
  /** 1-based line (row) in the file. */
  line: number;
  rawId: string;
  /** The device user ID: ASCII digits, no leading zeros (devices drop them). */
  id: string | null;
  rawTime: string;
  /** Wall-clock `YYYY-MM-DD HH:MM:SS`, read in the institute's time zone later. */
  deviceTime: string | null;
  state: number | null;
  verify: number | null;
}

export interface ClassifiedLogRow<P> extends DeviceLogRow {
  group: DeviceLogGroup;
  localDate: IsoDate | null;
  person: P | null;
}

const ID_RE = /^[A-Za-z0-9]{1,24}$/;

/** An ID as a device numbers it: Bangla digits read, spaces and leading zeros dropped. */
export function normalizeLogId(raw: string): string | null {
  let id = toAsciiDigits(raw).trim();
  if (/^\d+$/.test(id)) id = id.replace(/^0+/, '');
  return ID_RE.test(id) ? id : null;
}

/** 0-255 as a number, or a word device software writes; anything else null. */
export function parseLogState(raw: string): number | null {
  const s = toAsciiDigits(raw).trim().toLowerCase().replace(/\s+/g, ' ');
  if (s === '') return null;
  if (/^\d{1,3}$/.test(s)) return Number(s) <= 255 ? Number(s) : null;
  return STATE_WORDS.find(([re]) => re.test(s))?.[1] ?? null;
}

const STATE_WORDS: [RegExp, number][] = [
  [/^(c\/? ?in|check[ -]?in|in|entry|প্রবেশ)$/, 0],
  [/^(c\/? ?out|check[ -]?out|out|exit|বাহির|প্রস্থান)$/, 1],
  [/^break[ -]?out$/, 2],
  [/^break[ -]?in$/, 3],
  [/^(overtime|ot)[ -]?in$/, 4],
  [/^(overtime|ot)[ -]?out$/, 5],
];

export type DateOrder = 'DMY' | 'MDY';

const SLASH_DATE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/;
const ISO_DATE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?: ?([ap])\.?m\.?)?$/i;
const SPLIT = /^(\S+)[ T]+(.+)$/;

/**
 * Day first (Bangladesh) unless the file shows the month first: some date's second part is over
 * 12 and no date's first part is.
 */
export function slashDateOrder(values: string[]): DateOrder {
  let dayFirst = false;
  let monthFirst = false;
  for (const v of values) {
    const m = SLASH_DATE.exec(toAsciiDigits(v).trim().split(/[ T]/)[0] ?? '');
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[2]) > 12) monthFirst = true;
  }
  return monthFirst && !dayFirst ? 'MDY' : 'DMY';
}

function readDate(text: string, order: DateOrder): [number, number, number] | null {
  const iso = ISO_DATE.exec(text);
  if (iso) return [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  const m = SLASH_DATE.exec(text);
  if (!m) return null;
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return order === 'DMY' ? [year, b, a] : [year, a, b];
}

function readTime(text: string): [number, number, number] | null {
  const m = TIME.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const [mi, s] = [Number(m[2]), Number(m[3] ?? 0)];
  const ampm = m[4]?.toLowerCase();
  if (ampm) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm === 'p' ? 12 : 0);
  }
  return h <= 23 && mi <= 59 && s <= 59 ? [h, mi, s] : null;
}

/** "2026-12-10 08:05" → the date part and the time part (either may be missing). */
function splitDateTime(value: string): { date: string | null; time: string | null } {
  const v = toAsciiDigits(value).trim().replace(/\s+/g, ' ');
  if (TIME.test(v)) return { date: null, time: v };
  const m = SPLIT.exec(v);
  if (m && TIME.test(m[2]!)) return { date: m[1]!, time: m[2]! };
  return { date: v, time: null };
}

/**
 * A wall-clock `YYYY-MM-DD HH:MM:SS` from one date-time cell, or a date cell and a time cell (a
 * time cell that is a whole date-time, as Excel time cells read, gives its time). Null when it is
 * not a real date and time.
 */
export function normalizeLogTime(
  dateText: string,
  timeText: string | null = null,
  order: DateOrder = 'DMY',
): string | null {
  const first = splitDateTime(dateText);
  const datePart = first.date;
  const timePart = timeText === null ? first.time : splitDateTime(timeText).time;
  if (!datePart || !timePart) return null;
  const date = readDate(datePart, order);
  const time = readTime(timePart);
  if (!date || !time) return null;
  const [y, mo, d] = date;
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) {
    return null;
  }
  const two = (n: number) => String(n).padStart(2, '0');
  return `${y}-${two(mo)}-${two(d)} ${two(time[0])}:${two(time[1])}:${two(time[2])}`;
}

const smallInt = (v: string | undefined): number | null =>
  v !== undefined && /^\d{1,3}$/.test(v.trim()) && Number(v) <= 255 ? Number(v) : null;

/** The text without a leading byte order mark. */
const withoutBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/**
 * The lines of a text, one at a time, as `split(/\r?\n/)` gives them: a long file is never split
 * whole.
 */
function* textLines(text: string): Generator<string> {
  let start = 0;
  for (;;) {
    const end = text.indexOf('\n', start);
    const line = text.slice(start, end < 0 ? text.length : end);
    yield line.endsWith('\r') ? line.slice(0, -1) : line;
    if (end < 0) return;
    start = end + 1;
  }
}

/** Most of the first 20 non-empty lines are `ID⇥YYYY-MM-DD HH:MM:SS⇥…`. */
export function isAttlog(text: string): boolean {
  const lines: string[] = [];
  for (const line of textLines(withoutBom(text))) {
    if (line.trim() === '') continue;
    lines.push(line);
    if (lines.length === 20) break;
  }
  if (lines.length === 0) return false;
  const ok = lines.filter((l) => {
    const [id = '', time = ''] = l.split('\t');
    return id.trim() !== '' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time.trim());
  });
  return ok.length * 2 > lines.length;
}

/**
 * ZKTeco's `attlog.dat`: `ID⇥time⇥state⇥verify⇥…` (the ID right-aligned with spaces). Blank
 * lines are skipped. Reading stops one row past `limit`, so `lines` over `limit` means "too many"
 * without reading (or holding) the rest of the file.
 */
export function parseAttlogFile(
  text: string,
  limit = Number.POSITIVE_INFINITY,
): { rows: DeviceLogRow[]; lines: number } {
  const rows: DeviceLogRow[] = [];
  let number = 0;
  for (const line of textLines(withoutBom(text))) {
    number += 1;
    if (line.trim() === '') continue;
    const [rawId = '', rawTime = '', state, verify] = line.split('\t').map((f) => f.trim());
    rows.push({
      line: number,
      rawId,
      id: normalizeLogId(rawId),
      rawTime,
      deviceTime: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawTime)
        ? normalizeLogTime(rawTime)
        : null,
      state: smallInt(state),
      verify: smallInt(verify),
    });
    if (rows.length > limit) break;
  }
  return { rows, lines: rows.length };
}

const HEADERS: [keyof Omit<DeviceLogMapping, 'header'>, RegExp][] = [
  [
    'id',
    /^(ac[-. ]?no\.?|user ?id|pin|no\.?|enroll(ment)? ?(id|no\.?)|emp(loyee)? ?(id|no\.?|code)|person ?id|staff ?id|badge ?(no\.?|number)?|id|আইডি|ডিভাইস আইডি)$/,
  ],
  [
    'dateTime',
    /^(date ?[/-]? ?time|datetime|time ?stamp|check ?time|punch ?time|log ?time|verify ?time|att(endance)? ?time|তারিখ ও সময়)$/,
  ],
  ['date', /^(date|att(endance)? ?date|punch ?date|তারিখ)$/],
  ['time', /^(time|সময়)$/],
  [
    'state',
    /^(state|status|in ?\/ ?out|check ?type|punch ?(state|type)|att(endance)? ?state|type|অবস্থা)$/,
  ],
];

const headerKey = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ');

const share = (values: string[], ok: (v: string) => boolean) =>
  values.length > 0 && values.filter(ok).length >= Math.ceil(values.length * 0.8);

/**
 * Which column is which: by the header names first, then by the values of the first rows. `sure`
 * only when a header named the ID and the time columns and at least 80 % of the first rows read;
 * otherwise the admin checks the mapping. Null when no column looks like a date-time.
 */
export function guessDeviceLogMapping(grid: string[][]): {
  mapping: DeviceLogMapping | null;
  sure: boolean;
} {
  const first = grid[0] ?? [];
  const width = Math.min(
    DEVICE_LOG_MAX_COLUMNS,
    grid.slice(0, 21).reduce((w, r) => Math.max(w, r.length), 0),
  );
  const named = new Map<keyof Omit<DeviceLogMapping, 'header'>, number>();
  first.forEach((h, i) => {
    const key = headerKey(h);
    const role = HEADERS.find(([, re]) => re.test(key))?.[0];
    if (role && !named.has(role) && i < width) named.set(role, i);
  });
  const header = named.size > 0;
  const sample = grid.slice(header ? 1 : 0, (header ? 1 : 0) + 20);
  const column = (i: number) => sample.map((r) => r[i] ?? '').filter((v) => v.trim() !== '');
  const order = slashDateOrder(sample.flatMap((r) => r));
  const isDateTime = (v: string) => normalizeLogTime(v, null, order) !== null;
  const isDate = (v: string) => normalizeLogTime(v, '00:00', order) !== null;
  const isTime = (v: string) => splitDateTime(v).time !== null;

  // A "Time" (or "Date") header holding whole date-times, with no column for the other half, is
  // the date-time column.
  for (const [role, other] of [
    ['time', 'date'],
    ['date', 'time'],
  ] as const) {
    const col = named.get(role);
    if (
      col !== undefined &&
      !named.has('dateTime') &&
      !named.has(other) &&
      share(column(col), isDateTime)
    ) {
      named.set('dateTime', col);
      named.delete(role);
    }
  }
  const used = () => new Set(named.values());
  const free = (ok: (v: string) => boolean) => {
    for (let i = 0; i < width; i++) if (!used().has(i) && share(column(i), ok)) return i;
    return undefined;
  };
  if (!named.has('dateTime') && !(named.has('date') && named.has('time'))) {
    const dt = free(isDateTime);
    if (dt !== undefined) {
      named.set('dateTime', dt);
      named.delete('date');
      named.delete('time');
    } else {
      const d = named.get('date') ?? free((v) => isDate(v) && !isTime(v));
      if (d !== undefined) named.set('date', d);
      const t = named.get('time') ?? free((v) => isTime(v) && splitDateTime(v).date === null);
      if (t !== undefined) named.set('time', t);
    }
  }
  if (!named.has('id')) {
    const id = free((v) => normalizeLogId(v) !== null && !isDate(v) && !isTime(v));
    if (id !== undefined) named.set('id', id);
  }
  const hasTime = named.has('dateTime') || (named.has('date') && named.has('time'));
  if (!named.has('id') || !hasTime) return { mapping: null, sure: false };
  const mapping: DeviceLogMapping = {
    header,
    id: named.get('id')!,
    dateTime: named.get('dateTime') ?? null,
    date: named.has('dateTime') ? null : (named.get('date') ?? null),
    time: named.has('dateTime') ? null : (named.get('time') ?? null),
    state: named.get('state') ?? null,
  };
  const headerNamed =
    header &&
    HEADERS.some(([r, re]) => r === 'id' && re.test(headerKey(first[mapping.id] ?? ''))) &&
    [mapping.dateTime, mapping.date, mapping.time]
      .filter((c): c is number => c !== null)
      .every((c) => HEADERS.some(([, re]) => re.test(headerKey(first[c] ?? ''))));
  const rows = readDeviceLogTable(sample.length ? [first, ...sample] : [first], {
    ...mapping,
    header: true,
  });
  const readable = rows.filter((r) => r.id !== null && r.deviceTime !== null).length;
  return { mapping, sure: headerNamed && rows.length > 0 && readable >= rows.length * 0.8 };
}

/** The table's rows by a mapping. Fully empty rows are skipped; line numbers stay the file's. */
export function readDeviceLogTable(grid: string[][], mapping: DeviceLogMapping): DeviceLogRow[] {
  const data = mapping.header ? grid.slice(1) : grid;
  const offset = mapping.header ? 2 : 1;
  const cell = (r: string[], i: number | null) => (i === null ? '' : (r[i] ?? '').trim());
  const timeTexts = data.map((r) =>
    mapping.dateTime !== null ? cell(r, mapping.dateTime) : cell(r, mapping.date),
  );
  const order = slashDateOrder(timeTexts);
  const rows: DeviceLogRow[] = [];
  data.forEach((r, i) => {
    if (r.every((c) => (c ?? '').trim() === '')) return;
    const rawId = cell(r, mapping.id);
    const rawTime =
      mapping.dateTime !== null
        ? cell(r, mapping.dateTime)
        : `${cell(r, mapping.date)} ${cell(r, mapping.time)}`.trim();
    rows.push({
      line: i + offset,
      rawId,
      id: normalizeLogId(rawId),
      rawTime,
      deviceTime:
        mapping.dateTime !== null
          ? normalizeLogTime(cell(r, mapping.dateTime), null, order)
          : normalizeLogTime(cell(r, mapping.date), cell(r, mapping.time), order),
      state: mapping.state === null ? null : parseLogState(cell(r, mapping.state)),
      verify: null,
    });
  });
  return rows;
}

/** The import window's first day for `today` (the institute's date): today − 29. */
export const deviceLogWindowFrom = (today: IsoDate): IsoDate =>
  addDays(today, -(DEVICE_LOG_WINDOW_DAYS - 1));

/** A stored or seen punch's key: the dedupe key without the device. */
export const deviceLogKey = (id: string, deviceTime: string): string => `${id}|${deviceTime}`;

/**
 * Each row's group, checked in this order: INVALID (no ID or time), FUTURE (more than 5 minutes
 * after `now`), OUTSIDE_WINDOW (its day before the window: `deviceLogWindowFrom`),
 * DUPLICATE_FILE (the same ID and time earlier in the file), UNKNOWN_ID (nobody has the ID),
 * DUPLICATE_STORED (the device has that punch already), else NEW.
 */
export function classifyDeviceLog<P>(
  rows: DeviceLogRow[],
  ctx: {
    now: Date;
    timeZone: string;
    person: (id: string) => P | null;
    stored: ReadonlySet<string>;
  },
): ClassifiedLogRow<P>[] {
  const from = deviceLogWindowFrom(localDateOf(ctx.now, ctx.timeZone));
  const latest = ctx.now.getTime() + DEVICE_LOG_FUTURE_MS;
  const seen = new Set<string>();
  return rows.map((r) => {
    const out = (
      group: DeviceLogGroup,
      localDate: IsoDate | null = null,
      person: P | null = null,
    ) => ({ ...r, group, localDate, person }) satisfies ClassifiedLogRow<P>;
    if (r.id === null || r.deviceTime === null) return out('INVALID');
    const at = wallClockToUtc(r.deviceTime, ctx.timeZone);
    const localDate = r.deviceTime.slice(0, 10);
    if (at.getTime() > latest) return out('FUTURE', localDate);
    if (localDate < from) return out('OUTSIDE_WINDOW', localDate);
    const key = deviceLogKey(r.id, r.deviceTime);
    if (seen.has(key)) return out('DUPLICATE_FILE', localDate);
    seen.add(key);
    const person = ctx.person(r.id);
    if (person === null) return out('UNKNOWN_ID', localDate);
    if (ctx.stored.has(key)) return out('DUPLICATE_STORED', localDate, person);
    return out('NEW', localDate, person);
  });
}
