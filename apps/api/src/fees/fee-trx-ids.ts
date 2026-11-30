import { Injectable } from '@nestjs/common';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { lockTrxId } from './fee-locks.js';

export type MobileTrxMethod = 'BKASH' | 'NAGAD';

/**
 * The fees module's bKash/Nagad transaction IDs, for another module (madrasa pack 2a: donations,
 * review rounds 1 and 2 of #54, MD-26). Modules talk through this service, never each other's
 * tables. With it a donation is refused when the fees module already counts its TrxID; the
 * reverse (fees refusing a TrxID a live donation uses) is not built yet (MD-26, backlog.md), so
 * one transaction is not yet kept out of both modules in every order.
 *
 * `lock` is the fees module's own per-TrxID advisory lock (fee-locks.ts, step 3). The check reads
 * after the lock, so it is right only at READ COMMITTED, where each statement sees what committed
 * before it: at REPEATABLE READ or SERIALIZABLE the snapshot is older than the wait and would miss
 * a fee committed meanwhile. `lock` therefore refuses any other isolation level (review round 2;
 * the API's request transactions are READ COMMITTED; pinning them there is MD-31).
 */
@Injectable()
export class FeeTrxIds {
  constructor(private readonly db: Db) {}

  /** The TrxID's lock, held until the transaction ends; only at READ COMMITTED. */
  async lock(method: MobileTrxMethod, trxId: string): Promise<void> {
    const tx = this.db.tx;
    const [row] = await tx.$queryRaw<{ level: string }[]>`
      SELECT current_setting('transaction_isolation') AS level`;
    if (row?.level !== 'read committed') {
      throw apiError(409, 'TRANSACTION_ISOLATION', 'This check needs a READ COMMITTED transaction');
    }
    await lockTrxId(tx, method, trxId);
  }

  /** After `lock`: whether a live fee payment, or a waiting or verified submission, uses it. */
  async inUse(method: MobileTrxMethod, trxId: string): Promise<boolean> {
    const tx = this.db.tx;
    const [submission, payment] = await Promise.all([
      tx.feeMobileSubmission.findFirst({
        where: { method, trxId, status: { in: ['PENDING', 'VERIFIED'] } },
        select: { id: true },
      }),
      tx.feePayment.findFirst({ where: { method, trxId, status: 'ACTIVE' }, select: { id: true } }),
    ]);
    return submission !== null || payment !== null;
  }
}
