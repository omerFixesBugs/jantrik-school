import { Injectable, Module } from '@nestjs/common';
import type { FeeMobileMethod } from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';

/**
 * The donations module's bKash/Nagad transaction IDs, for the fees module (MD-26, the reverse of
 * the fees module's FeeTrxIds; day run 30 Nov 2026). Modules talk through this service, never each
 * other's tables: the fees module asks it before it takes a TrxID, so one transaction is never
 * counted both as a fee and as a donation, in either order.
 *
 * "Uses" means a live (not voided) donation of that method with that TrxID: the donations
 * module's own rule (MD-17, the `donations_live_trx` index), which its `record` checks through
 * this method too. A TrxID is stored in the fees form (normalizeTrxId: 6–20 upper-case letters and
 * digits), so the same transaction compares equal in both modules. The DONATIONS module being off
 * changes nothing: the donations still exist.
 *
 * The answer is right only under the fees module's per-TrxID lock at READ COMMITTED
 * (FeeTrxIds.lock): a donation takes that lock before it is recorded.
 *
 * Its own small Nest module, so the fees module can import it while the donations module imports
 * the fees module (for FeeTrxIds) with no cycle between them.
 */
@Injectable()
export class DonationTrxIds {
  constructor(private readonly db: Db) {}

  /** After FeeTrxIds.lock: whether a live donation uses this TrxID. */
  async inUse(method: FeeMobileMethod, trxId: string): Promise<boolean> {
    const row = await this.db.tx.donation.findFirst({
      where: { method, reference: trxId, status: 'ACTIVE' },
      select: { id: true },
    });
    return row !== null;
  }
}

@Module({ providers: [DonationTrxIds], exports: [DonationTrxIds] })
export class DonationTrxIdsModule {}
