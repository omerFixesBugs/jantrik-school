/**
 * The admission CRM's request schemas (phase 2 item 3, docs/plans/phase2.md → P2-3); its views and
 * rules: admission-leads.ts. Every limit matches a CHECK on the lead tables.
 */
import { z } from 'zod';
import {
  ADMISSION_LEAD_CONTACT_KINDS,
  ADMISSION_LEAD_FOLLOW_UPS,
  ADMISSION_LEAD_LIMITS as L,
  ADMISSION_LEAD_SETTABLE_STAGES,
  ADMISSION_LEAD_STAGES,
} from './admission-leads.js';
import { addDays, isIsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { bdPhoneSchema } from './phone-schema.js';

/**
 * Plain text as the CHECKs take it: line breaks only where `breaks` (a pasted `\r\n` becomes
 * `\n`), no other control or direction-override character, trimmed, something besides spaces.
 */
const plain = (max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => v.length <= max, { message: `At most ${max} characters` });

/** Optional text: empty or missing is null. */
const optional = (max: number, breaks: boolean) =>
  z
    .union([z.literal(''), z.null(), plain(max, breaks)])
    .optional()
    .transform((v) => v || null);

const id = z.uuid().transform((v) => v.toLowerCase());
const optionalId = id.nullish().transform((v) => v ?? null);

/** A Bangla-digit date typed in is accepted too (০১ → 01). */
const date = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v),
  isoDateSchema,
);

const leadFields = {
  childName: plain(L.name, false),
  guardianName: optional(L.name, false),
  phone: bdPhoneSchema,
  classLevelId: id,
  cycleId: optionalId,
  sourceId: id,
  counselorUserId: optionalId,
  note: optional(L.note, true),
};

/** POST /admission/leads (OWNER/ADMIN): the quick, phone-first form (P2-3.1). */
export const createAdmissionLeadSchema = z
  .object({ ...leadFields, nextFollowUpOn: date.nullish().transform((v) => v ?? null) })
  .strict();
export type CreateAdmissionLeadInput = z.input<typeof createAdmissionLeadSchema>;
export type CreateAdmissionLead = z.output<typeof createAdmissionLeadSchema>;

/**
 * The lead's `updatedAt` as the client last read it: a write from an older copy is 409 STALE
 * (review of #163, S2), so an edit never silently undoes another person's change.
 */
const seen = z.iso.datetime({ offset: true });

/**
 * PATCH /admission/leads/:id (OWNER/ADMIN): the details and the counselor (assign, reassign, or
 * null to unassign), with `updatedAt`. An omitted field stays as it is; the stage moves only
 * through a contact, `progress` or the conversion.
 */
export const updateAdmissionLeadSchema = z
  .object(leadFields)
  .partial()
  .extend({ updatedAt: seen })
  .strict();
export type UpdateAdmissionLeadInput = z.input<typeof updateAdmissionLeadSchema>;
export type UpdateAdmissionLead = z.output<typeof updateAdmissionLeadSchema>;

const lostNeedsReason = (v: { stage?: string; lostReason: string | null }) =>
  v.stage !== 'LOST' || v.lostReason !== null;

/**
 * POST /admission/leads/:id/contacts (the counselor or OWNER/ADMIN, P2-3.4): how, when (now when
 * omitted), what came of it, the stage it leaves (else the automatic one) and the next follow-up
 * (omitted or null: none).
 */
