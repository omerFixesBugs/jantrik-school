import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { hasUnsafeText } from './donations.js';
import { monthSchema } from './reports.js';
import { STAFF_LEAVE_LIMITS, STAFF_LEAVE_STATUSES } from './staff-leave.js';

// Staff leave's request schemas (build program item 10a), apart from staff-leave.ts so the
// browser can use its rules and types without loading zod (see dates-schema.ts).

const L = STAFF_LEAVE_LIMITS;
const safe = { message: 'Invisible or control characters are not allowed' };
/** A required text, checked before trimming (trim would drop a hidden character). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .refine((v) => [...v].length >= min && [...v].length <= max, `${min} to ${max} characters`);
/** An optional text: empty is none (null). */
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .refine((v) => [...v].length <= max, `At most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null));
const lowerUuid = z.uuid().transform((v) => v.toLowerCase());

/** A whole number typed with Bangla or ASCII digits, or sent as a number. */
const wholeNumber = (min: number, max: number) =>
  z
    .union([z.number(), z.string().transform((v) => Number(toAsciiDigits(v.trim()) || NaN))])
    .pipe(z.number().int().min(min).max(max));
/** A yearly allowance: 0–366 days, or empty / null for no limit. */
const allowance = z
  .union([z.null(), z.number(), z.string()])
  .transform((v) => {
    if (v === null) return null;
    if (typeof v === 'string') {
      const t = toAsciiDigits(v.trim());
      return t === '' ? null : Number(t);
    }
    return v;
  })
  .pipe(z.number().int().min(0).max(L.yearlyDaysMax).nullable());

/** POST /staff-leave/types (OWNER/ADMIN). */
export const staffLeaveTypeCreateSchema = z.object({
  nameBn: text(1, L.typeName),
  nameEn: optionalText(L.typeName),
  yearlyDays: allowance.default(null),
  paid: z.boolean().default(true),
  sortOrder: wholeNumber(0, L.sortOrderMax).default(0),
});
export type StaffLeaveTypeCreateInput = z.input<typeof staffLeaveTypeCreateSchema>;
export type StaffLeaveTypeCreate = z.output<typeof staffLeaveTypeCreateSchema>;

/** PATCH /staff-leave/types/:id: only what is sent changes; `isActive` false retires it. */
export const staffLeaveTypeUpdateSchema = z.object({
  nameBn: text(1, L.typeName).optional(),
  nameEn: optionalText(L.typeName).optional(),
  yearlyDays: allowance.optional(),
  paid: z.boolean().optional(),
  sortOrder: wholeNumber(0, L.sortOrderMax).optional(),
  isActive: z.boolean().optional(),
});
export type StaffLeaveTypeUpdateInput = z.input<typeof staffLeaveTypeUpdateSchema>;
export type StaffLeaveTypeUpdate = z.output<typeof staffLeaveTypeUpdateSchema>;

/**
 * POST /staff-leave/applications: for oneself, or (OWNER/ADMIN) for `userId`, a paper
 * application. Idempotent per `clientRequestId` (SL-17): new for every attempt, reused by a retry.
 */
export const createStaffLeaveSchema = z.object({
  clientRequestId: lowerUuid,
  userId: lowerUuid.nullish().transform((v) => v ?? null),
  typeId: lowerUuid,
  from: isoDateSchema,
  to: isoDateSchema,
  reason: text(L.reasonMin, L.reasonMax),
});
export type CreateStaffLeaveInput = z.input<typeof createStaffLeaveSchema>;
export type CreateStaffLeave = z.output<typeof createStaffLeaveSchema>;

/** POST …/approve: a note is optional. */
export const decideStaffLeaveSchema = z.object({ note: optionalText(L.noteMax) });
/** POST …/refuse: the note is required (SL-10). */
export const refuseStaffLeaveSchema = z.object({ note: text(L.noteMin, L.noteMax) });
/** POST …/withdraw: the reason is required (SL-10). */
export const withdrawStaffLeaveSchema = z.object({ reason: text(L.noteMin, L.noteMax) });
/** POST …/cancel-request: the applicant's reason, optional (SL-11). */
export const requestCancelStaffLeaveSchema = z.object({ reason: optionalText(L.noteMax) });
/** POST …/cancel-request/decline: the note is required. */
export const declineCancelStaffLeaveSchema = z.object({ note: text(L.noteMin, L.noteMax) });

const year = wholeNumber(2000, 2100);

/** GET /staff-leave/me, /register, /register/:userId: the calendar year (default this one). */
export const staffLeaveYearQuerySchema = z.object({ year: year.optional() });

/** GET /staff-leave/applications: OWNER/ADMIN filter; anyone else sees only their own. */
export const staffLeaveListQuerySchema = z.object({
  status: z.enum(STAFF_LEAVE_STATUSES).optional(),
  /** "1": pending applications and open cancel requests only. */
  waiting: z.enum(['1']).optional(),
  userId: lowerUuid.optional(),
  year: year.optional(),
});
export type StaffLeaveListQuery = z.output<typeof staffLeaveListQuerySchema>;

/** GET /staff-leave/preview: the working days and the allowance after it (no write). */
export const staffLeavePreviewQuerySchema = z.object({
  typeId: lowerUuid,
  from: isoDateSchema,
  to: isoDateSchema,
  userId: lowerUuid.optional(),
});
export type StaffLeavePreviewQuery = z.output<typeof staffLeavePreviewQuerySchema>;

/** GET /staff-leave/register/csv */
export const staffLeaveRegisterCsvQuerySchema = z.object({
  year: year.optional(),
  locale: z.enum(['bn', 'en']).default('bn'),
});
export type StaffLeaveRegisterCsvQuery = z.output<typeof staffLeaveRegisterCsvQuerySchema>;

/** GET /staff-leave/overview: who is on leave today and in the month (default this one). */
export const staffLeaveOverviewQuerySchema = z.object({ month: monthSchema.optional() });
