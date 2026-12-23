/**
 * The recycle bin's request schema (phase 2 item 7a), apart from its views so the browser never
 * loads zod (docs/design.md → Performance budget).
 */
import { z } from 'zod';
import { RECYCLE_BIN_KINDS } from './recycle-bin.js';

/** GET /recycle-bin?kind&before. */
export const recycleBinListQuerySchema = z.object({
  kind: z.enum(RECYCLE_BIN_KINDS).optional(),
  before: z
    .uuid()
    .transform((v) => v.toLowerCase())
    .optional(),
});
export type RecycleBinListQuery = z.output<typeof recycleBinListQuerySchema>;

/**
 * POST /recycle-bin/:id/restore's body, optional: `overrideCapacity` restores a student into a full
 * section anyway (OWNER/ADMIN, the owner's decision of 22 Dec 2026, 7a); without it such a restore
 * is 409 SECTION_FULL. Other kinds ignore it.
 */
export const recycleBinRestoreSchema = z.object({
  overrideCapacity: z.boolean().default(false),
});
export type RecycleBinRestoreInput = z.output<typeof recycleBinRestoreSchema>;
