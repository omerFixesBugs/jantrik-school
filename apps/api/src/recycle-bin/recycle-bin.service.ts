import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import { Prisma, RECYCLE_BIN_TABLES } from '@jantrik/db';
import {
  RECYCLE_BIN_MODULE,
  RECYCLE_BIN_PAGE_SIZE,
  RECYCLE_BIN_RUN_HOURS,
  recycleBinLastDay,
  recycleBinTeacherRestores,
  todayIn,
  type ModuleKey,
  type RecycleBinItemView,
  type RecycleBinKind,
  type RecycleBinList,
  type RecycleBinListQuery,
  type RecycleBinPreview,
  type RecycleBinRestored,
  type RecycleBinRestoreInput,
  type RecycleBinSummary,
} from '@jantrik/shared';
import { AuditService, type AuditEntry } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { assertShape, type BinSnapshot } from './bin-rows.js';
import {
  RecycleBinRegistry,
  type BinCaller,
  type BinItemDraft,
  type LoadedBinItem,
} from './recycle-bin.registry.js';

/**
 * Items a purge call removes, each call its own transaction (P2-7a.5): with at most 10 held files
 * each, a call deletes at most 2,000 files, in one statement (review round 1 of #168, S3).
 */
export const BIN_PURGE_BATCH = 200;

/** How far past its 30 days an item must be for the check after the purge to report it. */
export const BIN_CHECK_MARGIN_HOURS = RECYCLE_BIN_RUN_HOURS;

const VIEW = {
  id: true,
  kind: true,
  entityId: true,
  label: true,
  summary: true,
  deletedById: true,
  deletedAt: true,
  purgeAfter: true,
  restoredAt: true,
  restoredById: true,
} as const satisfies Prisma.RecycleBinItemSelect;

type ViewRow = Prisma.RecycleBinItemGetPayload<{ select: typeof VIEW }>;

/** What a purge call did. */
export interface BinPurged {
  items: number;
  files: number;
}

/**
 * The recycle bin (phase 2 item 7a, docs/recycle-bin.md): a module's delete writes its item first
 * (`put`, in the same transaction); OWNER/ADMIN list, preview and restore (the routes), a teacher
 * the items they deleted (the owner's decision of 20 Dec 2026, 7a); the daily
 * log retention job purges items past their 30 days (`purgeDue`, P2-7a.5). The rows themselves are
 * read and written back only by each kind's adapter in its own module (RecycleBinRegistry).
 */
