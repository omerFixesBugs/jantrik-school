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
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { signExportLink, type ExportLinkClaims } from './export-crypto.js';
import {
  EXPORT_FREE_FAILURES,
  EXPORT_OPEN_TENANTS_KEY,
  EXPORT_QUEUED_STALE_MS,
  EXPORT_REQUEUE_AFTER_MS,
  EXPORT_RUN_JOB,
  EXPORT_RUNNING_STALE_MS,
  EXPORT_TRIES_PER_DAY,
  EXPORTS_QUEUE,
  ExportFiles,
  type ExportJobData,
} from './export-files.js';

type Row = Prisma.InstituteExportGetPayload<object>;

const DAY_MS = 86_400_000;
/** BullMQ states in which a job will still run. */
const LIVE_JOB_STATES = new Set([
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
]);
const jobIdOf = (exportId: string) => `export-${exportId.toLowerCase()}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Removes a member only if its score is still the one read (the imports' sweep does the same). */
const FORGET_IF_UNCHANGED = `if redis.call('ZSCORE', KEYS[1], ARGV[1]) == ARGV[2] then
  return redis.call('ZREM', KEYS[1], ARGV[1]) end return 0`;

/** What the daily sweep does in one institute. */
export interface ExportSweepPlan {
  /** READY past their 7 days: delete the file, then mark EXPIRED. */
  due: string[];
  /** Files on the volume of no live export (expired, failed, superseded, a crash's): delete. */
  orphans: string[];
  /** QUEUED exports: make sure their job exists. */
  queued: string[];
  /** Whether any export is still QUEUED or RUNNING (else the institute leaves the open set). */
  open: boolean;
}

/**
 * An institute's full export (institute exit X1, docs/exit.md): the owner starts it (password
 * again, once a day), the worker writes it, the owner downloads it through one-time links (the
 * password again) for EXPORT_DAYS. Request methods run in the request transaction; the job and
 * download methods in TenantJobRunner's.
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
    private readonly jobs: TenantJobRunner,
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

  private lock(exportId: string) {
    return this.db.tx
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('institute-export:' || ${exportId}, 0))`;
  }

  /**
   * Exports lost on the way fail as STALE, so a new one can start (and the loss costs no try): a
   * QUEUED one after 6 hours, a RUNNING one after 35 minutes (its transaction stops at 30: a
   * worker restart lost it). Each is checked again under the export's lock.
   */
  async failStale(): Promise<void> {
    const now = this.clock.now().getTime();
    const queuedBefore = new Date(now - EXPORT_QUEUED_STALE_MS);
    const runningBefore = new Date(now - EXPORT_RUNNING_STALE_MS);
    const where = {
      OR: [
        { status: 'QUEUED' as const, requestedAt: { lt: queuedBefore } },
        { status: 'RUNNING' as const, startedAt: { lt: runningBefore } },
      ],
    };
    const stale = await this.db.tx.instituteExport.findMany({ where, select: { id: true } });
    for (const s of stale) {
      await this.lock(s.id);
      const still = await this.db.tx.instituteExport.findFirst({
        where: { id: s.id, ...where },
        select: { id: true },
      });
      if (still) await this.fail(s.id, 'STALE');
    }
  }

  /** Ready exports written with another EXPORT_FILES_KEY can never be served: KEY_ROTATED. */
  private async failRotated(): Promise<void> {
    const rotated = await this.db.tx.instituteExport.findMany({
      where: { status: 'READY', keyId: { not: this.files.keys.id } },
      select: { id: true },
    });
    for (const r of rotated) await this.failReady(r.id, 'KEY_ROTATED');
  }

  private async block(today: string): Promise<InstituteExportBlock> {
    const rows = await this.db.tx.instituteExport.findMany({
      where: {
        OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { requestedOn: new Date(today) }],
      },
      select: { status: true, requestedOn: true, failure: true },
    });
    if (rows.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING')) return 'IN_PROGRESS';
    const tries = rows.filter(
      (r) =>
        r.requestedOn.toISOString().slice(0, 10) === today &&
        !(r.failure && EXPORT_FREE_FAILURES.includes(r.failure)),
    );
    if (tries.some((r) => r.status !== 'FAILED') || tries.length >= EXPORT_TRIES_PER_DAY) {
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
      rows
        .flatMap((r) => [r.requestedById, r.lastDownloadedById])
        .filter((id): id is string => !!id),
    );
    const now = this.clock.now();
    return rows.map((r) => toSummary(r, names, now));
  }

  /**
   * The owner's password again (decision X-C; also for every link, should-fix 6 of review round
   * 1). A wrong one is audited in the institute in a transaction of its own (the request's rolls
   * back with the 422), never with the password.
   */
  private async reauthenticate(password: string, step: 'start' | 'link'): Promise<void> {
    const { tenantId, userId } = this.me;
    const check = await this.auth.verifyOwnPassword(userId, password);
    if (check === 'NOT_SET') {
      throw apiError(409, 'PASSWORD_NOT_SET', 'Set a password first (your account menu)');
    }
    if (check === 'WRONG') {
      await this.jobs.run(
        tenantId,
        () =>
          this.audit.record({
            entity: 'institute_export_password',
            entityId: userId,
            action: 'UPDATE',
            newValues: { result: 'WRONG', step },
          }),
        { allowClosed: true, actorUserId: userId },
      );
      throw apiError(422, 'PASSWORD_WRONG', 'The password is not right');
    }
  }

  // ─────────────────────────── The owner's routes ───────────────────────────

  async list(): Promise<InstituteExportList> {
    const { tenantId } = this.me;
    await this.failStale();
    await this.failRotated();
    const rows = await this.db.tx.instituteExport.findMany({
      orderBy: { requestedAt: 'desc' },
      take: 10,
    });
    // A QUEUED export whose job was lost (Redis failed after the commit) gets it again.
    const waiting = rows.filter(
      (r) =>
        r.status === 'QUEUED' &&
        r.requestedAt.getTime() < this.clock.now().getTime() - EXPORT_REQUEUE_AFTER_MS,
    );
    for (const w of waiting) {
      await this.context.afterCommit(() => this.ensureQueued({ tenantId, exportId: w.id }));
    }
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
    await this.reauthenticate(password, 'start');
    // Before the row is stored, so the daily sweep finds it even if its job is lost.
    await this.track(tenantId);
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

  /**
   * The institute has an export in progress (the sweep's sorted set, EXPORT_OPEN_TENANTS_KEY): its
   * lower-case id, scored now.
   */
  async track(tenantId: string): Promise<void> {
    await this.redis.zadd(EXPORT_OPEN_TENANTS_KEY, Date.now(), tenantId.toLowerCase());
  }

  /** Forgets the institute only if nobody tracked it again since `score` was read. */
  async untrack(tenantId: string, score: string): Promise<void> {
    await this.redis.eval(FORGET_IF_UNCHANGED, 1, EXPORT_OPEN_TENANTS_KEY, tenantId, score);
  }

  /**
   * The institutes in the set, with their scores read now. Members that are not a lower-case
   * institute id (written by hand, or by an older version) are dropped.
   */
  async openTenants(): Promise<{ tenantId: string; score: string }[]> {
    const flat = await this.redis.zrange(EXPORT_OPEN_TENANTS_KEY, 0, -1, 'WITHSCORES');
    const out: { tenantId: string; score: string }[] = [];
    for (let i = 0; i < flat.length; i += 2) {
      const tenantId = flat[i]!;
      if (UUID.test(tenantId)) out.push({ tenantId, score: flat[i + 1]! });
      else await this.redis.zrem(EXPORT_OPEN_TENANTS_KEY, tenantId);
    }
    return out;
  }

  /** Queues the job (also for a platform admin's request, after its function committed). */
  async enqueue(input: ExportJobData): Promise<void> {
    const data = { tenantId: input.tenantId.toLowerCase(), exportId: input.exportId.toLowerCase() };
    await this.queue.add(EXPORT_RUN_JOB, data, {
      jobId: jobIdOf(data.exportId),
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 100,
    });
  }

  /**
   * The export's job exists (one id per export, so this is idempotent): a finished or failed job
   * of that id is removed first, a live one is left alone.
   */
  async ensureQueued(data: ExportJobData): Promise<void> {
    const old = await this.queue.getJob(jobIdOf(data.exportId));
    if (old) {
      if (LIVE_JOB_STATES.has(await old.getState())) return;
      await old.remove();
    }
    await this.enqueue(data);
  }

  /** A one-time link of EXPORT_LINK_SECONDS for a ready export, after the password again. */
  async link(id: string, password: string): Promise<InstituteExportLink> {
    const { tenantId, userId } = this.me;
    const row = await this.db.tx.instituteExport.findUnique({ where: { id } });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such export');
    if (!isDownloadable(row, this.clock.now()) || row.keyId !== this.files.keys.id) {
      throw apiError(409, 'EXPORT_NOT_READY', 'This export cannot be downloaded');
    }
    await this.reauthenticate(password, 'link');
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

  private linkKey(claims: ExportLinkClaims): string {
    return `export-link:${claims.nonce}`;
  }

  /** Spends a link's nonce: true the first time only. */
  async spendLink(claims: ExportLinkClaims): Promise<boolean> {
    const set = await this.redis.set(
      this.linkKey(claims),
      '1',
      'EX',
      EXPORT_LINK_SECONDS + 60,
      'NX',
    );
    return set === 'OK';
  }

  /** Whether a link was already used (a HEAD probe looks without spending it). */
  async linkSpent(claims: ExportLinkClaims): Promise<boolean> {
    return (await this.redis.exists(this.linkKey(claims))) === 1;
  }

  /**
   * The link's person is still an active OWNER of an open institute, and the export is ready
   * with this key's file. `count`: count the download and audit it (GET); a HEAD only looks.
   * Null when any of it fails (one answer, 404).
   */
  async claimDownload(
    claims: ExportLinkClaims,
    opts: { count: boolean },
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
    // A read-only (ARCHIVED) institute's owners still download (X-B, docs/exit.md).
    if (!tenant || !['ACTIVE', 'TRIAL', 'ARCHIVED'].includes(tenant.status) || !owner || !row) {
      return null;
    }
    if (!isDownloadable(row, now) || row.keyId !== this.files.keys.id) return null;
    if (opts.count) {
      await tx.instituteExport.update({
        where: { id: row.id },
        data: {
          downloadCount: { increment: 1 },
          lastDownloadedAt: now,
          lastDownloadedById: claims.userId,
        },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'institute_export',
        entityId: row.id,
        action: 'UPDATE',
        oldValues: { downloadCount: row.downloadCount },
        newValues: { downloaded: true, downloadCount: row.downloadCount + 1 },
      });
    }
    const day = row.finishedAt!.toISOString().slice(0, 10);
    return { sizeBytes: Number(row.sizeBytes), fileName: `jantrik-${tenant.slug}-${day}.zip` };
  }

  /**
   * A ready export whose file cannot be served any more fails, so the owner can start again:
   * KEY_ROTATED (written with another EXPORT_FILES_KEY), FILE_LOST (gone or damaged).
   */
  async failReady(exportId: string, code: 'KEY_ROTATED' | 'FILE_LOST'): Promise<void> {
    await this.lock(exportId);
    const row = await this.db.tx.instituteExport.findUnique({
      where: { id: exportId },
      select: { status: true },
    });
    if (row?.status !== 'READY') return;
    await this.db.tx.instituteExport.update({
      where: { id: exportId },
      data: { status: 'FAILED', failure: code },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'institute_export',
      entityId: exportId,
      action: 'UPDATE',
      oldValues: { status: 'READY' },
      newValues: { status: 'FAILED', failure: code },
    });
  }

  // ─────────────────────────── The job's steps (in TenantJobRunner) ───────────────────────────

  /**
   * Takes a queued export (or a running one again, once its run cannot still be alive): RUNNING,
   * started now. Null when it is not to run (finished, failed, still running, or not found).
   */
  async claim(
    exportId: string,
  ): Promise<{ requestedById: string | null; byPlatform: boolean; startedAt: Date } | null> {
    const tx = this.db.tx;
    await this.lock(exportId);
    const row = await tx.instituteExport.findUnique({ where: { id: exportId } });
    if (!row || (row.status !== 'QUEUED' && row.status !== 'RUNNING')) return null;
    const alive = new Date(this.clock.now().getTime() - EXPORT_RUNNING_STALE_MS);
    if (row.status === 'RUNNING' && row.startedAt && row.startedAt > alive) return null;
    const startedAt = this.clock.now();
    await tx.instituteExport.update({
      where: { id: exportId },
      data: { status: 'RUNNING', startedAt },
      select: { id: true },
    });
    return {
      requestedById: row.requestedById,
      byPlatform: row.requestedByPlatformAdminId !== null,
      startedAt,
    };
  }

  /** Whether this run's claim still holds: RUNNING, started when this run claimed it. */
  private async ownsClaim(exportId: string, startedAt: Date): Promise<boolean> {
    await this.lock(exportId);
    const row = await this.db.tx.instituteExport.findUnique({
      where: { id: exportId },
      select: { status: true, startedAt: true },
    });
    return row?.status === 'RUNNING' && row.startedAt?.getTime() === startedAt.getTime();
  }

  /**
   * READY, with the file's facts and its key's fingerprint, if this run's claim still holds (a
   * run another worker took over, or one failed as STALE at a shutdown, publishes nothing;
   * review round 2 of #58, nit 8). `publish` puts the file in place (the rename) under the
   * export's lock, before the row says READY. The institute keeps one ready export: an older
   * one expires first (a partial unique index holds it), and the ids whose files are to go are
   * returned. Null when the claim was lost (nothing was changed or published).
   */
  async ready(
    exportId: string,
    startedAt: Date,
    facts: { bytes: number; sha256: string; fileCount: number; rowCount: number },
    publish: () => Promise<void>,
  ): Promise<string[] | null> {
    const tx = this.db.tx;
    if (!(await this.ownsClaim(exportId, startedAt))) return null;
    const older = await tx.instituteExport.findMany({
      where: { status: 'READY', id: { not: exportId } },
      select: { id: true },
    });
    const superseded: string[] = [];
    for (const o of older) {
      await this.lock(o.id);
      const { count } = await tx.instituteExport.updateMany({
        where: { id: o.id, status: 'READY' },
        data: { status: 'EXPIRED' },
      });
      if (count !== 1) continue;
      superseded.push(o.id);
      await this.audit.record({
        entity: 'institute_export',
        entityId: o.id,
        action: 'UPDATE',
        oldValues: { status: 'READY' },
        newValues: {
          status: 'EXPIRED',
          reason: 'SUPERSEDED',
          supersededBy: exportId,
          fileDeletion: 'scheduled',
        },
      });
    }
    await publish();
    const now = this.clock.now();
    await tx.instituteExport.update({
      where: { id: exportId },
      data: {
        status: 'READY',
        finishedAt: now,
        expiresAt: new Date(now.getTime() + EXPORT_DAYS * DAY_MS),
        sizeBytes: BigInt(facts.bytes),
        sha256: facts.sha256,
        fileCount: facts.fileCount,
        rowCount: BigInt(facts.rowCount),
        keyId: this.files.keys.id,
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
    return superseded;
  }

  /**
   * FAILED with a code, if still QUEUED or RUNNING. With `startedAt` (a run failing its own
   * export), only while that run's claim holds, so a run never fails another worker's.
   */
  async fail(exportId: string, code: string, startedAt?: Date): Promise<void> {
    await this.lock(exportId);
    const row = await this.db.tx.instituteExport.findUnique({
      where: { id: exportId },
      select: { status: true, startedAt: true },
    });
    if (!row || (row.status !== 'QUEUED' && row.status !== 'RUNNING')) return;
    if (startedAt && row.startedAt?.getTime() !== startedAt.getTime()) return;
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

  // ─────────────────────────── The daily sweep (in TenantJobRunner) ───────────────────────────

  /** What the sweep does in this institute, given the export ids that have a file on the volume. */
  async sweepPlan(fileIds: string[]): Promise<ExportSweepPlan> {
    await this.failStale();
    await this.failRotated();
    const now = this.clock.now();
    const rows = await this.db.tx.instituteExport.findMany({
      where: {
        OR: [{ id: { in: fileIds } }, { status: { in: ['QUEUED', 'RUNNING', 'READY'] } }],
      },
      select: { id: true, status: true, expiresAt: true },
    });
    const due = rows
      .filter((r) => r.status === 'READY' && r.expiresAt !== null && r.expiresAt <= now)
      .map((r) => r.id);
    const live = new Set(
      rows
        .filter((r) => r.status === 'QUEUED' || r.status === 'RUNNING' || r.status === 'READY')
        .map((r) => r.id),
    );
    return {
      due,
      orphans: fileIds.filter((id) => !live.has(id)),
      queued: rows.filter((r) => r.status === 'QUEUED').map((r) => r.id),
      open: rows.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING'),
    };
  }

  /** After its file was deleted: EXPIRED, audited as deleted (only if it was still READY). */
  async markExpired(exportId: string): Promise<void> {
    await this.lock(exportId);
    const { count } = await this.db.tx.instituteExport.updateMany({
      where: { id: exportId, status: 'READY' },
      data: { status: 'EXPIRED' },
    });
    if (count !== 1) return;
    await this.audit.record({
      entity: 'institute_export',
      entityId: exportId,
      action: 'UPDATE',
      oldValues: { status: 'READY' },
      newValues: { status: 'EXPIRED', fileDeleted: true },
    });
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
    lastDownloadedBy: r.lastDownloadedById
      ? { userId: r.lastDownloadedById, name: names.get(r.lastDownloadedById)?.name ?? null }
      : null,
    downloadable: isDownloadable(r, now),
  };
}