export const admissionLeadContactSchema = z
  .object({
    kind: z.enum(ADMISSION_LEAD_CONTACT_KINDS),
    at: z.iso.datetime({ offset: true }).optional(),
    note: plain(L.contactNote, true),
    stage: z.enum(ADMISSION_LEAD_SETTABLE_STAGES).optional(),
    lostReason: optional(L.lostReason, true),
    nextFollowUpOn: date.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine(lostNeedsReason, { message: 'A reason is required', path: ['lostReason'] });
export type AdmissionLeadContactInput = z.input<typeof admissionLeadContactSchema>;
export type AdmissionLeadContact = z.output<typeof admissionLeadContactSchema>;

/**
 * POST /admission/leads/:id/progress (the counselor or OWNER/ADMIN): the stage and the follow-up
 * set by hand, with `updatedAt`. `nextFollowUpOn`: omitted keeps it, null clears it.
 */
export const admissionLeadProgressSchema = z
  .object({
    updatedAt: seen,
    stage: z.enum(ADMISSION_LEAD_SETTABLE_STAGES).optional(),
    lostReason: optional(L.lostReason, true),
    nextFollowUpOn: date.nullable().optional(),
  })
  .strict()
  .refine((v) => v.stage !== undefined || v.nextFollowUpOn !== undefined, {
    message: 'Nothing to change',
    path: ['stage'],
  })
  .refine(lostNeedsReason, { message: 'A reason is required', path: ['lostReason'] });
export type AdmissionLeadProgressInput = z.input<typeof admissionLeadProgressSchema>;
export type AdmissionLeadProgress = z.output<typeof admissionLeadProgressSchema>;

const search = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => v || undefined);

/** GET /admission/leads (and .csv). A counselor's list is always their own. */
export const admissionLeadsQuerySchema = z.object({
  stage: z.enum(ADMISSION_LEAD_STAGES).optional(),
  sourceId: z.uuid().optional(),
  classLevelId: z.uuid().optional(),
  /** A counselor's id, or `none` for the unassigned (OWNER/ADMIN). */
  counselorId: z.union([z.uuid(), z.literal('none')]).optional(),
  followUp: z.enum(ADMISSION_LEAD_FOLLOW_UPS).optional(),
  q: search,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdmissionLeadsQuery = z.output<typeof admissionLeadsQuerySchema>;

/** GET /admission/leads/follow-ups: OWNER/ADMIN may narrow to one counselor (or `none`). */
export const admissionLeadFollowUpsQuerySchema = z.object({
  counselorId: z.union([z.uuid(), z.literal('none')]).optional(),
});
export type AdmissionLeadFollowUpsQuery = z.output<typeof admissionLeadFollowUpsQuerySchema>;

/** GET /admission/leads/report: leads made from `from` to `to` (both included; P2-3.9). */
export const admissionLeadReportQuerySchema = z
  .object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'The range ends before it starts',
    path: ['to'],
  })
  .refine(
    (v) => !v.from || !v.to || !isIsoDate(v.from) || v.to <= addDays(v.from, L.reportDays - 1),
    { message: `At most ${L.reportDays} days`, path: ['to'] },
  );
export type AdmissionLeadReportQuery = z.output<typeof admissionLeadReportQuerySchema>;

/** POST /admission/lead-sources (OWNER/ADMIN). */
export const createAdmissionLeadSourceSchema = z
  .object({ nameBn: plain(L.sourceName, false), nameEn: optional(L.sourceName, false) })
  .strict();
export type CreateAdmissionLeadSourceInput = z.input<typeof createAdmissionLeadSourceSchema>;
export type CreateAdmissionLeadSource = z.output<typeof createAdmissionLeadSourceSchema>;

/** PATCH /admission/lead-sources/:id (OWNER/ADMIN): rename, or turn off or on (never deleted). */
export const updateAdmissionLeadSourceSchema = z
  .object({
    nameBn: plain(L.sourceName, false),
    nameEn: optional(L.sourceName, false),
    isActive: z.boolean(),
  })
  .partial()
  .strict();
export type UpdateAdmissionLeadSourceInput = z.input<typeof updateAdmissionLeadSourceSchema>;
export type UpdateAdmissionLeadSource = z.output<typeof updateAdmissionLeadSourceSchema>;

/** PUT /admission/lead-sources/order (OWNER/ADMIN): every source once, in the new order. */
export const orderAdmissionLeadSourcesSchema = z
  .object({ ids: z.array(id).min(1).max(L.sources) })
  .strict()
  .refine((v) => new Set(v.ids).size === v.ids.length, {
    message: 'Each source once',
    path: ['ids'],
  });
export type OrderAdmissionLeadSourcesInput = z.input<typeof orderAdmissionLeadSourcesSchema>;
