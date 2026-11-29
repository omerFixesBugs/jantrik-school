import { Injectable } from '@nestjs/common';
import type { IsoDate } from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { FeeCollectionService } from './collection/fee-collection.service.js';
import { FeeDuesService } from './dues/fee-dues.service.js';
import { lockStudentFees, lockTenantFees } from './fee-locks.js';

/** What a student owes today, and the institute's day it was counted on. */
export interface FeeBalance {
  paisa: number;
  asOf: IsoDate;
}

/**
 * A student's fee balance for other modules (sprint 1 P9b: the transfer certificate's dues check,
 * decisions S25 and P9-M; CLAUDE.md rule 4: the documents module never reads fee tables). The
 * fees module's own answer, the one the ledger and the counter give.
 */
@Injectable()
export class FeeBalanceReader {
  constructor(
    private readonly db: Db,
    private readonly dues: FeeDuesService,
    private readonly collection: FeeCollectionService,
  ) {}

  /**
   * What the student owes today over every open due, after generating the dues they should have
   * by today exactly as the ledger does (so a month nobody opened yet still counts). Null when the
   * institute has no FEES module. Writes nothing but that generation.
   *
   * Takes the fee locks as the counter does (the tenant's shared, then the student's) and keeps
   * them until the caller's transaction ends, so no payment, void, waiver or cancellation can
   * change this balance before the caller commits.
   */
  async owedToday(studentId: string): Promise<FeeBalance | null> {
    const tx = this.db.tx;
    const fees = await tx.tenantModule.findFirst({
      where: { moduleKey: 'FEES', enabled: true },
      select: { id: true },
    });
    if (!fees) return null;
    await lockTenantFees(tx, 'shared');
    await lockStudentFees(tx, studentId);
    const ctx = await this.dues.planContext();
    await this.dues.ensureForStudents([studentId], { ctx, trigger: 'document' });
    return { paisa: await this.collection.balanceToday(studentId, ctx.today), asOf: ctx.today };
  }
}
