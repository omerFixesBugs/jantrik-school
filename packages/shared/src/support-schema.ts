/**
 * Support tickets' request schemas (phase 2 item 7b, docs/plans/phase2.md → P2-7b); views and
 * rules: support.ts. Every bound matches a CHECK on the support tables, so a bad value is a 400,
 * never a 500.
 */
import { z } from 'zod';
import { isPlainText } from './documents/layout.js';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_LIMITS as L,
  SUPPORT_REPLY_STATUSES,
  SUPPORT_STATUSES,
  TRIAL_REQUEST_STATUSES,
} from './support.js';

/**
 * Plain text as the CHECKs take it: line breaks only where `breaks` (a pasted `\r\n` becomes
 * `\n`), no other control or direction-override character, trimmed, something besides spaces.
 */
const plain = (min: number, max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => [...v].length >= min, { message: `At least ${min} characters` })
    .refine((v) => [...v].length <= max, { message: `At most ${max} characters` });

const body = plain(1, L.body, true);

/** GET /support/tickets?status: the institute's tickets, one status or all. */
export const supportTicketListQuerySchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
});

/** POST /support/tickets (OWNER/ADMIN): a new ticket with its first message. */
export const createSupportTicketSchema = z.strictObject({
  subject: plain(L.subjectMin, L.subject, false),
  category: z.enum(SUPPORT_CATEGORIES),
  body,
});
export type CreateSupportTicketInput = z.infer<typeof createSupportTicketSchema>;

/** POST /support/tickets/:id/messages (OWNER/ADMIN): a reply. */
export const supportReplySchema = z.strictObject({ body });
export type SupportReplyInput = z.infer<typeof supportReplySchema>;

/** Keyset paging of the platform's lists: the last row's time and id. */
const keyset = {
  after: z.iso.datetime({ offset: true }).optional(),
  afterId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

/** GET /platform/support/tickets: filters status, category and institute; waiting longest first. */
export const platformSupportListQuerySchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
  category: z.enum(SUPPORT_CATEGORIES).optional(),
  institute: z.uuid().optional(),
  ...keyset,
});
export type PlatformSupportListQuery = z.infer<typeof platformSupportListQuerySchema>;

/** POST /platform/support/tickets/:id/messages: Jantrik's reply, WAITING unless RESOLVED. */
export const platformSupportReplySchema = z.strictObject({
  body,
  status: z.enum(SUPPORT_REPLY_STATUSES).default('WAITING'),
});
export type PlatformSupportReplyInput = z.infer<typeof platformSupportReplySchema>;

/** POST /platform/support/tickets/:id/status. */
export const platformSupportStatusSchema = z.strictObject({ status: z.enum(SUPPORT_STATUSES) });

/** GET /platform/trial-requests: OPEN by default (closed ones under the filter), oldest first. */
export const platformTrialRequestQuerySchema = z.object({
  status: z.enum(TRIAL_REQUEST_STATUSES).default('OPEN'),
  ...keyset,
});

/** POST /platform/trial-requests/:id/close: a note (3–500), in both audit logs. */
export const platformCloseTrialRequestSchema = z.strictObject({
  note: z.string().trim().min(L.noteMin).max(L.note),
});
