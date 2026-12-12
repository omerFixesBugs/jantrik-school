import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  advanceNumber,
  bankAdviceCsv,
  dateFromDb,
  dateToDb,
  isPaidState,
  localWallet,
  maskAccount,
  monthOf,
  paidOnProblem,
  PAYOUT_LIST_ROWS,
  PAYROLL_PAYOUT_METHODS,
  payState,
  payslipNumber,
  walletListCsv,
  type IsoDate,
  type PayrollBankAdviceView,
  type PayrollPayManyResult,
  type PayrollPayoutListView,
  type PayrollPayoutMethod,
  type PayrollPayoutView,
  type PayrollRunPaymentsView,
  type PayrollRunSummary,
  type PayrollWalletListView,
  type payManySchema,
  type payoutSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { FeeTrxIds } from '../fees/fee-trx-ids.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { PayrollAccess } from './payroll-access.js';

const payoutInclude = {
  employee: { select: { userId: true, employeeCode: true } },
  payslip: { select: { year: true, number: true, period: true } },
  advance: { select: { year: true, number: true } },
} as const;
export type PayoutRow = Prisma.PayrollPayoutGetPayload<{ include: typeof payoutInclude }>;
type EmployeeRow = Prisma.PayrollEmployeeGetPayload<object>;
type Names = Map<string, { name: string; nameBn: string | null }>;

/** The longest payout list asked at once (a year). */
const MAX_LIST_DAYS = 366;

const notApproved = () =>
  apiError(409, 'NOT_APPROVED', 'Only an approved run has payouts and lists');

export const idempotencyMismatch = (what: string) =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', `This request id was used for another ${what}`);

/**
 * A retried request (its `clientRequestId` or `batchId`) waits here for the first one, then sees
 * what it recorded and replays it: a double click is one payout, never a 409 or a 500 (review
 * round 1 of #82). Held to the end of the transaction.
 */
