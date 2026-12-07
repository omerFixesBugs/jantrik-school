import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  BAZAR_MAX_PHOTOS,
  STAFF_ROLE_VALUES,
  bazarChangeProblem,
  bazarDateProblem,
  bazarMonthDays,
  bazarTotals,
  bazarWindow,
  dateFromDb,
  dateToDb,
  monthBounds,
  monthMealCount,
  toCsv,
  todayAt,
  type BazarBuyer,
  type BazarCategory,
  type BazarDayView,
  type BazarEntryView,
  type BazarMethod,
  type BazarMonthView,
  type BazarPrintHeader,
  type CreateBazarEntry,
  type IsoDate,
  type Role,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUploads, type UploadedImage } from '../files/files.module.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { RequestTransaction } from '../tenancy/request-transaction.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

/** Who may use the ledger at all (the routes' @Roles), checked again when a photo is stored. */
export const BAZAR_ROLES = ['OWNER', 'ADMIN', 'ACCOUNTANT'] as const satisfies readonly Role[];

const STAFF = [...STAFF_ROLE_VALUES] as Role[];

/** Taka with two decimals, ASCII digits (the CSVs' form). */
const taka = (paisa: number) => (paisa / 100).toFixed(2);

const CATEGORY_BN: Record<BazarCategory, string> = {
  BAZAR: 'বাজার',
  FUEL: 'জ্বালানি',
  STAFF: 'রান্নার লোকের মজুরি',
  UTENSILS: 'হাঁড়ি-পাতিল ও সরঞ্জাম',
  OTHER: 'অন্যান্য',
};
const CATEGORY_EN: Record<BazarCategory, string> = {
  BAZAR: 'Bazar',
  FUEL: 'Fuel',
  STAFF: 'Cooks’ wages',
  UTENSILS: 'Pots and utensils',
  OTHER: 'Other',
};
const METHOD_BN: Record<BazarMethod, string> = {
  CASH: 'নগদ',
  BKASH: 'বিকাশ',
  NAGAD: 'নগদ (মোবাইল)',
  BANK: 'ব্যাংক',
  OTHER: 'অন্যান্য',
};
const METHOD_EN: Record<BazarMethod, string> = {
  CASH: 'Cash',
  BKASH: 'bKash',
  NAGAD: 'Nagad',
  BANK: 'Bank',
  OTHER: 'Other',
};

const select = {
  id: true,
  spentOn: true,
  category: true,
  items: true,
  amountPaisa: true,
  method: true,
  reference: true,
  buyerUserId: true,
  buyerName: true,
  shopName: true,
  note: true,
  status: true,
  voidedAt: true,
  voidedById: true,
  voidReason: true,
  recordedById: true,
  recordedOn: true,
  clientRequestId: true,
  createdAt: true,
  photos: {
    select: { id: true, fileId: true, position: true },
    orderBy: { position: 'asc' },
  },
} as const satisfies Prisma.BazarEntrySelect;
type EntryRow = Prisma.BazarEntryGetPayload<{ select: typeof select }>;

/** What a view needs to know about the caller (computed once per request). */
interface Caller {
  today: IsoDate;
  me: string;
  manages: boolean;
}

const mismatch = () =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', 'This request id was used for another entry');

const problemError = (problem: 'ALREADY_VOID' | 'ENTRY_CLOSED' | 'NOT_OWN_ENTRY') =>
  problem === 'ALREADY_VOID'
    ? apiError(409, 'ALREADY_VOID', 'This entry is already void')
    : problem === 'ENTRY_CLOSED'
      ? apiError(409, 'ENTRY_CLOSED', 'This entry can no longer be changed')
      : apiError(403, 'NOT_OWN_ENTRY', 'Only the person who recorded it may change this entry');

/**
 * The boarding bazar ledger (build program item 8, docs/boarding.md → The bazar ledger): the
 * kitchen's daily bazar and expense entries with photos of the shop's memo. Money is never edited
 * or deleted: an entry is voided once with a reason (BZ-9); a memo photo is never removed (BZ-10).
 * Nothing here posts into the books (BZ-1); a later read-only money-events interface will.
 *
 * Locks, always in this order: the request id's advisory lock (creates and photos), then the
 * entry's row (`FOR NO KEY UPDATE`: a void and a photo of one entry queue; the database's photo
 * trigger takes it `FOR SHARE` as well), then the institute's file lock (FileStore.put).
 */
