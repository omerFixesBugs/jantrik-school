// The issued documents' serials (sprint 1 P9a, decision P9-E): per institute, kind and the calendar
// year of the issue date, gap-free (document_serial_counters), printed with ASCII digits always.
// People read and quote them; the public verification page never accepts one.

import type { DocumentKind } from './pages.js';

/** A kind P9 registers (never ADMIT_CARD, decision P9-F). */
export type RegisteredDocumentKind = Exclude<DocumentKind, 'ADMIT_CARD'>;

/** The serial's prefix per registered kind. */
export const DOCUMENT_SERIAL_PREFIX: Record<RegisteredDocumentKind, string> = {
  ID_CARD: 'ID',
  TC: 'TC',
  TESTIMONIAL: 'TM',
  MARKSHEET: 'MS',
};

/** `TC-2026-0007`: the prefix, the year and at least four digits. */
export function formatDocumentSerial(
  kind: RegisteredDocumentKind,
  year: number,
  serialNo: number,
): string {
  return `${DOCUMENT_SERIAL_PREFIX[kind]}-${year}-${String(serialNo).padStart(4, '0')}`;
}