export async function lockRequest(db: Db, id: string): Promise<void> {
  await db.tx
    .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('payroll-request:' || app_current_tenant_id()::text || ':' || ${id}, 0))`;
}

/** The TrxID's partial unique indexes, on live bKash and Nagad payouts and repayments. */
const TRXID_INDEXES = ['payroll_payouts_trxid', 'payroll_advance_repayments_trxid'] as const;

/**
 * The TrxID's unique index (on payouts or repayments) settled a race: 409 TRXID_USED. Matched on
 * the index's name, whole: Prisma 7 with the pg adapter names the index (`constraint: { index }`
 * and the message), never its columns (review round 2 of #82, measured).
 */
export function trxIdRace(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  const said = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
  return TRXID_INDEXES.some((name) => new RegExp(`\\b${name}\\b`).test(said));
}

export const trxIdUsed = (extra?: Record<string, unknown>) =>
  apiError(409, 'TRXID_USED', 'This TrxID is on another payout or repayment', extra);

/** The account paid to, as printed and audited: its last 4 characters (PY-6). */
export function accountMaskFor(e: EmployeeRow, method: PayrollPayoutMethod): string | null {
  if (method === 'BANK') return maskAccount(e.bankAccountNo);
  if (method === 'BKASH' || method === 'NAGAD') return maskAccount(e.walletNo);
  return null;
}

export function payoutViewOf(r: PayoutRow, names: Names): PayrollPayoutView {
  const n = names.get(r.employee.userId);
  return {
    id: r.id,
    employeeId: r.employeeId,
    employeeCode: r.employee.employeeCode,
    name: n?.name ?? '',
    nameBn: n?.nameBn ?? null,
    payslipId: r.payslipId,
    payslipNumber:
      r.payslip && r.payslip.year !== null && r.payslip.number !== null
        ? payslipNumber(r.payslip.year, r.payslip.number)
        : null,
    month: r.payslip ? monthOf(dateFromDb(r.payslip.period)) : null,
    advanceId: r.advanceId,
    advanceNumber: r.advance ? advanceNumber(r.advance.year, r.advance.number) : null,
    amountPaisa: r.amountPaisa,
    method: r.method,
    reference: r.reference,
    paidOn: dateFromDb(r.paidOn),
    accountMasked: r.accountMasked,
    batchId: r.batchId,
    recordedById: r.recordedById,
    recordedBy: names.get(r.recordedById)?.name ?? null,
    status: r.status,
    voidedAt: r.voidedAt?.toISOString() ?? null,
    voidReason: r.voidReason,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * Payouts (build program item 4b, docs/payroll.md → Payouts): recorded only, after the money
 * moved outside Jantrik; nothing here sends anything anywhere (the code scan holds). A payslip is
 * paid in parts up to its net; a retry with the same `clientRequestId` (or `batchId`) returns what
 * was recorded; bKash and Nagad TrxIDs are unique among live payouts; voids by OWNER or ADMIN.
 *
 * Locks: the payslip's row FOR NO KEY UPDATE before its payouts are summed (two payouts at once
 * queue there; the database checks the same at commit).
 */
@Injectable()
export class PayrollPayoutsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: PayrollAccess,
    private readonly fees: FeeTrxIds,
  ) {}

  async views(rows: PayoutRow[]): Promise<PayrollPayoutView[]> {
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.employee.userId, r.recordedById])),
    ]);
    return rows.map((r) => payoutViewOf(r, names));
  }

  async view(id: string, replayed = false): Promise<PayrollPayoutView> {
    const row = await this.db.tx.payrollPayout.findFirstOrThrow({
      where: { id },
      include: payoutInclude,
    });
    const [v] = await this.views([row]);
    return replayed ? { ...v!, replayed: true } : v!;
  }

  /**
   * PY-18: never after today, at most 31 days back (the institute's today); a payslip's payout
   * never before its run was approved (`approvedAt`, review round 1 of #82).
   */
  async checkDay(paidOn: IsoDate, approvedAt?: Date | null): Promise<void> {
    const approvedOn = approvedAt ? await this.access.dayOf(approvedAt) : undefined;
    const problem = paidOnProblem(await this.access.today(), paidOn, approvedOn);
    if (problem === 'FUTURE')
      throw apiError(422, 'PAID_ON_FUTURE', 'A payment is dated today or earlier');
    if (problem === 'TOO_OLD')
      throw apiError(422, 'PAID_ON_TOO_OLD', 'A payment is dated at most 31 days back');
    if (problem === 'BEFORE_APPROVAL')
      throw apiError(422, 'PAID_BEFORE_APPROVAL', 'A payout is dated on or after its approval', {
        approvedOn,
      });
  }

  /**
   * A bKash or Nagad TrxID on a live payout or a live repayment (one transfer is one payment,
   * whichever way it went): 409 with the row's id. Read under the fees module's per-TrxID lock
   * (FeeTrxIds.lock, held to the end of the transaction), so every payroll writer of a TrxID, a
   * payout or a repayment, queues there and sees what the one before committed (review round 2 of
   * #82); the unique indexes still settle a race within each table.
   */
  async checkTrxId(method: PayrollPayoutMethod, reference: string | null): Promise<void> {
    if ((method !== 'BKASH' && method !== 'NAGAD') || reference === null) return;
    await this.fees.lock(method, reference);
    const used = await this.db.tx.payrollPayout.findFirst({
      where: { method, reference, status: 'ACTIVE' },
      select: { id: true },
    });
    if (used) throw trxIdUsed({ payoutId: used.id });
    const repaid = await this.db.tx.payrollAdvanceRepayment.findFirst({
      where: { method, reference, status: 'ACTIVE' },
      select: { id: true },
    });
    if (repaid) throw trxIdUsed({ repaymentId: repaid.id });
  }

  /** Live payouts by payslip. */
  async paidBy(payslipIds: string[]): Promise<Map<string, number>> {
    const sums = await this.db.tx.payrollPayout.groupBy({
      by: ['payslipId'],
      where: { payslipId: { in: payslipIds }, status: 'ACTIVE' },
      _sum: { amountPaisa: true },
    });
    return new Map(sums.map((x) => [x.payslipId!, x._sum.amountPaisa ?? 0]));
  }

  /**
   * One payout row (a payslip's or an advance's), audited with the account masked. The TrxID's
   * partial unique index settles a race between two requests (409 TRXID_USED).
   */
  async insert(input: {
    employee: EmployeeRow;
    payslipId?: string;
    advanceId?: string;
    amountPaisa: number;
    method: PayrollPayoutMethod;
    reference: string | null;
    paidOn: IsoDate;
    clientRequestId: string;
    batchId?: string;
  }): Promise<string> {
    await this.checkTrxId(input.method, input.reference);
    const accountMasked = accountMaskFor(input.employee, input.method);
    let id: string;
    try {
      id = (
        await this.db.tx.payrollPayout.create({
          data: {
            tenantId: input.employee.tenantId,
            employeeId: input.employee.id,
            payslipId: input.payslipId ?? null,
            advanceId: input.advanceId ?? null,
            amountPaisa: input.amountPaisa,
            method: input.method,
            reference: input.reference,
            paidOn: dateToDb(input.paidOn),
            accountMasked,
            clientRequestId: input.clientRequestId,
            batchId: input.batchId ?? null,
            recordedById: this.access.me(),
          },
          select: { id: true },
        })
      ).id;
    } catch (error) {
      if (trxIdRace(error)) throw trxIdUsed();
      throw error;
    }
    await this.audit.record({
      entity: 'payroll_payout',
      entityId: id,
      action: 'CREATE',
      newValues: {
        employeeId: input.employee.id,
        payslipId: input.payslipId ?? null,
        advanceId: input.advanceId ?? null,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference: input.reference,
        paidOn: input.paidOn,
        accountMasked,
        batchId: input.batchId ?? null,
      },
    });
    return id;
  }

  /** The payslip's row locked (FOR NO KEY UPDATE), then read. */
  private async lockPayslips(ids: string[]) {
    const sorted = [...new Set(ids)].sort();
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM public.payroll_payslips
      WHERE id = ANY(${sorted}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    if (rows.length !== sorted.length) throw new NotFoundException('Payslip not found');
    return this.db.tx.payrollPayslip.findMany({
      where: { id: { in: sorted } },
      orderBy: { employeeCode: 'asc' },
    });
  }

  /**
   * PY2: one payout to an issued payslip, at most what is left of its net. A retry (the same
   * `clientRequestId`, every field and the same person: MD-29) returns the payout recorded.
   */
  async record(
    payslipId: string,
    input: z.output<typeof payoutSchema>,
  ): Promise<PayrollPayoutView> {
    await lockRequest(this.db, input.clientRequestId);
    const previous = await this.db.tx.payrollPayout.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      if (
        previous.payslipId !== payslipId ||
        previous.amountPaisa !== input.amountPaisa ||
        previous.method !== input.method ||
        previous.reference !== input.reference ||
        dateFromDb(previous.paidOn) !== input.paidOn ||
        previous.recordedById !== this.access.me()
      ) {
        throw idempotencyMismatch('payout');
      }
      return this.view(previous.id, true);
    }
    const [p] = await this.lockPayslips([payslipId]);
    if (p!.status !== 'ISSUED') throw apiError(409, 'NOT_ISSUED', 'Only an issued payslip is paid');
    const employee = await this.db.tx.payrollEmployee.findFirstOrThrow({
      where: { id: p!.employeeId },
    });
    await this.access.refuseOwn(employee.userId);
    const run = await this.db.tx.payrollRun.findFirstOrThrow({ where: { id: p!.runId } });
    await this.checkDay(input.paidOn, run.approvedAt);
    const left = p!.netPaisa - ((await this.paidBy([payslipId])).get(payslipId) ?? 0);
    if (input.amountPaisa > left) {
      throw apiError(422, 'OVERPAID', 'More than is left to pay on this payslip', {
        leftPaisa: left,
      });
    }
    const id = await this.insert({
      employee,
      payslipId,
      amountPaisa: input.amountPaisa,
      method: input.method,
      reference: input.reference,
      paidOn: input.paidOn,
      clientRequestId: input.clientRequestId,
    });
    return this.view(id);
  }

  private async approvedRun(runId: string) {
    const run = await this.db.tx.payrollRun.findFirst({ where: { id: runId } });
    if (!run) throw new NotFoundException('Run not found');
    if (run.status !== 'APPROVED') throw notApproved();
    return run;
  }

  /**
   * Pay many at once: the chosen payslips of an approved run, each its whole remaining net (the
   * amount the person confirmed, or 409 AMOUNT_CHANGED), one method and day, all or nothing. A
   * retry with the same `batchId` (every field and the same person) returns the same payouts; a
   * double click waits for the first and replays it.
   */
  async payMany(
    runId: string,
    input: z.output<typeof payManySchema>,
  ): Promise<PayrollPayManyResult> {
    const confirmed = new Map(input.payslips.map((x) => [x.payslipId, x.amountPaisa]));
    const ids = [...confirmed.keys()].sort();
    await lockRequest(this.db, input.batchId);
    const previous = await this.db.tx.payrollPayout.findMany({
      where: { batchId: input.batchId },
      include: payoutInclude,
      orderBy: { employee: { employeeCode: 'asc' } },
    });
    if (previous.length > 0) {
      const asked = ids.map((id) => `${id}:${confirmed.get(id)}`).join(',');
      const recorded = previous
        .map((x) => `${x.payslipId}:${x.amountPaisa}`)
        .sort()
        .join(',');
      const same =
        recorded === asked &&
        previous.every(
          (x) =>
            x.method === input.method &&
            x.reference === input.reference &&
            dateFromDb(x.paidOn) === input.paidOn &&
            x.recordedById === this.access.me(),
        );
      if (!same) throw idempotencyMismatch('batch of payouts');
      return { batchId: input.batchId, payouts: await this.views(previous), replayed: true };
    }
    const run = await this.approvedRun(runId);
    const payslips = await this.lockPayslips(ids);
    if (payslips.some((p) => p.runId !== runId)) throw new NotFoundException('Payslip not found');
    const employees = new Map(
      (
        await this.db.tx.payrollEmployee.findMany({
          where: { id: { in: payslips.map((p) => p.employeeId) } },
        })
      ).map((e) => [e.id, e]),
    );
    for (const p of payslips) await this.access.refuseOwn(employees.get(p.employeeId)!.userId);
    await this.checkDay(input.paidOn, run.approvedAt);
    const paid = await this.paidBy(ids);
    for (const p of payslips) {
      if (p.status !== 'ISSUED')
        throw apiError(409, 'NOT_ISSUED', 'Only an issued payslip is paid', { payslipId: p.id });
      const left = p.netPaisa - (paid.get(p.id) ?? 0);
      if (left <= 0)
        throw apiError(409, 'NOTHING_LEFT', 'Nothing is left to pay on a payslip', {
          payslipId: p.id,
        });
      if (left !== confirmed.get(p.id))
        throw apiError(409, 'AMOUNT_CHANGED', 'What is left to pay changed; look again', {
          payslipId: p.id,
          leftPaisa: left,
        });
    }
    const created: string[] = [];
    for (const p of payslips) {
      created.push(
        await this.insert({
          employee: employees.get(p.employeeId)!,
          payslipId: p.id,
          amountPaisa: p.netPaisa - (paid.get(p.id) ?? 0),
          method: input.method,
          reference: input.reference,
          paidOn: input.paidOn,
          clientRequestId: randomUUID(),
          batchId: input.batchId,
        }),
      );
    }
    const rows = await this.db.tx.payrollPayout.findMany({
      where: { id: { in: created } },
      include: payoutInclude,
      orderBy: { employee: { employeeCode: 'asc' } },
    });
    return { batchId: input.batchId, payouts: await this.views(rows), replayed: false };
  }

  /** OWNER or ADMIN, with a reason; a payslip's payout only (an advance's goes with its advance). */
  async voidPayout(id: string, reason: string): Promise<PayrollPayoutView> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM public.payroll_payouts WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw new NotFoundException('Payout not found');
    const p = await this.db.tx.payrollPayout.findFirstOrThrow({
      where: { id },
      include: { employee: true },
    });
    if (p.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This payout is void already');
    if (p.advanceId)
      throw apiError(409, 'ADVANCE_PAYOUT', 'An advance’s payout is voided with the advance');
    await this.access.refuseOwn(p.employee.userId);
    await this.voidRow(id, reason, p.amountPaisa);
    return this.view(id);
  }

  /** The void itself (also for an advance's payout when the advance is voided), audited. */
  async voidRow(id: string, reason: string, amountPaisa: number): Promise<void> {
    await this.db.tx.payrollPayout.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.access.now(),
        voidedById: this.access.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'payroll_payout',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason, amountPaisa },
    });
  }

  // ─────────────────────────── Reading ───────────────────────────

  /** An approved run's payslips with what is paid and left, and their payouts. */
  async runPayments(runId: string): Promise<PayrollRunPaymentsView> {
    const run = await this.db.tx.payrollRun.findFirst({ where: { id: runId } });
    if (!run) throw new NotFoundException('Run not found');
    const payslips = await this.db.tx.payrollPayslip.findMany({
      where: { runId, status: { in: ['ISSUED', 'VOID'] } },
      include: { employee: { select: { userId: true } } },
      orderBy: { employeeCode: 'asc' },
    });
    const ids = payslips.map((p) => p.id);
    const paid = await this.paidBy(ids);
    const payouts = await this.db.tx.payrollPayout.findMany({
      where: { payslipId: { in: ids } },
      include: payoutInclude,
      orderBy: { createdAt: 'asc' },
    });
    const me = this.access.me();
    const isOwner = await this.access.isOwner();
    const rows = payslips.map((p) => {
      const paidPaisa = paid.get(p.id) ?? 0;
      const leftPaisa = p.status === 'ISSUED' ? p.netPaisa - paidPaisa : 0;
      return {
        payslipId: p.id,
        employeeId: p.employeeId,
        employeeCode: p.employeeCode,
        name: p.name,
        nameBn: p.nameBn,
        number: p.year !== null && p.number !== null ? payslipNumber(p.year, p.number) : null,
        status: p.status,
        netPaisa: p.netPaisa,
        paidPaisa,
        leftPaisa,
        state: payState(p.netPaisa, paidPaisa),
        payoutMethod: p.payoutMethod,
        payoutMasked: p.payoutMasked,
        own: p.employee.userId === me && !isOwner,
      };
    });
    const live = rows.filter((r) => r.status === 'ISSUED');
    return {
      runId,
      rows,
      payouts: await this.views(payouts),
      totals: {
        netPaisa: live.reduce((s, r) => s + r.netPaisa, 0),
        paidPaisa: live.reduce((s, r) => s + r.paidPaisa, 0),
        leftPaisa: live.reduce((s, r) => s + r.leftPaisa, 0),
        paid: live.filter((r) => isPaidState(r.state)).length,
        payslips: live.length,
      },
      canVoid: await this.access.manages(),
    };
  }

  /** What is left to pay on an approved run's issued payslips of one payout method. */
  private async leftOf(runId: string, method: PayrollPayoutMethod) {
    const run = await this.approvedRun(runId);
    const payslips = await this.db.tx.payrollPayslip.findMany({
      where: { runId, status: 'ISSUED', payoutMethod: method },
      include: { employee: true },
      orderBy: { employeeCode: 'asc' },
    });
    const paid = await this.paidBy(payslips.map((p) => p.id));
    const net = payslips.reduce((s, p) => s + p.netPaisa, 0);
    // An account changed after the owner approved the run was never on the approval screen's
    // flags: the advice and the lists mark it, to be checked before any money is sent.
    const approvedAt = run.approvedAt;
    const rows = payslips
      .map((p) => ({
        p,
        left: p.netPaisa - (paid.get(p.id) ?? 0),
        accountChanged: Boolean(
          approvedAt && p.employee.accountChangedAt && p.employee.accountChangedAt > approvedAt,
        ),
      }))
      .filter((x) => x.left > 0);
    const summary: PayrollRunSummary = {
      id: run.id,
      kind: run.kind,
      month: monthOf(dateFromDb(run.period)),
      title: run.title,
      status: run.status,
      createdAt: run.createdAt.toISOString(),
      approvedAt: run.approvedAt?.toISOString() ?? null,
      cancelReason: run.cancelReason,
      payslips: payslips.length,
      grossPaisa: payslips.reduce((s, p) => s + p.grossPaisa, 0),
      netPaisa: net,
    };
    return { summary, rows };
  }

  /**
   * The bank advice (PY-19): the run's BANK payslips with what is left to pay, the full account
   * and routing numbers from the employee's record (this page and its CSV only; never audited).
   */
  async bankAdvice(runId: string): Promise<PayrollBankAdviceView> {
    const { summary, rows } = await this.leftOf(runId, 'BANK');
    const out = rows.map(({ p, left, accountChanged }) => ({
      payslipId: p.id,
      employeeCode: p.employeeCode,
      name: p.name,
      nameBn: p.nameBn,
      accountChanged,
      bankName: p.employee.bankName,
      bankBranch: p.employee.bankBranch,
      accountNo: p.employee.bankAccountNo,
      routingNo: p.employee.bankRoutingNo,
      amountPaisa: left,
    }));
    const listed = out.filter((r) => r.accountNo);
    return {
      run: summary,
      rows: listed,
      totalPaisa: listed.reduce((s, r) => s + r.amountPaisa, 0),
      // Review round 1 of #82: on paper the changed accounts are listed apart, with this subtotal,
      // for the owner to see before signing (and still in the total: they are owed).
      changedPaisa: listed.filter((r) => r.accountChanged).reduce((s, r) => s + r.amountPaisa, 0),
      missing: out
        .filter((r) => !r.accountNo)
        .map((r) => ({ employeeCode: r.employeeCode, name: r.name })),
    };
  }

  async bankAdviceCsv(runId: string): Promise<{ filename: string; csv: string }> {
    const a = await this.bankAdvice(runId);
    return { filename: `bank-advice-${a.run.month}.csv`, csv: bankAdviceCsv(a.rows) };
  }

  /** The bKash or Nagad list: sent from the institute's own app or portal, never from Jantrik. */
  async walletList(runId: string, method: 'BKASH' | 'NAGAD'): Promise<PayrollWalletListView> {
    const { summary, rows } = await this.leftOf(runId, method);
    const out = rows.map(({ p, left, accountChanged }) => ({
      payslipId: p.id,
      employeeCode: p.employeeCode,
      name: p.name,
      nameBn: p.nameBn,
      accountChanged,
      walletNo: localWallet(p.employee.walletNo),
      amountPaisa: left,
    }));
    // As the bank advice: nobody without a wallet number in the list or its total (review round 1
    // of #82); they are named apart to fix the record first.
    const listed = out.filter((r) => r.walletNo);
    return {
      run: summary,
      method,
      rows: listed,
      totalPaisa: listed.reduce((s, r) => s + r.amountPaisa, 0),
      changedPaisa: listed.filter((r) => r.accountChanged).reduce((s, r) => s + r.amountPaisa, 0),
      missing: out
        .filter((r) => !r.walletNo)
        .map((r) => ({ employeeCode: r.employeeCode, name: r.name })),
    };
  }

  async walletListCsv(
    runId: string,
    method: 'BKASH' | 'NAGAD',
  ): Promise<{ filename: string; csv: string }> {
    const w = await this.walletList(runId, method);
    return {
      filename: `${method.toLowerCase()}-list-${w.run.month}.csv`,
      csv: walletListCsv(w.rows),
    };
  }

  /** The payout list (PY-26: apart from the fee closing): by day, method and who recorded it. */
  async list(from?: IsoDate, to?: IsoDate): Promise<PayrollPayoutListView> {
    const today = await this.access.today();
    const end = to ?? today;
    const start = from ?? end;
    if (start > end) throw apiError(422, 'RANGE', 'The start is on or before the end');
    const days =
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > MAX_LIST_DAYS) throw apiError(422, 'RANGE', 'At most a year at once');
    const where = { paidOn: { gte: dateToDb(start), lte: dateToDb(end) } };
    // The totals are SQL sums over the whole range, never over the rows shown (review round 1 of
    // #82); the list shows the newest PAYOUT_LIST_ROWS and says when there are more.
    // One after another: the request's transaction is one connection.
    const count = await this.db.tx.payrollPayout.count({ where });
    const rows = await this.db.tx.payrollPayout.findMany({
      where,
      include: payoutInclude,
      orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: PAYOUT_LIST_ROWS,
    });
    const methods = await this.db.tx.payrollPayout.groupBy({
      by: ['method'],
      where: { ...where, status: 'ACTIVE' },
      _sum: { amountPaisa: true },
      _count: { _all: true },
    });
    const recorders = await this.db.tx.payrollPayout.groupBy({
      by: ['recordedById'],
      where: { ...where, status: 'ACTIVE' },
      _sum: { amountPaisa: true },
      _count: { _all: true },
    });
    const names = await staffNames(
      this.db.tx,
      recorders.map((r) => r.recordedById),
    );
    const byMethod = methods
      .map((m) => ({
        method: m.method,
        amountPaisa: m._sum.amountPaisa ?? 0,
        count: m._count._all,
      }))
      .sort(
        (a, b) =>
          PAYROLL_PAYOUT_METHODS.indexOf(a.method) - PAYROLL_PAYOUT_METHODS.indexOf(b.method),
      );
    const byRecorder = recorders
      .map((r) => ({
        recordedById: r.recordedById,
        recordedBy: names.get(r.recordedById)?.name ?? null,
        amountPaisa: r._sum.amountPaisa ?? 0,
        count: r._count._all,
      }))
      .sort(
        (a, b) =>
          b.amountPaisa - a.amountPaisa || (a.recordedBy ?? '').localeCompare(b.recordedBy ?? ''),
      );
    return {
      from: start,
      to: end,
      payouts: await this.views(rows),
      count,
      truncated: count > rows.length,
      byMethod,
      byRecorder,
      totalPaisa: byMethod.reduce((s, m) => s + m.amountPaisa, 0),
    };
  }
}
