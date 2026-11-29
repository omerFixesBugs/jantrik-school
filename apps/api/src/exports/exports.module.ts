import { createReadStream } from 'node:fs';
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
import { Public, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import {
  checkExportFile,
  exportDecryptor,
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

  @Post()
  @HttpCode(202)
  start(@Body() dto: StartExportDto) {
    return this.exports.start(dto.password);
  }

  /** A one-time link, after the password again (review round 1 of #58, should-fix 6). */
  @Post(':id/link')
  @HttpCode(200)
  link(@Param('id') id: string, @Body() dto: LinkDto): Promise<InstituteExportLink> {
    if (!UUID.test(id)) throw apiError(404, 'NOT_FOUND', 'No such export');
    return this.exports.link(id, dto.password);
  }
}

/**
 * The download behind a one-time link (no bearer token: the browser opens it as a plain download,
 * so a large file goes to disk, not into the page's memory). The link proves who and which
 * export; it is spent on first use, and the person must still be an active OWNER of an open
 * institute when it is used. Before anything is counted the file is checked: there, written with
 * this EXPORT_FILES_KEY, its first chunk opening; one that cannot be served fails the export
 * (KEY_ROTATED, FILE_LOST) and answers 410. Audited; decrypted chunk by chunk as it is sent. A
 * HEAD looks (the web page checks a link before opening it) without spending or counting.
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

  /** The file can be served, else the export fails as KEY_ROTATED or FILE_LOST (410). */
  private async checkFile(claims: ExportLinkClaims): Promise<string> {
    const path = this.files.filePath(claims.tenantId, claims.exportId);
    const key = exportFileKey(this.files.keys, claims.tenantId, claims.exportId);
    const state = await checkExportFile(path, key, this.files.keys.id);
    if (state === 'OK') return path;
    const code = state === 'KEY_ROTATED' ? 'KEY_ROTATED' : 'FILE_LOST';
    this.logger.error(`Export file cannot be served: ${code}`);
    await this.jobs.run(claims.tenantId, () => this.exports.failReady(claims.exportId, code), {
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
    const file = await this.jobs.run(
      claims.tenantId,
      () => this.exports.claimDownload(claims, { count: false }),
      { actorUserId: claims.userId },
    );
    if (!file) throw this.gone();
    await this.checkFile(claims);
    this.headers(res, file);
    res.end();
  }

  @Get('download/:token')
  async download(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const claims = this.claimsOf(token);
    if (!(await this.exports.spendLink(claims))) throw this.gone();
    const path = await this.checkFile(claims);
    const file = await this.jobs.run(
      claims.tenantId,
      () => this.exports.claimDownload(claims, { count: true }),
      { actorUserId: claims.userId },
    );
    if (!file) throw this.gone();
    const source = createReadStream(path);
    this.headers(res, file);
    try {
      await pipeline(
        source,
        exportDecryptor(exportFileKey(this.files.keys, claims.tenantId, claims.exportId)),
        res,
      );
    } catch (error) {
      // A file that does not open past its first chunk (a changed byte) cuts the download
      // short: the browser reports a failed download, never a corrupt "complete" one.
      this.logger.error(`Export download failed (${(error as Error).name})`);
      if (!res.headersSent) res.status(500);
      res.destroy();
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
