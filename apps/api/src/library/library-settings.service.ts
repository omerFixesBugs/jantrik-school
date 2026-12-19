import { Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_LIBRARY_CATEGORIES,
  LIBRARY_DEFAULT_SETTINGS,
  LIBRARY_LIMITS,
  STAFF_ROLE_VALUES,
  accessionNumber,
  type CreateLibraryCategory,
  type LibraryCategoryView,
  type LibraryKeeperView,
  type LibraryRules,
  type LibrarySettingsSave,
  type LibrarySettingsView,
  type LibraryStaffOption,
  type UpdateLibraryCategory,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { LibraryAccessService } from './library-access.service.js';

const CATEGORY = { id: true, nameBn: true, nameEn: true, sortOrder: true, isActive: true } as const;

/** The rules and the counter as the services read them. */
export interface LibraryRuleSet extends LibraryRules {
  accessionPrefix: string;
}

/**
 * The library's rules, its accession counter, its keepers and its categories (phase 2 item 4,
 * P2-4.2, P2-4.3, P2-4.4, P2-4.7). The settings row is made on its first write (the counter's or
 * a save); until then the defaults apply.
 */
@Injectable()
export class LibrarySettingsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: LibraryAccessService,
  ) {}

  // ─────────────────────────── Rules ───────────────────────────

  async rules(): Promise<LibraryRuleSet> {
    const row = await this.db.tx.librarySettings.findFirst();
    return row
      ? {
          studentLoanDays: row.studentLoanDays,
          staffLoanDays: row.staffLoanDays,
          studentMaxLoans: row.studentMaxLoans,
          staffMaxLoans: row.staffMaxLoans,
          maxRenewals: row.maxRenewals,
          accessionPrefix: row.accessionPrefix,
        }
      : { ...LIBRARY_DEFAULT_SETTINGS };
  }

  /** GET /library/settings (OWNER/ADMIN and keepers). */
  async view(): Promise<LibrarySettingsView> {
    await this.access.requireCirculate();
    const row = await this.db.tx.librarySettings.findFirst();
    const rules = await this.rules();
    return {
      ...rules,
      nextAccessionNo: accessionNumber(rules.accessionPrefix, (row?.lastAccessionNo ?? 0) + 1),
      updatedAt: row?.updatedById ? row.updatedAt.toISOString() : null,
    };
  }

  /** PUT /library/settings (OWNER/ADMIN): the whole set, under the row's lock; audited. */
  async save(input: LibrarySettingsSave): Promise<LibrarySettingsView> {
    const me = await this.access.requireManage();
    await this.ensureRow();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.library_settings FOR UPDATE`;
    const before = await this.rules();
    const next = {
      studentLoanDays: input.studentLoanDays,
      staffLoanDays: input.staffLoanDays,
      studentMaxLoans: input.studentMaxLoans,
      staffMaxLoans: input.staffMaxLoans,
      maxRenewals: input.maxRenewals,
      accessionPrefix: input.accessionPrefix,
    };
    await tx.librarySettings.update({
      where: { tenantId: this.access.tenantId },
      data: { ...next, updatedById: me.userId },
      select: { id: true },
    });
    const row = await tx.librarySettings.findFirstOrThrow({ select: { id: true } });
    await this.audit.record({
      entity: 'library_settings',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { ...before },
      newValues: next,
    });
    return this.view();
  }

  /** The settings row, made with the defaults if missing (`ON CONFLICT DO NOTHING`). */
  private async ensureRow(): Promise<void> {
    await this.db.tx.librarySettings.createMany({
      data: [{ tenantId: this.access.tenantId }],
      skipDuplicates: true,
    });
  }

  /**
   * The next `n` auto numbers (P2-4.4): under the settings row's lock, from the counter on,
   * skipping any number a copy already has (typed in), and the counter moved past them. Every
   * copy written in the same transaction holds the lock, so two never take one number.
   */
  async allocate(n: number): Promise<string[]> {
    const tx = this.db.tx;
    await this.lockCounter();
    const row = await tx.librarySettings.findFirstOrThrow({
      select: { lastAccessionNo: true, accessionPrefix: true },
    });
    const out: string[] = [];
    let last = row.lastAccessionNo;
    while (out.length < n) {
      const want = n - out.length;
      const batch = Array.from({ length: want }, (_, i) =>
        accessionNumber(row.accessionPrefix, last + 1 + i),
      );
      const taken = new Set(
        (
          await tx.libraryCopy.findMany({
            where: { accessionNo: { in: batch } },
            select: { accessionNo: true },
          })
        ).map((c) => c.accessionNo),
      );
      last += want;
      for (const no of batch) if (!taken.has(no)) out.push(no);
    }
    await tx.librarySettings.update({
      where: { tenantId: this.access.tenantId },
      data: { lastAccessionNo: last },
      select: { id: true },
    });
    return out;
  }

  /** Holds the counter's row (made first if missing) until the transaction ends. */
  async lockCounter(): Promise<void> {
    await this.ensureRow();
    await this.db.tx.$queryRaw`SELECT id FROM public.library_settings FOR UPDATE`;
  }

  // ─────────────────────────── Keepers ───────────────────────────

  /** GET /library/keepers (OWNER/ADMIN): the current keepers. */
  async keepers(): Promise<LibraryKeeperView[]> {
    await this.access.requireManage();
    const rows = await this.db.tx.libraryKeeper.findMany({
      where: { removedAt: null },
      select: { userId: true, addedAt: true, addedById: true },
    });
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.userId, r.addedById])),
    ]);
    return rows
      .map((r) => ({
        userId: r.userId,
        name: names.get(r.userId)?.name ?? '',
        nameBn: names.get(r.userId)?.nameBn ?? null,
        addedAt: r.addedAt.toISOString(),
        addedBy: staffRef(names, r.addedById),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  /** GET /library/keepers/candidates (OWNER/ADMIN): active staff with a staff profile. */
  async candidates(): Promise<LibraryStaffOption[]> {
    await this.access.requireManage();
    return activeStaff(this.db);
  }

  /** POST /library/keepers (OWNER/ADMIN): an active staff member here (422 KEEPER_NOT_STAFF). */
  async addKeeper(userId: string): Promise<LibraryKeeperView[]> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    if (!(await isActiveStaff(this.db, this.access.tenantId, userId))) {
      throw apiError(422, 'KEEPER_NOT_STAFF', 'A keeper must be active staff here', {
        field: 'userId',
      });
    }
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`library-keepers:${this.access.tenantId}`}, 0))`;
    const row = await tx.libraryKeeper.findFirst({
      where: { userId },
      select: { id: true, removedAt: true },
    });
    if (row && row.removedAt === null) return this.keepers();
    const now = this.access.now();
    const saved = row
      ? await tx.libraryKeeper.update({
          where: { id: row.id },
          data: { removedAt: null, removedById: null, addedById: me.userId, addedAt: now },
          select: { id: true },
        })
      : await tx.libraryKeeper.create({
          data: { tenantId: this.access.tenantId, userId, addedById: me.userId, addedAt: now },
          select: { id: true },
        });
    await this.audit.record({
      entity: 'library_keeper',
      entityId: saved.id,
      action: row ? 'UPDATE' : 'CREATE',
      newValues: { userId, keeper: true },
    });
    return this.keepers();
  }

  /** POST /library/keepers/:userId/remove (OWNER/ADMIN): the row stays, with who removed them. */
  async removeKeeper(userId: string): Promise<LibraryKeeperView[]> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    const row = await tx.libraryKeeper.findFirst({
      where: { userId, removedAt: null },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Keeper not found');
    await tx.libraryKeeper.update({
      where: { id: row.id },
      data: { removedAt: this.access.now(), removedById: me.userId },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_keeper',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { keeper: true },
      newValues: { userId, keeper: false },
    });
    return this.keepers();
  }

  // ─────────────────────────── Categories ───────────────────────────

  /**
   * Every staff role reads the list. The defaults are added on OWNER/ADMIN's first read (the
   * settings page; not when archived) or first change; other staff, who only read, write nothing
   * and see the list as it is (empty until then).
   */
  async categories(): Promise<LibraryCategoryView[]> {
    const tx = this.db.tx;
    if ((await tx.libraryCategory.count()) === 0 && (await this.access.caller()).manage) {
      const tenant = await tx.tenant.findFirstOrThrow({ select: { status: true } });
      if (tenant.status !== 'ARCHIVED') {
        await this.lockCategories();
        await this.seedCategories();
      }
    }
    return this.allCategories();
  }

  async createCategory(value: CreateLibraryCategory): Promise<LibraryCategoryView[]> {
    await this.access.requireManage();
    const tx = this.db.tx;
    await this.lockCategories();
    await this.seedCategories();
    const rows = await tx.libraryCategory.findMany({ select: { nameBn: true, sortOrder: true } });
    if (rows.length >= LIBRARY_LIMITS.categories) {
      throw apiError(409, 'CATEGORIES_FULL', 'The list has the most categories it holds', {
        max: LIBRARY_LIMITS.categories,
      });
    }
    if (rows.some((r) => r.nameBn === value.nameBn)) {
      throw apiError(409, 'DUPLICATE', 'The list already has this category', { field: 'nameBn' });
    }
    const row = await tx.libraryCategory.create({
      data: {
        tenantId: this.access.tenantId,
        nameBn: value.nameBn,
        nameEn: value.nameEn,
        sortOrder: Math.max(-1, ...rows.map((r) => r.sortOrder)) + 1,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'library_category',
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: value.nameBn, nameEn: value.nameEn },
    });
    return this.allCategories();
  }

  async updateCategory(id: string, value: UpdateLibraryCategory): Promise<LibraryCategoryView[]> {
    await this.access.requireManage();
    const tx = this.db.tx;
    await this.lockCategories();
    const before = await tx.libraryCategory.findUnique({ where: { id }, select: CATEGORY });
    if (!before) throw new NotFoundException('Category not found');
    if (value.nameBn !== undefined && value.nameBn !== before.nameBn) {
      const taken = await tx.libraryCategory.findFirst({
        where: { nameBn: value.nameBn, id: { not: id } },
        select: { id: true },
      });
      if (taken) {
        throw apiError(409, 'DUPLICATE', 'The list already has this category', {
          field: 'nameBn',
        });
      }
    }
    const data = {
      ...(value.nameBn === undefined ? {} : { nameBn: value.nameBn }),
      ...(value.nameEn === undefined ? {} : { nameEn: value.nameEn }),
      ...(value.isActive === undefined ? {} : { isActive: value.isActive }),
    };
    if (Object.keys(data).length === 0) return this.allCategories();
    const after = await tx.libraryCategory.update({ where: { id }, data, select: CATEGORY });
    await this.audit.record({
      entity: 'library_category',
      entityId: id,
      action: 'UPDATE',
      oldValues: { nameBn: before.nameBn, nameEn: before.nameEn, isActive: before.isActive },
      newValues: { nameBn: after.nameBn, nameEn: after.nameEn, isActive: after.isActive },
    });
    return this.allCategories();
  }

  /** Every category once, in the new order. */
  async orderCategories(ids: string[]): Promise<LibraryCategoryView[]> {
    await this.access.requireManage();
    const tx = this.db.tx;
    await this.lockCategories();
    const rows = await tx.libraryCategory.findMany({ select: { id: true, sortOrder: true } });
    const known = new Set(rows.map((r) => r.id));
    if (rows.length !== ids.length || ids.some((x) => !known.has(x))) {
      throw apiError(422, 'ORDER_MISMATCH', 'The order must list each category once');
    }
    const was = new Map(rows.map((r) => [r.id, r.sortOrder]));
    for (const [i, id] of ids.entries()) {
      if (was.get(id) !== i) {
        await tx.libraryCategory.update({ where: { id }, data: { sortOrder: i } });
      }
    }
    await this.audit.record({
      entity: 'library_category',
      entityId: this.access.tenantId,
      action: 'UPDATE',
      newValues: { order: ids },
    });
    return this.allCategories();
  }

  /** A category a title may be given: this institute's (404) and turned on (422 CATEGORY_OFF). */
  async requireActiveCategory(id: string): Promise<void> {
    const row = await this.db.tx.libraryCategory.findUnique({
      where: { id },
      select: { isActive: true },
    });
    if (!row) throw new NotFoundException('Category not found');
    if (!row.isActive) {
      throw apiError(422, 'CATEGORY_OFF', 'This category is turned off', { field: 'categoryId' });
    }
  }

  private async lockCategories(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`library-categories:${this.access.tenantId}`}, 0))`;
  }

  /** The defaults, once: only while the list has no row at all (call under the lock). */
  private async seedCategories(): Promise<void> {
    const tx = this.db.tx;
    if ((await tx.libraryCategory.count()) > 0) return;
    const tenantId = this.access.tenantId;
    const data = DEFAULT_LIBRARY_CATEGORIES.map((c, sortOrder) => ({
      tenantId,
      nameBn: c.nameBn,
      nameEn: c.nameEn,
      sortOrder,
    }));
    await tx.libraryCategory.createMany({ data });
    await this.audit.record({
      entity: 'library_category',
      entityId: tenantId,
      action: 'CREATE',
      newValues: { defaults: data.length },
    });
  }

  private allCategories(): Promise<LibraryCategoryView[]> {
    return this.db.tx.libraryCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: CATEGORY,
    });
  }
}

/** Active staff here with a staff profile, by name (a keeper or a borrower, P2-4.2, P2-4.6). */
export async function activeStaff(db: Db): Promise<LibraryStaffOption[]> {
  const tx = db.tx;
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

/** An ACTIVE staff membership here and a staff profile (users are global: checked in the service). */
export async function isActiveStaff(db: Db, tenantId: string, userId: string): Promise<boolean> {
  const tx = db.tx;
  const [member, profile] = await Promise.all([
    tx.membership.findFirst({
      where: { userId, status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
      select: { id: true },
    }),
    tx.staffProfile.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: { id: true },
    }),
  ]);
  return member !== null && profile !== null;
}
