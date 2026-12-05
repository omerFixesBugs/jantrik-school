import { Injectable } from '@nestjs/common';
import { apiError } from '../common/api-error.js';
import { DonationTrxIds } from '../donations/donation-trx-ids.js';
import { Db } from '../tenancy/db.service.js';
import { lockTrxId } from './fee-locks.js';

export type MobileTrxMethod = 'BKASH' | 'NAGAD';

/** A bKash/Nagad method: the only ones whose TrxIDs donations also use (MD-26). */
export const isMobileTrxMethod = (method: string): method is MobileTrxMethod =>
  method === 'BKASH' || method === 'NAGAD';

/** 409: the TrxID is taken (the fees module's one answer, whoever holds it). */
export const trxIdUsed = () => apiError(409, 'TRX_ID_USED', 'This TrxID has already been used');

/**
 * The fees module's bKash/Nagad transaction IDs, both ways (MD-26; madrasa pack 2a, review rounds
 * 1 and 2 of #54; the reverse built in the day run of 30 Nov 2026). Modules talk through services,
 * never each other's tables:
 *
 * - the donations module asks `inUse` (a live fee payment, or a waiting or verified submission)
 *   before it records a bKash/Nagad donation;
 * - the fees module asks the donations module's DonationTrxIds (a live donation) through
 *   `lockAgainstDonations` on every path that takes a TrxID: a submission (guardian or staff),
 *   verifying one, and every live bKash/Nagad payment `recordPayment` writes (verified,
 *   gateway posted by settle or applied from review).
 *
 * Both sides check under `lock`, the fees module's own per-TrxID advisory lock (fee-locks.ts, step
 * 3), so a fee and a donation of one TrxID never both commit, in either order or at once. The check
 * reads after the lock, so it is right only at READ COMMITTED, where each statement sees what
 * committed before it: at REPEATABLE READ or SERIALIZABLE the snapshot is older than the wait and
 * would miss a row committed meanwhile. The API's request and job transactions are pinned to READ
 * COMMITTED (withContext, MD-31); `lock` still refuses any other isolation level (review round 2
 * of #54) as defence in depth, e.g. inside the export's read-only REPEATABLE READ snapshot.
 */
@Injectable()
export class FeeTrxIds {
  constructor(
    private readonly db: Db,
    private readonly donations: DonationTrxIds,
  ) {}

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

  /**
   * After `lock`: whether a live fee payment, or a waiting or verified submission (other than
   * `exceptSubmissionId`, the one being verified), uses it. The fees module's own paths and the
   * donations module ask the same question.
   */
  async inUse(
    method: MobileTrxMethod,
    trxId: string,
    exceptSubmissionId?: string,
  ): Promise<boolean> {
    const tx = this.db.tx;
    const [submission, payment] = await Promise.all([
      tx.feeMobileSubmission.findFirst({
        where: {
          method,
          trxId,
          status: { in: ['PENDING', 'VERIFIED'] },
          ...(exceptSubmissionId ? { id: { not: exceptSubmissionId } } : {}),
        },
        select: { id: true },
      }),
      tx.feePayment.findFirst({ where: { method, trxId, status: 'ACTIVE' }, select: { id: true } }),
    ]);
    return submission !== null || payment !== null;
  }

  /**
   * The fees module's own paths: `lock` (READ COMMITTED only), then 409 TRX_ID_USED when a live
   * donation uses the TrxID (MD-26). The lock stays held to the end of the transaction, so no
   * donation of it can be recorded before this fee commits or rolls back.
   */
  async lockAgainstDonations(method: MobileTrxMethod, trxId: string): Promise<void> {
    await this.lock(method, trxId);
    if (await this.donations.inUse(method, trxId)) throw trxIdUsed();
  }
}
