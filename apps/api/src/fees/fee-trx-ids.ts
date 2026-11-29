import { Injectable } from '@nestjs/common';
import { Db } from '../tenancy/db.service.js';
import { lockTrxId } from './fee-locks.js';

export type MobileTrxMethod = 'BKASH' | 'NAGAD';

/**
 * The fees module's bKash/Nagad transaction IDs, for another module (madrasa pack 2a: donations,
 * review round 1 of #54, MD-26). Modules talk through this service, never each other's tables:
 * one bKash or Nagad transaction is never counted both as a fee and as a donation.
 *
 * `lock` is the fees module's own per-TrxID advisory lock (fee-locks.ts, step 3): a caller that
 * holds it while it checks and writes queues behind a fee submission or verification of the same
 * TrxID, and they behind it.
 */
@Injectable()
export class FeeTrxIds {
  constructor(private readonly db: Db) {}

  /** The TrxID's lock, held until the transaction ends. */
  async lock(method: MobileTrxMethod, trxId: string): Promise<void> {
    await lockTrxId(this.db.tx, method, trxId);
  }

  /** Whether a live fee payment, or a waiting or verified submission, uses this TrxID. */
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
