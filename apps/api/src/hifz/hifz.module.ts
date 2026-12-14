import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  hifzDateQuerySchema,
  hifzLessonSchema,
  hifzMonthQuerySchema,
  hifzParaStateSchema,
  hifzSettingsSchema,
  hifzShabinaSchema,
  hifzTilawatSchema,
  hifzVoidSchema,
  hifzWeekQuerySchema,
  type HifzDay,
  type HifzHalaqasResponse,
  type HifzLessonResponse,
  type HifzMonthReport,
  type HifzOverview,
  type HifzSettings,
  type HifzShabinaResponse,
  type HifzStudentReport,
  type HifzTilawatResponse,
  type HifzWeek,
} from '@jantrik/shared';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { HifzRegisterService } from './hifz-register.service.js';
import { HifzService } from './hifz.service.js';

export class HifzLessonDto extends zodDto(hifzLessonSchema) {}
export class HifzDateQueryDto extends zodDto(hifzDateQuerySchema) {}
export class HifzVoidDto extends zodDto(hifzVoidSchema) {}
export class HifzParaStateDto extends zodDto(hifzParaStateSchema) {}
export class HifzTilawatDto extends zodDto(hifzTilawatSchema) {}
export class HifzShabinaDto extends zodDto(hifzShabinaSchema) {}
export class HifzWeekQueryDto extends zodDto(hifzWeekQuerySchema) {}
export class HifzMonthQueryDto extends zodDto(hifzMonthQuerySchema) {}
export class HifzSettingsDto extends zodDto(hifzSettingsSchema) {}

/** Para numbers in a path: 1–30 (400 otherwise). */
const paraPipe = new ParseIntPipe({ errorHttpStatusCode: 400 });

/** The usual validation shape (as ZodValidationPipe answers). */
const paraOutOfRange = () =>
  new BadRequestException({
    statusCode: 400,
    message: 'Validation failed',
    errors: [{ path: 'para', message: 'A para is 1–30' }],
  });

/** Hearing lessons: a halaqa's teachers (their halaqas) and OWNER/ADMIN (all). */
@Controller('hifz')
@RequireModule('HIFZ')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class HifzController {
  constructor(
    private readonly hifz: HifzService,
    private readonly register: HifzRegisterService,
  ) {}

  @Get('halaqas')
  halaqas(): Promise<HifzHalaqasResponse> {
    return this.hifz.halaqas();
  }

  @Get('halaqas/:sectionId/day')
  day(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Query() query: HifzDateQueryDto,
  ): Promise<HifzDay> {
    return this.hifz.day(sectionId, query.date);
  }

  /** One student's lesson of a kind on a day. Idempotent per submissionId (safe to retry). */
  @Put('lessons')
  save(@Body() dto: HifzLessonDto): Promise<HifzLessonResponse> {
    return this.hifz.save(dto);
  }

  @Get('students/:id')
  student(@Param('id', ParseUUIDPipe) id: string): Promise<HifzStudentReport> {
    return this.hifz.studentReport(id);
  }

  @Put('students/:id/paras/:para')
  setPara(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('para', paraPipe) para: number,
    @Body() dto: HifzParaStateDto,
  ): Promise<HifzStudentReport> {
    if (para < 1 || para > 30) throw paraOutOfRange();
    return this.hifz.setPara(id, para, dto);
  }

  /** One student's tilawat and remark of a day (HR-4). Idempotent per submissionId. */
  @Put('tilawat')
  saveTilawat(@Body() dto: HifzTilawatDto): Promise<HifzTilawatResponse> {
    return this.register.saveTilawat(dto);
  }

  /** Saturday to Friday: the students, their lessons and tilawat, the shabina, the print header. */
  @Get('halaqas/:sectionId/week')
  week(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Query() query: HifzWeekQueryDto,
  ): Promise<HifzWeek> {
    return this.register.week(sectionId, query.weekOf);
  }

  /** One student's weekly shabina (HR-5, HR-6). Idempotent per submissionId. */
  @Put('shabina')
  saveShabina(@Body() dto: HifzShabinaDto): Promise<HifzShabinaResponse> {
    return this.register.saveShabina(dto);
  }

  /** The monthly report (HR-7, HR-8): the student's halaqa teachers and OWNER/ADMIN. */
  @Get('students/:id/month')
  month(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: HifzMonthQueryDto,
  ): Promise<HifzMonthReport> {
    return this.register.studentMonth(id, query.month);
  }
}

/** Voids and the overview: OWNER/ADMIN only. */
@Controller('hifz')
@RequireModule('HIFZ')
@Roles('OWNER', 'ADMIN')
export class HifzAdminController {
  constructor(
    private readonly hifz: HifzService,
    private readonly register: HifzRegisterService,
  ) {}

  @Post('lessons/:id/void')
  @HttpCode(200)
  voidLesson(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HifzVoidDto,
  ): Promise<HifzLessonResponse> {
    return this.hifz.voidLesson(id, dto.reason);
  }

  @Get('overview')
  overview(@Query() query: HifzDateQueryDto): Promise<HifzOverview> {
    return this.hifz.overview(query.date);
  }

  /** The madrasa's Hifz settings: the guardian view switch (HR-10). */
  @Get('settings')
  settings(): Promise<HifzSettings> {
    return this.register.getSettings();
  }

  @Put('settings')
  setSettings(@Body() dto: HifzSettingsDto): Promise<HifzSettings> {
    return this.register.setSettings(dto);
  }
}

/**
 * A guardian's own child's para map, recent lessons and monthly report (404 for anyone else's),
 * while the madrasa shows Hifz to guardians (403 HIFZ_GUARDIAN_VIEW_OFF otherwise, HR-10).
 */
@Controller('me/children')
@RequireModule('HIFZ')
@Roles('GUARDIAN')
export class ChildHifzController {
  constructor(
    private readonly hifz: HifzService,
    private readonly register: HifzRegisterService,
  ) {}

  @Get(':id/hifz')
  child(@Param('id', ParseUUIDPipe) id: string): Promise<HifzStudentReport> {
    return this.hifz.childReport(id);
  }

  @Get(':id/hifz/month')
  month(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: HifzMonthQueryDto,
  ): Promise<HifzMonthReport> {
    return this.register.childMonth(id, query.month);
  }
}

@Module({
  // AttendanceSettingsService: today, the edit window, weekly off days and holidays.
  imports: [AttendanceModule],
  controllers: [HifzController, HifzAdminController, ChildHifzController],
  providers: [HifzService, HifzRegisterService],
  // HifzService.lessonsFor: an assessment scheme's Hifz feed (FA4-H).
  exports: [HifzService],
})
export class HifzModule {}
