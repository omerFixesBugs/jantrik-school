// Request bodies and queries of the issued documents register (sprint 1 P9a). The API's DTOs; the
// web imports only the zod-free register-api.ts.

import { z } from 'zod';
import { toAsciiDigits } from '../digits.js';
import { REGISTERED_KINDS } from './pages.js';
import { CHOSEN_REVOKE_REASONS, REGISTER_STATES } from './register-api.js';

/** GET /documents/issued?kind&year&state&q&studentId&page */
export const issuedRegisterQuerySchema = z.strictObject({
  kind: z.enum(REGISTERED_KINDS).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  state: z.enum(REGISTER_STATES).optional(),
  /** A serial (`ID-2026-0412`), a student code or part of a name; Bangla digits accepted. */
  q: z
    .string()
    .transform((v) => toAsciiDigits(v).replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(100))
    .optional(),
  studentId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type IssuedRegisterQuery = z.output<typeof issuedRegisterQuerySchema>;

const note = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.string().max(500))
  .optional()
  .transform((v) => (v ? v : undefined));

/** POST /documents/issued/:id/revoke */
export const revokeDocumentSchema = z.strictObject({
  reason: z.enum(CHOSEN_REVOKE_REASONS),
  note,
});
export type RevokeDocumentInput = z.output<typeof revokeDocumentSchema>;

/** POST /documents/issued/:id/reissue: the old one is revoked with this reason. */
export const reissueDocumentSchema = revokeDocumentSchema;
export type ReissueDocumentInput = RevokeDocumentInput;

/**
 * POST /exams/:id/classes/:examClassId/marksheets (sprint 1 P9b, Task 14): a published class's
 * marksheets, or one section's (at most 100 students). Without `templateId`, the institute's
 * marksheet design: the default if it fits, else the first that fits, else the standard one,
 * saved first (MK-3, the owner's decision of 28 Dec 2026).
 */
export const marksheetIssueSchema = z.strictObject({
  sectionId: z.uuid().optional(),
  templateId: z.uuid().optional(),
  /** Also revoke live marksheets of this exam (REPLACED) and issue new ones. */
  replace: z.boolean().default(false),
});
export type MarksheetIssueInput = z.output<typeof marksheetIssueSchema>;

/** POST /documents/id-cards/issue */
export const idCardIssueSchema = z.strictObject({
  templateId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1).max(2000),
  /** Also revoke live cards (REPLACED) and issue new ones (S31). */
  replace: z.boolean().default(false),
});
export type IdCardIssueInput = z.output<typeof idCardIssueSchema>;
