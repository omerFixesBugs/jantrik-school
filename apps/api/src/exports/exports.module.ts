import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { BullModule } from '@nestjs/bullmq';
import { Body, Controller, Get, HttpCode, Logger, Module, Param, Post, Res } from '@nestjs/common';
import { startInstituteExportSchema, type InstituteExportLink } from '@jantrik/shared';
import type { Response } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { Public, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { exportDecryptor, exportFileKey, verifyExportLink } from './export-crypto.js';
import { EXPORTS_QUEUE, ExportFiles } from './export-files.js';
import { InstituteExportProcessor } from './institute-export.processor.js';
import { InstituteExportService } from './institute-export.service.js';

class StartExportDto extends zodDto(startInstituteExportSchema) {}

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

  @Post(':id/link')
  @HttpCode(200)
  link(@Param('id') id: string): Promise<InstituteExportLink> {
    if (!UUID.test(id)) throw apiError(404, 'NOT_FOUND', 'No such export');
    return this.exports.link(id);
  }
}

/**
 * The download behind a one-time link (no bearer token: the browser opens it as a plain download,
 * so a large file goes to disk, not into the page's memory). The link proves who and which
 * export; it is spent on first use, and the person must still be an active OWNER of an open
 * institute when it is used. Audited; the file is decrypted chunk by chunk as it is sent.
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

  @Get('download/:token')
  async download(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const gone = () => apiError(404, 'EXPORT_LINK_INVALID', 'This download link is not valid');
    const claims = verifyExportLink(
      this.files.keys,
      token,
      Math.floor(this.clock.now().getTime() / 1000),
    );
    if (!claims || !(await this.exports.spendLink(claims))) throw gone();
    const path = this.files.filePath(claims.tenantId, claims.exportId);
    // A file that is not there (deleted by the sweep, a lost volume) is not counted as downloaded.
    if (
      !(await stat(path).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      throw gone();
    const file = await this.jobs.run(claims.tenantId, () => this.exports.claimDownload(claims), {
      actorUserId: claims.userId,
    });
    if (!file) throw gone();
    const source = createReadStream(path);
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      await pipeline(
        source,
        exportDecryptor(exportFileKey(this.files.keys, claims.tenantId, claims.exportId)),
        res,
      );
    } catch (error) {
      // A file that does not open (a changed byte, a lost volume) cuts the download short: the
      // browser reports a failed download, never a corrupt "complete" one.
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
