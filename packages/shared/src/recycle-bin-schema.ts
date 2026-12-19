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
