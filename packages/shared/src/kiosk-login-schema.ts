import { z } from 'zod';
import {
  KIOSK_LOGIN_NAME_MAX,
  KIOSK_LOGIN_NAME_RE,
  KIOSK_PAIR_CODE_RE,
  normalizeKioskPairCode,
} from './kiosk-login.js';

/** 9c's request schemas apart from its values (the browser never loads zod). */

/** A tablet's name, as the devices screen shows it: one plain line, 1 to 60 characters. */
export const kioskLoginNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(KIOSK_LOGIN_NAME_MAX)
  .regex(KIOSK_LOGIN_NAME_RE, 'One plain line');

/** POST /attendance/devices/:id/kiosk-pairing (OWNER/ADMIN): a code for one tablet. */
export const kioskPairingSchema = z.object({ name: kioskLoginNameSchema }).strict();
export type KioskPairingInput = z.input<typeof kioskPairingSchema>;

/** POST /kiosk/pair (the tablet, no session): the code as typed. Nothing else. */
export const kioskPairSchema = z
  .object({
    code: z
      .string()
      .max(40)
      .transform(normalizeKioskPairCode)
      .pipe(z.string().regex(KIOSK_PAIR_CODE_RE, 'The code is 12 letters and digits')),
  })
  .strict();
export type KioskPairInput = z.input<typeof kioskPairSchema>;
