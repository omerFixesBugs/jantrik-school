import { Injectable } from '@nestjs/common';
import { dateToDb, todayIn } from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { RequestContext } from '../../common/request-context.js';
import { Db } from '../../tenancy/db.service.js';
import { lockStudentFees, lockTenantFees } from '../fee-locks.js';
import { FeeOnlineHooks } from '../fee-online-hooks.js';
import { FeeDuesService } from './fee-dues.service.js';

/** A one-off charge's state, for the module that asked for it. */
export interface FeeChargeState {
  dueId: string;
  amountPaisa: number;
  /** What is still owed on the principal (0 once paid, waived or cancelled). */
  owedPaisa: number;
  paidPaisa: number;
  cancelled: boolean;
}

/** A one-off charge's period key: `DOC:<the asking row's id>` (fee_dues_period_key CHECK). */
export const chargePeriodKey = (prefix: 'DOC', id: string): string => `${prefix}:${id}`;

/**
 * One-off charges another module asks the fees module for (workload item 2, DR-B: a TC or
 * testimonial request's fee; docs/fees.md → One-off charges). The due is an ordinary fee due of
 * the current academic year: due today, no fine, paid, voided and receipted like any other, and
 * left alone by the ledger's generation and recalculation (its period is never planned). Callers
 * hold the student's row lock first; these take the fee locks (the tenant's shared, then the
 * student's) as a payment does.
 */
@Injectable()
export class FeeChargesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly dues: FeeDuesService,
    private readonly online: FeeOnlineHooks,
  ) {}

  /** Whether the institute has the FEES module on (no FEES: nothing is charged). */
  async feesOn(): Promise<boolean> {
    const row = await this.db.tx.tenantModule.findFirst({
      where: { moduleKey: 'FEES', enabled: true },
      select: { id: true },
    });
    return row !== null;
  }

  /** The fee locks a payment takes, held until the caller's transaction ends. */
  async lock(studentId: string): Promise<void> {
    await lockTenantFees(this.db.tx, 'shared');
    await lockStudentFees(this.db.tx, studentId);
  }

  /**
   * The heads a one-off charge may use: active, kind OTHER, for every student (never a boarding
   * or meal head, whose dues follow a seat or a plan: review of #124).
   */
  async heads(): Promise<{ id: string; nameBn: string; nameEn: string }[]> {
    return this.db.tx.feeHead.findMany({
      where: { kind: 'OTHER', isActive: true, audience: 'ALL' },
      orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }],
      select: { id: true, nameBn: true, nameEn: true },
    });
  }

  /** Charges the student once; the due's id. 409 NO_CURRENT_YEAR, 422 HEAD_NOT_USABLE. */
  async chargeOnce(input: {
    studentId: string;
    feeHeadId: string;
    amountPaisa: number;
    periodKey: string;
  }): Promise<string> {
    const tx = this.db.tx;
    await this.lock(input.studentId);
    const [tenant, year, head] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { timezone: true } }),
      tx.academicYear.findFirst({ where: { isCurrent: true }, select: { id: true } }),
      tx.feeHead.findFirst({
        where: { id: input.feeHeadId, kind: 'OTHER', isActive: true, audience: 'ALL' },
        select: { id: true },
      }),
    ]);
    if (!year) throw apiError(409, 'NO_CURRENT_YEAR', 'No current academic year to charge in');
    if (!head) throw apiError(422, 'HEAD_NOT_USABLE', 'The fee head is not an active OTHER head');
    const today = dateToDb(todayIn(tenant.timezone));
    const due = await tx.feeDue.create({
      data: {
        tenantId: this.context.requireTenantId(),
        studentId: input.studentId,
        feeHeadId: head.id,
        academicYearId: year.id,
        periodKey: input.periodKey,
        periodStart: today,
        dueDate: today,
        amountPaisa: input.amountPaisa,
        fineType: 'NONE',
        fineAmountPaisa: 0,
        fineCapPaisa: null,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'fee_due',
      entityId: due.id,
      action: 'CREATE',
      newValues: {
        studentId: input.studentId,
        feeHeadId: head.id,
        periodKey: input.periodKey,
        amountPaisa: input.amountPaisa,
        oneOff: true,
      },
    });
    return due.id;
  }

  /**
   * Cancels an unpaid charge (409 DUE_PAID once anything was paid; a cancelled one: nothing). 409
   * PAYMENT_PENDING while an online payment or a bKash/Nagad submission names it (review of #124:
   * the gateway would settle onto a cancelled due). The caller holds the student's fee locks.
   */
  async cancel(dueId: string, reason: string): Promise<void> {
    const tx = this.db.tx;
    const due = await tx.feeDue.findUnique({
      where: { id: dueId },
      select: { status: true, studentId: true },
    });
    if (!due || due.status === 'CANCELLED') return;
    const [online, submitted] = await Promise.all([
      this.online.pendingDueIds(due.studentId),
      tx.feeMobileSubmissionDue.count({
        where: { dueId, submission: { status: 'PENDING' } },
      }),
    ]);
    if (online.has(dueId) || submitted > 0) {
      throw apiError(409, 'PAYMENT_PENDING', 'A payment of this fee is still being checked');
    }
    await this.dues.cancelDue(dueId, reason);
  }

  async states(dueIds: string[]): Promise<Map<string, FeeChargeState>> {
    if (dueIds.length === 0) return new Map();
    const rows = await this.db.tx.feeDue.findMany({
      where: { id: { in: dueIds } },
      select: {
        id: true,
        amountPaisa: true,
        concessionPaisa: true,
        paidPrincipalPaisa: true,
        status: true,
      },
    });
    return new Map(
      rows.map((d) => {
        const cancelled = d.status === 'CANCELLED';
        const owed = Math.max(0, d.amountPaisa - d.concessionPaisa - d.paidPrincipalPaisa);
        return [
          d.id,
          {
            dueId: d.id,
            amountPaisa: d.amountPaisa,
            owedPaisa: cancelled ? 0 : owed,
            paidPaisa: d.paidPrincipalPaisa,
            cancelled,
          },
        ];
      }),
    );
  }
}
