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
  hifzParaStateSchema,
  hifzVoidSchema,
  type HifzDay,
  type HifzHalaqasResponse,
  type HifzLessonResponse,
  type HifzOverview,
  type HifzStudentReport,
} from '@jantrik/shared';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { HifzService } from './hifz.service.js';

export class HifzLessonDto extends zodDto(hifzLessonSchema) {}
export class HifzDateQueryDto extends zodDto(hifzDateQuerySchema) {}
export class HifzVoidDto extends zodDto(hifzVoidSchema) {}
export class HifzParaStateDto extends zodDto(hifzParaStateSchema) {}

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
  constructor(private readonly hifz: HifzService) {}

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
}

/** Voids and the overview: OWNER/ADMIN only. */
@Controller('hifz')
@RequireModule('HIFZ')
@Roles('OWNER', 'ADMIN')
export class HifzAdminController {
  constructor(private readonly hifz: HifzService) {}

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
}

/** A guardian's own child's para map and recent lessons (404 for anyone else's). */
@Controller('me/children')
@RequireModule('HIFZ')
@Roles('GUARDIAN')
export class ChildHifzController {
  constructor(private readonly hifz: HifzService) {}

  @Get(':id/hifz')
  child(@Param('id', ParseUUIDPipe) id: string): Promise<HifzStudentReport> {
    return this.hifz.childReport(id);
  }
}

@Module({
  // AttendanceSettingsService: today, the edit window, weekly off days and holidays.
  imports: [AttendanceModule],
  controllers: [HifzController, HifzAdminController, ChildHifzController],
  providers: [HifzService],
})
export class HifzModule {}
