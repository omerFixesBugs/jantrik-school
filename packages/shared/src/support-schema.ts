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

/**
 * The ticket's `updatedAt` as the page showed it: a close or a status change on a ticket changed
 * since (a reply meanwhile) is refused with 409 STALE, never made unseen.
 */
const seenUpdatedAt = z.iso.datetime({ offset: true });

/** POST /support/tickets/:id/close (OWNER/ADMIN). */
export const supportCloseSchema = z.strictObject({ updatedAt: seenUpdatedAt });
export type SupportCloseInput = z.infer<typeof supportCloseSchema>;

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

/**
 * POST /platform/support/tickets/:id/messages: Jantrik's reply, WAITING unless RESOLVED. RESOLVED
 * takes the page's `updatedAt` (409 STALE when the institute wrote since); a WAITING reply does
 * not need it.
 */
export const platformSupportReplySchema = z
  .strictObject({
    body,
    status: z.enum(SUPPORT_REPLY_STATUSES).default('WAITING'),
    updatedAt: seenUpdatedAt.optional(),
  })
  .refine((v) => v.status !== 'RESOLVED' || v.updatedAt !== undefined, {
    message: 'Required to resolve',
    path: ['updatedAt'],
  });
export type PlatformSupportReplyInput = z.infer<typeof platformSupportReplySchema>;

/** POST /platform/support/tickets/:id/status, with the page's `updatedAt` (409 STALE). */
export const platformSupportStatusSchema = z.strictObject({
  status: z.enum(SUPPORT_STATUSES),
  updatedAt: seenUpdatedAt,
});
export type PlatformSupportStatusInput = z.infer<typeof platformSupportStatusSchema>;

/** GET /platform/trial-requests: OPEN by default (closed ones under the filter), oldest first. */
export const platformTrialRequestQuerySchema = z.object({
  status: z.enum(TRIAL_REQUEST_STATUSES).default('OPEN'),
  ...keyset,
});

/**
 * POST /platform/trial-requests/:id/close: a note (3–500), in both audit logs. Plain text as the
 * messages' (no control character, NUL included, which the database refuses outright).
 */
export const platformCloseTrialRequestSchema = z.strictObject({
  note: plain(L.noteMin, L.note, true),
});
