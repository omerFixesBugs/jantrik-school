import { z } from 'zod';

// The request bodies of the institute export (exports.ts has the values the web app uses).

/** POST /institute/exports: the owner's password again (decision X-C). */
export const startInstituteExportSchema = z.object({ password: z.string().min(1).max(512) });
export type StartInstituteExportInput = z.infer<typeof startInstituteExportSchema>;

/** POST /institute/exports/:id/link: the password again for every download (review round 1). */
export const instituteExportLinkSchema = startInstituteExportSchema;

/** POST /platform/institutes/:id/exports: the owner's written request (its reference). */
export const platformExportRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
