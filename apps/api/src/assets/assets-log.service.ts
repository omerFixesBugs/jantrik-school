import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ASSET_LIMITS,
  ASSET_STAFF_KINDS,
  dateFromDb,
  dateToDb,
  logDateProblem,
  type AddAssetLog,
  type AssetDetail,
  type AssetProblems,
  type CloseAssetProblem,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { AssetsAccessService } from './assets-access.service.js';
import { AssetsService } from './assets.service.js';

/**
 * An asset's log (phase 2 item 6, P2-6.6): notes and problems from every staff role; inspections,
 * service and repairs from OWNER/ADMIN; the open problems and their closing. Append-only: the
 * only UPDATE is a problem's own closing columns. Every write is audited.
 */
@Injectable()
export class AssetsLogService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: AssetsAccessService,
    private readonly assets: AssetsService,
  ) {}

  /**
   * POST /assets/:id/log: NOTE or PROBLEM by every staff role, the other kinds by OWNER/ADMIN (403
   * `ASSETS_ADMIN_ONLY`); the day today or up to 60 days back (422 `LOG_DATE`).
   */
  async add(assetId: string, input: AddAssetLog): Promise<AssetDetail> {
    const me = await this.access.caller();
    if (!me.manage && !ASSET_STAFF_KINDS.includes(input.kind)) {
      throw apiError(403, 'ASSETS_ADMIN_ONLY', 'Only the owner or an admin');
    }
    const tx = this.db.tx;
    const asset = await tx.asset.findUnique({ where: { id: assetId }, select: { id: true } });
    if (!asset) throw new NotFoundException('Asset not found');
    const today = await this.access.today();
    const happenedOn = input.happenedOn ?? today;
    if (logDateProblem(happenedOn, today)) {
      throw apiError(422, 'LOG_DATE', 'The day is ahead of today or too far back', {
        field: 'happenedOn',
        max: ASSET_LIMITS.backdateDays,
      });
    }
    const entry = await tx.assetLogEntry.create({
      data: {
        tenantId: this.access.tenantId,
        assetId,
        kind: input.kind,
        happenedOn: dateToDb(happenedOn),
        byUserId: me.userId,
        note: input.note,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'asset_log_entry',
      entityId: entry.id,
      action: 'CREATE',
      newValues: { assetId, kind: input.kind, happenedOn, note: input.note },
    });
    return this.assets.detail(assetId);
  }

  /**
   * GET /assets/problems (every staff role): the open problems as a repair queue, the oldest
   * first (by the day reported, then when written); at most `listRows`.
   */
  async problems(): Promise<AssetProblems> {
    const tx = this.db.tx;
    const where = { kind: 'PROBLEM' as const, closedAt: null };
    const total = await tx.assetLogEntry.count({ where });
    const rows = await tx.assetLogEntry.findMany({
      where,
      orderBy: [{ happenedOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: ASSET_LIMITS.listRows,
      select: {
        id: true,
        happenedOn: true,
        note: true,
        byUserId: true,
        createdAt: true,
        asset: {
          select: {
            id: true,
            tagCode: true,
            name: true,
            location: { select: { id: true, nameBn: true, nameEn: true } },
          },
        },
      },
    });
    const names = await staffNames(tx, [...new Set(rows.map((r) => r.byUserId))]);
    return {
      today: await this.access.today(),
      rows: rows.map((r) => ({
        id: r.id,
        asset: r.asset,
        happenedOn: dateFromDb(r.happenedOn),
        note: r.note ?? '',
        by: staffRef(names, r.byUserId),
        at: r.createdAt.toISOString(),
      })),
      truncated: total > rows.length,
    };
  }

  /**
   * POST /assets/problems/:entryId/close (OWNER/ADMIN): under the problem's row lock, once (409
   * `PROBLEM_CLOSED`); a RESOLVED entry with the note, and the problem's closing columns.
   */
  async close(entryId: string, input: CloseAssetProblem): Promise<AssetDetail> {
    const me = await this.access.requireManage();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.asset_log_entries WHERE id = ${entryId}::uuid FOR UPDATE`;
    const problem = await tx.assetLogEntry.findUnique({
      where: { id: entryId },
      select: { id: true, assetId: true, kind: true, closedAt: true },
    });
    if (!problem || problem.kind !== 'PROBLEM') {
      throw apiError(404, 'PROBLEM_NOT_FOUND', 'No such problem');
    }
    if (problem.closedAt) {
      throw apiError(409, 'PROBLEM_CLOSED', 'This problem is already closed');
    }
    await tx.assetLogEntry.update({
      where: { id: entryId },
      data: { closedAt: this.access.now(), closedById: me.userId },
      select: { id: true },
    });
    await tx.assetLogEntry.create({
      data: {
        tenantId: this.access.tenantId,
        assetId: problem.assetId,
        kind: 'RESOLVED',
        happenedOn: dateToDb(await this.access.today()),
        byUserId: me.userId,
        note: input.note,
        problemId: entryId,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'asset_log_entry',
      entityId: entryId,
      action: 'UPDATE',
      oldValues: { closed: false },
      newValues: { closed: true, note: input.note },
    });
    return this.assets.detail(problem.assetId);
  }
}
