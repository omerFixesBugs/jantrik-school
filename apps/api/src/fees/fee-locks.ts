import type { TenantTx } from '@jantrik/db';

/**
 * Advisory locks of the fee module (docs/fees.md → Locks), always taken in this order so two
 * transactions never wait on each other in a cycle:
 *
 * 0. (outside the fee module) a caller may already hold the student's row FOR NO KEY UPDATE: the
 *    TC (sprint 1 P9b, FeeBalanceReader) locks it before these. So no fee path may lock or
 *    update the students row after taking the fee locks (a key-share check of a row pointing at
 *    the student is fine: it does not conflict with FOR NO KEY UPDATE);
 * 1. the tenant's fee lock: shared by payments, exclusive for bulk recalculation;
 * 2. one student's lock (payments, voids, waivers, cancels, verification of that student);
 *    2a. an online payment intent's row (FOR UPDATE, `lockPaymentIntent`): every writer of an
 *        intent (checkout, abandon, the init job, settle, the void hook) holds the student's
 *        lock first, so the counter, a void and three gateway signals queue up on the student;
 * 3. one transaction ID's lock (bKash/Nagad): submissions, their verification and every bKash/Nagad
 *    payment `recordPayment` writes (the gateway's too), and the donations module before it
 *    records a bKash/Nagad donation; each side checks the other's TrxIDs under it (FeeTrxIds,
 *    MD-26);
 * 4. the receipt counter row (FOR UPDATE through the upsert);
 * 5. the SMS lock TenantSmsService.queue takes itself.
 *
 * Advisory locks are database-wide, so every key includes the tenant.
 */
export async function lockTenantFees(tx: TenantTx, mode: 'shared' | 'exclusive'): Promise<void> {
  if (mode === 'shared') {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('fees:' || app_current_tenant_id()::text, 0))`;
  } else {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fees:' || app_current_tenant_id()::text, 0))`;
  }
}

export async function lockStudentFees(tx: TenantTx, studentId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fees:' || app_current_tenant_id()::text || ':' || ${studentId}, 0))`;
}

/** Step 2a: an online payment intent's row, with its student's lock already held. */
export async function lockPaymentIntent(tx: TenantTx, intentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM public.payment_intents WHERE id = ${intentId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

export async function lockTrxId(tx: TenantTx, method: string, trxId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fees-trx:' || app_current_tenant_id()::text || ':' || ${method} || ':' || ${trxId}, 0))`;
}
