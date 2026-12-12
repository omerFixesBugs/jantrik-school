import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  BATCH_MAX_RECEIPTS,
  addMonths,
  currentAmount,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  earlierDues,
  endChangeAsksPast,
  endMonthBounds,
  firstMonthBounds,
  monthAmount,
  monthListBounds,
  monthOfDate,
  monthRange,
  pledgeDues,
  pledgeMonths,
  pledgeStatus,
  spreadChanda,
  spreadHorizon,
  termMonthBounds,
  toCsv,
  type chandaMonthQuerySchema,
  type ChandaMonthList,
  type ChandaMonthRow,
  type ChandaMonthTotals,
  type CollectorView,
  type createCollectorSchema,
  type createPledgeSchema,
  type donorReportQuerySchema,
  type DonorReport,
  type DonorReportRow,
  type endPledgeSchema,
  type Month,
  type MonthPaid,
  type PledgeDetail,
  type pledgesQuerySchema,
  type PledgesResponse,
  type pledgeTermSchema,
  type PledgeView,
  type receiptBatchQuerySchema,
  type ReceiptBatch,
  type updateCollectorSchema,
  type updatePledgeSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import {
  collectorRefs,
  donorRef,
  monthOf,
  monthToDb,
  paidByPledge,
  pledgeEnded,
  pledgeInclude,
  shapeOf,
  type PledgeRow,
} from './chanda-data.js';
import { ChandaPayments } from './chanda-payments.js';
import { DonationsService, fundRef } from './donations.service.js';

type CreateCollectorInput = z.output<typeof createCollectorSchema>;
type UpdateCollectorInput = z.output<typeof updateCollectorSchema>;
type CreatePledgeInput = z.output<typeof createPledgeSchema>;
type UpdatePledgeInput = z.output<typeof updatePledgeSchema>;
type TermInput = z.output<typeof pledgeTermSchema>;
type EndInput = z.output<typeof endPledgeSchema>;
type MonthQuery = z.output<typeof chandaMonthQuerySchema>;
type ReportQuery = z.output<typeof donorReportQuerySchema>;
type BatchQuery = z.output<typeof receiptBatchQuerySchema>;

const taka = (paisa: number) => (paisa / 100).toFixed(2);
const mismatch = () =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', 'This request id was used for another entry');
const EMPTY: MonthPaid = new Map();

/**
 * Monthly chanda (build program item 6, docs/donations.md → Monthly chanda): field collectors,
 * regular donors' pledges and their changes from a month on, the month's list, the donor-wise
 * report and receipts printed together. Collecting chanda is recording a donation
 * (DonationsService.record with a pledge; ChandaPayments). Dues are a reminder figure only: never
 * an invoice, never posted (DC-10).
 *
 * Locks, in the order of docs/donations.md → Locks: the request id's advisory lock (2a's); a
 * donor's pledges' advisory lock (one live pledge per donor and fund), right after it; the fund's
 * row FOR SHARE; the pledge's row, written; a collector's row FOR SHARE when one is given (the
 * triggers take the same).
 */
