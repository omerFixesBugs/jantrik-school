import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';

// The request bodies of an institute's exit (exits.ts has the values the web app uses).

/**
 * POST /platform/institutes/:id/exits: the institute's link name typed to confirm, the reason,
 * and the dates (X-L): `exportUntil` defaults to 30 days after access ends, `deleteAfter` to the
 * export window's last day.
 */
export const platformRecordExitSchema = z.object({
  confirmSlug: z.string().trim().min(1).max(60),
  reason: z.string().trim().min(3).max(500),
  accessEndsOn: isoDateSchema,
  exportUntil: isoDateSchema.optional(),
  deleteAfter: isoDateSchema.optional(),
});
export type PlatformRecordExitInput = z.infer<typeof platformRecordExitSchema>;

/** POST /platform/institutes/:id/exits/cancel (X-M). */
export const platformCancelExitSchema = z.object({ reason: z.string().trim().min(3).max(500) });
