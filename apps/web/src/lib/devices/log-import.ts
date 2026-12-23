import type { DeviceLogMapping, DeviceLogPreview, DeviceView } from '@jantrik/shared';

/*
 * The device log import screen: the upload's query (the device and, when the columns were not
 * detected for sure, the mapping), the mapping step's choices, and the preview's counts.
 */

/** The upload's query: the device, and the mapping when one was chosen (else it is detected). */
export function logImportQuery(deviceId: string, mapping: DeviceLogMapping | null): string {
  const q = new URLSearchParams({ deviceId });
  if (mapping) {
    q.set('header', mapping.header ? '1' : '0');
    for (const key of ['id', 'dateTime', 'date', 'time', 'state'] as const) {
      const column = mapping[key];
      if (column !== null) q.set(key, String(column));
    }
  }
  return q.toString();
}

/** The mapping step's choices: a column index, or '' for none. */
export interface MappingDraft {
  header: boolean;
  /** The date and the time are in two columns. */
  split: boolean;
  id: string;
  dateTime: string;
  date: string;
  time: string;
  state: string;
}

const pick = (column: number | null) => (column === null ? '' : String(column));

export function draftFromMapping(mapping: DeviceLogMapping | null): MappingDraft {
  if (!mapping) {
    return { header: true, split: false, id: '', dateTime: '', date: '', time: '', state: '' };
  }
  return {
    header: mapping.header,
    split: mapping.dateTime === null,
    id: pick(mapping.id),
    dateTime: pick(mapping.dateTime),
    date: pick(mapping.date),
    time: pick(mapping.time),
    state: pick(mapping.state),
  };
}

/** A whole mapping, or null while the ID or the time is missing or a column is chosen twice. */
export function mappingFromDraft(draft: MappingDraft): DeviceLogMapping | null {
  const column = (v: string) => (v === '' ? null : Number(v));
  const mapping: DeviceLogMapping = {
    header: draft.header,
    id: column(draft.id) ?? -1,
    dateTime: draft.split ? null : column(draft.dateTime),
    date: draft.split ? column(draft.date) : null,
    time: draft.split ? column(draft.time) : null,
    state: column(draft.state),
  };
  if (mapping.id < 0) return null;
  if (draft.split ? mapping.date === null || mapping.time === null : mapping.dateTime === null) {
    return null;
  }
  const used = [mapping.id, mapping.dateTime, mapping.date, mapping.time, mapping.state].filter(
    (c) => c !== null,
  );
  return new Set(used).size === used.length ? mapping : null;
}

/** The devices a log file can come from: the active terminals (a card kiosk has no log). */
export function importDevices(devices: DeviceView[]): DeviceView[] {
  return devices.filter((d) => d.isActive && d.kind === 'TERMINAL');
}

/** The device the screen opens with: the linked one if it can import here, else the only one. */
export function initialImportDevice(devices: DeviceView[], linked: string | null): string {
  const active = importDevices(devices);
  if (linked !== null) return active.some((d) => d.id === linked) ? linked : '';
  return active.length === 1 ? active[0]!.id : '';
}

/** What confirming would do: store the new rows; the rest are there already or skipped. */
export function previewCounts(preview: Pick<DeviceLogPreview, 'totals'>) {
  const { NEW, DUPLICATE_STORED, ...rest } = preview.totals;
  return {
    store: NEW,
    already: DUPLICATE_STORED,
    skipped: Object.values(rest).reduce((a, b) => a + b, 0),
  };
}

const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;

/** A sample's time (`YYYY-MM-DD HH:MM:SS`, Asia/Dhaka) as an instant; null for unread text. */
export function sampleInstant(time: string): string | null {
  const m = WALL_CLOCK.exec(time);
  return m ? `${m[1]}T${m[2]}+06:00` : null;
}
