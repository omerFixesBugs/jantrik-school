import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  EXPORT_DAYS,
  EXPORT_LINK_SECONDS,
  type InstituteExportBlock,
  type InstituteExportLink,
  type InstituteExportList,
  type InstituteExportSummary,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.module.js';
import { AuthService } from '../auth/auth.service.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { signExportLink, type ExportLinkClaims } from './export-crypto.js';
import {
  EXPORT_RUN_JOB,
  EXPORT_STALE_MS,
  EXPORT_TRIES_PER_DAY,
  EXPORT_TX_TIMEOUT_MS,
  EXPORTS_QUEUE,
  ExportFiles,
  type ExportJobData,
} from './export-files.js';

type Row = Prisma.InstituteExportGetPayload<object>;

const DAY_MS = 86_400_000;

/**
 * An institute's full export (institute exit X1, docs/exit.md): the owner starts it (password
 * again, once a day), the worker writes it, the owner downloads it through one-time links for
 * EXPORT_DAYS. Request methods run in the request transaction; the job and download methods in
 * TenantJobRunner's.
 */
@Injectable()
export class InstituteExportService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly clock: Clock,
    private readonly files: ExportFiles,
    @InjectQueue(EXPORTS_QUEUE) private readonly queue: Queue<ExportJobData>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private get me() {
    const p = this.context.requirePrincipal();
    return { tenantId: p.tenantId!, userId: p.userId };
  }

  /** The institute's own date today (its time zone), as the database computes it. */
  private async today(): Promise<string> {
    const [row] = await this.db.tx.$queryRaw<{ today: string }[]>`
      SELECT (pg_catalog.now() AT TIME ZONE t.timezone)::date::text AS today
      FROM public.tenants t WHERE t.id = (SELECT public.app_current_tenant_id())`;
    return row!.today;
  }

  /** Exports lost on the way (a crash, a lost job) fail as STALE, so a new one can start. */
  async failStale(): Promise<void> {
    const before = new Date(this.clock.now().getTime() - EXPORT_STALE_MS);
    const stale = await this.db.tx.instituteExport.findMany({
      where: {
        OR: [
          { status: 'QUEUED', requestedAt: { lt: before } },
          { status: 'RUNNING', startedAt: { lt: before } },
        ],
      },
      select: { id: true },
    });
    for (const s of stale) await this.fail(s.id, 'STALE');
  }

  private async block(today: string): Promise<InstituteExportBlock> {
    const rows = await this.db.tx.instituteExport.findMany({
      where: {
        OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { requestedOn: new Date(today) }],
      },
      select: { status: true, requestedOn: true },
    });
    if (rows.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING')) return 'IN_PROGRESS';
    const todays = rows.filter((r) => r.requestedOn.toISOString().slice(0, 10) === today);
    if (todays.some((r) => r.status !== 'FAILED') || todays.length >= EXPORT_TRIES_PER_DAY) {
      return 'DAILY_LIMIT';
    }
    return null;
  }

  private async hasPassword(): Promise<boolean> {
    const [row] = await this.db.tx.$queryRaw<{ value: boolean }[]>`
      SELECT public.auth_my_password_is_set() AS value`;
    return row?.value === true;
  }

  private async summaries(rows: Row[]): Promise<InstituteExportSummary[]> {
    const names = await staffNames(
      this.db.tx,
      rows.map((r) => r.requestedById).filter((id): id is string => !!id),
    );
    const now = this.clock.now();
    return rows.map((r) => toSummary(r, names, now));
  }

  // ─────────────────────────── The owner's routes ───────────────────────────

  async list(): Promise<InstituteExportList> {
    await this.failStale();
    const rows = await this.db.tx.instituteExport.findMany({
      orderBy: { requestedAt: 'desc' },
      take: 10,
    });
    const blocked = await this.block(await this.today());
    return {
      exports: await this.summaries(rows),
      blockedBy: blocked ?? ((await this.hasPassword()) ? null : 'PASSWORD_NOT_SET'),
    };
  }

  async start(password: string): Promise<InstituteExportSummary> {
    const { tenantId, userId } = this.me;
    await this.failStale();
    const today = await this.today();
    const blocked = await this.block(today);
    if (blocked === 'IN_PROGRESS') {
      throw apiError(409, 'EXPORT_IN_PROGRESS', 'An export is already being made');
    }
    if (blocked === 'DAILY_LIMIT') {
      throw apiError(409, 'EXPORT_DAILY_LIMIT', 'One export a day: try again tomorrow');
    }
    const check = await this.auth.verifyOwnPassword(userId, password);
    if (check === 'NOT_SET') {
      throw apiError(409, 'PASSWORD_NOT_SET', 'Set a password first (your account menu)');
    }
    if (check === 'WRONG') throw apiError(422, 'PASSWORD_WRONG', 'The password is not right');
    let row: Row;
    try {
      row = await this.db.tx.instituteExport.create({
        data: { tenantId, requestedOn: new Date(today), requestedById: userId },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw apiError(409, 'EXPORT_IN_PROGRESS', 'An export is already being made');
      }
      throw error;
    }
    await this.audit.record({
      entity: 'institute_export',
      entityId: row.id,
      action: 'CREATE',
      newValues: { status: 'QUEUED' },
    });
    await this.context.afterCommit(() => this.enqueue({ tenantId, exportId: row.id }));
    const [summary] = await this.summaries([row]);
    return summary!;
  }

  /** Queues the job (also for a platform admin's request, after its function committed). */
  async enqueue(data: ExportJobData): Promise<void> {
    await this.queue.add(EXPORT_RUN_JOB, data, {
      jobId: `export-${data.exportId}`,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 100,
    });
  }

  /** A one-time link of EXPORT_LINK_SECONDS for a ready export; the download is what is audited. */
  async link(id: string): Promise<InstituteExportLink> {
    const { tenantId, userId } = this.me;
    const row = await this.db.tx.instituteExport.findUnique({ where: { id } });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such export');
    if (!isDownloadable(row, this.clock.now())) {
      throw apiError(409, 'EXPORT_NOT_READY', 'This export cannot be downloaded');
    }
    const expiresAt = Math.floor(this.clock.now().getTime() / 1000) + EXPORT_LINK_SECONDS;
    const { token } = signExportLink(this.files.keys, {
      tenantId,
      exportId: id,
      userId,
      expiresAt,
    });
    return {
      path: `/institute-exports/download/${token}`,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  // ─────────────────────────── The download (in TenantJobRunner, as the link's person) ───────────────────────────

  /** Spends a link's nonce: true the first time only. */
  async spendLink(claims: ExportLinkClaims): Promise<boolean> {
    const set = await this.redis.set(
      `export-link:${claims.nonce}`,
      '1',
      'EX',
      EXPORT_LINK_SECONDS + 60,
      'NX',
    );
    return set === 'OK';
  }

  /**
   * The link's person is still an active OWNER of an open institute, and the export is ready:
   * counts the download and audits it. Null when any of it fails (one answer, 404).
   */
  async claimDownload(
    claims: ExportLinkClaims,
  ): Promise<{ sizeBytes: number; fileName: string } | null> {
    const tx = this.db.tx;
    const [tenant, owner, row] = await Promise.all([
      tx.tenant.findFirst({ select: { status: true, slug: true } }),
      tx.membership.findFirst({
        where: { userId: claims.userId, role: 'OWNER', status: 'ACTIVE' },
        select: { id: true },
      }),
      tx.instituteExport.findUnique({ where: { id: claims.exportId } }),
    ]);
    const now = this.clock.now();
    if (!tenant || !['ACTIVE', 'TRIAL'].includes(tenant.status) || !owner || !row) return null;
    if (!isDownloadable(row, now)) return null;
    await tx.instituteExport.update({
      where: { id: row.id },
      data: { downloadCount: { increment: 1 }, lastDownloadedAt: now },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'institute_export',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { downloadCount: row.downloadCount },
      newValues: { downloaded: true, downloadCount: row.downloadCount + 1 },
    });
    const day = row.finishedAt!.toISOString().slice(0, 10);
    return { sizeBytes: Number(row.sizeBytes), fileName: `jantrik-${tenant.slug}-${day}.zip` };
  }

  // ─────────────────────────── The job's steps (in TenantJobRunner) ───────────────────────────

  /**
   * Takes a queued export (or a running one again, after a crash): RUNNING, started now. Null
   * when it is not to run (finished, failed, or not found).
   */
  async claim(
    exportId: string,
  ): Promise<{ requestedById: string | null; byPlatform: boolean } | null> {
    const tx = this.db.tx;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('institute-export:' || ${exportId}, 0))`;
    const row = await tx.instituteExport.findUnique({ where: { id: exportId } });
    if (!row || (row.status !== 'QUEUED' && row.status !== 'RUNNING')) return null;
    // A RUNNING export is taken again only once its run cannot still be alive (a crash).
    const alive = new Date(this.clock.now().getTime() - EXPORT_TX_TIMEOUT_MS - 5 * 60_000);
    if (row.status === 'RUNNING' && row.startedAt && row.startedAt > alive) return null;
    await tx.instituteExport.update({
      where: { id: exportId },
      data: { status: 'RUNNING', startedAt: this.clock.now() },
      select: { id: true },
    });
    return {
      requestedById: row.requestedById,
      byPlatform: row.requestedByPlatformAdminId !== null,
    };
  }

  async ready(
    exportId: string,
    facts: { bytes: number; sha256: string; fileCount: number; rowCount: number },
  ): Promise<void> {
    const now = this.clock.now();
    await this.db.tx.instituteExport.update({
      where: { id: exportId },
      data: {
        status: 'READY',
        finishedAt: now,
        expiresAt: new Date(now.getTime() + EXPORT_DAYS * DAY_MS),
        sizeBytes: BigInt(facts.bytes),
        sha256: facts.sha256,
        fileCount: facts.fileCount,
        rowCount: BigInt(facts.rowCount),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'institute_export',
      entityId: exportId,
      action: 'UPDATE',
      oldValues: { status: 'RUNNING' },
      newValues: {
        status: 'READY',
        sizeBytes: facts.bytes,
        sha256: facts.sha256,
        fileCount: facts.fileCount,
        rowCount: facts.rowCount,
      },
    });
  }

  async fail(exportId: string, code: string): Promise<void> {
    const row = await this.db.tx.instituteExport.findUnique({
      where: { id: exportId },
      select: { status: true },
    });
    if (!row || (row.status !== 'QUEUED' && row.status !== 'RUNNING')) return;
    await this.db.tx.instituteExport.update({
      where: { id: exportId },
      data: { status: 'FAILED', failure: code, finishedAt: this.clock.now() },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'institute_export',
      entityId: exportId,
      action: 'UPDATE',
      oldValues: { status: row.status },
      newValues: { status: 'FAILED', failure: code },
    });
  }

  /**
   * The daily sweep, for one institute: ready exports past their time become EXPIRED, lost ones
   * fail. Returns the ids whose files may go (every export of the institute but a live one).
   */
  async expire(fileIds: string[]): Promise<string[]> {
    await this.failStale();
    const now = this.clock.now();
    const due = await this.db.tx.instituteExport.findMany({
      where: { status: 'READY', expiresAt: { lte: now } },
      select: { id: true },
    });
    for (const d of due) {
      await this.db.tx.instituteExport.update({
        where: { id: d.id },
        data: { status: 'EXPIRED' },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'institute_export',
        entityId: d.id,
        action: 'UPDATE',
        oldValues: { status: 'READY' },
        newValues: { status: 'EXPIRED', fileDeleted: true },
      });
    }
    const live = await this.db.tx.instituteExport.findMany({
      where: { id: { in: fileIds }, status: { in: ['QUEUED', 'RUNNING', 'READY'] } },
      select: { id: true },
    });
    const keep = new Set(live.map((l) => l.id));
    return fileIds.filter((id) => !keep.has(id));
  }
}

function isDownloadable(row: Row, now: Date): boolean {
  return row.status === 'READY' && row.expiresAt !== null && row.expiresAt > now;
}

function toSummary(
  r: Row,
  names: Map<string, { name: string; nameBn: string | null }>,
  now: Date,
): InstituteExportSummary {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    id: r.id,
    status: r.status === 'READY' && !isDownloadable(r, now) ? 'EXPIRED' : r.status,
    requestedAt: r.requestedAt.toISOString(),
    requestedBy: r.requestedById
      ? { kind: 'OWNER', userId: r.requestedById, name: names.get(r.requestedById)?.name ?? null }
      : { kind: 'PLATFORM', reason: r.requestReason ?? '' },
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
    expiresAt: iso(r.expiresAt),
    sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes),
    sha256: r.sha256,
    fileCount: r.fileCount,
    rowCount: r.rowCount === null ? null : Number(r.rowCount),
    failure: r.failure,
    downloadCount: r.downloadCount,
    lastDownloadedAt: iso(r.lastDownloadedAt),
    downloadable: isDownloadable(r, now),
  };
}
