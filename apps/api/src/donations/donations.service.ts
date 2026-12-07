import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  DEFAULT_DONATION_FUNDS,
  DONATION_METHODS_WITH_TRX,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  maskPhone,
  monthOfDate,
  normalizeBdPhone,
  todayAt,
  type createDisbursementSchema,
  type createDonationFundSchema,
  type createDonationSchema,
  type createTransferSchema,
  type DonationFundRef,
  type DonationFundsResponse,
  type DonationFundView,
  type DonationReceipt,
  type DonationReceiptsPage,
  type DonationSummary,
  type DonationVoidView,
  type donorSchema,
  type DonorView,
  type FundDisbursementView,
  type FundTransferView,
  type IsoDate,
  type updateDonationFundSchema,
  type updateDonorSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { FeeTrxIds, type MobileTrxMethod } from '../fees/fee-trx-ids.js';
import { DonationTrxIds } from './donation-trx-ids.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { ChandaPayments } from './chanda-payments.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

type CreateFundInput = z.output<typeof createDonationFundSchema>;
type UpdateFundInput = z.output<typeof updateDonationFundSchema>;
type DonorInput = z.output<typeof donorSchema>;
type UpdateDonorInput = z.output<typeof updateDonorSchema>;
type DonationInput = z.output<typeof createDonationSchema>;
type DisbursementInput = z.output<typeof createDisbursementSchema>;
type TransferInput = z.output<typeof createTransferSchema>;
type FundRow = Prisma.DonationFundGetPayload<object>;
type DonorRow = Prisma.DonorGetPayload<object>;

export const fundRef = (f: FundRow): DonationFundRef => ({
  id: f.id,
  kind: f.kind,
  nameBn: f.nameBn,
  nameEn: f.nameEn,
  receiptPrefix: f.receiptPrefix,
  restricted: f.restricted,
  isActive: f.isActive,
});

/** The kinds of request that keep a request id, each in its own table (DC-32). */
export type DonationRequestKind =
  'DONATION' | 'DISBURSEMENT' | 'TRANSFER' | 'PLEDGE' | 'TERM' | 'CHANDA';

/** The same request id with another request, or from another person (review round 1). */
const mismatch = () =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', 'This request id was used for another entry');

const lowBalance = (balancePaisa: number) =>
  apiError(409, 'FUND_BALANCE_LOW', 'This would take the fund below zero', { balancePaisa });

/**
 * Donations (madrasa pack 2a, docs/donations.md): funds, donors, donations with gap-free receipt
 * numbers per fund and year, disbursements, transfers and voids. Money is never edited or deleted.
 *
 * The database enforces fund separation itself (migration 20261129130100: no transfer out of a
 * restricted fund, a restricted disbursement names its beneficiary, no fund below zero); this
 * service checks the same rules first, under the same locks, so a client gets a clear error code
 * instead of the triggers' 500.
 *
 * Locks, always in this order (docs/donations.md → Locks): the request id's advisory lock; for a
 * bKash/Nagad donation the fees module's per-TrxID advisory lock (FeeTrxIds, READ COMMITTED only);
 * the fund rows, in ascending id order: written (`updated_at = updated_at`) by a payment out, a
 * transfer, a void and a fund edit, taken FOR SHARE by a donation (which never lowers a balance);
 * the receipt counter row (donations only).
 */
