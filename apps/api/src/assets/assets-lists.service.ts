import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ASSET_DEFAULT_TAG_PREFIX,
  ASSET_LIMITS,
  DEFAULT_ASSET_CATEGORIES,
  STAFF_ROLE_VALUES,
  assetTag,
  type AssetListNameView,
  type AssetSettingsSave,
  type AssetSettingsView,
  type AssetStaffOption,
  type CreateAssetListName,
  type UpdateAssetListName,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { AssetsAccessService } from './assets-access.service.js';

/** A category list or a location list: the two have the same shape (P2-6.3). */
export type AssetListKind = 'category' | 'location';

const ROW = {
  id: true,
  nameBn: true,
  nameEn: true,
  sortOrder: true,
  isActive: true,
  updatedAt: true,
} as const;

interface ListRow {
  id: string;
  nameBn: string;
  nameEn: string | null;
  sortOrder: number;
  isActive: boolean;
  updatedAt: Date;
}

/** What the two Prisma models have in common, as these methods use them. */
interface ListModel {
  count(args?: object): Promise<number>;
  findMany(args: object): Promise<ListRow[]>;
  findUnique(args: object): Promise<ListRow | null>;
  findFirst(args: object): Promise<{ id: string } | null>;
  create(args: object): Promise<{ id: string }>;
  createMany(args: object): Promise<{ count: number }>;
  update(args: object): Promise<ListRow>;
}

const LISTS = {
  category: {
    audit: 'asset_category',
    lock: 'asset-categories',
    max: ASSET_LIMITS.categories,
    defaults: DEFAULT_ASSET_CATEGORIES,
    off: 'CATEGORY_OFF',
    field: 'categoryId',
    noun: 'Category',
  },
  location: {
    audit: 'asset_location',
    lock: 'asset-locations',
    max: ASSET_LIMITS.locations,
    defaults: [] as readonly { nameBn: string; nameEn: string }[],
    off: 'LOCATION_OFF',
    field: 'locationId',
    noun: 'Location',
  },
} as const;

/** The audit entity of a list's rows. */
const auditEntity = (kind: AssetListKind) => LISTS[kind].audit;