@Injectable()
export class BazarService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly access: TenantAccessService,
    private readonly clock: Clock,
    private readonly uploads: ImageUploads,
    private readonly transaction: RequestTransaction,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  private async caller(): Promise<Caller> {
    const me = this.context.requirePrincipal();
    const [t, roles] = await Promise.all([
      this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } }),
      this.access.getRoles(me.tenantId!, me.userId),
    ]);
    return {
      today: todayAt(t.timezone, this.clock.now()),
      me: me.userId,
      manages: roles.includes('OWNER') || roles.includes('ADMIN'),
    };
  }

  // ─────────────────────────── Reading ───────────────────────────

  async day(date?: IsoDate): Promise<BazarDayView> {
    const c = await this.caller();
    const day = date ?? c.today;
    const rows = await this.db.tx.bazarEntry.findMany({
      where: { spentOn: dateToDb(day) },
      select,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const entries = await this.views(rows, c);
    return {
      date: day,
      today: c.today,
      window: bazarWindow(c.today),
      entries,
      totals: bazarTotals(entries),
      manages: c.manages,
    };
  }

  async month(month?: string): Promise<BazarMonthView> {
    const c = await this.caller();
    const m = month ?? c.today.slice(0, 7);
    const { from, to } = monthBounds(m);
    const rows = await this.db.tx.bazarEntry.findMany({
      where: { spentOn: { gte: dateToDb(from), lte: dateToDb(to) } },
      select,
      orderBy: [{ spentOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const entries = await this.views(rows, c);
    return {
      month: m,
      today: c.today,
      window: bazarWindow(c.today),
      totals: bazarTotals(entries),
      days: bazarMonthDays(m, entries),
      entries,
      meals: await this.meals(m, c.today),
      header: await this.header(),
    };
  }

  /**
   * The month as CSV (BZ-12): every entry, voided ones marked with their reason, then the totals
   * by category and the month's total (live entries only). BOM, ASCII digits, formula-safe cells.
   */
  async monthCsv(
    month: string | undefined,
    locale: 'bn' | 'en',
  ): Promise<{ filename: string; csv: string }> {
    const view = await this.month(month);
    const bn = locale === 'bn';
    const categories = bn ? CATEGORY_BN : CATEGORY_EN;
    const methods = bn ? METHOD_BN : METHOD_EN;
    const name = (p: { name: string; nameBn: string | null }) =>
      bn ? p.nameBn || p.name : p.name || p.nameBn || '';
    const header = bn
      ? [
          'তারিখ',
          'খাত',
          'কী কেনা হলো',
          'টাকা',
          'মাধ্যম',
          'রেফারেন্স',
          'কে কিনলেন',
          'দোকান',
          'নোট',
          'মেমোর ছবি',
          'অবস্থা',
          'বাতিলের কারণ',
          'লিখেছেন',
        ]
      : [
          'Date',
          'Category',
          'Items',
          'Amount',
          'Method',
          'Reference',
          'Bought by',
          'Shop',
          'Note',
          'Memo photos',
          'Status',
          'Void reason',
          'Recorded by',
        ];
    const rows = view.entries.map((e) => [
      e.spentOn,
      categories[e.category],
      e.items,
      taka(e.amountPaisa),
      methods[e.method],
      e.reference ?? '',
      name(e.buyer),
      e.shopName ?? '',
      e.note ?? '',
      e.photos.length,
      e.status === 'VOID' ? (bn ? 'বাতিল' : 'Void') : bn ? 'বহাল' : 'Live',
      e.void?.reason ?? '',
      name(e.recordedBy),
    ]);
    const institute = bn
      ? view.header.nameBn || view.header.name
      : view.header.nameEn || view.header.name;
    return {
      filename: `bazar-${view.month}.csv`,
      csv: toCsv([
        [institute, bn ? `বাজার খাতা ${view.month}` : `Bazar ledger ${view.month}`],
        [],
        header,
        ...rows,
        [],
        [bn ? 'খাত' : 'Category', bn ? 'টাকা' : 'Amount', bn ? 'এন্ট্রি' : 'Entries'],
        ...view.totals.byCategory.map((c) => [categories[c.category], taka(c.totalPaisa), c.count]),
        [bn ? 'মোট' : 'Total', taka(view.totals.totalPaisa), view.totals.count],
        [
          bn ? 'বাতিল এন্ট্রি (মোটে নেই)' : 'Voided entries (not in the total)',
          view.totals.voidCount,
        ],
      ]),
    };
  }

  /** The kitchen count summed over the month's days up to today (BZ-13); null with no member. */
  private async meals(month: string, today: IsoDate): Promise<BazarMonthView['meals']> {
    const { from, to } = monthBounds(month);
    const members = await this.db.tx.mealPlanMember.findMany({
      where: {
        fromDate: { lte: dateToDb(to) },
        OR: [{ toDate: null }, { toDate: { gte: dateToDb(from) } }],
      },
      select: {
        studentId: true,
        mealPlanId: true,
        fromDate: true,
        toDate: true,
        mealPlan: { select: { id: true, meals: true } },
      },
    });
    if (members.length === 0) return null;
    const absences = await this.db.tx.mealAbsence.findMany({
      where: { onDate: { gte: dateToDb(from), lte: dateToDb(to) } },
      select: { studentId: true, onDate: true, meal: true },
    });
    const plans = new Map(members.map((m) => [m.mealPlan.id, m.mealPlan]));
    const through = today < to ? today : to;
    return {
      count: monthMealCount({
        month,
        through,
        plans: [...plans.values()],
        members: members.map((m) => ({
          studentId: m.studentId,
          planId: m.mealPlanId,
          from: dateFromDb(m.fromDate),
          to: m.toDate ? dateFromDb(m.toDate) : null,
        })),
        absences: absences.map((a) => ({
          studentId: a.studentId,
          date: dateFromDb(a.onDate),
          meal: a.meal,
        })),
      }),
      through,
    };
  }

  /** The institute as the printed ledger carries it (the documents' header). */
  private async header(): Promise<BazarPrintHeader> {
    const [tenant, profile] = await Promise.all([
      this.db.tx.tenant.findFirstOrThrow({ select: { name: true } }),
      this.db.tx.instituteProfile.findFirst({
        select: {
          nameBn: true,
          nameEn: true,
          addressBn: true,
          addressEn: true,
          phone: true,
          headTitleBn: true,
          headTitleEn: true,
          logoFileId: true,
        },
      }),
    ]);
    return {
      name: tenant.name,
      nameBn: profile?.nameBn ?? null,
      nameEn: profile?.nameEn ?? null,
      addressBn: profile?.addressBn ?? null,
      addressEn: profile?.addressEn ?? null,
      phone: profile?.phone ?? null,
      headTitleBn: profile?.headTitleBn ?? null,
      headTitleEn: profile?.headTitleEn ?? null,
      logoFileId: profile?.logoFileId ?? null,
    };
  }

  async entry(id: string): Promise<BazarEntryView> {
    const row = await this.db.tx.bazarEntry.findUnique({ where: { id }, select });
    if (!row) throw new NotFoundException('Entry not found');
    return (await this.views([row], await this.caller()))[0]!;
  }

  /** The institute's active staff, for "who bought it" (BZ-8): names only. */
  async buyers(): Promise<BazarBuyer[]> {
    const rows = await this.db.tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: STAFF } },
      select: { userId: true },
    });
    const ids = [...new Set(rows.map((r) => r.userId))];
    const names = await staffNames(this.db.tx, ids);
    return ids
      .map((userId) => ({ userId, ...(names.get(userId) ?? { name: '', nameBn: null }) }))
      .filter((b) => b.name || b.nameBn)
      .sort((a, b) => (a.nameBn ?? a.name).localeCompare(b.nameBn ?? b.name, 'bn'));
  }

  /** The id of an entry's photo's file, for GET …/photos/:photoId (404 when not that entry's). */
  async photoFileId(entryId: string, photoId: string): Promise<string | null> {
    const photo = await this.db.tx.bazarEntryPhoto.findFirst({
      where: { id: photoId, entryId },
      select: { fileId: true },
    });
    if (!photo) throw new NotFoundException('Photo not found');
    return photo.fileId;
  }

  private async views(rows: EntryRow[], c: Caller): Promise<BazarEntryView[]> {
    if (rows.length === 0) return [];
    const people = new Set<string>();
    for (const r of rows) {
      people.add(r.recordedById);
      if (r.buyerUserId) people.add(r.buyerUserId);
      if (r.voidedById) people.add(r.voidedById);
    }
    const [names, metas] = await Promise.all([
      staffNames(this.db.tx, [...people]),
      this.files.metaMany(rows.flatMap((r) => r.photos.map((p) => p.fileId))),
    ]);
    const meta = new Map(metas.map((m) => [m.id, m]));
    return rows.map((r) => {
      const spentOn = dateFromDb(r.spentOn);
      const recordedOn = dateFromDb(r.recordedOn);
      const buyer = r.buyerUserId ? staffRef(names, r.buyerUserId) : null;
      return {
        id: r.id,
        spentOn,
        category: r.category as BazarCategory,
        items: r.items,
        amountPaisa: r.amountPaisa,
        method: r.method as BazarMethod,
        reference: r.reference,
        buyer: buyer
          ? { userId: buyer.id, name: buyer.name, nameBn: buyer.nameBn }
          : { userId: null, name: r.buyerName ?? '', nameBn: null },
        shopName: r.shopName,
        note: r.note,
        status: r.status,
        void:
          r.status === 'VOID' && r.voidedAt && r.voidedById
            ? {
                at: r.voidedAt.toISOString(),
                reason: r.voidReason ?? '',
                by: staffRef(names, r.voidedById),
              }
            : null,
        recordedBy: staffRef(names, r.recordedById),
        recordedAt: r.createdAt.toISOString(),
        recordedOn,
        photos: r.photos.flatMap((p) => {
          const m = meta.get(p.fileId);
          return m
            ? [
                {
                  id: p.id,
                  fileId: p.fileId,
                  position: p.position,
                  width: m.width,
                  height: m.height,
                  sizeBytes: m.sizeBytes,
                },
              ]
            : [];
        }),
        canChange:
          bazarChangeProblem({
            entry: { status: r.status, spentOn, recordedById: r.recordedById, recordedOn },
            today: c.today,
            me: c.me,
            manages: c.manages,
          }) === null,
      };
    });
  }

  // ─────────────────────────── Writing ───────────────────────────

  /** One writer per request id: a retry in flight waits for the first, then finds its row. */
  private async lockRequest(kind: 'entry' | 'photo', id: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        ${`bazar-${kind}-req:`} || (SELECT app_current_tenant_id())::text || ':' || ${id}, 0))`;
  }

  /** The entry's row, locked against a void or a photo of it in another transaction (404). */
  private async lockEntry(id: string): Promise<EntryRow> {
    const locked = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM bazar_entries WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (locked.length === 0) throw new NotFoundException('Entry not found');
    return this.db.tx.bazarEntry.findUniqueOrThrow({ where: { id }, select });
  }

  /** May the caller void this entry or add a photo to it now? Throws the reason if not. */
  private assertChangeable(row: EntryRow, c: Caller): void {
    const problem = bazarChangeProblem({
      entry: {
        status: row.status,
        spentOn: dateFromDb(row.spentOn),
        recordedById: row.recordedById,
        recordedOn: dateFromDb(row.recordedOn),
      },
      today: c.today,
      me: c.me,
      manages: c.manages,
    });
    if (problem) throw problemError(problem);
  }

  async create(input: CreateBazarEntry): Promise<BazarEntryView> {
    const tx = this.db.tx;
    const c = await this.caller();
    await this.lockRequest('entry', input.clientRequestId);
    const previous = await tx.bazarEntry.findFirst({
      where: { clientRequestId: input.clientRequestId },
      select,
    });
    if (previous) {
      const same =
        dateFromDb(previous.spentOn) === input.spentOn &&
        previous.category === input.category &&
        previous.items === input.items &&
        previous.amountPaisa === input.amountPaisa &&
        previous.method === input.method &&
        previous.reference === input.reference &&
        previous.buyerUserId === input.buyerUserId &&
        previous.buyerName === input.buyerName &&
        previous.shopName === input.shopName &&
        previous.note === input.note &&
        previous.recordedById === c.me;
      if (!same) throw mismatch();
      return { ...(await this.views([previous], c))[0]!, replayed: true };
    }
    const dateProblem = bazarDateProblem(input.spentOn, c.today);
    if (dateProblem === 'FUTURE_DATE') {
      throw apiError(422, 'FUTURE_DATE', 'An entry is never dated after today');
    }
    if (dateProblem === 'TOO_OLD') {
      throw apiError(422, 'TOO_OLD', 'An entry is dated this month or the month before', {
        from: bazarWindow(c.today).from,
      });
    }
    if (input.buyerUserId) {
      // Users are global: the buyer must be staff of this institute (the key cannot say so).
      const staff = await tx.membership.findFirst({
        where: { userId: input.buyerUserId, status: 'ACTIVE', role: { in: STAFF } },
        select: { id: true },
      });
      if (!staff) {
        throw apiError(422, 'BUYER_NOT_STAFF', 'The buyer is not staff of this institute', {
          field: 'buyerUserId',
        });
      }
    }
    const row = await tx.bazarEntry.create({
      data: {
        tenantId: this.context.requireTenantId(),
        spentOn: dateToDb(input.spentOn),
        category: input.category,
        items: input.items,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference: input.reference,
        buyerUserId: input.buyerUserId,
        buyerName: input.buyerName,
        shopName: input.shopName,
        note: input.note,
        recordedById: c.me,
        // The API's today, the day the accountant's same-day rule reads (BZ-16).
        recordedOn: dateToDb(c.today),
        clientRequestId: input.clientRequestId,
      },
      select,
    });
    await this.audit.record({
      entity: 'bazar_entry',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        spentOn: input.spentOn,
        category: input.category,
        items: input.items,
        amountPaisa: input.amountPaisa,
        method: input.method,
        reference: input.reference,
        buyerUserId: input.buyerUserId,
        buyerName: input.buyerName,
        shopName: input.shopName,
        note: input.note,
        recordedOn: c.today,
      },
    });
    return (await this.views([row], c))[0]!;
  }

  async void(id: string, reason: string): Promise<BazarEntryView> {
    const c = await this.caller();
    const row = await this.lockEntry(id);
    this.assertChangeable(row, c);
    const voided = await this.db.tx.bazarEntry.update({
      where: { id },
      data: { status: 'VOID', voidedAt: this.clock.now(), voidedById: c.me, voidReason: reason },
      select,
    });
    await this.audit.record({
      entity: 'bazar_entry',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason, amountPaisa: row.amountPaisa },
    });
    return (await this.views([voided], c))[0]!;
  }

  /**
   * POST /boarding/bazar/entries/:id/photos, an @OwnTransaction route (docs/files.md): a short
   * transaction refuses a wrong entry, a lost right or a replay before anything is decoded; the
   * image is then decoded and re-encoded holding no database connection; one short transaction
   * stores it. A retry with the same `requestId` stores nothing twice (BZ-11).
   */
  async addPhoto(
    entryId: string,
    requestId: string,
    upload: UploadedImage | undefined,
  ): Promise<BazarEntryView> {
    const early = await this.transaction.run(
      async () => (await this.photoCheck(entryId, requestId)).replay,
      { roles: BAZAR_ROLES },
    );
    if (early) return early;
    const image = await this.uploads.prepare('BAZAR_MEMO', upload);
    return this.transaction.run(
      async () => {
        const check = await this.photoCheck(entryId, requestId);
        if (check.replay) return check.replay;
        const position = Math.max(0, ...check.row.photos.map((p) => p.position)) + 1;
        const stored = await this.uploads.store(image, null);
        const photo = await this.db.tx.bazarEntryPhoto.create({
          data: {
            tenantId: this.context.requireTenantId(),
            entryId,
            fileId: stored.id,
            position,
            addedById: check.caller.me,
            clientRequestId: requestId,
          },
          select: { id: true },
        });
        await this.audit.record({
          entity: 'bazar_entry',
          entityId: entryId,
          action: 'UPDATE',
          newValues: { photoAdded: { photoId: photo.id, fileId: stored.id, position } },
        });
        return this.entry(entryId);
      },
      { roles: BAZAR_ROLES },
    );
  }

  /**
   * Before storing a photo: the request id's lock, then a replay (the same entry and person: the
   * entry as it is now) or the entry's lock and every refusal (404, void, closed, not one's own,
   * four already).
   */
  private async photoCheck(
    entryId: string,
    requestId: string,
  ): Promise<
    | { replay: BazarEntryView; row?: never; caller?: never }
    | { replay: null; row: EntryRow; caller: Caller }
  > {
    await this.lockRequest('photo', requestId);
    const c = await this.caller();
    const previous = await this.db.tx.bazarEntryPhoto.findFirst({
      where: { clientRequestId: requestId },
      select: { entryId: true, addedById: true },
    });
    if (previous) {
      if (previous.entryId !== entryId || previous.addedById !== c.me) throw mismatch();
      return { replay: { ...(await this.entry(entryId)), replayed: true } };
    }
    const row = await this.lockEntry(entryId);
    this.assertChangeable(row, c);
    if (row.photos.length >= BAZAR_MAX_PHOTOS) {
      throw apiError(409, 'TOO_MANY_PHOTOS', `An entry has at most ${BAZAR_MAX_PHOTOS} photos`);
    }
    return { replay: null, row, caller: c };
  }
}
