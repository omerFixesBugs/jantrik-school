import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  type PipeTransform,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  bazarDayQuerySchema,
  bazarMonthCsvQuerySchema,
  bazarMonthQuerySchema,
  bazarPhotoQuerySchema,
  createBazarEntrySchema,
  voidBazarEntrySchema,
  type BazarBuyer,
  type BazarDayView,
  type BazarEntryView,
  type BazarMonthView,
} from '@jantrik/shared';
import { OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../files/files.module.js';
import { BazarService } from './bazar.service.js';

class CreateBazarEntryDto extends zodDto(createBazarEntrySchema) {}
class VoidBazarEntryDto extends zodDto(voidBazarEntrySchema) {}
class BazarDayQueryDto extends zodDto(bazarDayQuerySchema) {}
class BazarMonthQueryDto extends zodDto(bazarMonthQuerySchema) {}
class BazarMonthCsvQueryDto extends zodDto(bazarMonthCsvQuerySchema) {}
class BazarPhotoQueryDto extends zodDto(bazarPhotoQuerySchema) {}

/** A route id, checked and in lower case as the database returns it (the service compares). */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe, lowerCase);

/**
 * The boarding bazar ledger (build program item 8, docs/boarding.md → The bazar ledger), module
 * BOARDING. OWNER and ADMIN record and void; an ACCOUNTANT records too, reads everything and voids
 * or adds a photo to their own entry on the day they recorded it (BZ-2, BZ-9: the service decides).
 * Teachers and guardians have no route (MB-13). Nothing here posts into the books (BZ-1).
 */
@Controller('boarding/bazar')
@RequireModule('BOARDING')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class BazarController {
  constructor(
    private readonly bazar: BazarService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get('day')
  day(@Query() q: BazarDayQueryDto): Promise<BazarDayView> {
    return this.bazar.day(q.date);
  }

  @Get('month')
  month(@Query() q: BazarMonthQueryDto): Promise<BazarMonthView> {
    return this.bazar.month(q.month);
  }

  /** UTF-8 with BOM, an ASCII filename, never cached (the fees' pattern). */
  @Get('month/csv')
  async monthCsv(
    @Query() q: BazarMonthCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const file = await this.bazar.monthCsv(q.month, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return file.csv;
  }

  @Get('buyers')
  buyers(): Promise<BazarBuyer[]> {
    return this.bazar.buyers();
  }

  @Get('entries/:id')
  entry(@Id() id: string): Promise<BazarEntryView> {
    return this.bazar.entry(id);
  }

  /** Idempotent per `clientRequestId` (BZ-11): a retry returns the entry with `replayed`. */
  @Post('entries')
  create(@Body() dto: CreateBazarEntryDto): Promise<BazarEntryView> {
    return this.bazar.create(dto);
  }

  @Post('entries/:id/void')
  @HttpCode(200)
  void(@Id() id: string, @Body() dto: VoidBazarEntryDto): Promise<BazarEntryView> {
    return this.bazar.void(id, dto.reason);
  }

  /**
   * multipart/form-data with `file` (JPEG, PNG or WebP, at most 5 MB): stored as a JPEG in a
   * 1600 px box, at most 256 KB, its metadata (EXIF, location) dropped (BZ-10). A retry with the
   * same `requestId` stores nothing twice.
   */
  @Post('entries/:id/photos')
  @OwnTransaction()
  @ImageUpload()
  addPhoto(
    @Id() id: string,
    @Query() q: BazarPhotoQueryDto,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<BazarEntryView> {
    return this.bazar.addPhoto(id, q.requestId, file);
  }

  @Get('entries/:id/photos/:photoId')
  async photo(
    @Id() id: string,
    @Id('photoId') photoId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await sendStoredImage(this.files, await this.bazar.photoFileId(id, photoId), req, res);
  }
}
