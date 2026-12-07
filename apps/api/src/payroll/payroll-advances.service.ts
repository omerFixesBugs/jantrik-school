import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  advanceNumber,
  dateFromDb,
  dateToDb,
  monthOf,
  monthStart,
  payslipNumber,
  RECOVERY_LABEL,
  recoveryDue,
  type advanceSchema,
  type MyAdvanceSummary,
  type PayrollAdvanceDetail,
  type PayrollAdvanceView,
  type PayrollRepaymentView,
  type RecoveryInput,
  type repaymentSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AccountsFundsReader } from '../accounts/accounts-funds-reader.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { DonationTrxIds } from '../donations/donation-trx-ids.js';
import { FeeTrxIds } from '../fees/fee-trx-ids.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { PayrollAccess } from './payroll-access.js';
import {
  idempotencyMismatch,
  lockRequest,
  PayrollPayoutsService,
  trxIdRace,
  trxIdUsed,
} from './payroll-payouts.service.js';

type AdvanceRow = Prisma.PayrollAdvanceGetPayload<{
  include: { employee: { select: { userId: true; employeeCode: true } } };
}>;
type RepaymentRow = Prisma.PayrollAdvanceRepaymentGetPayload<object>;
type Names = Map<string, { name: string; nameBn: string | null }>;

/** What an advance has recovered and paid out (live rows only). */
interface Sums {
  lines: number;
  repaid: number;
  paidOut: number;
}

const notActive = () =>
  apiError(409, 'ADVANCE_NOT_ACTIVE', 'This advance is settled or void; nothing more is recovered');

function repaymentView(r: RepaymentRow, names: Names, replayed = false): PayrollRepaymentView {
  return {
    id: r.id,
    amountPaisa: r.amountPaisa,
    method: r.method,
    reference: r.reference,
    paidOn: dateFromDb(r.paidOn),
    status: r.status,
    recordedBy: names.get(r.recordedById)?.name ?? null,
    voidedAt: r.voidedAt?.toISOString() ?? null,
    voidReason: r.voidReason,
    createdAt: r.createdAt.toISOString(),
    ...(replayed ? { replayed: true } : {}),
  };
}

/**
 * Advances and loans (build program item 4b, PY-20, docs/payroll.md → Advances and loans):
 * interest-free, fixed instalments; given by the OWNER or an ADMIN with their payout (an opening
 * balance has none); recovered on MONTHLY drafts (the smaller of the instalment and what is left,
 * then capped by the net), repaid in cash; SETTLED exactly when recovered, and back to ACTIVE when
 * a payslip or a repayment is voided. The database holds the same (`payroll_advance_check`).
 *
 * Locks: the advance's row FOR NO KEY UPDATE before its recovered total is read.
 */
