import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  childDiaryQuerySchema,
  diaryChecksSchema,
  diaryDayQuerySchema,
  diaryEntrySchema,
  diaryImageCopySchema,
  diaryImageExpectSchema,
  diaryOverviewQuerySchema,
  diaryWeekQuerySchema,
  diaryReadSchema,
  diaryWithdrawSchema,
  type ChildDiary,
  type ChildDiaryToday,
  type DiaryCheckSaveResponse,
  type DiaryCheckSheetView,
  type DiaryDay,
  type DiaryEntryResponse,
  type DiaryImageCopyResponse,
  type DiaryOverview,
  type DiarySectionsResponse,
  type DiaryWeek,
  diarySettingsSchema,
  type DiaryEveningAlert,
  type DiaryEntrySmsDraft,
  type DiaryEveningEstimate,
  type DiaryUnreadCount,
  type DiarySettingsView,
} from '@jantrik/shared';
import { BullModule } from '@nestjs/bullmq';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { NoticesModule } from '../notices/notices.module.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../files/files.module.js';
import { DiaryChecksService } from './diary-checks.service.js';
import { DIARY_QUEUE, DiaryDigestService } from './diary-digest.service.js';
import { DiaryProcessor } from './diary.processor.js';
import { DiaryImagesService } from './diary-images.service.js';
import { DiarySettingsService } from './diary-settings.service.js';
import { DiaryService } from './diary.service.js';

export class DiaryEntryDto extends zodDto(diaryEntrySchema) {}
export class DiarySettingsDto extends zodDto(diarySettingsSchema) {}
export class DiaryWithdrawDto extends zodDto(diaryWithdrawSchema) {}
export class DiaryReadDto extends zodDto(diaryReadSchema) {}
export class DiaryDayQueryDto extends zodDto(diaryDayQuerySchema) {}
export class DiaryWeekQueryDto extends zodDto(diaryWeekQuerySchema) {}
export class DiaryOverviewQueryDto extends zodDto(diaryOverviewQuerySchema) {}
export class ChildDiaryQueryDto extends zodDto(childDiaryQuerySchema) {}
export class DiaryImageCopyDto extends zodDto(diaryImageCopySchema) {}
export class DiaryImageExpectDto extends zodDto(diaryImageExpectSchema) {}
export class DiaryChecksDto extends zodDto(diaryChecksSchema) {}

/**
 * The class diary for staff: a section's teachers (any subject, general notes), its subjects'
 * teachers (theirs; they read the whole section), OWNER/ADMIN (all).
 */
@Controller('diary')
@RequireModule('DIARY')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class DiaryController {
  constructor(
    private readonly diary: DiaryService,
    private readonly images: DiaryImagesService,
    private readonly checks: DiaryChecksService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get('sections')
  sections(): Promise<DiarySectionsResponse> {
    return this.diary.sections();
  }

  @Get('day')
  day(@Query() query: DiaryDayQueryDto): Promise<DiaryDay> {
    return this.diary.day(query.sectionId, query.date);
  }

  /** One entry of a day. Idempotent per submissionId (safe to retry). */
  @Put('entries')
  save(@Body() dto: DiaryEntryDto): Promise<DiaryEntryResponse> {
    return this.diary.save(dto);
  }

  /** Off every guardian's page, with a reason; final. A second one changes nothing. */
  @Post('entries/:id/withdraw')
  @HttpCode(200)
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DiaryWithdrawDto,
  ): Promise<DiaryEntryResponse> {
    return this.diary.withdraw(id, dto.reason);
  }

  @Get('week')
  week(@Query() query: DiaryWeekQueryDto): Promise<DiaryWeek> {
    return this.diary.week(query.sectionId, query.from);
  }

  /**
   * A photo at position 1–3 (HW-8), replacing the one there: multipart/form-data with `file`
   * (JPEG, PNG or WebP, at most 5 MB), stored as a JPEG in a 1600 px box, at most 250 KB, its
   * metadata (EXIF, location) dropped. The same photo again changes nothing. `?expect=empty`:
   * only into an empty position (409 POSITION_TAKEN otherwise, with the entry as it is now).
   */
  @Put('entries/:id/images/:position')
  @OwnTransaction()
  @ImageUpload()
  putImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('position', ParseIntPipe) position: number,
    @Query() query: DiaryImageExpectDto,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<DiaryEntryResponse> {
    return this.images.put(id, position, file, query.expect);
  }

  /**
   * Removes a photo and its file (also on a withdrawn entry). A second one changes nothing.
   * `?expect=<photo id>`: only that photo (409 POSITION_TAKEN when it changed meanwhile).
   */
  @Delete('entries/:id/images/:position')
  removeImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('position', ParseIntPipe) position: number,
    @Query() query: DiaryImageExpectDto,
  ): Promise<DiaryEntryResponse> {
    return this.images.remove(id, position, query.expect);
  }

  /** After "also post to": this entry's photos onto its copies in the class's other sections. */
  @Post('entries/:id/images/copy')
  @HttpCode(200)
  copyImages(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DiaryImageCopyDto,
  ): Promise<DiaryImageCopyResponse> {
    return this.images.copy(id, dto.entryIds);
  }

  /** A live entry as a broadcast's starting point (DI-3d, HW-14): OWNER/ADMIN; teachers never send SMS. */
  @Get('entries/:id/sms')
  @Roles('OWNER', 'ADMIN')
  smsDraft(@Param('id', ParseUUIDPipe) id: string): Promise<DiaryEntrySmsDraft> {
    return this.diary.smsDraft(id);
  }

  /** A homework's check sheet (DI-2): its students on its day, the saved check or DONE. */
  @Get('entries/:id/checks')
  checkSheet(@Param('id', ParseUUIDPipe) id: string): Promise<DiaryCheckSheetView> {
    return this.checks.sheet(id);
  }

  /** Saves the whole sheet; idempotent per submissionId (safe to retry). */
  @Put('entries/:id/checks')
  saveChecks(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DiaryChecksDto,
  ): Promise<DiaryCheckSaveResponse> {
    return this.checks.save(id, dto);
  }

  /** The section's readers (HW-25). Strong ETag, `Cache-Control: private, no-cache`. */
  @Get('entries/:id/images/:position')
  async image(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('position', ParseIntPipe) position: number,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.diary.assertReadable(id);
    await sendStoredImage(this.files, await this.images.fileId(id, position), req, res);
  }
}

