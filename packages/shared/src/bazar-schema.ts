import { z } from 'zod';
import {
  BAZAR_CATEGORIES,
  BAZAR_LIMITS,
  BAZAR_MAX_PAISA,
  BAZAR_METHODS,
} from './bazar.js';
import { isoDateSchema } from './dates-schema.js';
import { hasUnsafeText, normalizeDonationReference } from './donations.js';
import { monthSchema } from './reports.js';

// The bazar ledger's request schemas (build program item 8), apart from bazar.ts so the browser
// can use its rules and types without loading zod (see dates-schema.ts).

const safe = { message: 'Invisible or control characters are not allowed' };
/** A required text, checked before trimming (trim would drop a hidden character). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(min)
    .max(max);
/** An optional text: empty is none (null). */
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** A reference as typed (BZ-7): `A-Z 0-9 -`, 3–30 once normalised; empty is none. */
const referenceSchema = z
  .string()
  .nullish()
  .transform((value, ctx) => {
    if (!value || value.trim() === '') return null;
    const ref = normalizeDonationReference(value);
    if (!ref) {
      ctx.addIssue({ code: 'custom', message: 'A reference is 3–30 letters, digits or -' });
      return z.NEVER;
    }
    return ref;
  });

/**
 * POST /boarding/bazar/entries (OWNER, ADMIN, ACCOUNTANT): one bazar or kitchen expense.
 * Idempotent per `clientRequestId` (BZ-11): new for every attempt, reused by a retry. The buyer is
 * a staff member (`buyerUserId`) or a typed name (`buyerName`), exactly one (BZ-8).
 */
export const createBazarEntrySchema = z
  .object({
    clientRequestId: z.uuid().transform((v) => v.toLowerCase()),
    spentOn: isoDateSchema,
    category: z.enum(BAZAR_CATEGORIES),
    items: text(1, BAZAR_LIMITS.items),
    amountPaisa: z.number().int().min(1).max(BAZAR_MAX_PAISA),
    method: z.enum(BAZAR_METHODS),
    reference: referenceSchema,
    buyerUserId: z
      .uuid()
      .transform((v) => v.toLowerCase())
      .nullish()
      .transform((v) => v ?? null),
    buyerName: optionalText(BAZAR_LIMITS.buyerName),
    shopName: optionalText(BAZAR_LIMITS.shop),
    note: optionalText(BAZAR_LIMITS.note),
  })
  .refine((e) => (e.buyerUserId === null) !== (e.buyerName === null), {
    message: 'Name the buyer: a staff member or a typed name, not both',
    path: ['buyerName'],
  })
  .refine((e) => e.method !== 'CASH' || e.reference === null, {
    message: 'Cash has no reference',
    path: ['reference'],
  });
export type CreateBazarEntryInput = z.input<typeof createBazarEntrySchema>;
export type CreateBazarEntry = z.output<typeof createBazarEntrySchema>;

/** POST /boarding/bazar/entries/:id/void: the reason (BZ-9). */
export const voidBazarEntrySchema = z.object({
  reason: text(BAZAR_LIMITS.reasonMin, BAZAR_LIMITS.reasonMax),
});

/** GET /boarding/bazar/day?date= (default: today). */
export const bazarDayQuerySchema = z.object({ date: isoDateSchema.optional() });

/** GET /boarding/bazar/month?month= (default: this month). */
export const bazarMonthQuerySchema = z.object({ month: monthSchema.optional() });

/** GET /boarding/bazar/month/csv?month=&locale=. */
export const bazarMonthCsvQuerySchema = z.object({
  month: monthSchema.optional(),
  locale: z.enum(['bn', 'en']).default('bn'),
});

/** POST /boarding/bazar/entries/:id/photos?requestId=: a retry reuses it (BZ-11). */
export const bazarPhotoQuerySchema = z.object({
  requestId: z.uuid().transform((v) => v.toLowerCase()),
});
