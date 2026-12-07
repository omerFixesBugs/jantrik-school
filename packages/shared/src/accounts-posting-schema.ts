import { z } from 'zod';
import { POSTING_METHODS } from './accounts-posting.js';

/** 3b's request schema apart from its values (the browser never loads zod). */
const id = z.uuid().transform((v) => v.toLowerCase());

/** `PUT /accounts/postings/maps` (OWNER/ADMIN): one map; it applies to events posted from then on. */
export const postingMapSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('FEE_HEAD'),
    feeHeadId: id,
    accountId: id,
    fundId: id,
  }),
  z.object({ kind: z.literal('FEE_FINES'), accountId: id, fundId: id }),
  z.object({ kind: z.literal('METHOD'), method: z.enum(POSTING_METHODS), accountId: id }),
  // Payroll (4c): an earning component's expense account, and payroll's three accounts.
  z.object({ kind: z.literal('PAYROLL_COMPONENT'), componentId: id, accountId: id }),
  z.object({ kind: z.literal('PAYROLL_PAYABLE'), accountId: id }),
  z.object({ kind: z.literal('PAYROLL_ADVANCES'), accountId: id }),
  z.object({ kind: z.literal('PAYROLL_DEDUCTIONS'), accountId: id }),
  z.object({
    kind: z.literal('DONATION_FUND'),
    donationFundId: id,
    accountId: id,
    payoutAccountId: id,
    /** Only before the link exists (it never changes after). */
    fundId: id.optional(),
  }),
]);
export type PostingMapInput = z.input<typeof postingMapSchema>;

/**
 * `POST /accounts/postings/maps/payroll-account` (OWNER/ADMIN; review round 1 of #84): payroll's
 * payable or deductions account, for books started before 4c: the default chart's account made
 * (or the open account of its code already there picked) and mapped, in one request.
 */
export const payrollAccountSchema = z.object({
  kind: z.enum(['PAYROLL_PAYABLE', 'PAYROLL_DEDUCTIONS']),
});