/** Which classes got nothing on a day (HW-18): OWNER/ADMIN only. */
@Controller('diary/overview')
@RequireModule('DIARY')
@Roles('OWNER', 'ADMIN')
export class DiaryOverviewController {
  constructor(private readonly diary: DiaryService) {}

  @Get()
  overview(@Query() query: DiaryOverviewQueryDto): Promise<DiaryOverview> {
    return this.diary.overview(query.date);
  }
}

/** The evening SMS switch, its time and its cost (diary item 11, DI-3a): OWNER/ADMIN. */
@Controller('diary/settings')
@RequireModule('DIARY')
@Roles('OWNER', 'ADMIN')
export class DiarySettingsController {
  constructor(
    private readonly settings: DiarySettingsService,
    private readonly digest: DiaryDigestService,
  ) {}

  @Get()
  get(): Promise<DiarySettingsView> {
    return this.settings.get();
  }

  @Put()
  set(@Body() body: DiarySettingsDto): Promise<DiarySettingsView> {
    return this.settings.set(body);
  }

  @Get('estimate')
  estimate(): Promise<DiaryEveningEstimate> {
    return this.settings.estimate();
  }

  /** The dashboard's warning (DI-3b): evening runs over the cap in the last 3 days. */
  @Get('alerts')
  alerts(): Promise<DiaryEveningAlert[]> {
    return this.digest.alerts();
  }
}

/** A guardian's own child's diary (404 for anyone else's). */
@Controller('me/children')
@RequireModule('DIARY')
@Roles('GUARDIAN')
export class ChildDiaryController {
  constructor(
    private readonly diary: DiaryService,
    private readonly images: DiaryImagesService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get(':id/diary')
  child(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChildDiaryQueryDto,
  ): Promise<ChildDiary> {
    return this.diary.childDiary(id, query.to);
  }

  /** The guardian's page has shown these entries: those the child sees are marked read (DI-3c). */
  @Post(':id/diary/read')
  @HttpCode(204)
  async read(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DiaryReadDto): Promise<void> {
    await this.diary.markRead(id, dto.entryIds);
  }

  /** The dashboard line's counts for today. */
  @Get(':id/diary/today')
  today(@Param('id', ParseUUIDPipe) id: string): Promise<ChildDiaryToday> {
    return this.diary.childToday(id);
  }

  /** A photo of an entry the child sees now (404 otherwise, so an id reveals nothing). */
  @Get(':id/diary/:entryId/images/:position')
  async image(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Param('position', ParseIntPipe) position: number,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.diary.assertChildSees(id, entryId);
    await sendStoredImage(this.files, await this.images.fileId(entryId, position), req, res);
  }
}

/** The guardian's unread diary entries, by child (DI-3c). */
@Controller('me/diary')
@RequireModule('DIARY')
@Roles('GUARDIAN')
export class GuardianDiaryController {
  constructor(private readonly diary: DiaryService) {}

  @Get('unread-count')
  unreadCount(): Promise<DiaryUnreadCount> {
    return this.diary.unreadCount();
  }
}

@Module({
  // AttendanceSettingsService: today, the edit window, weekly off days and holidays.
  // NoticesModule: the broadcasts' audience counts the evening SMS's phones (DI-3a).
  // The diary queue: the evening SMS job every 5 minutes (DI-3b).
  imports: [AttendanceModule, NoticesModule, BullModule.registerQueue({ name: DIARY_QUEUE })],
  controllers: [
    DiaryController,
    DiaryOverviewController,
    DiarySettingsController,
    ChildDiaryController,
    GuardianDiaryController,
  ],
  providers: [
    DiaryService,
    DiaryImagesService,
    DiaryChecksService,
    DiarySettingsService,
    DiaryDigestService,
    DiaryProcessor,
  ],
})
export class DiaryModule {}