const view = (r: ListRow): AssetListNameView => ({
  id: r.id,
  nameBn: r.nameBn,
  nameEn: r.nameEn,
  sortOrder: r.sortOrder,
  isActive: r.isActive,
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * The register's tag prefix and its counter (P2-6.4), its categories and locations (P2-6.3), and
 * the staff who may look after an asset. The settings row is made on its first write (the
 * counter's or a save); until then the defaults apply. A read by staff who only read writes
 * nothing: the default categories are added on OWNER/ADMIN's first read or first change.
 */
@Injectable()
export class AssetsListsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: AssetsAccessService,
  ) {}

  // ─────────────────────────── The tag prefix and counter ───────────────────────────

  /** GET /assets/settings (OWNER/ADMIN). */
  async settings(): Promise<AssetSettingsView> {
    await this.access.requireManage();
    const row = await this.db.tx.assetSettings.findFirst();
    const prefix = row?.tagPrefix ?? ASSET_DEFAULT_TAG_PREFIX;
    return {
      tagPrefix: prefix,
      nextTagCode: assetTag(prefix, (row?.lastTagNo ?? 0) + 1),
      updatedAt: row?.updatedById ? row.updatedAt.toISOString() : null,
    };
  }

  /** PUT /assets/settings (OWNER/ADMIN): under the row's lock; a new prefix numbers new assets. */
  async saveSettings(input: AssetSettingsSave): Promise<AssetSettingsView> {
    const me = await this.access.requireManage();
    await this.lockCounter();
    const tx = this.db.tx;
    const before = await tx.assetSettings.findFirstOrThrow({
      select: { id: true, tagPrefix: true },
    });
    if (before.tagPrefix !== input.tagPrefix) {
      await tx.assetSettings.update({
        where: { tenantId: this.access.tenantId },
        data: { tagPrefix: input.tagPrefix, updatedById: me.userId },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'asset_settings',
        entityId: before.id,
        action: 'UPDATE',
        oldValues: { tagPrefix: before.tagPrefix },
        newValues: { tagPrefix: input.tagPrefix },
      });
    }
    return this.settings();
  }

  /**
   * The next `n` auto tags (P2-6.4): under the settings row's lock, from the counter on, skipping
   * any tag an asset already has (typed in), and the counter moved past them. Every asset written
   * in the same transaction holds the lock, so two never take one tag.
   */
  async allocate(n: number): Promise<string[]> {
    const tx = this.db.tx;
    await this.lockCounter();
    const row = await tx.assetSettings.findFirstOrThrow({
      select: { lastTagNo: true, tagPrefix: true },
    });
    const out: string[] = [];
    let last = row.lastTagNo;
    while (out.length < n) {
      const want = n - out.length;
      const batch = Array.from({ length: want }, (_, i) => assetTag(row.tagPrefix, last + 1 + i));
      const taken = new Set(
        (
          await tx.asset.findMany({
            where: { tagCode: { in: batch } },
            select: { tagCode: true },
          })
        ).map((a) => a.tagCode),
      );
      last += want;
      for (const tag of batch) if (!taken.has(tag)) out.push(tag);
    }
    await tx.assetSettings.update({
      where: { tenantId: this.access.tenantId },
      data: { lastTagNo: last },
      select: { id: true },
    });
    return out;
  }

  /** Holds the counter's row (made first if missing) until the transaction ends. */
  async lockCounter(): Promise<void> {
    await this.db.tx.assetSettings.createMany({
      data: [{ tenantId: this.access.tenantId }],
      skipDuplicates: true,
    });
    await this.db.tx.$queryRaw`SELECT id FROM public.asset_settings FOR UPDATE`;
  }

  // ─────────────────────────── Categories and locations ───────────────────────────

  private model(kind: AssetListKind): ListModel {
    const tx = this.db.tx;
    return (kind === 'category' ? tx.assetCategory : tx.assetLocation) as unknown as ListModel;
  }

  /**
   * GET /assets/categories and /assets/locations (every staff role). The default categories are
   * added on OWNER/ADMIN's first read (not when archived); other staff write nothing.
   */
  async list(kind: AssetListKind): Promise<AssetListNameView[]> {
    if (
      LISTS[kind].defaults.length > 0 &&
      (await this.model(kind).count()) === 0 &&
      (await this.access.caller()).manage
    ) {
      const tenant = await this.db.tx.tenant.findFirstOrThrow({ select: { status: true } });
      if (tenant.status !== 'ARCHIVED') {
        await this.lock(kind);
        await this.seed(kind);
      }
    }
    return this.all(kind);
  }

  async create(kind: AssetListKind, value: CreateAssetListName): Promise<AssetListNameView[]> {
    await this.access.requireManage();
    const spec = LISTS[kind];
    const model = this.model(kind);
    await this.lock(kind);
    await this.seed(kind);
    const rows = await model.findMany({ select: { nameBn: true, sortOrder: true } });
    if (rows.length >= spec.max) {
      throw apiError(409, 'LIST_FULL', 'The list has the most items it holds', { max: spec.max });
    }
    if (rows.some((r) => r.nameBn === value.nameBn)) {
      throw apiError(409, 'DUPLICATE', 'The list already has this name', { field: 'nameBn' });
    }
    const row = await model.create({
      data: {
        tenantId: this.access.tenantId,
        nameBn: value.nameBn,
        nameEn: value.nameEn,
        sortOrder: Math.max(-1, ...rows.map((r) => r.sortOrder)) + 1,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: auditEntity(kind),
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: value.nameBn, nameEn: value.nameEn },
    });
    return this.all(kind);
  }

  /** A rename or a switch, from the copy the form opened on (409 STALE otherwise). */
  async update(
    kind: AssetListKind,
    id: string,
    value: UpdateAssetListName,
  ): Promise<AssetListNameView[]> {
    await this.access.requireManage();
    const spec = LISTS[kind];
    const model = this.model(kind);
    await this.lock(kind);
    const before = await model.findUnique({ where: { id }, select: ROW });
    if (!before) throw new NotFoundException(`${spec.noun} not found`);
    if (before.updatedAt.getTime() !== new Date(value.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this meanwhile: reload and try again');
    }
    if (value.nameBn !== undefined && value.nameBn !== before.nameBn) {
      const taken = await model.findFirst({
        where: { nameBn: value.nameBn, id: { not: id } },
        select: { id: true },
      });
      if (taken) {
        throw apiError(409, 'DUPLICATE', 'The list already has this name', { field: 'nameBn' });
      }
    }
    const data: Record<string, unknown> = {};
    const was: Record<string, unknown> = {};
    for (const key of ['nameBn', 'nameEn', 'isActive'] as const) {
      if (value[key] === undefined || value[key] === before[key]) continue;
      data[key] = value[key];
      was[key] = before[key];
    }
    if (Object.keys(data).length === 0) return this.all(kind);
    await model.update({ where: { id }, data, select: ROW });
    await this.audit.record({
      entity: auditEntity(kind),
      entityId: id,
      action: 'UPDATE',
      oldValues: was as never,
      newValues: data as never,
    });
    return this.all(kind);
  }

  /** Every item once, in the new order (422 `ORDER_MISMATCH`). */
  async order(kind: AssetListKind, ids: string[]): Promise<AssetListNameView[]> {
    await this.access.requireManage();
    const model = this.model(kind);
    await this.lock(kind);
    const rows = await model.findMany({ select: { id: true, sortOrder: true } });
    const known = new Set(rows.map((r) => r.id));
    if (rows.length !== ids.length || ids.some((x) => !known.has(x))) {
      throw apiError(422, 'ORDER_MISMATCH', 'The order must list each item once');
    }
    const was = new Map(rows.map((r) => [r.id, r.sortOrder]));
    for (const [i, id] of ids.entries()) {
      if (was.get(id) !== i) await model.update({ where: { id }, data: { sortOrder: i } });
    }
    await this.audit.record({
      entity: auditEntity(kind),
      entityId: this.access.tenantId,
      action: 'UPDATE',
      newValues: { order: ids },
    });
    return this.all(kind);
  }

  /** An item an asset may be given: this institute's (404) and turned on (422 `…_OFF`). */
  async requireActive(kind: AssetListKind, id: string): Promise<void> {
    const spec = LISTS[kind];
    const row = await this.model(kind).findUnique({ where: { id }, select: ROW });
    if (!row) throw new NotFoundException(`${spec.noun} not found`);
    if (!row.isActive) {
      throw apiError(422, spec.off, `This ${kind} is turned off`, { field: spec.field });
    }
  }

  private async lock(kind: AssetListKind): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`${LISTS[kind].lock}:${this.access.tenantId}`}, 0))`;
  }

  /** The defaults, once: only while the list has no row at all (call under the lock). */
  private async seed(kind: AssetListKind): Promise<void> {
    const defaults = LISTS[kind].defaults;
    const model = this.model(kind);
    if (defaults.length === 0 || (await model.count()) > 0) return;
    const tenantId = this.access.tenantId;
    const data = defaults.map((c, sortOrder) => ({
      tenantId,
      nameBn: c.nameBn,
      nameEn: c.nameEn,
      sortOrder,
    }));
    await model.createMany({ data });
    await this.audit.record({
      entity: auditEntity(kind),
      entityId: tenantId,
      action: 'CREATE',
      newValues: { defaults: data.length },
    });
  }

  private async all(kind: AssetListKind): Promise<AssetListNameView[]> {
    const rows = await this.model(kind).findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: ROW,
    });
    return rows.map(view);
  }

  // ─────────────────────────── Custodians ───────────────────────────

  /** GET /assets/custodians (every staff role): active staff here with a staff profile, by name. */
  async custodians(): Promise<AssetStaffOption[]> {
    const tx = this.db.tx;
    const members = await tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
      select: { userId: true },
    });
    const ids = [...new Set(members.map((m) => m.userId))];
    if (ids.length === 0) return [];
    const profiles = await tx.staffProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, name: true, nameBn: true },
    });
    return profiles
      .map((p) => ({ userId: p.userId, name: p.name, nameBn: p.nameBn }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  /**
   * A custodian: an ACTIVE staff membership here and a staff profile (422 `CUSTODIAN_NOT_STAFF`;
   * users are global, so this is checked here; the composite key backs the profile).
   */
  async requireCustodian(userId: string): Promise<void> {
    const tx = this.db.tx;
    const member = await tx.membership.findFirst({
      where: { userId, status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
      select: { id: true },
    });
    const profile = member
      ? await tx.staffProfile.findUnique({
          where: { tenantId_userId: { tenantId: this.access.tenantId, userId } },
          select: { id: true },
        })
      : null;
    if (!profile) {
      throw apiError(422, 'CUSTODIAN_NOT_STAFF', 'A custodian must be active staff here', {
        field: 'custodianUserId',
      });
    }
  }
}
