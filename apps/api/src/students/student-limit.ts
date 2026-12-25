import type { TenantTx } from '@jantrik/db';
import { apiError } from '../common/api-error.js';

/** pg_advisory_xact_lock class for the per-institute student limit (with hashtext(tenant id)). */
const STUDENT_LIMIT_LOCK = 4201;

/**
 * The plan's student limit (set by Jantrik, tenant_subscriptions): room for `adding` more ACTIVE
 * students, else 422 STUDENT_LIMIT. A per-institute lock (held to the end of the transaction)
 * makes two admissions, an admission and an import row, a return or a restore from the recycle bin
 * take the last place one at a time. `StudentAdminService.assertStudentLimit` for the module's
 * callers; the recycle bin's student kind calls it directly (its adapter cannot depend on the
 * service, which depends on it).
 */
export async function assertStudentLimit(
  tx: TenantTx,
  tenantId: string,
  adding = 1,
): Promise<void> {
  const plan = await tx.tenantSubscription.findFirst({ select: { studentLimit: true } });
  if (plan?.studentLimit == null) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STUDENT_LIMIT_LOCK}::int, hashtext(${tenantId}))`;
  const active = await tx.student.count({ where: { status: 'ACTIVE', deletedAt: null } });
  if (active + adding > plan.studentLimit) {
    throw apiError(422, 'STUDENT_LIMIT', 'The institute has reached its student limit', {
      limit: plan.studentLimit,
    });
  }
}
