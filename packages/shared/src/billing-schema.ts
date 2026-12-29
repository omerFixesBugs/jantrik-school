import { z } from 'zod';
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