@Injectable()
export class DonationsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly access: TenantAccessService,
    private readonly clock: Clock,
    private readonly feeTrxIds: FeeTrxIds,
    private readonly trxIds: DonationTrxIds,
    private readonly chanda: ChandaPayments,
  ) {}

  /** Today in the institute's timezone (entries are dated the day they are recorded, MD-10). */
  async today(): Promise<{ today: IsoDate; timezone: string }> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return { today: todayAt(t.timezone, this.clock.now()), timezone: t.timezone };
  }

  /** OWNER or ADMIN (sees donor phones in full; may set up, void, disburse and transfer). */
  async manages(): Promise<boolean> {
    const me = this.context.requirePrincipal();
    const roles = await this.access.getRoles(me.tenantId!, me.userId);
    return roles.includes('OWNER') || roles.includes('ADMIN');
  }

  private me(): string {
    return this.context.requirePrincipal().userId;
  }

  /**
   * One writer per request id: a retry in flight waits for the first, then finds its row. An id
   * already kept by another kind of request (a donation, a payment out, a transfer, a pledge, a
   * pledge's change, a chanda request: an end, an issue or a return) is 422 IDEMPOTENCY_MISMATCH
   * (DC-32): each kind then looks for its own. A pledge's first version keeps the pledge's id.
   */
  async lockRequest(clientRequestId: string, own: DonationRequestKind): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'donations-req:' || (SELECT app_current_tenant_id())::text || ':' || ${clientRequestId}, 0))`;
    const id = clientRequestId;
    const [row] = await this.db.tx.$queryRaw<{ kinds: (DonationRequestKind | null)[] }[]>`
      SELECT ARRAY[
        CASE WHEN EXISTS (SELECT 1 FROM public.donations WHERE client_request_id = ${id}::uuid)
          THEN 'DONATION' END,
        CASE WHEN EXISTS (SELECT 1 FROM public.fund_disbursements WHERE client_request_id = ${id}::uuid)
          THEN 'DISBURSEMENT' END,
        CASE WHEN EXISTS (SELECT 1 FROM public.fund_transfers WHERE client_request_id = ${id}::uuid)
          THEN 'TRANSFER' END,
        CASE WHEN EXISTS (SELECT 1 FROM public.donor_pledges WHERE client_request_id = ${id}::uuid)
          THEN 'PLEDGE' END,
        CASE WHEN EXISTS (SELECT 1 FROM public.donor_pledge_terms WHERE client_request_id = ${id}::uuid)
          THEN 'TERM' END,
        CASE WHEN EXISTS (
          SELECT 1 FROM public.donation_chanda_requests WHERE client_request_id = ${id}::uuid)
          THEN 'CHANDA' END
      ]::text[] AS kinds`;
    const others = (row?.kinds ?? []).filter(
      (k) => k !== null && k !== own && !(own === 'PLEDGE' && k === 'TERM'),
    );
    if (others.length > 0) throw mismatch();
  }

  /**
   * The funds' rows, written (`updated_at = updated_at`, nothing visible changes) in ascending id
   * order, so two writers never wait in a cycle. A write, not only FOR UPDATE: under REPEATABLE
   * READ or SERIALIZABLE a transaction whose snapshot predates another's committed change of the
   * fund then fails to serialize (40001, answered 409 BUSY) instead of reading an old balance
   * (review round 1 of #54; migration 20261129130300 does the same in the triggers). The API's
   * transactions are pinned to READ COMMITTED since MD-31; the write stays as defence in depth.
   */
  private async lockFunds(ids: string[]): Promise<Map<string, FundRow>> {
    // Lower case, as the rows come back: a route id typed in upper case is found in the map.
    const sorted = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
    for (const id of sorted) {
      const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
        UPDATE public.donation_funds SET updated_at = updated_at
        WHERE id = ${id}::uuid RETURNING id::text`;
      if (rows.length !== 1) throw new NotFoundException('Fund not found');
    }
    const funds = await this.db.tx.donationFund.findMany({ where: { id: { in: sorted } } });
    return new Map(funds.map((f) => [f.id, f]));
  }

  /** The fund's balance: the database's one definition (donation_fund_balance, MD-22). */
  private async balance(fundId: string): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ balance: bigint }[]>`
      SELECT public.donation_fund_balance(${fundId}::uuid) AS balance`;
    return Number(row!.balance);
  }

  /** The next receipt number of a fund's year: rolls back with the donation (no gaps). */
  private async nextReceiptNo(fundId: string, year: number): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO public.donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
      VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${fundId}::uuid, ${year}, 2, now())
      ON CONFLICT (tenant_id, fund_id, year)
        DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    return Number(row!.seq);
  }

  private async voidView(at: Date | null, reason: string | null, by: string | null) {
    if (!at || !reason || !by) return null;
    const names = await staffNames(this.db.tx, [by]);
    return { at: at.toISOString(), reason, by: staffRef(names, by) } satisfies DonationVoidView;
  }

  // ─────────────────────────── Funds ───────────────────────────

  async listFunds(): Promise<DonationFundsResponse> {
    const tx = this.db.tx;
    const { today } = await this.today();
    const monthStart = `${today.slice(0, 7)}-01`;
    const [funds, figures] = await Promise.all([
      tx.donationFund.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }] }),
      tx.$queryRaw<{ id: string; balance: bigint; month_in: bigint; month_out: bigint }[]>`
        SELECT f.id::text AS id,
               public.donation_fund_balance(f.id) AS balance,
               coalesce((SELECT sum(d.amount_paisa) FROM public.donations d
                         WHERE d.fund_id = f.id AND d.status = 'ACTIVE'
                           AND d.received_on >= ${monthStart}::date), 0)
             + coalesce((SELECT sum(t.amount_paisa) FROM public.fund_transfers t
                         WHERE t.to_fund_id = f.id AND t.status = 'ACTIVE'
                           AND t.transferred_on >= ${monthStart}::date), 0) AS month_in,
               coalesce((SELECT sum(x.amount_paisa) FROM public.fund_disbursements x
                         WHERE x.fund_id = f.id AND x.status = 'ACTIVE'
                           AND x.paid_on >= ${monthStart}::date), 0)
             + coalesce((SELECT sum(t.amount_paisa) FROM public.fund_transfers t
                         WHERE t.from_fund_id = f.id AND t.status = 'ACTIVE'
                           AND t.transferred_on >= ${monthStart}::date), 0) AS month_out
        FROM public.donation_funds f`,
    ]);
    const byId = new Map(figures.map((r) => [r.id, r]));
    return {
      today,
      funds: funds.map((f): DonationFundView => {
        const n = byId.get(f.id);
        return {
          ...fundRef(f),
          sortOrder: f.sortOrder,
          balancePaisa: Number(n?.balance ?? 0),
          month: { inPaisa: Number(n?.month_in ?? 0), outPaisa: Number(n?.month_out ?? 0) },
        };
      }),
      missingDefaults: DEFAULT_DONATION_FUNDS.filter(
        (d) => !funds.some((f) => f.receiptPrefix === d.receiptPrefix),
      ).length,
    };
  }

  private async fundView(id: string): Promise<DonationFundView> {
    const view = (await this.listFunds()).funds.find((f) => f.id === id);
    if (!view) throw new NotFoundException('Fund not found');
    return view;
  }

  private async assertNameFree(nameBn: string, exceptId: string | null): Promise<void> {
    const taken = await this.db.tx.donationFund.findFirst({
      where: { nameBn, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken) throw apiError(409, 'NAME_TAKEN', 'Another active fund has this name');
  }

  async createFund(input: CreateFundInput): Promise<DonationFundView> {
    const tx = this.db.tx;
    const prefix = await tx.donationFund.findFirst({
      where: { receiptPrefix: input.receiptPrefix },
      select: { id: true },
    });
    if (prefix) throw apiError(409, 'PREFIX_TAKEN', 'Another fund has this receipt prefix');
    await this.assertNameFree(input.nameBn, null);
    const fund = await tx.donationFund.create({
      data: {
        tenantId: this.context.requireTenantId(),
        kind: input.kind,
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        receiptPrefix: input.receiptPrefix,
        restricted: input.restricted,
        sortOrder: input.sortOrder,
        createdById: this.me(),
      },
    });
    await this.audit.record({
      entity: 'donation_fund',
      entityId: fund.id,
      action: 'CREATE',
      newValues: {
        kind: fund.kind,
        nameBn: fund.nameBn,
        nameEn: fund.nameEn,
        receiptPrefix: fund.receiptPrefix,
        restricted: fund.restricted,
      },
    });
    return this.fundView(fund.id);
  }

  /** "Create the usual funds" (MD-5): the defaults whose prefix the institute does not have. */
  async createDefaultFunds(): Promise<{ created: number }> {
    const tx = this.db.tx;
    // One run at a time per institute (two clicks at once would race on the prefixes).
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'donations-defaults:' || (SELECT app_current_tenant_id())::text, 0))`;
    const existing = await tx.donationFund.findMany({
      select: { receiptPrefix: true, nameBn: true, isActive: true },
    });
    let created = 0;
    for (const d of DEFAULT_DONATION_FUNDS) {
      if (existing.some((f) => f.receiptPrefix === d.receiptPrefix)) continue;
      if (existing.some((f) => f.isActive && f.nameBn === d.nameBn)) continue;
      await this.createFund({ ...d, nameEn: d.nameEn });
      created++;
    }
    return { created };
  }

  /**
   * Monthly chanda (DC-27): a fund is not closed while a pledge of it has not ended (its dues would
   * keep growing while every payment is refused); 409 saying how many. Under the fund's lock: a
   * pledge made or opened again takes the fund FOR SHARE, so it waits for the closing, or is seen.
   */
  private async assertNoLivePledges(fundId: string): Promise<void> {
    const current = monthOfDate((await this.today()).today);
    const pledges = await this.chanda.livePledges(fundId, current);
    if (pledges > 0) {
      throw apiError(
        409,
        'FUND_HAS_PLEDGES',
        'Monthly pledges of this fund are live: end them first',
        {
          pledges,
        },
      );
    }
  }

  async updateFund(id: string, input: UpdateFundInput): Promise<DonationFundView> {
    const fund = (await this.lockFunds([id])).get(id.toLowerCase())!;
    if (input.restricted === false && fund.restricted) {
      throw apiError(422, 'RESTRICTION_PERMANENT', 'A restricted fund stays restricted');
    }
    if (input.isActive === false && fund.isActive) await this.assertNoLivePledges(fund.id);
    const data: Prisma.DonationFundUpdateInput = {};
    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};
    const change = <K extends 'nameBn' | 'nameEn' | 'restricted' | 'isActive' | 'sortOrder'>(
      key: K,
      value: FundRow[K] | undefined,
    ) => {
      if (value === undefined || value === fund[key]) return;
      (data as Record<string, unknown>)[key] = value;
      oldValues[key] = fund[key];
      newValues[key] = value;
    };
    change('nameBn', input.nameBn);
    change('nameEn', input.nameEn);
    change('restricted', input.restricted);
    change('isActive', input.isActive);
    change('sortOrder', input.sortOrder);
    if (Object.keys(data).length === 0) return this.fundView(id);
    const nextName = input.nameBn ?? fund.nameBn;
    const nextActive = input.isActive ?? fund.isActive;
    if (nextActive && ('nameBn' in data || 'isActive' in data))
      await this.assertNameFree(nextName, id);
    await this.db.tx.donationFund.update({ where: { id }, data });
    await this.audit.record({
      entity: 'donation_fund',
      entityId: id,
      action: 'UPDATE',
      oldValues: oldValues as Prisma.InputJsonValue,
      newValues: newValues as Prisma.InputJsonValue,
    });
    return this.fundView(id);
  }

  // ─────────────────────────── Donors ───────────────────────────

  private async donorViews(rows: DonorRow[]): Promise<DonorView[]> {
    if (rows.length === 0) return [];
    const manages = await this.manages();
    const totals = await this.db.tx.donation.groupBy({
      by: ['donorId'],
      where: { donorId: { in: rows.map((r) => r.id) }, status: 'ACTIVE' },
      _count: { _all: true },
      _sum: { amountPaisa: true },
    });
    const byDonor = new Map(totals.map((t) => [t.donorId, t]));
    // Monthly chanda (build program item 6): pledges not ended and their dues (DC-10).
    const chanda = await this.chanda.donorChanda(
      rows.map((r) => r.id),
      monthOfDate((await this.today()).today),
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      // An accountant sees the name and a masked phone only (MD-9, MD-25): a home address or a
      // note such as "do not publish my name" is for OWNER/ADMIN.
      phone: r.phone ? (manages ? r.phone : maskPhone(r.phone)) : null,
      address: manages ? r.address : null,
      note: manages ? r.note : null,
      donations: {
        count: byDonor.get(r.id)?._count._all ?? 0,
        totalPaisa: byDonor.get(r.id)?._sum.amountPaisa ?? 0,
      },
      chanda: chanda.get(r.id) ?? { pledges: 0, duesPaisa: 0, closedDuesPaisa: 0 },
    }));
  }

  /**
   * Donors by name (contains) or by a whole phone number only: a part of a number would let an
   * accountant reveal the masked digits one guess at a time (MD-9). Empty: the latest 20.
   */
  async searchDonors(q: string): Promise<DonorView[]> {
    const phone = q ? normalizeBdPhone(q) : null;
    const where: Prisma.DonorWhereInput = !q
      ? {}
      : phone
        ? { phone }
        : { name: { contains: q, mode: 'insensitive' } };
    const rows = await this.db.tx.donor.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      take: 20,
    });
    return this.donorViews(rows);
  }

  /** A new donor's row and its audit (a donation's or a pledge's new donor, or the donors list). */
  async createDonorRow(input: DonorInput): Promise<DonorRow> {
    const donor = await this.db.tx.donor.create({
      data: {
        tenantId: this.context.requireTenantId(),
        name: input.name,
        phone: input.phone ?? null,
        address: input.address ?? null,
        note: input.note ?? null,
        createdById: this.me(),
      },
    });
    await this.audit.record({
      entity: 'donor',
      entityId: donor.id,
      action: 'CREATE',
      newValues: { name: donor.name, phone: donor.phone, address: donor.address },
    });
    return donor;
  }

  async createDonor(input: DonorInput): Promise<DonorView> {
    const [view] = await this.donorViews([await this.createDonorRow(input)]);
    return view!;
  }

  async updateDonor(id: string, input: UpdateDonorInput): Promise<DonorView> {
    const tx = this.db.tx;
    const donor = await tx.donor.findUnique({ where: { id } });
    if (!donor) throw new NotFoundException('Donor not found');
    const data: Prisma.DonorUpdateInput = {};
    const oldValues: Record<string, unknown> = {};
    for (const key of ['name', 'phone', 'address', 'note'] as const) {
      const value = input[key];
      if (value === undefined || value === donor[key]) continue;
      (data as Record<string, unknown>)[key] = value;
      oldValues[key] = donor[key];
    }
    if (Object.keys(data).length > 0) {
      await tx.donor.update({ where: { id }, data });
      await this.audit.record({
        entity: 'donor',
        entityId: id,
        action: 'UPDATE',
        oldValues: oldValues as Prisma.InputJsonValue,
        newValues: data as Prisma.InputJsonValue,
      });
    }
    const [view] = await this.donorViews([await tx.donor.findUniqueOrThrow({ where: { id } })]);
    return view!;
  }

  // ─────────────────────────── Donations ───────────────────────────

  /**
   * Whether a saved donation is this very request (review round 1 of #54, should-fix 2): every
   * field the client sent, and the same collector. A new donor matches only the donor that request
   * created (its audit row says so: `donorCreated`), with the same details; an existing donor only
   * by id, never one the request created.
   */
  private async sameDonation(
    previous: Prisma.DonationGetPayload<{ include: { donor: true } }>,
    input: DonationInput,
  ): Promise<boolean> {
    const [created, parts] = await Promise.all([
      this.db.tx.auditLog.findFirst({
        where: { entity: 'donation', entityId: previous.id, action: 'CREATE' },
        select: { newValues: true },
      }),
      this.chanda.receiptParts([previous.id]),
    ]);
    const values = (created?.newValues ?? null) as {
      donorCreated?: unknown;
      chandaFrom?: unknown;
    } | null;
    const createdWithIt = !!previous.donor && values?.donorCreated === true;
    // Monthly chanda (build program item 6): the same pledge (and month named), the same leaf.
    const { chanda, paperLeaf } = parts.get(previous.id)!;
    const leaf = input.paperLeaf ?? null;
    const sameChanda =
      (chanda?.pledgeId ?? null) === (input.pledgeId ?? null) &&
      (values?.chandaFrom ?? null) === (input.chandaFrom ?? null);
    const sameLeaf = leaf
      ? paperLeaf?.bookId === leaf.bookId &&
        paperLeaf.leafNo === leaf.leafNo &&
        paperLeaf.paperDate === (leaf.paperDate ?? null)
      : paperLeaf === null;
    const donor = input.newDonor
      ? createdWithIt &&
        previous.donor!.name === input.newDonor.name &&
        previous.donor!.phone === (input.newDonor.phone ?? null) &&
        previous.donor!.address === (input.newDonor.address ?? null) &&
        previous.donor!.note === (input.newDonor.note ?? null)
      : input.donorId
        ? previous.donorId === input.donorId && !createdWithIt
        : previous.donorId === null;
    return (
      donor &&
      sameChanda &&
      sameLeaf &&
      previous.fundId === input.fundId &&
      previous.amountPaisa === input.amountPaisa &&
      previous.method === input.method &&
      previous.reference === (input.reference ?? null) &&
      previous.note === (input.note ?? null) &&
      previous.collectedById === this.me()
    );
  }

  async record(input: DonationInput): Promise<DonationReceipt> {
    const tx = this.db.tx;
    await this.lockRequest(input.clientRequestId, 'DONATION');
    // A retry of a request that already succeeded gets the same receipt (checked under the lock).
    const previous = await tx.donation.findFirst({
      where: { clientRequestId: input.clientRequestId },
      include: { donor: true },
    });
    if (previous) {
      if (!(await this.sameDonation(previous, input))) throw mismatch();
      return { ...(await this.receipt(previous.id)), replayed: true };
    }
    const fund = await tx.donationFund.findUnique({ where: { id: input.fundId } });
    if (!fund) throw new NotFoundException('Fund not found');
    let donorId = input.donorId ?? null;
    if (donorId) {
      const donor = await tx.donor.findUnique({ where: { id: donorId }, select: { id: true } });
      if (!donor) throw new NotFoundException('Donor not found');
    }
    const reference = input.reference ?? null;
    if (reference && DONATION_METHODS_WITH_TRX.includes(input.method)) {
      // A bKash/Nagad TrxID counts once among live donations (MD-17), and a donation is refused
      // when the fees module already counts it (MD-26; fees refuse one a live donation uses, the
      // same way). Under the fees module's own per-TrxID lock, so this check and a fee of the same
      // TrxID never run at the same time: whichever commits first, the other sees it.
      const method = input.method as MobileTrxMethod;
      await this.feeTrxIds.lock(method, reference);
      if (
        (await this.trxIds.inUse(method, reference)) ||
        (await this.feeTrxIds.inUse(method, reference))
      ) {
        throw apiError(409, 'TRX_USED', 'This TrxID is already recorded');
      }
    }
    // The fund's row FOR SHARE (lock step 3; donations do not wait on each other), then whether
    // it is open: a concurrent closing waits for this donation or this sees it (review round 1).
    const [shared] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT is_active AS active FROM public.donation_funds WHERE id = ${fund.id}::uuid FOR SHARE`;
    if (!shared?.active) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    const { today } = await this.today();
    // Monthly chanda and a paper leaf (build program item 6): the pledge's row, then the book's,
    // written (lock steps 4 and 5), checked before the receipt number is taken.
    const plan = await this.chanda.plan(input, today);
    if (input.newDonor) donorId = (await this.createDonorRow(input.newDonor)).id;
    const year = Number(today.slice(0, 4));
    const receiptNo = await this.nextReceiptNo(fund.id, year);
    const donation = await tx.donation.create({
      data: {
        tenantId: this.context.requireTenantId(),
        fundId: fund.id,
        donorId,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference,
        receivedOn: dateToDb(today),
        receiptYear: year,
        receiptNo,
        note: input.note ?? null,
        collectedById: this.me(),
        clientRequestId: input.clientRequestId,
      },
      select: { id: true },
    });
    // Its months and leaf, before any other receipt number (the triggers check it is this one).
    await this.chanda.write(donation.id, plan);
    await this.audit.record({
      entity: 'donation',
      entityId: donation.id,
      action: 'CREATE',
      newValues: {
        receiptNumber: donationReceiptNumber(fund.receiptPrefix, year, receiptNo),
        fundId: fund.id,
        fundKind: fund.kind,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference,
        donorId,
        // A replay of this request is matched against the donor it created (sameDonation).
        donorCreated: !!input.newDonor,
        ...(plan.pledgeId
          ? {
              pledgeId: plan.pledgeId,
              chandaFrom: input.chandaFrom ?? null,
              chandaMonths: plan.months,
            }
          : {}),
        ...(plan.leaf ? { paperLeaf: plan.leaf } : {}),
      },
    });
    return this.receipt(donation.id);
  }

  async receipt(id: string): Promise<DonationReceipt> {
    const [receipt] = await this.receiptsOf([id]);
    if (!receipt) throw new NotFoundException('Receipt not found');
    return receipt;
  }

  /**
   * Receipts as printed, in receipt-number order (a fund's prefix, the year, the number); ids not
   * of this institute are left out. With what a chanda donation paid and its paper leaf (item 6).
   */
  async receiptsOf(ids: string[]): Promise<DonationReceipt[]> {
    const tx = this.db.tx;
    if (ids.length === 0) return [];
    const rows = await tx.donation.findMany({
      where: { id: { in: ids } },
      include: { fund: true, donor: { select: { id: true, name: true } } },
      orderBy: [{ fund: { receiptPrefix: 'asc' } }, { receiptYear: 'asc' }, { receiptNo: 'asc' }],
    });
    if (rows.length === 0) return [];
    const [tenant, names, parts] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { name: true } }),
      staffNames(tx, [
        ...new Set(
          rows.flatMap((d) => (d.voidedById ? [d.collectedById, d.voidedById] : [d.collectedById])),
        ),
      ]),
      this.chanda.receiptParts(rows.map((d) => d.id)),
    ]);
    return rows.map((d) => ({
      id: d.id,
      receiptNumber: donationReceiptNumber(d.fund.receiptPrefix, d.receiptYear, d.receiptNo),
      status: d.status,
      void:
        d.voidedAt && d.voidReason && d.voidedById
          ? {
              at: d.voidedAt.toISOString(),
              reason: d.voidReason,
              by: staffRef(names, d.voidedById),
            }
          : null,
      fund: fundRef(d.fund),
      donor: d.donor,
      amountPaisa: d.amountPaisa,
      method: d.method,
      reference: d.reference,
      note: d.note,
      receivedOn: dateFromDb(d.receivedOn),
      createdAt: d.createdAt.toISOString(),
      institute: { name: tenant.name },
      collectedBy: staffRef(names, d.collectedById),
      ...parts.get(d.id)!,
    }));
  }

  /** The day's donations (today by default), newest first, void ones included. */
  async listReceipts(query: {
    date?: IsoDate;
    page: number;
    pageSize: number;
  }): Promise<DonationReceiptsPage> {
    const day = query.date ?? (await this.today()).today;
    const where = { receivedOn: dateToDb(day) };
    const [rows, total] = await Promise.all([
      this.db.tx.donation.findMany({
        where,
        include: {
          fund: { select: { id: true, nameBn: true, nameEn: true, receiptPrefix: true } },
          donor: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.db.tx.donation.count({ where }),
    ]);
    const items = rows.map((d): DonationSummary => ({
      id: d.id,
      receiptNumber: donationReceiptNumber(d.fund.receiptPrefix, d.receiptYear, d.receiptNo),
      status: d.status,
      fund: { id: d.fund.id, nameBn: d.fund.nameBn, nameEn: d.fund.nameEn },
      donorName: d.donor?.name ?? null,
      amountPaisa: d.amountPaisa,
      method: d.method,
      receivedOn: dateFromDb(d.receivedOn),
    }));
    return { items, page: query.page, pageSize: query.pageSize, total };
  }

  /** OWNER/ADMIN: void a donation once; refused when its fund already spent the money (MD-13). */
  async voidDonation(id: string, reason: string): Promise<DonationReceipt> {
    const tx = this.db.tx;
    const found = await tx.donation.findUnique({ where: { id }, select: { fundId: true } });
    if (!found) throw new NotFoundException('Receipt not found');
    await this.lockFunds([found.fundId]);
    const d = await tx.donation.findUniqueOrThrow({ where: { id } });
    if (d.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This donation is already void');
    const balance = await this.balance(d.fundId);
    if (balance - d.amountPaisa < 0) throw lowBalance(balance);
    await tx.donation.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.clock.now(),
        voidedById: this.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'donation',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason },
    });
    return this.receipt(id);
  }

  // ─────────────────────────── Disbursements ───────────────────────────

  async disbursement(id: string): Promise<FundDisbursementView> {
    const tx = this.db.tx;
    const d = await tx.fundDisbursement.findUnique({
      where: { id },
      include: {
        fund: true,
        student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    if (!d) throw new NotFoundException('Disbursement not found');
    const names = await staffNames(tx, [d.recordedById]);
    return {
      id: d.id,
      fund: fundRef(d.fund),
      amountPaisa: d.amountPaisa,
      paidOn: dateFromDb(d.paidOn),
      purpose: d.purpose,
      beneficiary: d.student
        ? {
            studentId: d.student.id,
            studentCode: d.student.studentCode,
            name: d.student.nameBn ?? d.student.nameEn ?? d.student.studentCode,
          }
        : d.beneficiaryName
          ? { studentId: null, studentCode: null, name: d.beneficiaryName }
          : null,
      note: d.note,
      status: d.status,
      void: await this.voidView(d.voidedAt, d.voidReason, d.voidedById),
      recordedBy: staffRef(names, d.recordedById),
    };
  }

  async disburse(input: DisbursementInput): Promise<FundDisbursementView> {
    const tx = this.db.tx;
    await this.lockRequest(input.clientRequestId, 'DISBURSEMENT');
    const previous = await tx.fundDisbursement.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      const same =
        previous.fundId === input.fundId &&
        previous.amountPaisa === input.amountPaisa &&
        previous.purpose === input.purpose &&
        previous.studentId === (input.studentId ?? null) &&
        previous.beneficiaryName === (input.beneficiaryName ?? null) &&
        previous.note === (input.note ?? null) &&
        previous.recordedById === this.me();
      if (!same) throw mismatch();
      return { ...(await this.disbursement(previous.id)), replayed: true };
    }
    const fund = (await this.lockFunds([input.fundId])).get(input.fundId)!;
    if (!fund.isActive) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    const studentId = input.studentId ?? null;
    if (studentId) {
      const student = await tx.student.findFirst({
        where: { id: studentId, deletedAt: null },
        select: { id: true },
      });
      if (!student) throw new NotFoundException('Student not found');
    }
    const beneficiaryName = input.beneficiaryName ?? null;
    if (fund.restricted && !studentId && !beneficiaryName) {
      throw apiError(422, 'BENEFICIARY_REQUIRED', 'A restricted fund pays a named beneficiary');
    }
    const balance = await this.balance(fund.id);
    if (balance < input.amountPaisa) throw lowBalance(balance);
    const { today } = await this.today();
    const row = await tx.fundDisbursement.create({
      data: {
        tenantId: this.context.requireTenantId(),
        fundId: fund.id,
        amountPaisa: input.amountPaisa,
        paidOn: dateToDb(today),
        purpose: input.purpose,
        studentId,
        beneficiaryName,
        note: input.note ?? null,
        recordedById: this.me(),
        clientRequestId: input.clientRequestId,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'fund_disbursement',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        fundId: fund.id,
        fundKind: fund.kind,
        amountPaisa: input.amountPaisa,
        purpose: input.purpose,
        studentId,
        beneficiaryName,
      },
    });
    return this.disbursement(row.id);
  }

  async voidDisbursement(id: string, reason: string): Promise<FundDisbursementView> {
    const tx = this.db.tx;
    const found = await tx.fundDisbursement.findUnique({ where: { id }, select: { fundId: true } });
    if (!found) throw new NotFoundException('Disbursement not found');
    await this.lockFunds([found.fundId]);
    const d = await tx.fundDisbursement.findUniqueOrThrow({ where: { id } });
    if (d.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This entry is already void');
    await tx.fundDisbursement.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.clock.now(),
        voidedById: this.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'fund_disbursement',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason },
    });
    return this.disbursement(id);
  }

  // ─────────────────────────── Transfers ───────────────────────────

  async transferView(id: string): Promise<FundTransferView> {
    const tx = this.db.tx;
    const t = await tx.fundTransfer.findUnique({
      where: { id },
      include: { fromFund: true, toFund: true },
    });
    if (!t) throw new NotFoundException('Transfer not found');
    const names = await staffNames(tx, [t.recordedById]);
    return {
      id: t.id,
      from: fundRef(t.fromFund),
      to: fundRef(t.toFund),
      amountPaisa: t.amountPaisa,
      transferredOn: dateFromDb(t.transferredOn),
      reason: t.reason,
      status: t.status,
      void: await this.voidView(t.voidedAt, t.voidReason, t.voidedById),
      recordedBy: staffRef(names, t.recordedById),
    };
  }

  /** OWNER/ADMIN: never out of a restricted fund (review focus 1), never below zero. */
  async transfer(input: TransferInput): Promise<FundTransferView> {
    const tx = this.db.tx;
    await this.lockRequest(input.clientRequestId, 'TRANSFER');
    const previous = await tx.fundTransfer.findFirst({
      where: { clientRequestId: input.clientRequestId },
    });
    if (previous) {
      const same =
        previous.fromFundId === input.fromFundId &&
        previous.toFundId === input.toFundId &&
        previous.amountPaisa === input.amountPaisa &&
        previous.reason === input.reason &&
        previous.recordedById === this.me();
      if (!same) throw mismatch();
      return { ...(await this.transferView(previous.id)), replayed: true };
    }
    const funds = await this.lockFunds([input.fromFundId, input.toFundId]);
    const from = funds.get(input.fromFundId)!;
    const to = funds.get(input.toFundId)!;
    if (!from.isActive || !to.isActive) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    if (from.restricted) {
      throw apiError(
        422,
        'FUND_RESTRICTED',
        'Nothing is ever transferred out of a restricted fund',
      );
    }
    const balance = await this.balance(from.id);
    if (balance < input.amountPaisa) throw lowBalance(balance);
    const { today } = await this.today();
    const row = await tx.fundTransfer.create({
      data: {
        tenantId: this.context.requireTenantId(),
        fromFundId: from.id,
        toFundId: to.id,
        amountPaisa: input.amountPaisa,
        transferredOn: dateToDb(today),
        reason: input.reason,
        recordedById: this.me(),
        clientRequestId: input.clientRequestId,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'fund_transfer',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        fromFundId: from.id,
        toFundId: to.id,
        amountPaisa: input.amountPaisa,
        reason: input.reason,
      },
    });
    return this.transferView(row.id);
  }

  /** A transfer's void takes the money back out of its destination: never below zero (MD-14). */
  async voidTransfer(id: string, reason: string): Promise<FundTransferView> {
    const tx = this.db.tx;
    const found = await tx.fundTransfer.findUnique({
      where: { id },
      select: { fromFundId: true, toFundId: true },
    });
    if (!found) throw new NotFoundException('Transfer not found');
    await this.lockFunds([found.fromFundId, found.toFundId]);
    const t = await tx.fundTransfer.findUniqueOrThrow({ where: { id } });
    if (t.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This entry is already void');
    const balance = await this.balance(t.toFundId);
    if (balance - t.amountPaisa < 0) throw lowBalance(balance);
    await tx.fundTransfer.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.clock.now(),
        voidedById: this.me(),
        voidReason: reason,
      },
    });
    await this.audit.record({
      entity: 'fund_transfer',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason },
    });
    return this.transferView(id);
  }
}