@Injectable()
export class PayrollAdvancesService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: PayrollAccess,
    private readonly payouts: PayrollPayoutsService,
    private readonly fees: FeeTrxIds,
    private readonly donations: DonationTrxIds,
    private readonly funds: AccountsFundsReader,
  ) {}

  private async lock(id: string): Promise<AdvanceRow> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM public.payroll_advances WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (rows.length !== 1) throw new NotFoundException('Advance not found');
    return this.db.tx.payrollAdvance.findFirstOrThrow({
      where: { id },
      include: { employee: { select: { userId: true, employeeCode: true } } },
    });
  }

  /** Recovery lines of issued payslips, live repayments and live payouts, by advance. */
  async sums(ids: string[]): Promise<Map<string, Sums>> {
    const out = new Map<string, Sums>(ids.map((id) => [id, { lines: 0, repaid: 0, paidOut: 0 }]));
    if (ids.length === 0) return out;
    const lines = await this.db.tx.payrollPayslipLine.groupBy({
      by: ['advanceId'],
      where: { advanceId: { in: ids }, payslip: { status: 'ISSUED' } },
      _sum: { amountPaisa: true },
    });
    const repaid = await this.db.tx.payrollAdvanceRepayment.groupBy({
      by: ['advanceId'],
      where: { advanceId: { in: ids }, status: 'ACTIVE' },
      _sum: { amountPaisa: true },
    });
    const paid = await this.db.tx.payrollPayout.groupBy({
      by: ['advanceId'],
      where: { advanceId: { in: ids }, status: 'ACTIVE' },
      _sum: { amountPaisa: true },
    });
    for (const l of lines) out.get(l.advanceId!)!.lines = l._sum.amountPaisa ?? 0;
    for (const r of repaid) out.get(r.advanceId)!.repaid = r._sum.amountPaisa ?? 0;
    for (const p of paid) out.get(p.advanceId!)!.paidOut = p._sum.amountPaisa ?? 0;
    return out;
  }

  private recoveredOf(a: { openingRecoveredPaisa: number }, s: Sums): number {
    return a.openingRecoveredPaisa + s.lines + s.repaid;
  }

  private viewOf(a: AdvanceRow, s: Sums, names: Names): PayrollAdvanceView {
    const n = names.get(a.employee.userId);
    const recovered = this.recoveredOf(a, s);
    return {
      id: a.id,
      number: advanceNumber(a.year, a.number),
      employeeId: a.employeeId,
      employeeCode: a.employee.employeeCode,
      name: n?.name ?? '',
      nameBn: n?.nameBn ?? null,
      kind: a.kind,
      amountPaisa: a.amountPaisa,
      instalmentPaisa: a.instalmentPaisa,
      firstMonth: monthOf(dateFromDb(a.firstPeriod)),
      givenOn: dateFromDb(a.givenOn),
      opening: a.opening,
      openingRecoveredPaisa: a.openingRecoveredPaisa,
      recoveredPaisa: recovered,
      leftPaisa: a.status === 'VOID' ? 0 : a.amountPaisa - recovered,
      paidOutPaisa: s.paidOut,
      reason: a.reason,
      status: a.status,
      settledAt: a.settledAt?.toISOString() ?? null,
      voidedAt: a.voidedAt?.toISOString() ?? null,
      voidReason: a.voidReason,
      createdAt: a.createdAt.toISOString(),
    };
  }

  async list(): Promise<PayrollAdvanceView[]> {
    const rows = await this.db.tx.payrollAdvance.findMany({
      include: { employee: { select: { userId: true, employeeCode: true } } },
      orderBy: [{ year: 'desc' }, { number: 'desc' }],
      take: 1_000,
    });
    const sums = await this.sums(rows.map((r) => r.id));
    const names = await staffNames(
      this.db.tx,
      rows.map((r) => r.employee.userId),
    );
    return rows.map((r) => this.viewOf(r, sums.get(r.id)!, names));
  }

  async detail(id: string, replayed = false): Promise<PayrollAdvanceDetail> {
    const a = await this.db.tx.payrollAdvance.findFirst({
      where: { id },
      include: { employee: { select: { userId: true, employeeCode: true } } },
    });
    if (!a) throw new NotFoundException('Advance not found');
    const sums = await this.sums([id]);
    const repayments = await this.db.tx.payrollAdvanceRepayment.findMany({
      where: { advanceId: id },
      orderBy: { createdAt: 'asc' },
    });
    const lines = await this.db.tx.payrollPayslipLine.findMany({
      where: { advanceId: id, payslip: { status: { in: ['ISSUED', 'VOID'] } } },
      include: { payslip: true },
      orderBy: { payslip: { period: 'asc' } },
    });
    const payoutRows = await this.db.tx.payrollPayout.findMany({
      where: { advanceId: id },
      include: {
        employee: { select: { userId: true, employeeCode: true } },
        payslip: { select: { year: true, number: true, period: true } },
        advance: { select: { year: true, number: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const names = await staffNames(this.db.tx, [
      a.employee.userId,
      ...repayments.map((r) => r.recordedById),
    ]);
    return {
      ...this.viewOf(a, sums.get(id)!, names),
      ...(replayed ? { replayed: true } : {}),
      recoveries: lines.map((l) => ({
        payslipId: l.payslipId,
        number:
          l.payslip.year !== null && l.payslip.number !== null
            ? payslipNumber(l.payslip.year, l.payslip.number)
            : null,
        month: monthOf(dateFromDb(l.payslip.period)),
        amountPaisa: l.amountPaisa,
        status: l.payslip.status,
      })),
      repayments: repayments.map((r) => repaymentView(r, names)),
      payouts: await this.payouts.views(payoutRows),
      canManage: await this.access.manages(),
    };
  }

  /**
   * Give an advance or a loan (OWNER, ADMIN; never to oneself: PY-5): numbered from the ADVANCE
   * counter, with its payout in the same transaction (an opening balance has none). A retry with
   * the same `clientRequestId`, opening balance or not, returns the advance given when every field
   * and the person match (MD-29), and waits for a first one still in flight (review round 1 of
   * #82). An opening balance is the owner's or an admin's until the institute's first approved
   * monthly run, the owner's alone after it; nobody with a leaving date is given one.
   */
  async give(input: z.output<typeof advanceSchema>): Promise<PayrollAdvanceDetail> {
    await lockRequest(this.db, input.clientRequestId);
    const previous = await this.db.tx.payrollAdvance.findFirst({
      where: { clientRequestId: input.clientRequestId },
      include: { payouts: { where: { clientRequestId: input.clientRequestId } } },
    });
    if (previous) {
      const payout = previous.payouts[0] ?? null;
      const same =
        previous.employeeId === input.employeeId &&
        previous.kind === input.kind &&
        previous.amountPaisa === input.amountPaisa &&
        previous.instalmentPaisa === input.instalmentPaisa &&
        monthOf(dateFromDb(previous.firstPeriod)) === input.firstMonth &&
        dateFromDb(previous.givenOn) === input.givenOn &&
        previous.opening === input.opening &&
        previous.openingRecoveredPaisa === input.openingRecoveredPaisa &&
        previous.reason === input.reason &&
        previous.createdById === this.access.me() &&
        (input.opening
          ? payout === null
          : payout !== null &&
            payout.method === input.method &&
            payout.reference === input.reference);
      if (!same) throw idempotencyMismatch('advance');
      return this.detail(previous.id, true);
    }
    const usedByPayout = await this.db.tx.payrollPayout.findFirst({
      where: { clientRequestId: input.clientRequestId },
      select: { id: true },
    });
    if (usedByPayout) throw idempotencyMismatch('advance');
    const employee = await this.db.tx.payrollEmployee.findFirst({
      where: { id: input.employeeId },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    await this.access.refuseOwn(employee.userId);
    if (employee.leftOn !== null) {
      throw apiError(409, 'EMPLOYEE_LEFT', 'This person has a leaving date; nothing is given');
    }
    // 4c: given from the person's fund, which must pay salaries now (review round 1 of #84).
    if (employee.payingFundId) {
      const because = await this.funds.salaryFundProblem(employee.payingFundId);
      if (because) {
        throw apiError(
          409,
          'ADVANCE_FUND_CANNOT_PAY',
          'This person’s fund cannot pay salaries now; change their fund first (or let the fund pay salaries)',
          { fundId: employee.payingFundId, because },
        );
      }
    }
    // An opening balance queues with approvals (the approvals' lock, shared: an approval in flight
    // commits first and the read below sees it; the database's guard does the same; review round
    // 2 of #82).
    if (input.opening) {
      await this.db.tx
        .$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('payroll-approve:' || app_current_tenant_id()::text, 0))`;
    }
    if (input.opening && !(await this.access.isOwner())) {
      const live = await this.db.tx.payrollRun.findFirst({
        where: { kind: 'MONTHLY', status: 'APPROVED' },
        select: { id: true },
      });
      if (live) {
        throw apiError(
          403,
          'OPENING_OWNER_ONLY',
          'After the first approved monthly run, only the owner records an opening balance',
        );
      }
    }
    const today = await this.access.today();
    if (input.givenOn > today)
      throw apiError(422, 'PAID_ON_FUTURE', 'An advance is given today or earlier');
    if (!input.opening) {
      await this.payouts.checkDay(input.givenOn);
      if (input.firstMonth < monthOf(input.givenOn))
        throw apiError(
          422,
          'FIRST_MONTH_EARLY',
          'Recovery starts in the month it was given or later',
        );
    }
    const year = Number(today.slice(0, 4));
    const [row] = await this.db.tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO public.payroll_number_counters (id, tenant_id, series, year, next_value, updated_at)
      VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), 'ADVANCE', ${year}, 2, now())
      ON CONFLICT (tenant_id, series, year)
        DO UPDATE SET next_value = payroll_number_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    const a = await this.db.tx.payrollAdvance.create({
      data: {
        tenantId: employee.tenantId,
        employeeId: employee.id,
        kind: input.kind,
        year,
        number: row!.seq,
        amountPaisa: input.amountPaisa,
        instalmentPaisa: input.instalmentPaisa,
        firstPeriod: dateToDb(monthStart(input.firstMonth)),
        givenOn: dateToDb(input.givenOn),
        opening: input.opening,
        openingRecoveredPaisa: input.openingRecoveredPaisa,
        reason: input.reason,
        clientRequestId: input.clientRequestId,
        // 4c: given from the person's paying fund (its payout and repayments post there).
        fundId: employee.payingFundId,
        createdById: this.access.me(),
      },
    });
    await this.audit.record({
      entity: 'payroll_advance',
      entityId: a.id,
      action: 'CREATE',
      newValues: {
        number: advanceNumber(year, a.number),
        employeeId: employee.id,
        kind: input.kind,
        amountPaisa: input.amountPaisa,
        instalmentPaisa: input.instalmentPaisa,
        firstMonth: input.firstMonth,
        givenOn: input.givenOn,
        opening: input.opening,
        openingRecoveredPaisa: input.openingRecoveredPaisa,
        reason: input.reason,
      },
    });
    if (!input.opening) {
      await this.payouts.insert({
        employee,
        advanceId: a.id,
        amountPaisa: input.amountPaisa,
        method: input.method!,
        reference: input.reference,
        paidOn: input.givenOn,
        clientRequestId: input.clientRequestId,
      });
    }
    return this.detail(a.id);
  }

  /**
   * A cash, bank or wallet repayment (ACCOUNTANT too), never above what is left. A retry (every
   * field and the same person) returns the repayment recorded. A bKash or Nagad TrxID is one
   * transfer: refused when a live repayment or payout has it, or the fees or donations module
   * counts it (their services, under the fees module's per-TrxID lock, which `checkTrxId` takes:
   * MD-26; review rounds 1 and 2 of #82). Never dated before the advance was given (review round
   * 2 of #82).
   */
  async repay(
    advanceId: string,
    input: z.output<typeof repaymentSchema>,
  ): Promise<PayrollRepaymentView> {
    await lockRequest(this.db, input.clientRequestId);
    const previous = await this.db.tx.payrollAdvanceRepayment.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      if (
        previous.advanceId !== advanceId ||
        previous.amountPaisa !== input.amountPaisa ||
        previous.method !== input.method ||
        previous.reference !== input.reference ||
        dateFromDb(previous.paidOn) !== input.paidOn ||
        previous.recordedById !== this.access.me()
      ) {
        throw idempotencyMismatch('repayment');
      }
      const names = await staffNames(this.db.tx, [previous.recordedById]);
      return repaymentView(previous, names, true);
    }
    const a = await this.lock(advanceId);
    await this.access.refuseOwn(a.employee.userId);
    if (a.status !== 'ACTIVE') throw notActive();
    await this.payouts.checkDay(input.paidOn);
    const givenOn = dateFromDb(a.givenOn);
    if (input.paidOn < givenOn) {
      throw apiError(422, 'REPAID_BEFORE_GIVEN', 'A repayment is dated on or after the advance', {
        givenOn,
      });
    }
    if ((input.method === 'BKASH' || input.method === 'NAGAD') && input.reference !== null) {
      // The per-TrxID lock first (in checkTrxId), then every reader under it.
      await this.payouts.checkTrxId(input.method, input.reference);
      if (
        (await this.fees.inUse(input.method, input.reference)) ||
        (await this.donations.inUse(input.method, input.reference))
      ) {
        throw trxIdUsed();
      }
    }
    const left = a.amountPaisa - this.recoveredOf(a, (await this.sums([a.id])).get(a.id)!);
    if (input.amountPaisa > left) {
      throw apiError(422, 'REPAYMENT_TOO_MUCH', 'More than is left on this advance', {
        leftPaisa: left,
      });
    }
    let r: RepaymentRow;
    try {
      r = await this.db.tx.payrollAdvanceRepayment.create({
        data: {
          tenantId: a.tenantId,
          advanceId: a.id,
          employeeId: a.employeeId,
          amountPaisa: input.amountPaisa,
          method: input.method,
          reference: input.reference,
          paidOn: dateToDb(input.paidOn),
          clientRequestId: input.clientRequestId,
          recordedById: this.access.me(),
        },
      });
    } catch (error) {
      if (trxIdRace(error)) throw trxIdUsed();
      throw error;
    }
    await this.audit.record({
      entity: 'payroll_advance_repayment',
      entityId: r.id,
      action: 'CREATE',
      newValues: {
        advanceId: a.id,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference: input.reference,
        paidOn: input.paidOn,
      },
    });
    await this.sync([a.id]);
    return repaymentView(r, await staffNames(this.db.tx, [r.recordedById]));
  }

  /** OWNER or ADMIN, with a reason: the advance is ACTIVE again if it was settled. */
  async voidRepayment(id: string, reason: string): Promise<PayrollAdvanceDetail> {
    const found = await this.db.tx.payrollAdvanceRepayment.findFirst({
      where: { id },
      select: { advanceId: true },
    });
    if (!found) throw new NotFoundException('Repayment not found');
    const a = await this.lock(found.advanceId);
    const r = await this.db.tx.payrollAdvanceRepayment.findFirstOrThrow({ where: { id } });
    if (r.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This repayment is void already');
    await this.access.refuseOwn(a.employee.userId);
    await this.db.tx.payrollAdvanceRepayment.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.access.now(),
        voidedById: this.access.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'payroll_advance_repayment',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason, amountPaisa: r.amountPaisa },
    });
    await this.sync([a.id]);
    return this.detail(a.id);
  }

  /**
   * OWNER or ADMIN, with a reason: only an advance with nothing recovered in Jantrik (no recovery
   * on an issued payslip, no live repayment); its payout is voided with it.
   */
  async voidAdvance(id: string, reason: string): Promise<PayrollAdvanceDetail> {
    const a = await this.lock(id);
    if (a.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This advance is void already');
    await this.access.refuseOwn(a.employee.userId);
    const s = (await this.sums([id])).get(id)!;
    if (s.lines + s.repaid > 0) {
      throw apiError(
        409,
        'ADVANCE_RECOVERED',
        'Part of this advance was recovered; void those first',
      );
    }
    const payouts = await this.db.tx.payrollPayout.findMany({
      where: { advanceId: id, status: 'ACTIVE' },
    });
    for (const p of payouts) await this.payouts.voidRow(p.id, reason, p.amountPaisa);
    await this.db.tx.payrollAdvance.update({
      where: { id },
      data: {
        status: 'VOID',
        settledAt: null,
        voidedAt: this.access.now(),
        voidedById: this.access.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'payroll_advance',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: a.status },
      newValues: { status: 'VOID', reason },
    });
    return this.detail(id);
  }

  // ─────────────────────────── With the pay runs ───────────────────────────

  /**
   * The recoveries a MONTHLY draft of `month` adds per person (PY-20): each ACTIVE advance whose
   * first month has come, oldest first, the smaller of its instalment and what is left (other
   * drafts' lines count as not recovered). The engine caps them by the net.
   */
  async recoveriesFor(employeeIds: string[], month: string): Promise<Map<string, RecoveryInput[]>> {
    const out = new Map<string, RecoveryInput[]>();
    const advances = await this.db.tx.payrollAdvance.findMany({
      where: {
        employeeId: { in: employeeIds },
        status: 'ACTIVE',
        firstPeriod: { lte: dateToDb(monthStart(month)) },
      },
      orderBy: [{ year: 'asc' }, { number: 'asc' }],
    });
    if (advances.length === 0) return out;
    const component = await this.db.tx.payrollComponent.findFirst({
      where: { systemKey: 'ADVANCE_RECOVERY' },
    });
    const sums = await this.sums(advances.map((a) => a.id));
    for (const a of advances) {
      const wanted = recoveryDue(
        {
          amountPaisa: a.amountPaisa,
          instalmentPaisa: a.instalmentPaisa,
          firstMonth: monthOf(dateFromDb(a.firstPeriod)),
          recoveredPaisa: this.recoveredOf(a, sums.get(a.id)!),
        },
        month,
      );
      if (wanted <= 0) continue;
      out.set(a.employeeId, [
        ...(out.get(a.employeeId) ?? []),
        {
          advanceId: a.id,
          componentId: component?.id ?? null,
          labelBn: component?.nameBn ?? RECOVERY_LABEL.labelBn,
          labelEn: component?.nameEn ?? RECOVERY_LABEL.labelEn,
          wantedPaisa: wanted,
        },
      ]);
    }
    return out;
  }

  /**
   * Before approval: each recovery on the payslips to issue is of a live advance and fits what is
   * left of it now (a repayment or a void since the draft was computed: 409, compute again).
   */
  async checkRecoveries(lines: { advanceId: string | null; amountPaisa: number }[]): Promise<void> {
    const wanted = new Map<string, number>();
    for (const l of lines) {
      if (l.advanceId) wanted.set(l.advanceId, (wanted.get(l.advanceId) ?? 0) + l.amountPaisa);
    }
    if (wanted.size === 0) return;
    const ids = [...wanted.keys()].sort();
    for (const id of ids) await this.lock(id);
    const advances = await this.db.tx.payrollAdvance.findMany({ where: { id: { in: ids } } });
    const sums = await this.sums(ids);
    for (const a of advances) {
      const left = a.amountPaisa - this.recoveredOf(a, sums.get(a.id)!);
      if (a.status !== 'ACTIVE' || wanted.get(a.id)! > left) {
        throw apiError(
          409,
          'RECOVERY_CHANGED',
          'An advance changed since this run was computed; compute it again',
          { advanceId: a.id },
        );
      }
    }
  }

  /** SETTLED exactly when recovered: after an approval, a payslip's void, a repayment or its void. */
  async sync(ids: (string | null)[]): Promise<void> {
    const unique = [...new Set(ids.filter((x): x is string => x !== null))].sort();
    for (const id of unique) {
      const a = await this.lock(id);
      if (a.status === 'VOID') continue;
      const recovered = this.recoveredOf(a, (await this.sums([id])).get(id)!);
      const settled = recovered === a.amountPaisa;
      if (settled === (a.status === 'SETTLED')) continue;
      await this.db.tx.payrollAdvance.update({
        where: { id },
        data: settled
          ? { status: 'SETTLED', settledAt: this.access.now() }
          : { status: 'ACTIVE', settledAt: null },
      });
      await this.audit.record({
        entity: 'payroll_advance',
        entityId: id,
        action: 'UPDATE',
        oldValues: { status: a.status },
        newValues: { status: settled ? 'SETTLED' : 'ACTIVE', recoveredPaisa: recovered },
      });
    }
  }

  /** The caller's own advances and loans (not void): the balance only (PY-20). */
  async mine(): Promise<MyAdvanceSummary[]> {
    const e = await this.db.tx.payrollEmployee.findFirst({ where: { userId: this.access.me() } });
    if (!e) return [];
    const rows = await this.db.tx.payrollAdvance.findMany({
      where: { employeeId: e.id, status: { not: 'VOID' } },
      orderBy: [{ year: 'desc' }, { number: 'desc' }],
    });
    const sums = await this.sums(rows.map((r) => r.id));
    return rows.map((a) => {
      const recovered = this.recoveredOf(a, sums.get(a.id)!);
      return {
        id: a.id,
        number: advanceNumber(a.year, a.number),
        kind: a.kind,
        amountPaisa: a.amountPaisa,
        instalmentPaisa: a.instalmentPaisa,
        recoveredPaisa: recovered,
        leftPaisa: a.amountPaisa - recovered,
        status: a.status,
      };
    });
  }
}
