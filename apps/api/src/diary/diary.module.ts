import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  childDiaryQuerySchema,
  diaryDayQuerySchema,
  diaryEntrySchema,
  diaryOverviewQuerySchema,
  diaryWeekQuerySchema,
  diaryWithdrawSchema,
  type ChildDiary,
  type ChildDiaryToday,
  type DiaryDay,
  type DiaryEntryResponse,
  type DiaryOverview,
  type DiarySectionsResponse,
  type DiaryWeek,
} from '@jantrik/shared';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DiaryService } from './diary.service.js';

export class DiaryEntryDto extends zodDto(diaryEntrySchema) {}
export class DiaryWithdrawDto extends zodDto(diaryWithdrawSchema) {}
export class DiaryDayQueryDto extends zodDto(diaryDayQuerySchema) {}
export class DiaryWeekQueryDto extends zodDto(diaryWeekQuerySchema) {}
export class DiaryOverviewQueryDto extends zodDto(diaryOverviewQuerySchema) {}
export class ChildDiaryQueryDto extends zodDto(childDiaryQuerySchema) {}

/**
 * The class diary for staff: a section's teachers (any subject, general notes), its subjects'
 * teachers (theirs; they read the whole section), OWNER/ADMIN (all).
 */
@Controller('diary')
@RequireModule('DIARY')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class DiaryController {
  constructor(private readonly diary: DiaryService) {}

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

/** A guardian's own child's diary (404 for anyone else's). */
@Controller('me/children')
@RequireModule('DIARY')
@Roles('GUARDIAN')
export class ChildDiaryController {
  constructor(private readonly diary: DiaryService) {}

  @Get(':id/diary')
  child(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChildDiaryQueryDto,
  ): Promise<ChildDiary> {
    return this.diary.childDiary(id, query.to);
  }

  /** The dashboard line's counts for today. */
  @Get(':id/diary/today')
  today(@Param('id', ParseUUIDPipe) id: string): Promise<ChildDiaryToday> {
    return this.diary.childToday(id);
  }
}

@Module({
  // AttendanceSettingsService: today, the edit window, weekly off days and holidays.
  imports: [AttendanceModule],
  controllers: [DiaryController, DiaryOverviewController, ChildDiaryController],
  providers: [DiaryService],
})
export class DiaryModule {}