@Injectable()
export class RecycleBinService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly registry: RecycleBinRegistry,
    private readonly access: TenantAccessService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  /**
   * Keeps a deleted root row and its children (the module's delete calls this before it deletes,
   * in its transaction; a refused delete rolls the item back with it). Returns the item's id, for
   * the module's DELETE audit entry (`binItemId`).
   */
  async put(draft: BinItemDraft): Promise<string> {
    const expected: readonly string[] = RECYCLE_BIN_TABLES[draft.kind];
    const got = draft.snapshot.tables.map((t) => t.table);
    if (got.length !== expected.length || got.some((t, i) => t !== expected[i])) {
      throw new InternalServerErrorException(`A ${draft.kind} snapshot of ${got.join(', ')}`);
    }
    const row = await this.db.tx.recycleBinItem.create({
      data: {
        tenantId: this.context.requireTenantId(),
        kind: draft.kind,
        entityId: draft.entityId,
        label: draft.label,
        summary: draft.summary as unknown as Prisma.InputJsonObject,
        snapshot: draft.snapshot as unknown as Prisma.InputJsonObject,
        heldFileIds: draft.heldFileIds,
        deletedById: this.context.requirePrincipal().userId,
      },
      select: { id: true },
    });
    return row.id;
  }

  /**
   * GET /recycle-bin: newest first, RECYCLE_BIN_PAGE_SIZE a page, after `before` (keyset). A
   * teacher's list holds only the items they deleted, in the query itself (the owner, 20 Dec 2026).
   */
  async list(query: RecycleBinListQuery): Promise<RecycleBinList> {
    const rows = await this.db.tx.recycleBinItem.findMany({
      where: {
        ...mine(await this.caller()),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.before ? { id: { lt: query.before } } : {}),
      },
      orderBy: { id: 'desc' },
      take: RECYCLE_BIN_PAGE_SIZE + 1,
      select: VIEW,
    });
    const page = rows.slice(0, RECYCLE_BIN_PAGE_SIZE);
    return {
      items: await this.views(page),
      next: rows.length > RECYCLE_BIN_PAGE_SIZE ? page.at(-1)!.id : null,
    };
  }

  /**
   * GET /recycle-bin/:id: the item and what it holds, in words; 409 RESTORE_SCHEMA_CHANGED, as
   * the restore, when its tables are no longer as the snapshot has them. Another person's item is
   * 404 to a teacher, as if it were not there.
   */
  async preview(id: string): Promise<RecycleBinPreview> {
    const caller = await this.caller();
    const item = await this.load(id, caller);
    await this.assertKept(item);
    const body = await this.registry.get(item.kind).preview(item, caller);
    const [view] = await this.views([await this.viewRow(id)]);
    return { item: view!, body };
  }

  /**
   * POST /recycle-bin/:id/restore (P2-7a.3): under the item's row lock (a second restore, or the
   * purge, waits and then finds it restored or gone), within its days (409 RESTORE_TOO_LATE once
   * the last day the list shows is over), with the kind's module on and its tables as the snapshot
   * has them (409 RESTORE_SCHEMA_CHANGED); its adapter writes the rows back or refuses with
   * nothing changed. A teacher (the owner, 20 Dec 2026): only an item they deleted (else 404),
   * of a kind teachers restore (else 403 RESTORE_ADMIN_ONLY), under the module's own rule for
   * them (the adapter). Audited: the item's UPDATE here, the entity's CREATE with `restoredFrom`
   * by the adapter. `overrideCapacity` (the owner, 22 Dec 2026): a student into a full section
   * anyway, which only an owner or admin reaches (a teacher never restores a student).
   */
  async restore(id: string, input: RecycleBinRestoreInput): Promise<RecycleBinRestored> {
    const tx = this.db.tx;
    const caller = await this.caller();
    // Another person's item is never locked for a teacher: it is not there for them.
    await tx.$queryRaw`
      SELECT id FROM recycle_bin_items
      WHERE id = ${id}::uuid AND (${caller.isAdmin}::boolean OR deleted_by_id = ${caller.userId}::uuid)
      FOR UPDATE`;
    const item = await this.load(id, caller);
    if (!caller.isAdmin && !recycleBinTeacherRestores(item.kind)) {
      throw apiError(403, 'RESTORE_ADMIN_ONLY', 'Only an owner or admin restores this', {
        kind: item.kind,
      });
    }
    const state = await tx.recycleBinItem.findUniqueOrThrow({
      where: { id },
      select: { restoredAt: true },
    });
    if (state.restoredAt) {
      throw apiError(409, 'ALREADY_RESTORED', 'This item was restored already', {
        restoredAt: state.restoredAt.toISOString(),
      });
    }
    await this.assertInTime(id);
    const module = RECYCLE_BIN_MODULE[item.kind];
    if (!(await this.moduleOn(module))) {
      throw apiError(403, 'MODULE_OFF', 'Its module is off for this institute', { module });
    }
    await this.assertKept(item);
    const note = await this.registry.get(item.kind).restore(item, caller, {
      overrideCapacity: caller.isAdmin && input.overrideCapacity,
    });
    // The database's time: never before the delete's (CHECK recycle_bin_items_restored). The
    // trigger recycle_bin_items_update_guard refuses any later change of a restored item; the
    // ALREADY_RESTORED check above, under the row lock, answers first, so it is never reached.
    await tx.$executeRaw`
      UPDATE recycle_bin_items
      SET restored_at = now(), restored_by_id = ${this.context.requirePrincipal().userId}::uuid,
          updated_at = now()
      WHERE id = ${id}::uuid`;
    await this.audit.record({
      entity: 'recycle_bin_item',
      entityId: id,
      action: 'UPDATE',
      newValues: { kind: item.kind, entityId: item.entityId, restored: true },
    });
    const [view] = await this.views([await this.viewRow(id)]);
    return {
      ...view!,
      rollsLeftOut: note?.rollsLeftOut ?? [],
      notEnrolledIn: note?.notEnrolledIn ?? null,
    };
  }

  /**
   * The live (not restored) items of a kind for these rows: a paper's restore names a question
   * that is itself in the bin ("restore it first"). `yours`: the caller may see and restore it
   * (every item for OWNER/ADMIN, their own for a teacher); an item that is not is for an owner or
   * admin, and its id and label are never passed on to the caller (review round 3 of #168).
   */
  async liveItems(
    kind: RecycleBinKind,
    entityIds: string[],
    caller: BinCaller,
  ): Promise<{ id: string; entityId: string; label: string; yours: boolean }[]> {
    if (entityIds.length === 0) return [];
    const rows = await this.db.tx.recycleBinItem.findMany({
      where: { kind, entityId: { in: entityIds }, restoredAt: null },
      select: { id: true, entityId: true, label: true, deletedById: true },
    });
    return rows.map(({ deletedById, ...row }) => ({
      ...row,
      yours: caller.isAdmin || deletedById === caller.userId,
    }));
  }

  /**
   * The purge (P2-7a.5), in a job's signed context of one institute: at most `max` items past
   * their 30 days (the policy lets no other go) and at most `cutoff` (`recycleBinPurgeCutoff` of
   * the run: none on the last day the list shows, however late the run), oldest first, each under
   * its row lock; the items
   * not restored give their held files back to the file store first, all in one delete (the
   * institute's total kept in step; no query per file, so a night of many fits the job's time);
   * one audit entry per item, no actor, `purged: true`. A fixed number of statements a call.
   */
  async purgeDue(cutoff: Date, max = BIN_PURGE_BATCH): Promise<BinPurged> {
    const tx = this.db.tx;
    const rows = await tx.$queryRaw<
      {
        id: string;
        kind: RecycleBinKind;
        entity_id: string;
        label: string;
        held: string[];
        restored: boolean;
      }[]
    >`
      SELECT id::text AS id, kind::text AS kind, entity_id::text AS entity_id, label,
             held_file_ids::text[] AS held, restored_at IS NOT NULL AS restored
      FROM recycle_bin_items
      WHERE purge_after <= LEAST(now(), ${cutoff}::timestamptz)
      ORDER BY purge_after, id
      LIMIT ${max}
      FOR UPDATE`;
    const gone = new Set(
      await this.files.deleteMany(rows.flatMap((r) => (r.restored ? [] : r.held))),
    );
    let files = 0;
    const entries: AuditEntry[] = [];
    for (const r of rows) {
      const deleted = r.restored ? 0 : r.held.filter((id) => gone.has(id)).length;
      files += deleted;
      entries.push({
        entity: 'recycle_bin_item',
        entityId: r.id,
        action: 'DELETE',
        oldValues: {
          kind: r.kind,
          entityId: r.entity_id,
          ...auditLabel(r.kind, r.label),
          restored: r.restored,
          files: deleted,
        },
        newValues: { purged: true },
      });
    }
    if (rows.length > 0) {
      const { count } = await tx.recycleBinItem.deleteMany({
        where: { id: { in: rows.map((r) => r.id) } },
      });
      // The policy (recycle_bin_purge_only) refusing a row would leave it silently: never expected.
      if (count !== rows.length) {
        throw new InternalServerErrorException(`Purged ${count} of ${rows.length} items`);
      }
      await this.audit.recordMany(entries);
    }
    return { items: rows.length, files };
  }

  /**
   * Items the purge with this `cutoff` should have taken, still there more than
   * BIN_CHECK_MARGIN_HOURS after their time (the check after a purge).
   */
  async pastDue(cutoff: Date): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM recycle_bin_items
      WHERE purge_after <= LEAST(now() - make_interval(hours => ${BIN_CHECK_MARGIN_HOURS}::int),
                                 ${cutoff}::timestamptz)`;
    return row!.n;
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /** OWNER/ADMIN see every item; anyone else the route lets in (a teacher) only their own. */
  private async caller(): Promise<BinCaller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(this.context.requireTenantId(), p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /**
   * 409 RESTORE_TOO_LATE once the last day the list shows (`recycleBinLastDay`) is over, by the
   * database's clock (the item's times are the database's), for everyone (the owner, 20 Dec
   * 2026: "within 30 days"): an item past it waits only for the nightly purge.
   */
  private async assertInTime(id: string): Promise<void> {
    const tx = this.db.tx;
    const [row] = await tx.$queryRaw<{ purge_after: Date; now: Date }[]>`
      SELECT purge_after, now() AS now FROM recycle_bin_items WHERE id = ${id}::uuid`;
    const { timezone } = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const lastDay = recycleBinLastDay(row!.purge_after, timezone);
    if (todayIn(timezone, row!.now) > lastDay) {
      throw apiError(409, 'RESTORE_TOO_LATE', 'Its days in the recycle bin are over', { lastDay });
    }
  }

  /**
   * 409 RESTORE_SCHEMA_CHANGED unless the item keeps its kind's tables and each is still as the
   * snapshot has it: checked before the kind's code reads a row (a restore or a preview).
   */
  private async assertKept(item: LoadedBinItem): Promise<void> {
    const expected: readonly string[] = RECYCLE_BIN_TABLES[item.kind];
    const tables = item.snapshot.tables.map((t) => t.table);
    if (tables.length !== expected.length || tables.some((t, i) => t !== expected[i])) {
      throw apiError(409, 'RESTORE_SCHEMA_CHANGED', 'The bin keeps this kind differently now');
    }
    for (const table of item.snapshot.tables) await assertShape(this.db.tx, table);
  }

  private async moduleOn(moduleKey: ModuleKey): Promise<boolean> {
    return (await this.db.tx.tenantModule.count({ where: { moduleKey, enabled: true } })) > 0;
  }

  /**
   * The item with its snapshot (404 when it is not this institute's, or purged, or, for a teacher,
   * not one they deleted).
   */
  private async load(id: string, caller: BinCaller): Promise<LoadedBinItem> {
    // The whole row (one): a select naming the snapshot column would read, to the MD-31 scan
    // (read-committed.test.ts), like asking for the export's read-only snapshot.
    const row = await this.db.tx.recycleBinItem.findFirst({ where: { id, ...mine(caller) } });
    if (!row) throw apiError(404, 'NOT_FOUND', 'Not in the recycle bin');
    return {
      id: row.id,
      kind: row.kind as RecycleBinKind,
      entityId: row.entityId,
      label: row.label,
      summary: row.summary as unknown as RecycleBinSummary,
      snapshot: row.snapshot as unknown as BinSnapshot,
      heldFileIds: row.heldFileIds,
    };
  }

  private viewRow(id: string): Promise<ViewRow> {
    return this.db.tx.recycleBinItem.findUniqueOrThrow({ where: { id }, select: VIEW });
  }

  private async views(rows: ViewRow[]): Promise<RecycleBinItemView[]> {
    const tx = this.db.tx;
    if (rows.length === 0) return [];
    const people = [
      ...new Set(
        rows.flatMap((r) => (r.restoredById ? [r.deletedById, r.restoredById] : [r.deletedById])),
      ),
    ];
    const names = await staffNames(tx, people);
    const { timezone } = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as RecycleBinKind,
      entityId: r.entityId,
      label: r.label,
      summary: r.summary as unknown as RecycleBinSummary,
      deletedBy: staffRef(names, r.deletedById),
      deletedAt: r.deletedAt.toISOString(),
      purgeAfter: r.purgeAfter.toISOString(),
      lastDay: recycleBinLastDay(r.purgeAfter, timezone),
      restoredAt: r.restoredAt?.toISOString() ?? null,
      restoredBy: r.restoredById ? staffRef(names, r.restoredById) : null,
    }));
  }
}

/** The items a caller may see: every one for OWNER/ADMIN, those they deleted for a teacher. */
function mine(caller: BinCaller): Prisma.RecycleBinItemWhereInput {
  return caller.isAdmin ? {} : { deletedById: caller.userId };
}

/**
 * What the audit keeps of an item's label: a paper's title and a routine's date are in their own
 * modules' entries already; a question's text never is (docs/exams.md → The question bank), so
 * only its length.
 */
export function auditLabel(kind: RecycleBinKind, label: string): Record<string, unknown> {
  return kind === 'QUESTION' ? { labelLength: [...label].length } : { label };
}
