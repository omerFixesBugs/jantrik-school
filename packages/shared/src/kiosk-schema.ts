/**
 * The card kiosk's request schemas (phase 2 item 9b-2, docs/plans/phase2.md → P2-9.9, P2-9.11);
 * its rules and views: kiosk.ts. The API normalises a tap's number (normalizeCardNo) with the
 * tap's own `format`, else the institute's. The kiosk page sends the number it normalised and
 * stored (decimal) with `format: 'DECIMAL'`: read again as HEX, a decimal is another number.
 */
import { z } from 'zod';
import { KIOSK_MAX_TAPS, KIOSK_PHOTO_TICKET_RE } from './kiosk.js';
import { KIOSK_CARD_FORMATS } from './person-cards.js';

/**
 * One tap: the page's own id, the number, the format it is written in (left out: the institute's
 * `kiosk_card_format`, as a reader types it), and `at` for a tap queued while offline.
 */
const tapSchema = z
  .object({
    id: z.string().min(1).max(64),
    cardNo: z.string().max(100),
    format: z.enum(KIOSK_CARD_FORMATS).optional(),
    /** When the card was read (the browser's clock corrected by the server's); live: left out. */
    at: z.iso
      .datetime({ offset: true })
      .transform((v) => new Date(v))
      .optional(),
  })
  .strict();

/** POST /attendance/kiosk/:deviceId/taps: 1 to KIOSK_MAX_TAPS taps, answered in this order. */
export const kioskTapsSchema = z
  .object({ taps: z.array(tapSchema).min(1).max(KIOSK_MAX_TAPS) })
  .strict();
export type KioskTapsInput = z.input<typeof kioskTapsSchema>;
export type KioskTaps = z.output<typeof kioskTapsSchema>;

/** GET /attendance/kiosk/:deviceId/photo/:ticket */
export const kioskPhotoTicketSchema = z.string().regex(KIOSK_PHOTO_TICKET_RE);
