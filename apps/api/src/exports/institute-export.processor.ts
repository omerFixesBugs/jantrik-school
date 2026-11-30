import { createWriteStream, type WriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type BeforeApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { Clock } from '../common/clock.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { ExportEncryptor, exportFileKey } from './export-crypto.js';
import {
  EXPORT_FREE_CHECK_BYTES,
  EXPORT_MIN_FREE_BYTES,
  EXPORT_RUN_JOB,
  EXPORT_SWEEP_JOB,
  EXPORT_TX_TIMEOUT_MS,
  EXPORTS_QUEUE,
  ExportFiles,
  type ExportJobData,
} from './export-files.js';
import { writeInstituteExport } from './export-writer.js';
import { ExportDiskError, ExportDiskFull, ExportTooLarge, ExportZip } from './export-zip.js';
import { InstituteExportService } from './institute-export.service.js';

/** Errors of the disk itself (full, read-only, no permission, too many open files…). */
const DISK_CODES = new Set([
  'ENOSPC',
  'EDQUOT',
  'EACCES',
  'EPERM',
  'EROFS',
  'EMFILE',
  'ENFILE',
  'EIO',
  'ENOENT',
  'EBUSY',
  'EEXIST',
  'ENOTDIR',
  'EISDIR',
]);

function failureCode(error: unknown, elapsedMs: number): string {
  if (error instanceof ExportTooLarge) return 'EXPORT_TOO_LARGE';
  if (error instanceof ExportDiskFull) return 'DISK_FULL';
  if (error instanceof ExportDiskError) return 'DISK_ERROR';
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code && DISK_CODES.has(code)) return 'DISK_ERROR';
  return elapsedMs >= EXPORT_TX_TIMEOUT_MS ? 'TIMEOUT' : 'ERROR';
}

/**
 * Writes an institute's full export (job `run`, ids only; docs/exit.md): claims it, checks the
 * volume has room, reads every table in one read-only snapshot transaction of the institute's
 * signed context, streams the ZIP through its encryptor to `<EXPORT_DIR>/<institute>/<export>.jxe
 * .part`, renames it when complete and marks the export READY (an older ready one expires and its
 * file goes). The owner who asked must still be an OWNER when it runs. A disk that fails fails
 * the export (DISK_ERROR, DISK_FULL), never the worker. One at a time per worker. Daily:
 * `expire-exports` deletes expired and left-over files and queues lost jobs again.
 */
