import type { FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { BullModule } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  Head,
  HttpCode,
  Logger,
  Module,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  instituteExportLinkSchema,
  startInstituteExportSchema,
  type InstituteExportLink,
} from '@jantrik/shared';
import type { Response } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { AllowedWhenReadOnly, Public, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import {
  exportDecryptor,
  inspectExportFile,
  exportFileKey,
  verifyExportLink,
  type ExportLinkClaims,
} from './export-crypto.js';
import { EXPORTS_QUEUE, ExportFiles } from './export-files.js';
import { InstituteExportProcessor } from './institute-export.processor.js';
import { InstituteExportService } from './institute-export.service.js';

class StartExportDto extends zodDto(startInstituteExportSchema) {}
class LinkDto extends zodDto(instituteExportLinkSchema) {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Setup → Data export: the owner's (docs/exit.md, decision X-C). */
@Controller('institute/exports')
@RequireModule('CORE')
@Roles('OWNER')
export class InstituteExportsController {
  constructor(private readonly exports: InstituteExportService) {}

  @Get()
  list() {
    return this.exports.list();
  }

  // The export is what a read-only (ARCHIVED) institute's owners are left with (X-B).
  @Post()
  @HttpCode(202)
  @AllowedWhenReadOnly()
  start(@Body() dto: StartExportDto) {
    return this.exports.start(dto.password);
  }

  /** A one-time link, after the password again (review round 1 of #58, should-fix 6). */
  @Post(':id/link')
  @HttpCode(200)
  @AllowedWhenReadOnly()
  link(@Param('id') id: string, @Body() dto: LinkDto): Promise<InstituteExportLink> {
    if (!UUID.test(id)) throw apiError(404, 'NOT_FOUND', 'No such export');
    return this.exports.link(id, dto.password);
  }
}

/**
 * The download behind a one-time link (no bearer token: the browser opens it as a plain download,
 * so a large file goes to disk, not into the page's memory). The link proves who and which
 * export; it is spent on first use. In this order (review round 2 of #58, nit 4): the link's
 * person must still be an active OWNER of an open institute and the export READY and unexpired
 * (else 404, nothing looked at); then the file is opened once and checked (written with this
 * EXPORT_FILES_KEY, its first chunk opening): one that is not there or cannot be served fails the
 * export (FILE_LOST, KEY_ROTATED) and answers 410, while passing trouble opening it (too many
 * open files, no permission, an I/O error) answers 503 and changes nothing (should-fix 2); only
 * then is the link spent, the download counted and audited, and the file streamed from that same
 * handle, decrypted chunk by chunk. A HEAD does the same checks without spending or counting.
 */
@Controller('institute-exports')
@Public()
export class InstituteExportDownloadController {
  private readonly logger = new Logger(InstituteExportDownloadController.name);

  constructor(
    private readonly exports: InstituteExportService,
    private readonly jobs: TenantJobRunner,
    private readonly files: ExportFiles,
    private readonly clock: Clock,
  ) {}

  private gone() {
    return apiError(404, 'EXPORT_LINK_INVALID', 'This download link is not valid');
  }

  private claimsOf(token: string): ExportLinkClaims {
    const claims = verifyExportLink(
      this.files.keys,
      token,
      Math.floor(this.clock.now().getTime() / 1000),
    );
    if (!claims) throw this.gone();
    return claims;
  }

  /** The person, the institute and the export (no count), or 404. */
  private async valid(claims: ExportLinkClaims, count: boolean) {
    const file = await this.jobs.run(
      claims.tenantId,
      () => this.exports.claimDownload(claims, { count }),
      { allowClosed: true, actorUserId: claims.userId },
    );
    if (!file) throw this.gone();
    return file;
  }

  /**
   * The file opened and checked, its handle returned (the caller closes it). Not there or not
   * servable: the export fails (FILE_LOST, KEY_ROTATED), 410. Passing trouble: 503, no change.
   */
  private async openChecked(claims: ExportLinkClaims): Promise<FileHandle> {
    let handle: FileHandle | null;
    try {
      handle = await this.files.openExisting(claims.tenantId, claims.exportId);
    } catch (error) {
      this.logger.error(
        `Export file could not be opened (${(error as NodeJS.ErrnoException).code ?? 'ERROR'})`,
      );
      throw apiError(503, 'EXPORT_FILE_BUSY', 'The export cannot be read just now: try again');
    }
    let state: 'OK' | 'KEY_ROTATED' | 'UNREADABLE' | 'MISSING' = 'MISSING';
    if (handle) {
      try {
        state = await inspectExportFile(
          handle,
          exportFileKey(this.files.keys, claims.tenantId, claims.exportId),
          this.files.keys.id,
        );
      } catch (error) {
        await handle.close();
        this.logger.error(`Export file could not be read (${(error as Error).name})`);
        throw apiError(503, 'EXPORT_FILE_BUSY', 'The export cannot be read just now: try again');
      }
      if (state === 'OK') return handle;
      await handle.close();
    }
    const code = state === 'KEY_ROTATED' ? 'KEY_ROTATED' : 'FILE_LOST';
    this.logger.error(`Export file cannot be served: ${code}`);
    await this.jobs.run(claims.tenantId, () => this.exports.failReady(claims.exportId, code), {
      allowClosed: true,
      actorUserId: claims.userId,
    });
    throw apiError(
      410,
      'EXPORT_UNREADABLE',
      'This export can no longer be downloaded: start a new one',
    );
  }

  private headers(res: Response, file: { sizeBytes: number; fileName: string }): void {
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  // Before the GET: Express would otherwise answer a HEAD with the GET handler.
  @Head('download/:token')
  async probe(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const claims = this.claimsOf(token);
    if (await this.exports.linkSpent(claims)) throw this.gone();
    const file = await this.valid(claims, false);
    const handle = await this.openChecked(claims);
    await handle.close();
    this.headers(res, file);
    res.end();
  }

  @Get('download/:token')
  async download(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const claims = this.claimsOf(token);
    if (await this.exports.linkSpent(claims)) throw this.gone();
    await this.valid(claims, false);
    const handle = await this.openChecked(claims);
    let file: { sizeBytes: number; fileName: string };
    try {
      if (!(await this.exports.spendLink(claims))) throw this.gone();
      file = await this.valid(claims, true);
    } catch (error) {
      await handle.close();
      throw error;
    }
    this.headers(res, file);
    try {
      await pipeline(
        handle.createReadStream({ start: 0, autoClose: true }),
        exportDecryptor(exportFileKey(this.files.keys, claims.tenantId, claims.exportId)),
        res,
      );
    } catch (error) {
      // A file that does not open past its first chunk (a changed byte) cuts the download
      // short: the browser reports a failed download, never a corrupt "complete" one.
      this.logger.error(`Export download failed (${(error as Error).name})`);
      if (!res.headersSent) res.status(500);
      res.destroy();
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: EXPORTS_QUEUE }), AuthModule],
  controllers: [InstituteExportsController, InstituteExportDownloadController],
  providers: [InstituteExportService, InstituteExportProcessor, ExportFiles],
  exports: [InstituteExportService],
})
export class ExportsModule {}
