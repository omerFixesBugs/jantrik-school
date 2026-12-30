import { z } from 'zod';
import { normalizeClaimTrxId } from './billing.js';
import { bdPhoneSchema } from './phone-schema.js';
import { LOCKABLE_MODULES } from './self-serve.js';

// The owner's choice on /billing (self-serve step 5a, SS-5a.1): the request's schema, apart from
// billing.ts so the browser never loads zod (docs/design.md → Performance budget).

const md5 = z.string().regex(/^[0-9a-f]{32}$/, 'A version');

/**
 * PUT /billing/subscription (SS-5a.1): a package on sale (or the institute's own current one) or
 * build your own (`packageId` null); every module to be on besides CORE (a package's own may be
 * listed or not: they are on anyway); and the two versions the page showed (SS-5a.4).
 */
export const billingSubscriptionSchema = z.strictObject({
  packageId: z.uuid().nullable(),
  modules: z
    .array(z.enum(LOCKABLE_MODULES))
    .max(LOCKABLE_MODULES.length)
    .refine((m) => new Set(m).size === m.length, 'Each module once'),
  version: md5,
  offerVersion: md5,
});
export type BillingSubscriptionInput = z.input<typeof billingSubscriptionSchema>;

/**
 * POST /billing/claims (self-serve step 5b, SS-5b.2): an owner's claim to have paid an invoice by
 * bKash Send Money to Jantrik's number. The TrxID trimmed and upper-cased (8 to 12 letters and
 * digits), the sender's mobile number, the amount sent in paisa (the database refuses more than is
 * due).
 */
export const billingClaimSchema = z.strictObject({
  invoiceId: z.uuid(),
  trxId: z.string().transform((value, ctx) => {
    const id = normalizeClaimTrxId(value);
    if (!id) {
      ctx.addIssue({ code: 'custom', message: 'A TrxID is 8–12 letters and digits' });
      return z.NEVER;
    }
    return id;
  }),
  senderNumber: bdPhoneSchema,
  amountPaisa: z.number().int().min(1).max(2_147_483_647),
});
export type BillingClaimInput = z.input<typeof billingClaimSchema>;