@Processor(EXPORTS_QUEUE)
export class InstituteExportProcessor
  extends WorkerHost
  implements OnModuleInit, BeforeApplicationShutdown
{
  private readonly logger = new Logger(InstituteExportProcessor.name);

  constructor(
    private readonly jobs: TenantJobRunner,
    private readonly exports: InstituteExportService,
    private readonly access: TenantAccessService,
    private readonly files: ExportFiles,
    private readonly db: Db,
    private readonly clock: Clock,
    @Inject(FILE_STORE) private readonly store: FileStore,
    @InjectQueue(EXPORTS_QUEUE) private readonly queue: Queue<ExportJobData>,
  ) {
    super();
  }

  /** The daily sweep (one scheduler for all API instances). */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      EXPORT_SWEEP_JOB,
      { pattern: '40 0 * * *', tz: 'Asia/Dhaka' },
      { name: EXPORT_SWEEP_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job<ExportJobData>): Promise<void> {
    if (job.name === EXPORT_SWEEP_JOB) return this.sweep();
    if (job.name !== EXPORT_RUN_JOB) return;
    await this.run(job.data);
  }

  /**
   * A worker that shuts down (a deploy, a restart) fails the export it is writing as STALE at
   * once, so the owner may start again now rather than after 35 minutes (review round 2 of #58,
   * nit 8). The run, if it goes on until the process stops, then publishes nothing.
   */
  async beforeApplicationShutdown(): Promise<void> {
    const current = this.current;
    if (!current) return;
    this.logger.warn(`Export ${current.exportId} stopped by a shutdown: STALE`);
    await this.jobs
      .run(current.tenantId, () => this.exports.fail(current.exportId, 'STALE', current.startedAt))
      .catch((error: Error) => this.logger.error(`Shutdown: export not failed (${error.name})`));
  }

  /** The export this worker is writing (one at a time). */
  private current: { tenantId: string; exportId: string; startedAt: Date } | null = null;

  /** One export, start to finish (also called directly by tests). */
  async run({ tenantId, exportId }: ExportJobData): Promise<void> {
    const claim = await this.jobs.run(tenantId, () => this.exports.claim(exportId), {
      allowClosed: true,
    });
    if (!claim) return;
    const opts = claim.requestedById ? { actorUserId: claim.requestedById } : {};
    // Only while this run's claim holds: never another worker's run.
    const fail = (code: string) =>
      this.jobs.run(tenantId, () => this.exports.fail(exportId, code, claim.startedAt), {
        ...opts,
        allowClosed: true,
      });
    if (claim.requestedById) {
      const roles = await this.access.getRoles(tenantId, claim.requestedById);
      if (!roles.includes('OWNER')) return void (await fail('ACTOR_NOT_OWNER'));
    }
    // Each claim its own part file: a run another worker took over never writes into this one.
    const part = this.files.partPath(tenantId, exportId, claim.startedAt.getTime());
    let file: WriteStream | null = null;
    const started = Date.now();
    this.current = { tenantId, exportId, startedAt: claim.startedAt };
    try {
      if ((await this.files.freeBytes()) < EXPORT_MIN_FREE_BYTES) {
        this.logger.error(`Export ${exportId} not started: the export volume is nearly full`);
        return void (await fail('DISK_FULL'));
      }
      await this.files.prepare(tenantId);
      file = createWriteStream(part, { mode: 0o600, flags: 'wx' });
      const stream = file;
      const createdAt = this.clock.now();
      // Listens to the file's errors from here on (ExportZip), before the file is even open; and
      // stops with DISK_FULL when the volume falls under the floor while it writes.
      const zip = new ExportZip(
        stream,
        new ExportEncryptor(exportFileKey(this.files.keys, tenantId, exportId), {
          keyId: this.files.keys.id,
        }),
        createdAt,
        {
          freeSpace: {
            check: () => this.files.freeBytes(),
            min: EXPORT_MIN_FREE_BYTES,
            every: EXPORT_FREE_CHECK_BYTES,
          },
        },
      );
      const contents = await this.jobs.run(
        tenantId,
        async () => {
          const tx = this.db.tx;
          const institute = await tx.tenant.findFirstOrThrow({
            select: { id: true, slug: true, name: true, timezone: true },
          });
          return writeInstituteExport({
            tx,
            files: this.store,
            zip,
            institute,
            exportId,
            createdAt,
            requestedBy: claim.byPlatform ? 'PLATFORM' : 'OWNER',
          });
        },
        { allowClosed: true, snapshot: true, timeoutMs: EXPORT_TX_TIMEOUT_MS },
      );
      const facts = await zip.finish();
      const superseded = await this.jobs.run(
        tenantId,
        () =>
          this.exports.ready(
            exportId,
            claim.startedAt,
            {
              bytes: facts.bytes,
              sha256: facts.sha256,
              fileCount: contents.fileCount,
              rowCount: contents.rowCount,
            },
            // Under the export's lock, only while this run's claim holds.
            () => rename(part, this.files.filePath(tenantId, exportId)),
          ),
        { ...opts, allowClosed: true },
      );
      if (superseded === null) {
        this.logger.warn(`Export ${exportId}: the run lost its claim; its file is not kept`);
        await rm(part, { force: true }).catch(() => undefined);
        return;
      }
      for (const old of superseded) {
        // Left for the daily sweep when it cannot go now.
        await this.files.remove(tenantId, old).catch((error: Error) => {
          this.logger.error(`Superseded export file not deleted (${error.name})`);
        });
      }
    } catch (error) {
      file?.destroy();
      await rm(part, { force: true }).catch(() => undefined);
      const code = failureCode(error, Date.now() - started);
      // Not the message: database errors can contain row values (personal data).
      this.logger.error(`Export ${exportId} failed: ${code} (${(error as Error).name})`);
      await fail(code);
    } finally {
      if (this.current?.exportId === exportId) this.current = null;
    }
  }

  /**
   * Daily, in each institute with export files on the volume or an export in progress (the
   * Redis set): lost exports fail as STALE, a QUEUED export gets its job again, a ready export
   * past its 7 days has its file deleted and only then is marked EXPIRED (and audited), and every
   * other file of no live export is deleted. One institute per transaction; one failing does not
   * stop the others. Logs one line with the counts (docs/exit.md → Monitoring).
   */
  async sweep(): Promise<void> {
    // The set's scores as read now: an institute tracked again meanwhile is not forgotten.
    const open = new Map((await this.exports.openTenants()).map((t) => [t.tenantId, t.score]));
    const tenants = new Set([...(await this.files.institutes()), ...open.keys()]);
    let deleted = 0;
    let failures = 0;
    for (const tenantId of tenants) {
      try {
        const onDisk = await this.files.exportsOf(tenantId);
        const plan = await this.jobs.run(tenantId, () => this.exports.sweepPlan(onDisk), {
          allowClosed: true,
        });
        for (const id of plan.due) {
          try {
            await this.files.remove(tenantId, id);
          } catch (error) {
            failures++;
            this.logger.error(
              `Export sweep: an expired file was not deleted (${(error as Error).name})`,
            );
            continue;
          }
          deleted++;
          await this.jobs.run(tenantId, () => this.exports.markExpired(id), { allowClosed: true });
        }
        for (const id of plan.orphans) {
          await this.files.remove(tenantId, id).then(
            () => deleted++,
            () => failures++,
          );
        }
        for (const id of plan.queued) await this.exports.ensureQueued({ tenantId, exportId: id });
        const score = open.get(tenantId);
        if (!plan.open && score !== undefined) await this.exports.untrack(tenantId, score);
      } catch (error) {
        failures++;
        this.logger.error(`Export sweep of an institute failed (${(error as Error).name})`);
      }
    }
    this.logger.log(
      `Export sweep: ${tenants.size} institutes, ${deleted} files deleted, ${failures} failures`,
    );
  }
}
