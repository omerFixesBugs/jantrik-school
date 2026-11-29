import { createWriteStream, type WriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { Clock } from '../common/clock.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { ExportEncryptor, exportFileKey } from './export-crypto.js';
import {
  EXPORT_RUN_JOB,
  EXPORT_SWEEP_JOB,
  EXPORT_TX_TIMEOUT_MS,
  EXPORTS_QUEUE,
  ExportFiles,
  type ExportJobData,
} from './export-files.js';
import { writeInstituteExport } from './export-writer.js';
import { ExportTooLarge, ExportZip } from './export-zip.js';
import { InstituteExportService } from './institute-export.service.js';

/**
 * Writes an institute's full export (job `run`, ids only; docs/exit.md): claims it, reads every
 * table in one read-only snapshot transaction of the institute's signed context, streams the ZIP
 * through its encryptor to `<EXPORT_DIR>/<institute>/<export>.jxe.part`, renames it when complete
 * and marks the export READY. The owner who asked must still be an OWNER when it runs. One at a
 * time per worker (the processor's concurrency). Daily: `expire-exports` deletes expired files.
 */
@Processor(EXPORTS_QUEUE)
export class InstituteExportProcessor extends WorkerHost implements OnModuleInit {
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

  /** The daily sweep of expired files (one scheduler for all API instances). */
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

  /** One export, start to finish (also called directly by tests). */
  async run({ tenantId, exportId }: ExportJobData): Promise<void> {
    const claim = await this.jobs.run(tenantId, () => this.exports.claim(exportId));
    if (!claim) return;
    const opts = claim.requestedById ? { actorUserId: claim.requestedById } : {};
    if (claim.requestedById) {
      const roles = await this.access.getRoles(tenantId, claim.requestedById);
      if (!roles.includes('OWNER')) {
        await this.jobs.run(tenantId, () => this.exports.fail(exportId, 'ACTOR_NOT_OWNER'), opts);
        return;
      }
    }
    const part = this.files.partPath(tenantId, exportId);
    let file: WriteStream | null = null;
    const started = Date.now();
    try {
      await this.files.prepare(tenantId);
      file = createWriteStream(part, { mode: 0o600, flags: 'w' });
      const stream = file;
      const createdAt = this.clock.now();
      const zip = new ExportZip(
        stream,
        new ExportEncryptor(exportFileKey(this.files.keys, tenantId, exportId)),
        createdAt,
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
        { snapshot: true, timeoutMs: EXPORT_TX_TIMEOUT_MS },
      );
      const facts = await zip.finish();
      await rename(part, this.files.filePath(tenantId, exportId));
      await this.jobs.run(
        tenantId,
        () =>
          this.exports.ready(exportId, {
            bytes: facts.bytes,
            sha256: facts.sha256,
            fileCount: contents.fileCount,
            rowCount: contents.rowCount,
          }),
        opts,
      );
    } catch (error) {
      file?.destroy();
      await rm(part, { force: true }).catch(() => undefined);
      await rm(this.files.filePath(tenantId, exportId), { force: true }).catch(() => undefined);
      const code =
        error instanceof ExportTooLarge
          ? 'EXPORT_TOO_LARGE'
          : Date.now() - started >= EXPORT_TX_TIMEOUT_MS
            ? 'TIMEOUT'
            : 'ERROR';
      // Not the message: database errors can contain row values (personal data).
      this.logger.error(`Export ${exportId} failed: ${code} (${(error as Error).name})`);
      await this.jobs.run(tenantId, () => this.exports.fail(exportId, code), opts);
    }
  }

  /**
   * Daily: in each institute that has export files, ready exports past their 7 days become
   * EXPIRED and every file that is not of a live export is deleted (also a partial one a crash
   * left). One institute per transaction; one failing does not stop the others.
   */
  async sweep(): Promise<void> {
    for (const tenantId of await this.files.institutes()) {
      try {
        const onDisk = await this.files.exportsOf(tenantId);
        const gone = await this.jobs.run(tenantId, () => this.exports.expire(onDisk));
        for (const id of gone) await this.files.remove(tenantId, id);
      } catch (error) {
        this.logger.error(`Export sweep of an institute failed (${(error as Error).name})`);
      }
    }
  }
}