@Injectable()
export class ChandaService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly donations: DonationsService,
    private readonly payments: ChandaPayments,
  ) {}

  private me(): string {
    return this.context.requirePrincipal().userId;
  }

  private async now(): Promise<{ today: string; current: Month }> {
    const { today } = await this.donations.today();
    return { today, current: monthOfDate(today) };
  }

  // ─────────────────────────── Collectors ───────────────────────────

  async listCollectors(): Promise<CollectorView[]> {
    const tx = this.db.tx;
    const { current } = await this.now();
    const [rows, pledges, books] = await Promise.all([
      tx.donationCollector.findMany({ orderBy: [{ createdAt: 'asc' }] }),
      tx.donorPledge.groupBy({
        by: ['collectorId'],
        where: {
          collectorId: { not: null },
          OR: [{ lastMonth: null }, { lastMonth: { gte: monthToDb(current) } }],
        },
        _count: { _all: true },
      }),
      tx.donationBookIssue.groupBy({
        by: ['collectorId'],
        where: { returnedOn: null },
        _count: { _all: true },
      }),
    ]);
    const refs = await collectorRefs(tx, rows);
    return rows
      .map((c): CollectorView => ({
        ...refs.get(c.id)!,
        kind: c.userId ? 'STAFF' : 'NAMED',
        userId: c.userId,
        pledges: pledges.find((p) => p.collectorId === c.id)?._count._all ?? 0,
        booksHeld: books.find((b) => b.collectorId === c.id)?._count._all ?? 0,
      }))
      .sort(
        (a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name, 'bn'),
      );
  }

  private async collectorView(id: string): Promise<CollectorView> {
    const view = (await this.listCollectors()).find((c) => c.id === id);
    if (!view) throw new NotFoundException('Collector not found');
    return view;
  }

  /**
   * A staff member of the institute, or a named person without an account (DC-3). The same staff
   * member, or an active collector of the same name, again is that collector (a retry is safe); a
   * staff member who is an inactive collector is made active again (DC-28, audited).
   */
  async createCollector(input: CreateCollectorInput): Promise<CollectorView> {
    const tx = this.db.tx;
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'donations-collector:' || (SELECT app_current_tenant_id())::text, 0))`;
    const userId = input.userId ?? null;
    const name = input.name ?? null;
    const existing = await tx.donationCollector.findFirst({
      where: userId ? { userId } : { name, isActive: true },
    });
    if (existing) {
      // Only a staff member's collector is found inactive (a name is looked up among active ones).
      if (!existing.isActive && existing.userId) {
        const staff = await tx.staffProfile.findFirst({
          where: { userId: existing.userId },
          select: { id: true },
        });
        if (!staff) throw new NotFoundException('Staff member not found');
        await tx.donationCollector.update({ where: { id: existing.id }, data: { isActive: true } });
        await this.audit.record({
          entity: 'donation_collector',
          entityId: existing.id,
          action: 'UPDATE',
          oldValues: { isActive: false },
          newValues: { isActive: true },
        });
      }
      return this.collectorView(existing.id);
    }
    if (userId) {
      const staff = await tx.staffProfile.findFirst({ where: { userId }, select: { id: true } });
      if (!staff) throw new NotFoundException('Staff member not found');
    }
    const row = await tx.donationCollector.create({
      data: {
        tenantId: this.context.requireTenantId(),
        userId,
        name: userId ? null : name,
        createdById: this.me(),
      },
    });
    await this.audit.record({
      entity: 'donation_collector',
      entityId: row.id,
      action: 'CREATE',
      newValues: { kind: userId ? 'STAFF' : 'NAMED', userId, name: row.name },
    });
    return this.collectorView(row.id);
  }

  /** A named person's name; active or not (never deleted). One holding a book stays active. */
  async updateCollector(id: string, input: UpdateCollectorInput): Promise<CollectorView> {
    const tx = this.db.tx;
    const locked = await tx.$queryRaw<{ id: string }[]>`
      UPDATE public.donation_collectors SET updated_at = updated_at
      WHERE id = ${id}::uuid RETURNING id::text`;
    if (locked.length !== 1) throw new NotFoundException('Collector not found');
    const c = await tx.donationCollector.findUniqueOrThrow({ where: { id } });
    const data: Prisma.DonationCollectorUpdateInput = {};
    const oldValues: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== c.name) {
      if (c.userId) {
        throw apiError(
          422,
          'COLLECTOR_STAFF_NAME',
          'A staff member’s name comes from their staff profile',
        );
      }
      data.name = input.name;
      oldValues['name'] = c.name;
    }
    if (input.isActive !== undefined && input.isActive !== c.isActive) {
      if (!input.isActive) {
        const held = await tx.donationBookIssue.count({
          where: { collectorId: id, returnedOn: null },
        });
        if (held > 0) {
          throw apiError(409, 'COLLECTOR_HOLDS_BOOK', 'This collector still holds a receipt book');
        }
      }
      data.isActive = input.isActive;
      oldValues['isActive'] = c.isActive;
    }
    if (Object.keys(data).length === 0) return this.collectorView(id);
    const nextName = (data.name as string | undefined) ?? c.name;
    const nextActive = (data.isActive as boolean | undefined) ?? c.isActive;
    if (nextName && nextActive) {
      const taken = await tx.donationCollector.findFirst({
        where: { name: nextName, isActive: true, id: { not: id } },
        select: { id: true },
      });
      if (taken) throw apiError(409, 'NAME_TAKEN', 'Another active collector has this name');
    }
    await tx.donationCollector.update({ where: { id }, data });
    await this.audit.record({
      entity: 'donation_collector',
      entityId: id,
      action: 'UPDATE',
      oldValues: oldValues as Prisma.InputJsonValue,
      newValues: data as Prisma.InputJsonValue,
    });
    return this.collectorView(id);
  }

  /** A collector given to a pledge: this institute's (404) and active, FOR SHARE (422). */
  private async requireActiveCollector(id: string): Promise<void> {
    const [row] = await this.db.tx.$queryRaw<{ active: boolean }[]>`
      SELECT is_active AS active FROM public.donation_collectors WHERE id = ${id}::uuid FOR SHARE`;
    if (!row) throw new NotFoundException('Collector not found');
    if (!row.active) throw apiError(422, 'COLLECTOR_INACTIVE', 'This collector is not active');
  }

  // ─────────────────────────── Pledges ───────────────────────────

  private async views(rows: PledgeRow[], current: Month): Promise<PledgeView[]> {
    if (rows.length === 0) return [];
    const tx = this.db.tx;
    const manages = await this.donations.manages();
    const [paid, collectors, creators] = await Promise.all([
      paidByPledge(
        tx,
        rows.map((r) => r.id),
      ),
      collectorRefs(
        tx,
        rows.flatMap((r) => (r.collector ? [r.collector] : [])),
      ),
      staffNames(tx, [...new Set(rows.flatMap((r) => r.terms.map((t) => t.createdById)))]),
    ]);
    return rows.map((r) => {
      const shape = shapeOf(r);
      return {
        id: r.id,
        donor: donorRef(r.donor, manages),
        fund: fundRef(r.fund),
        collector: r.collectorId ? collectors.get(r.collectorId)! : null,
        firstMonth: shape.firstMonth,
        lastMonth: shape.lastMonth,
        status: pledgeStatus(shape, current),
        amountPaisa: currentAmount(shape, current),
        // A note such as "do not publish my name" is for OWNER/ADMIN (MD-25, DC-18).
        note: manages ? r.note : null,
        terms: r.terms.map((t) => ({
          version: t.version,
          fromMonth: monthOf(t.fromMonth),
          amountPaisa: t.amountPaisa,
          createdAt: t.createdAt.toISOString(),
          createdBy: staffRef(creators, t.createdById),
        })),
        dues: pledgeDues(shape, paid.get(r.id) ?? EMPTY, current),
      };
    });
  }

  async listPledges(q: z.output<typeof pledgesQuerySchema>): Promise<PledgesResponse> {
    const { today, current } = await this.now();
    const rows = await this.db.tx.donorPledge.findMany({
      where: {
        ...(q.donorId ? { donorId: q.donorId } : {}),
        ...(q.collectorId ? { collectorId: q.collectorId } : {}),
        ...(q.fundId ? { fundId: q.fundId } : {}),
      },
      include: pledgeInclude,
      orderBy: [{ createdAt: 'asc' }],
    });
    const pledges = (await this.views(rows, current)).sort(
      (a, b) =>
        Number(a.status === 'ENDED') - Number(b.status === 'ENDED') ||
        a.donor.name.localeCompare(b.donor.name, 'bn'),
    );
    return { today, currentMonth: current, pledges };
  }

  /** A pledge with every month from its first to its horizon (its end, at most 12 months ahead). */
  async pledge(id: string): Promise<PledgeDetail> {
    const tx = this.db.tx;
    const row = await tx.donorPledge.findUnique({ where: { id }, include: pledgeInclude });
    if (!row) throw new NotFoundException('Pledge not found');
    const { today, current } = await this.now();
    const [view] = await this.views([row], current);
    const shape = shapeOf(row);
    const paid = (await paidByPledge(tx, [id])).get(id) ?? EMPTY;
    const allocations = await tx.donorPledgeAllocation.findMany({
      where: { pledgeId: id, donation: { status: 'ACTIVE' } },
      include: { donation: { include: { fund: { select: { receiptPrefix: true } } } } },
      orderBy: [{ month: 'asc' }, { createdAt: 'asc' }],
    });
    const months = pledgeMonths(shape, paid, shape.firstMonth, spreadHorizon(shape, current)).map(
      (line) => ({
        ...line,
        payments: allocations
          .filter((a) => monthOf(a.month) === line.month)
          .map((a) => ({
            donationId: a.donationId,
            receiptNumber: donationReceiptNumber(
              a.donation.fund.receiptPrefix,
              a.donation.receiptYear,
              a.donation.receiptNo,
            ),
            amountPaisa: a.amountPaisa,
            receivedOn: dateFromDb(a.donation.receivedOn),
          })),
      }),
    );
    return {
      ...view!,
      today,
      currentMonth: current,
      months,
      maxPaymentPaisa: spreadChanda(shape, paid, 0, current).maxPaisa,
      endMin: endMonthBounds(shape, paid).min,
    };
  }

  /** One live pledge per donor and fund (DC-6): its donor's pledges, one writer at a time. */
  private async lockDonorPledges(donorId: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'donations-pledges:' || (SELECT app_current_tenant_id())::text || ':' || ${donorId}, 0))`;
  }

  private async assertNoLivePledge(
    donorId: string,
    fundId: string,
    current: Month,
    exceptId: string | null,
  ): Promise<void> {
    const others = await this.db.tx.donorPledge.findMany({
      where: { donorId, fundId, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true, firstMonth: true, lastMonth: true },
    });
    const live = others.find((p) => !pledgeEnded(p, current));
    if (live) {
      throw apiError(409, 'PLEDGE_EXISTS', 'This donor already gives chanda to this fund', {
        pledgeId: live.id,
      });
    }
  }

  /** Whether a saved pledge is this very request: what its creation recorded, and its creator. */
  private async samePledge(
    previous: { id: string; createdById: string },
    input: CreatePledgeInput,
  ) {
    const created = await this.db.tx.auditLog.findFirst({
      where: { entity: 'donor_pledge', entityId: previous.id, action: 'CREATE' },
      select: { newValues: true },
    });
    const v = (created?.newValues ?? {}) as Record<string, unknown>;
    let donor: boolean;
    if (input.newDonor) {
      const d =
        v['donorCreated'] === true
          ? await this.db.tx.donor.findUnique({ where: { id: String(v['donorId']) } })
          : null;
      donor =
        !!d &&
        d.name === input.newDonor.name &&
        d.phone === (input.newDonor.phone ?? null) &&
        d.address === (input.newDonor.address ?? null) &&
        d.note === (input.newDonor.note ?? null);
    } else {
      donor = v['donorCreated'] !== true && v['donorId'] === input.donorId;
    }
    return (
      donor &&
      previous.createdById === this.me() &&
      v['fundId'] === input.fundId &&
      v['amountPaisa'] === input.amountPaisa &&
      v['firstMonth'] === input.firstMonth &&
      (v['lastMonth'] ?? null) === (input.lastMonth ?? null) &&
      (v['collectorId'] ?? null) === (input.collectorId ?? null) &&
      (v['note'] ?? null) === (input.note ?? null)
    );
  }

  /** OWNER/ADMIN: a regular donor's monthly chanda. Idempotent per clientRequestId. */
  async createPledge(input: CreatePledgeInput): Promise<PledgeDetail> {
    const tx = this.db.tx;
    await this.donations.lockRequest(input.clientRequestId, 'PLEDGE');
    // The donor's pledges, right after the request id (docs/donations.md → Locks).
    if (input.donorId) await this.lockDonorPledges(input.donorId);
    const previous = await tx.donorPledge.findFirst({
      where: { clientRequestId: input.clientRequestId },
      select: { id: true, createdById: true },
    });
    if (previous) {
      if (!(await this.samePledge(previous, input))) throw mismatch();
      return this.pledge(previous.id);
    }
    const { current } = await this.now();
    const bounds = firstMonthBounds(current);
    if (input.firstMonth < bounds.min || input.firstMonth > bounds.max) {
      throw apiError(422, 'PLEDGE_MONTH', 'The first month is within a year of this month', bounds);
    }
    // The fund's row FOR SHARE (as a donation): a concurrent closing waits, or is seen.
    const [fund] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT is_active AS active FROM public.donation_funds WHERE id = ${input.fundId}::uuid FOR SHARE`;
    if (!fund) throw new NotFoundException('Fund not found');
    if (!fund.active) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    if (input.donorId) {
      const donor = await tx.donor.findUnique({
        where: { id: input.donorId },
        select: { id: true },
      });
      if (!donor) throw new NotFoundException('Donor not found');
    }
    if (input.collectorId) await this.requireActiveCollector(input.collectorId);
    if (input.donorId) await this.assertNoLivePledge(input.donorId, input.fundId, current, null);
    const donorId = input.donorId ?? (await this.donations.createDonorRow(input.newDonor!)).id;
    const pledge = await tx.donorPledge.create({
      data: {
        tenantId: this.context.requireTenantId(),
        donorId,
        fundId: input.fundId,
        collectorId: input.collectorId ?? null,
        firstMonth: monthToDb(input.firstMonth),
        lastMonth: input.lastMonth ? monthToDb(input.lastMonth) : null,
        note: input.note ?? null,
        clientRequestId: input.clientRequestId,
        createdById: this.me(),
      },
      select: { id: true },
    });
    await tx.donorPledgeTerm.create({
      data: {
        tenantId: this.context.requireTenantId(),
        pledgeId: pledge.id,
        version: 1,
        fromMonth: monthToDb(input.firstMonth),
        amountPaisa: input.amountPaisa,
        clientRequestId: input.clientRequestId,
        createdById: this.me(),
      },
    });
    await this.audit.record({
      entity: 'donor_pledge',
      entityId: pledge.id,
      action: 'CREATE',
      newValues: {
        donorId,
        donorCreated: !!input.newDonor,
        fundId: input.fundId,
        amountPaisa: input.amountPaisa,
        firstMonth: input.firstMonth,
        lastMonth: input.lastMonth ?? null,
        collectorId: input.collectorId ?? null,
        note: input.note ?? null,
      },
    });
    return this.pledge(pledge.id);
  }

  /** OWNER/ADMIN: the collector (or none) and the note. */
  async updatePledge(id: string, input: UpdatePledgeInput): Promise<PledgeDetail> {
    const p = await this.payments.lockPledge(id);
    if (!p) throw new NotFoundException('Pledge not found');
    const data: Prisma.DonorPledgeUncheckedUpdateInput = {};
    const oldValues: Record<string, unknown> = {};
    if (input.collectorId !== undefined && input.collectorId !== p.collectorId) {
      if (input.collectorId) await this.requireActiveCollector(input.collectorId);
      data.collectorId = input.collectorId;
      oldValues['collectorId'] = p.collectorId;
    }
    if (input.note !== undefined && input.note !== p.note) {
      data.note = input.note;
      oldValues['note'] = p.note;
    }
    if (Object.keys(data).length > 0) {
      await this.db.tx.donorPledge.update({ where: { id }, data });
      await this.audit.record({
        entity: 'donor_pledge',
        entityId: id,
        action: 'UPDATE',
        oldValues: oldValues as Prisma.InputJsonValue,
        newValues: data as Prisma.InputJsonValue,
      });
    }
    return this.pledge(id);
  }

  /**
   * OWNER/ADMIN: from a month on (DC-7), a new amount (a resume too) or a pause. Never a past
   * month, never before the first or after the last; never leaving a month paid beyond its new
   * amount (409 PLEDGE_MONTH_PAID: void that payment first). The latest change wins.
   */
  async addTerm(id: string, input: TermInput): Promise<PledgeDetail> {
    const tx = this.db.tx;
    await this.donations.lockRequest(input.clientRequestId, 'TERM');
    const amountPaisa = input.kind === 'AMOUNT' ? input.amountPaisa! : null;
    const previous = await tx.donorPledgeTerm.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      const same =
        previous.pledgeId === id &&
        monthOf(previous.fromMonth) === input.fromMonth &&
        previous.amountPaisa === amountPaisa &&
        previous.createdById === this.me();
      if (!same) throw mismatch();
      return this.pledge(id);
    }
    const p = await this.payments.lockPledge(id);
    if (!p) throw new NotFoundException('Pledge not found');
    const { current } = await this.now();
    if (pledgeEnded(p, current)) {
      throw apiError(422, 'PLEDGE_ENDED', 'This pledge has ended: open it again first');
    }
    const shape = shapeOf(p);
    const bounds = termMonthBounds(shape, current);
    if (input.fromMonth < bounds.min || (bounds.max !== null && input.fromMonth > bounds.max)) {
      throw apiError(
        422,
        'TERM_MONTH',
        'A change applies from this month on, within the pledge',
        bounds,
      );
    }
    const version = Math.max(...p.terms.map((t) => t.version)) + 1;
    const next = {
      ...shape,
      terms: [...shape.terms, { version, fromMonth: input.fromMonth, amountPaisa }],
    };
    const paid = (await paidByPledge(tx, [id])).get(id) ?? EMPTY;
    const over = [...paid.entries()]
      .filter(([month, amount]) => month >= input.fromMonth && amount > monthAmount(next, month))
      .map(([month]) => month)
      .sort()[0];
    if (over) {
      throw apiError(409, 'PLEDGE_MONTH_PAID', 'A month from then on is already paid beyond it', {
        month: over,
      });
    }
    await tx.donorPledgeTerm.create({
      data: {
        tenantId: this.context.requireTenantId(),
        pledgeId: id,
        version,
        fromMonth: monthToDb(input.fromMonth),
        amountPaisa,
        clientRequestId: input.clientRequestId,
        createdById: this.me(),
      },
    });
    await this.audit.record({
      entity: 'donor_pledge',
      entityId: id,
      action: 'UPDATE',
      oldValues: { amountPaisa: monthAmount(shape, input.fromMonth) },
      newValues: { term: { version, fromMonth: input.fromMonth, amountPaisa } },
    });
    return this.pledge(id);
  }

  /**
   * OWNER/ADMIN: the last month it asks for (DC-8), never before a month already paid; or none
   * (opened again). An end moved later, or removed, never makes a past month ask (DC-22: 422
   * PLEDGE_REOPEN_PAST; a new pledge starts from now) and needs an open fund. Idempotent per
   * clientRequestId (DC-23): the request's record is kept, so a retry is answered and never applied
   * again, and the id reused for anything else is refused. The same end again changes nothing.
   */
  async endPledge(id: string, input: EndInput): Promise<PledgeDetail> {
    const tx = this.db.tx;
    await this.donations.lockRequest(input.clientRequestId, 'CHANDA');
    const previous = await tx.donationChandaRequest.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      const same =
        previous.kind === 'PLEDGE_END' &&
        previous.pledgeId === id &&
        (previous.lastMonth ? monthOf(previous.lastMonth) : null) === input.lastMonth &&
        previous.createdById === this.me();
      if (!same) throw mismatch();
      return this.pledge(id);
    }
    // Locks in order: the donor's pledges, the fund FOR SHARE (a closing waits), the pledge's row.
    const head = await tx.donorPledge.findUnique({
      where: { id },
      select: { donorId: true, fundId: true },
    });
    if (!head) throw new NotFoundException('Pledge not found');
    await this.lockDonorPledges(head.donorId);
    const [fund] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT is_active AS active FROM public.donation_funds WHERE id = ${head.fundId}::uuid FOR SHARE`;
    const p = await this.payments.lockPledge(id);
    if (!p) throw new NotFoundException('Pledge not found');
    const old = p.lastMonth ? monthOf(p.lastMonth) : null;
    if (old !== input.lastMonth) await this.moveEnd(p, old, input.lastMonth, fund?.active === true);
    await tx.donationChandaRequest.create({
      data: {
        tenantId: this.context.requireTenantId(),
        clientRequestId: input.clientRequestId,
        kind: 'PLEDGE_END',
        pledgeId: p.id,
        lastMonth: input.lastMonth ? monthToDb(input.lastMonth) : null,
        createdById: this.me(),
      },
    });
    return this.pledge(id);
  }

  /** The end's change itself, under the pledge's lock. */
  private async moveEnd(
    p: PledgeRow,
    old: Month | null,
    lastMonth: Month | null,
    fundActive: boolean,
  ): Promise<void> {
    const tx = this.db.tx;
    const { current } = await this.now();
    const shape = shapeOf(p);
    if (endChangeAsksPast(old, lastMonth, current)) {
      throw apiError(
        422,
        'PLEDGE_REOPEN_PAST',
        'This pledge ended before last month: start a new pledge from this month instead',
        { lastMonth: old },
      );
    }
    const later = old !== null && (lastMonth === null || lastMonth > old);
    if (later && !fundActive) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    if (lastMonth !== null) {
      const paid = (await paidByPledge(tx, [p.id])).get(p.id) ?? EMPTY;
      const paidLater = [...paid.entries()]
        .filter(([month, amount]) => amount > 0 && month > lastMonth)
        .map(([month]) => month)
        .sort()
        .at(-1);
      if (paidLater) {
        throw apiError(409, 'PLEDGE_MONTH_PAID', 'A later month is already paid', {
          month: paidLater,
        });
      }
      const { min } = endMonthBounds(shape, paid);
      if (lastMonth < min) {
        throw apiError(422, 'END_MONTH', 'The last month is at most the month before the first', {
          min,
        });
      }
    }
    // Opened again (or ended later): still one live pledge per donor and fund.
    const nextEnded = pledgeEnded(
      { firstMonth: p.firstMonth, lastMonth: lastMonth ? monthToDb(lastMonth) : null },
      current,
    );
    if (pledgeEnded(p, current) && !nextEnded) {
      await this.assertNoLivePledge(p.donorId, p.fundId, current, p.id);
    }
    await tx.donorPledge.update({
      where: { id: p.id },
      data: { lastMonth: lastMonth ? monthToDb(lastMonth) : null },
    });
    await this.audit.record({
      entity: 'donor_pledge',
      entityId: p.id,
      action: 'UPDATE',
      oldValues: { lastMonth: old },
      newValues: { lastMonth },
    });
  }

  // ─────────────────────────── The month's list ───────────────────────────

  /**
   * One month's regular donors (DC-15): each pledge that asks something that month or still has
   * earlier dues; the month's amount, paid, left, and earlier dues (as of today's payments; never
   * a month after the current one). The month is 24 months back to 12 ahead (DC-21: 422).
   */
  async monthList(q: MonthQuery): Promise<ChandaMonthList> {
    const tx = this.db.tx;
    const { today, current } = await this.now();
    const month = q.month ?? current;
    const bounds = monthListBounds(current);
    if (month < bounds.min || month > bounds.max) {
      throw apiError(
        422,
        'CHANDA_MONTH_RANGE',
        'A month from 24 months back to 12 months ahead',
        bounds,
      );
    }
    // A closed fund's pledges stay off: nobody can collect their dues (DC-33).
    const rows = await tx.donorPledge.findMany({
      where: {
        ...(q.collectorId ? { collectorId: q.collectorId } : {}),
        ...(q.fundId ? { fundId: q.fundId } : {}),
        fund: { isActive: true },
      },
      include: pledgeInclude,
    });
    const [views, paid, tenant] = await Promise.all([
      this.views(rows, current),
      paidByPledge(
        tx,
        rows.map((r) => r.id),
      ),
      tx.tenant.findFirstOrThrow({ select: { name: true } }),
    ]);
    const out: ChandaMonthRow[] = [];
    rows.forEach((r, i) => {
      const shape = shapeOf(r);
      const mine = paid.get(r.id) ?? EMPTY;
      const amount = monthAmount(shape, month);
      const monthPaid = mine.get(month) ?? 0;
      const earlier = earlierDues(shape, mine, month, current);
      if (amount === 0 && earlier === 0) return;
      const view = views[i]!;
      const left = Math.max(0, amount - monthPaid);
      out.push({
        pledgeId: r.id,
        donor: view.donor,
        fund: { id: r.fund.id, nameBn: r.fund.nameBn, nameEn: r.fund.nameEn },
        collector: view.collector,
        status: view.status,
        monthAmountPaisa: amount,
        monthPaidPaisa: Math.min(monthPaid, amount),
        monthRemainingPaisa: left,
        earlierDuesPaisa: earlier,
        toCollectPaisa: left + earlier,
      });
    });
    out.sort(
      (a, b) =>
        (a.collector?.name ?? '').localeCompare(b.collector?.name ?? '', 'bn') ||
        a.donor.name.localeCompare(b.donor.name, 'bn'),
    );
    const totals: ChandaMonthTotals = {
      monthAmountPaisa: 0,
      monthPaidPaisa: 0,
      monthRemainingPaisa: 0,
      earlierDuesPaisa: 0,
      toCollectPaisa: 0,
    };
    for (const r of out) {
      for (const key of Object.keys(totals) as (keyof ChandaMonthTotals)[]) totals[key] += r[key];
    }
    return {
      month,
      currentMonth: current,
      today,
      institute: { name: tenant.name },
      rows: out,
      totals,
    };
  }

  /** The month's list as CSV: BOM, ASCII digits, formula-safe cells (toCsv). */
  async monthCsv(q: MonthQuery): Promise<{ filename: string; csv: string }> {
    const list = await this.monthList(q);
    const bn = q.locale === 'bn';
    const header = bn
      ? [
          'দাতা',
          'ফোন',
          'তহবিল',
          'সংগ্রাহক',
          'এ মাসের চাঁদা',
          'এ মাসে পরিশোধ',
          'এ মাসে বাকি',
          'আগের বকেয়া',
          'মোট আদায়যোগ্য',
        ]
      : [
          'Donor',
          'Phone',
          'Fund',
          'Collector',
          'This month',
          'Paid',
          'Left',
          'Earlier dues',
          'To collect',
        ];
    const figures = (t: ChandaMonthTotals) => [
      taka(t.monthAmountPaisa),
      taka(t.monthPaidPaisa),
      taka(t.monthRemainingPaisa),
      taka(t.earlierDuesPaisa),
      taka(t.toCollectPaisa),
    ];
    return {
      filename: `chanda-${list.month}.csv`,
      csv: toCsv([
        [list.institute.name, bn ? `মাসিক চাঁদা ${list.month}` : `Monthly chanda ${list.month}`],
        header,
        ...list.rows.map((r) => [
          r.donor.name,
          r.donor.phone ?? '',
          bn ? r.fund.nameBn : (r.fund.nameEn ?? r.fund.nameBn),
          r.collector ? (bn ? (r.collector.nameBn ?? r.collector.name) : r.collector.name) : '',
          ...figures(r),
        ]),
        [bn ? 'মোট' : 'Total', '', '', '', ...figures(list.totals)],
      ]),
    };
  }

  // ─────────────────────────── The donor-wise report ───────────────────────────

  /**
   * Per donor and fund (DC-17): live donations by the month they were recorded, and the pledge's
   * asked, paid and dues for the period's months up to the current one. Anonymous gifts are not
   * a donor's.
   */
  async donorReport(q: ReportQuery): Promise<DonorReport> {
    const tx = this.db.tx;
    const { current } = await this.now();
    const months = monthRange(q.from, q.to);
    const manages = await this.donations.manages();
    const [donations, pledges, tenant] = await Promise.all([
      tx.donation.findMany({
        where: {
          status: 'ACTIVE',
          donorId: q.donorId ? q.donorId : { not: null },
          ...(q.fundId ? { fundId: q.fundId } : {}),
          receivedOn: {
            gte: dateToDb(`${q.from}-01`),
            lt: dateToDb(`${addMonths(q.to, 1)}-01`),
          },
        },
        select: { donorId: true, fundId: true, receivedOn: true, amountPaisa: true },
      }),
      tx.donorPledge.findMany({
        where: {
          ...(q.donorId ? { donorId: q.donorId } : {}),
          ...(q.fundId ? { fundId: q.fundId } : {}),
        },
        include: { terms: { orderBy: { version: 'asc' } } },
      }),
      tx.tenant.findFirstOrThrow({ select: { name: true } }),
    ]);
    const paid = await paidByPledge(
      tx,
      pledges.map((p) => p.id),
    );
    const key = (donorId: string, fundId: string) => `${donorId}:${fundId}`;
    const keys = new Set<string>([
      ...donations.map((d) => key(d.donorId!, d.fundId)),
      ...pledges.map((p) => key(p.donorId, p.fundId)),
    ]);
    const pairs = [...keys].map((k) => k.split(':') as [string, string]);
    const [donors, funds] = await Promise.all([
      tx.donor.findMany({ where: { id: { in: [...new Set(pairs.map(([d]) => d))] } } }),
      tx.donationFund.findMany({ where: { id: { in: [...new Set(pairs.map(([, f]) => f))] } } }),
    ]);
    const until = q.to < current ? q.to : current;
    const rows: DonorReportRow[] = pairs.map(([donorId, fundId]) => {
      const byMonth = months.map(() => 0);
      for (const d of donations) {
        if (d.donorId !== donorId || d.fundId !== fundId) continue;
        byMonth[months.indexOf(monthOf(d.receivedOn))]! += d.amountPaisa;
      }
      const mine = pledges.filter((p) => p.donorId === donorId && p.fundId === fundId);
      let pledge: DonorReportRow['pledge'] = null;
      if (mine.length > 0) {
        pledge = { askedPaisa: 0, paidPaisa: 0, duesPaisa: 0 };
        for (const p of mine) {
          for (const l of pledgeMonths(shapeOf(p), paid.get(p.id) ?? EMPTY, q.from, until)) {
            pledge.askedPaisa += l.amountPaisa;
            pledge.paidPaisa += Math.min(l.paidPaisa, l.amountPaisa);
            pledge.duesPaisa += l.remainingPaisa;
          }
        }
      }
      const donor = donors.find((d) => d.id === donorId)!;
      const fund = funds.find((f) => f.id === fundId)!;
      return {
        donor: donorRef(donor, manages),
        fund: { id: fund.id, nameBn: fund.nameBn, nameEn: fund.nameEn },
        byMonth,
        givenPaisa: byMonth.reduce((t, v) => t + v, 0),
        pledge,
        fundClosed: !fund.isActive,
      };
    });
    const order = new Map(funds.map((f) => [f.id, f.sortOrder]));
    rows.sort(
      (a, b) =>
        a.donor.name.localeCompare(b.donor.name, 'bn') ||
        a.donor.id.localeCompare(b.donor.id) ||
        (order.get(a.fund.id) ?? 0) - (order.get(b.fund.id) ?? 0),
    );
    const totals = {
      byMonth: months.map((_, i) => rows.reduce((t, r) => t + r.byMonth[i]!, 0)),
      givenPaisa: rows.reduce((t, r) => t + r.givenPaisa, 0),
      askedPaisa: rows.reduce((t, r) => t + (r.pledge?.askedPaisa ?? 0), 0),
      paidPaisa: rows.reduce((t, r) => t + (r.pledge?.paidPaisa ?? 0), 0),
      // What can be collected: a closed fund's dues apart (DC-33).
      duesPaisa: rows.reduce((t, r) => t + (r.fundClosed ? 0 : (r.pledge?.duesPaisa ?? 0)), 0),
      closedDuesPaisa: rows.reduce(
        (t, r) => t + (r.fundClosed ? (r.pledge?.duesPaisa ?? 0) : 0),
        0,
      ),
    };
    return {
      from: q.from,
      to: q.to,
      months,
      currentMonth: current,
      institute: { name: tenant.name },
      rows,
      totals,
    };
  }

  async donorReportCsv(q: ReportQuery): Promise<{ filename: string; csv: string }> {
    const r = await this.donorReport(q);
    const bn = q.locale === 'bn';
    const header = [
      ...(bn ? ['দাতা', 'ফোন', 'তহবিল'] : ['Donor', 'Phone', 'Fund']),
      ...r.months,
      ...(bn
        ? ['মোট দান', 'চাঁদা (চাওয়া)', 'চাঁদা (পরিশোধ)', 'বকেয়া']
        : ['Given', 'Chanda asked', 'Chanda paid', 'Dues']),
    ];
    const pledgeCells = (p: { askedPaisa: number; paidPaisa: number; duesPaisa: number } | null) =>
      p ? [taka(p.askedPaisa), taka(p.paidPaisa), taka(p.duesPaisa)] : ['', '', ''];
    // A closed fund's row says so: its dues cannot be collected (DC-33).
    const fundCell = (row: DonorReportRow) => {
      const name = bn ? row.fund.nameBn : (row.fund.nameEn ?? row.fund.nameBn);
      return row.fundClosed ? `${name} (${bn ? 'তহবিল বন্ধ' : 'fund closed'})` : name;
    };
    const closedLine =
      r.totals.closedDuesPaisa > 0
        ? [
            [
              bn
                ? 'বন্ধ তহবিলের বকেয়া (আদায়যোগ্য নয়)'
                : 'Dues of closed funds (not collectable)',
              '',
              '',
              ...r.months.map(() => ''),
              '',
              '',
              '',
              taka(r.totals.closedDuesPaisa),
            ],
          ]
        : [];
    return {
      filename: `donors-${r.from}-${r.to}.csv`,
      csv: toCsv([
        [r.institute.name, `${r.from} – ${r.to}`],
        header,
        ...r.rows.map((row) => [
          row.donor.name,
          row.donor.phone ?? '',
          fundCell(row),
          ...row.byMonth.map(taka),
          taka(row.givenPaisa),
          ...pledgeCells(row.pledge),
        ]),
        [
          bn ? 'মোট' : 'Total',
          '',
          '',
          ...r.totals.byMonth.map(taka),
          taka(r.totals.givenPaisa),
          ...pledgeCells(r.totals),
        ],
        ...closedLine,
      ]),
    };
  }

  // ─────────────────────────── Receipts printed together ───────────────────────────

  /**
   * Recorded receipts only (DC-16): a selection (void ones show as void), or a day's live
   * receipts, optionally of who recorded them or of a field collector (DC-25): a donation written
   * on a leaf is the collector's who held the book when it was recorded; any other chanda, the
   * collector's of its pledge then (both recorded with it, never moved by a later change). At
   * most BATCH_MAX_RECEIPTS, in receipt order; `total` says how many matched.
   */
  async batch(q: BatchQuery): Promise<ReceiptBatch> {
    if (q.ids) {
      const ids = [...new Set(q.ids)];
      const receipts = await this.donations.receiptsOf(ids);
      if (receipts.length !== ids.length) throw new NotFoundException('Receipt not found');
      return { receipts, total: receipts.length };
    }
    const day = dateToDb(q.date!);
    const where: Prisma.DonationWhereInput = {
      receivedOn: day,
      status: 'ACTIVE',
      ...(q.recordedById ? { collectedById: q.recordedById } : {}),
      ...(q.collectorId
        ? {
            OR: [
              { paperLeaf: { is: { collectorId: q.collectorId } } },
              {
                paperLeaf: { is: null },
                allocations: { some: { collectorId: q.collectorId } },
              },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.db.tx.donation.count({ where }),
      this.db.tx.donation.findMany({
        where,
        select: { id: true },
        orderBy: [{ fund: { receiptPrefix: 'asc' } }, { receiptYear: 'asc' }, { receiptNo: 'asc' }],
        take: BATCH_MAX_RECEIPTS,
      }),
    ]);
    return { receipts: await this.donations.receiptsOf(rows.map((r) => r.id)), total };
  }
}
