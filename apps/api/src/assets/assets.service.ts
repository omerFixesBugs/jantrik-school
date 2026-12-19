import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  ASSET_CONDITION_LABELS,
  ASSET_LIMITS,
  ASSET_OFF_HAND,
  ASSET_STATUS_LABELS,
  ASSET_TRACKED_FIELDS,
  addDays,
  assetChanges,
  dateFromDb,
  dateToDb,
  emptyAssetConditionCounts,
  emptyAssetStatusCounts,
  normalizeAssetTag,
  toAsciiDigits,
  toCsv,
  type AssetChangeView,
  type AssetCondition,
  type AssetCountRow,
  type AssetCreated,
  type AssetDetail,
  type AssetLabels,
  type AssetList,
  type AssetListItem,
  type AssetListQuery,
  type AssetLogEntryView,
  type AssetNamed,
  type AssetServiceDue,
  type AssetStatus,
  type AssetStoredChanges,
  type AssetSummary,
  type AssetTagLookup,
  type CreateAsset,
  type IsoDate,
  type PersonRef,
  type UpdateAsset,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { AssetsAccessService } from './assets-access.service.js';
import { AssetsListsService } from './assets-lists.service.js';

const NAMED = { select: { id: true, nameBn: true, nameEn: true } } as const;

const ITEM = {
  id: true,
  tagCode: true,
  name: true,
  brandModel: true,
  serialNo: true,
  custodianUserId: true,
  condition: true,
  status: true,
  nextServiceOn: true,
  category: NAMED,
  location: NAMED,
} satisfies Prisma.AssetSelect;

type ItemRow = Prisma.AssetGetPayload<{ select: typeof ITEM }>;

/** The editable columns (PATCH compares them with the row); dates are compared as days. */
const EDITABLE = [
  'name',
  'categoryId',
  'locationId',
  'brandModel',
  'serialNo',
  'acquiredOn',
  'custodianUserId',
  'note',
  'condition',
  'status',
  'nextServiceOn',
] as const;
const DATES = new Set<string>(['acquiredOn', 'nextServiceOn']);

const onHand: Prisma.AssetWhereInput = { status: { notIn: [...ASSET_OFF_HAND] } };

/** Staff names for these ids (nulls skipped). */
const namesOf = (tx: Db['tx'], ids: (string | null | undefined)[]) =>
  staffNames(tx, [...new Set(ids.filter((x): x is string => !!x))]);

/**
 * The register (phase 2 item 6, P2-6.3 to P2-6.7): the list and its CSV, an asset's page with its
 * log, a scanned tag, adding (one, N alike, or a typed tag) and editing (a CHANGE entry for the
 * location, condition, status or custodian), labels, the summary and service due. Every staff role
 * reads; OWNER/ADMIN write, print labels and take the CSV. Every write is audited.
 */
@Injectable()
export class AssetsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: AssetsAccessService,
    private readonly lists: AssetsListsService,
  ) {}

  // ─────────────────────────── Reading ───────────────────────────

  /** GET /assets (every staff role): the filters, at most `listRows`, in tag order. */
  async list(q: AssetListQuery): Promise<AssetList> {
    const tx = this.db.tx;
    const where = this.where(q);
    const total = await tx.asset.count({ where });
    const rows = await tx.asset.findMany({
      where,
      orderBy: [{ tagCode: 'asc' }],
      take: ASSET_LIMITS.listRows,
      select: ITEM,
    });
    return {
      today: await this.access.today(),
      items: await this.items(rows),
      total,
      truncated: total > rows.length,
    };
  }

  /** GET /assets/tag/:code (every staff role): the asset a label names, in this institute. */
  async byTag(raw: string): Promise<AssetTagLookup> {
    const tagCode = normalizeAssetTag(raw);
    const row = tagCode
      ? await this.db.tx.asset.findUnique({
          where: { tenantId_tagCode: { tenantId: this.access.tenantId, tagCode } },
          select: { id: true, tagCode: true },
        })
      : null;
    if (!row)
      throw apiError(404, 'ASSET_NOT_FOUND', 'No asset here has this tag', { tagCode: raw });
    return row;
  }

  /** GET /assets/:id (every staff role): the details and the newest log entries. */
  async detail(id: string): Promise<AssetDetail> {
    const tx = this.db.tx;
    const row = await tx.asset.findUnique({
      where: { id },
      select: {
        ...ITEM,
        acquiredOn: true,
        note: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!row) throw new NotFoundException('Asset not found');
    const entries = await tx.assetLogEntry.findMany({
      where: { assetId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: ASSET_LIMITS.logEntries,
    });
    const logTotal = await tx.assetLogEntry.count({ where: { assetId: id } });
    // Every open problem, the oldest first, wherever it sits in the log.
    const open = await tx.assetLogEntry.findMany({
      where: { assetId: id, kind: 'PROBLEM', closedAt: null },
      orderBy: [{ happenedOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: ASSET_LIMITS.listRows,
    });
    const changes = entries.map((e) => (e.changes ?? null) as AssetStoredChanges | null);
    const people = await namesOf(tx, [
      row.createdById,
      row.custodianUserId,
      ...entries.flatMap((e) => [e.byUserId, e.closedById]),
      ...open.map((e) => e.byUserId),
      ...changes.flatMap((c) => [c?.custodian?.from, c?.custodian?.to]),
    ]);
    const placeIds = [
      ...new Set(
        changes
          .flatMap((c) => [c?.location?.from, c?.location?.to])
          .filter((x): x is string => !!x),
      ),
    ];
    const places = new Map(
      placeIds.length
        ? (
            await tx.assetLocation.findMany({
              where: { id: { in: placeIds } },
              select: { id: true, nameBn: true, nameEn: true },
            })
          ).map((p) => [p.id, p])
        : [],
    );
    const [item] = await this.items([row], people);
    const view = (
      e: (typeof entries)[number],
      stored: AssetStoredChanges | null,
    ): AssetLogEntryView => ({
      id: e.id,
      kind: e.kind,
      happenedOn: dateFromDb(e.happenedOn),
      by: staffRef(people, e.byUserId),
      at: e.createdAt.toISOString(),
      note: e.note,
      changes: changeViews(stored, people, places),
      problemId: e.problemId,
      closedAt: e.closedAt?.toISOString() ?? null,
      closedBy: e.closedById ? staffRef(people, e.closedById) : null,
    });
    return {
      ...item!,
      acquiredOn: row.acquiredOn ? dateFromDb(row.acquiredOn) : null,
      note: row.note,
      createdBy: staffRef(people, row.createdById),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      log: entries.map((e, i) => view(e, changes[i] ?? null)),
      logTotal,
      problems: open.map((e) => view(e, null)),
      today: await this.access.today(),
    };
  }

  /** GET /assets/summary (every staff role, P2-6.7). */
  async summary(): Promise<AssetSummary> {
    const tx = this.db.tx;
    const today = await this.access.today();
    const byStatus = emptyAssetStatusCounts();
    for (const g of await tx.asset.groupBy({ by: ['status'], _count: { _all: true } })) {
      byStatus[g.status] = g._count._all;
    }
    const byCondition = emptyAssetConditionCounts();
    const conditions = await tx.asset.groupBy({
      by: ['condition'],
      where: onHand,
      _count: { _all: true },
    });
    for (const g of conditions) byCondition[g.condition] = g._count._all;
    const byCategoryRaw = await tx.asset.groupBy({
      by: ['categoryId'],
      where: onHand,
      _count: { _all: true },
    });
    const byLocationRaw = await tx.asset.groupBy({
      by: ['locationId'],
      where: onHand,
      _count: { _all: true },
    });
    const categories = await tx.assetCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, nameBn: true, nameEn: true },
    });
    const locations = await tx.assetLocation.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, nameBn: true, nameEn: true },
    });
    const serviceDue = await tx.asset.count({
      where: { ...onHand, nextServiceOn: { gte: dateToDb(today), lte: dateToDb(dueBy(today)) } },
    });
    const serviceOverdue = await tx.asset.count({
      where: { ...onHand, nextServiceOn: { lt: dateToDb(today) } },
    });
    const openProblems = await tx.assetLogEntry.count({
      where: { kind: 'PROBLEM', closedAt: null },
    });
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    return {
      today,
      total,
      onHand: total - ASSET_OFF_HAND.reduce((a, s) => a + byStatus[s], 0),
      byStatus,
      byCondition,
      byCategory: countRows(
        categories,
        new Map(byCategoryRaw.map((g) => [g.categoryId, g._count._all])),
      ),
      byLocation: countRows(
        locations,
        new Map(byLocationRaw.map((g) => [g.locationId, g._count._all])),
      ),
      serviceDue,
      serviceOverdue,
      openProblems,
    };
  }

  /** GET /assets/service-due (every staff role): on hand, due within the window or overdue. */
  async serviceDue(): Promise<AssetServiceDue> {
    const tx = this.db.tx;
    const today = await this.access.today();
    const where: Prisma.AssetWhereInput = {
      ...onHand,
      nextServiceOn: { lte: dateToDb(dueBy(today)) },
    };
    const total = await tx.asset.count({ where });
    const rows = await tx.asset.findMany({
      where,
      orderBy: [{ nextServiceOn: 'asc' }, { tagCode: 'asc' }],
      take: ASSET_LIMITS.listRows,
      select: ITEM,
    });
    return { today, rows: await this.items(rows), truncated: total > rows.length };
  }

  /** GET /assets/labels (OWNER/ADMIN): the chosen or filtered assets, in tag order. */
  async labels(q: AssetListQuery): Promise<AssetLabels> {
    await this.access.requireManage();
    const tx = this.db.tx;
    const where = this.where(q);
    const total = await tx.asset.count({ where });
    const rows = await tx.asset.findMany({
      where,
      orderBy: [{ tagCode: 'asc' }],
      take: ASSET_LIMITS.labels,
      select: { id: true, tagCode: true, name: true },
    });
    const profile = await tx.instituteProfile.findFirst({
      select: { shortName: true, nameBn: true, nameEn: true },
    });
    const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true } });
    return {
      institute: profile?.shortName ?? profile?.nameBn ?? profile?.nameEn ?? tenant.name,
      labels: rows,
      truncated: total > rows.length,
    };
  }

  /**
   * GET /assets/export.csv (OWNER/ADMIN): the filtered list, UTF-8 with a BOM, ASCII digits,
   * every cell formula-safe (`toCsv`); at most `csvRows`, `truncated` when more matched.
   */
  async csv(q: AssetListQuery, locale: 'bn' | 'en'): Promise<{ text: string; truncated: boolean }> {
    await this.access.requireManage();
    const tx = this.db.tx;
    const where = this.where(q);
    const total = await tx.asset.count({ where });
    const rows = await tx.asset.findMany({
      where,
      orderBy: [{ tagCode: 'asc' }],
      take: ASSET_LIMITS.csvRows,
      select: { ...ITEM, acquiredOn: true, note: true },
    });
    const items = await this.items(rows);
    const bn = locale === 'bn';
    const named = (n: AssetNamed | null) => (!n ? '' : bn ? n.nameBn : (n.nameEn ?? n.nameBn));
    const person = (p: PersonRef | null) => (!p ? '' : bn ? (p.nameBn ?? p.name) : p.name);
    const header = bn
      ? [
          'ট্যাগ',
          'নাম',
          'ধরন',
          'অবস্থান',
          'ব্র্যান্ড বা মডেল',
          'সিরিয়াল নম্বর',
          'কেনার তারিখ',
          'দায়িত্বে',
          'অবস্থা',
          'স্ট্যাটাস',
          'পরের সার্ভিস',
          'খোলা সমস্যা',
          'নোট',
        ]
      : [
          'Tag',
          'Name',
          'Category',
          'Location',
          'Brand or model',
          'Serial no.',
          'Acquired on',
          'Custodian',
          'Condition',
          'Status',
          'Next service',
          'Open problems',
          'Note',
        ];
    const text = toCsv([
      header,
      ...items.map((a, i) => [
        a.tagCode,
        a.name,
        named(a.category),
        named(a.location),
        a.brandModel,
        a.serialNo,
        rows[i]!.acquiredOn ? dateFromDb(rows[i]!.acquiredOn!) : '',
        person(a.custodian),
        ASSET_CONDITION_LABELS[a.condition][locale],
        ASSET_STATUS_LABELS[a.status][locale],
        a.nextServiceOn,
        a.openProblems,
        rows[i]!.note,
      ]),
    ]);
    return { text, truncated: total > rows.length };
  }

  // ─────────────────────────── Writing ───────────────────────────

  /**
   * POST /assets (OWNER/ADMIN, P2-6.5): `count` alike, each with an auto tag from the counter, or
   * one with a typed tag (409 `TAG_TAKEN`), both under the counter's lock. One audit row each.
   */
  async create(input: CreateAsset): Promise<AssetCreated> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    const { count, tagCode, ...fields } = input;
    await this.checkRefs(fields);
    let tags: string[];
    if (tagCode) {
      await this.lists.lockCounter();
      const taken = await tx.asset.findUnique({
        where: { tenantId_tagCode: { tenantId: this.access.tenantId, tagCode } },
        select: { id: true },
      });
      if (taken) {
        throw apiError(409, 'TAG_TAKEN', 'An asset already has this tag', {
          field: 'tagCode',
          tagCode,
          id: taken.id,
        });
      }
      tags = [tagCode];
    } else {
      tags = await this.lists.allocate(count);
    }
    const tenantId = this.access.tenantId;
    const data = {
      ...fields,
      acquiredOn: fields.acquiredOn ? dateToDb(fields.acquiredOn) : null,
      nextServiceOn: fields.nextServiceOn ? dateToDb(fields.nextServiceOn) : null,
    };
    await tx.asset.createMany({
      data: tags.map((t) => ({ tenantId, tagCode: t, ...data, createdById: me.userId })),
    });
    const made = await tx.asset.findMany({
      where: { tagCode: { in: tags } },
      orderBy: [{ tagCode: 'asc' }],
      select: { id: true, tagCode: true },
    });
    await this.audit.recordMany(
      made.map((a) => ({
        entity: 'asset' as const,
        entityId: a.id,
        action: 'CREATE' as const,
        newValues: { tagCode: a.tagCode, ...fields, ...(count > 1 ? { batch: count } : {}) },
      })),
    );
    return { assets: made };
  }

  /**
   * PATCH /assets/:id (OWNER/ADMIN): the fields changed, from the copy the form opened on (409
   * STALE otherwise), under the row's lock. A change of the location, condition, status or
   * custodian writes a CHANGE entry (P2-6.6).
   */
  async update(id: string, input: UpdateAsset): Promise<AssetDetail> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.assets WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.asset.findUnique({ where: { id } });
    if (!old) throw new NotFoundException('Asset not found');
    if (old.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this asset meanwhile: reload and try again');
    }
    const next: Record<string, unknown> = {};
    const was: Record<string, unknown> = {};
    for (const key of EDITABLE) {
      const value = input[key];
      if (value === undefined) continue;
      const current = old[key];
      const currentValue = DATES.has(key) && current ? dateFromDb(current as Date) : current;
      if (value === currentValue) continue;
      next[key] = value;
      was[key] = currentValue;
    }
    if (Object.keys(next).length === 0) return this.detail(id);
    await this.checkRefs({
      categoryId: next['categoryId'] as string | null | undefined,
      locationId: next['locationId'] as string | null | undefined,
      custodianUserId: next['custodianUserId'] as string | null | undefined,
      acquiredOn: next['acquiredOn'] as IsoDate | null | undefined,
    });
    const data: Record<string, unknown> = { ...next };
    for (const key of DATES) {
      if (key in data) data[key] = data[key] ? dateToDb(data[key] as IsoDate) : null;
    }
    await tx.asset.update({
      where: { id },
      data: data as Prisma.AssetUncheckedUpdateInput,
      select: { id: true },
    });
    await this.audit.record({
      entity: 'asset',
      entityId: id,
      action: 'UPDATE',
      oldValues: was as Prisma.InputJsonValue,
      newValues: next as Prisma.InputJsonValue,
    });
    const tracked = (a: {
      locationId: unknown;
      condition: unknown;
      status: unknown;
      custodianUserId: unknown;
    }) => ({
      locationId: a.locationId as string | null,
      condition: a.condition as AssetCondition,
      status: a.status as AssetStatus,
      custodianUserId: a.custodianUserId as string | null,
    });
    const changes = assetChanges(tracked(old), tracked({ ...old, ...next }));
    if (changes) {
      await tx.assetLogEntry.create({
        data: {
          tenantId: this.access.tenantId,
          assetId: id,
          kind: 'CHANGE',
          happenedOn: dateToDb(await this.access.today()),
          byUserId: me.userId,
          changes: changes as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
    }
    return this.detail(id);
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /** The filters as a where (Bangla digits in a search work for tags and serials). */
  private where(q: AssetListQuery): Prisma.AssetWhereInput {
    const and: Prisma.AssetWhereInput[] = [];
    if (q.ids) and.push({ id: { in: q.ids } });
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.locationId) and.push({ locationId: q.locationId });
    if (q.condition) and.push({ condition: q.condition });
    if (q.status) and.push({ status: q.status });
    if (q.custodianUserId) and.push({ custodianUserId: q.custodianUserId });
    if (q.q) {
      const term = q.q;
      const ascii = toAsciiDigits(term);
      const or: Prisma.AssetWhereInput[] = [
        { name: { contains: term, mode: 'insensitive' } },
        { serialNo: { contains: ascii, mode: 'insensitive' } },
      ];
      if (ascii !== term) or.push({ name: { contains: ascii, mode: 'insensitive' } });
      const tag = normalizeAssetTag(term);
      if (tag) or.push({ tagCode: { contains: tag } });
      and.push({ OR: or });
    }
    return { AND: and };
  }

  /**
   * A category and location turned on and of this institute, an active staff custodian, an
   * acquired date not ahead of today (422 `ACQUIRED_DATE`).
   */
  private async checkRefs(f: {
    categoryId?: string | null;
    locationId?: string | null;
    custodianUserId?: string | null;
    acquiredOn?: IsoDate | null;
  }): Promise<void> {
    if (f.categoryId) await this.lists.requireActive('category', f.categoryId);
    if (f.locationId) await this.lists.requireActive('location', f.locationId);
    if (f.custodianUserId) await this.lists.requireCustodian(f.custodianUserId);
    if (f.acquiredOn && f.acquiredOn > (await this.access.today())) {
      throw apiError(422, 'ACQUIRED_DATE', 'The acquired date is ahead of today', {
        field: 'acquiredOn',
      });
    }
  }

  /** List items: the custodians' names and each asset's open problems. */
  async items(
    rows: ItemRow[],
    people?: Map<string, { name: string; nameBn: string | null }>,
  ): Promise<AssetListItem[]> {
    const tx = this.db.tx;
    if (rows.length === 0) return [];
    const names =
      people ??
      (await namesOf(
        tx,
        rows.map((r) => r.custodianUserId),
      ));
    const open = new Map(
      (
        await tx.assetLogEntry.groupBy({
          by: ['assetId'],
          where: { kind: 'PROBLEM', closedAt: null, assetId: { in: rows.map((r) => r.id) } },
          _count: { _all: true },
        })
      ).map((g) => [g.assetId, g._count._all]),
    );
    return rows.map((r) => ({
      id: r.id,
      tagCode: r.tagCode,
      name: r.name,
      category: r.category,
      location: r.location,
      brandModel: r.brandModel,
      serialNo: r.serialNo,
      custodian: r.custodianUserId ? staffRef(names, r.custodianUserId) : null,
      condition: r.condition,
      status: r.status,
      nextServiceOn: r.nextServiceOn ? dateFromDb(r.nextServiceOn) : null,
      openProblems: open.get(r.id) ?? 0,
    }));
  }
}

/** The last day "service due" reaches (P2-6.6). */
const dueBy = (today: IsoDate): IsoDate => addDays(today, ASSET_LIMITS.serviceDueDays);

/** Counts in the list's order, then any given none ("—"), leaving out items with no asset. */
function countRows(items: AssetNamed[], counts: Map<string | null, number>): AssetCountRow[] {
  const out: AssetCountRow[] = items
    .filter((i) => counts.has(i.id))
    .map((i) => ({ item: i, count: counts.get(i.id)! }));
  if (counts.has(null)) out.push({ item: null, count: counts.get(null)! });
  return out;
}

/** A CHANGE entry's stored changes with today's names, in the tracked fields' order. */
function changeViews(
  c: AssetStoredChanges | null,
  people: Map<string, { name: string; nameBn: string | null }>,
  places: Map<string, AssetNamed>,
): AssetChangeView[] | null {
  if (!c) return null;
  const out: AssetChangeView[] = [];
  for (const field of ASSET_TRACKED_FIELDS) {
    const v = c[field];
    if (!v) continue;
    if (field === 'location') {
      const place = (x: string | null) =>
        x ? (places.get(x) ?? { id: x, nameBn: '', nameEn: null }) : null;
      out.push({ field, from: place(v.from), to: place(v.to) });
    } else if (field === 'custodian') {
      const person = (x: string | null) => (x ? staffRef(people, x) : null);
      out.push({ field, from: person(v.from), to: person(v.to) });
    } else if (field === 'condition') {
      out.push({ field, from: v.from as AssetCondition, to: v.to as AssetCondition });
    } else {
      out.push({ field, from: v.from as AssetStatus, to: v.to as AssetStatus });
    }
  }
  return out;
}
