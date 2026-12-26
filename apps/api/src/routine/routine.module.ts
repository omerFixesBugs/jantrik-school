import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  assignSubstituteSchema,
  childRoutineQuerySchema,
  classRoomSchema,
  createRoutineVersionSchema,
  routineBellSchema,
  routineCsvQuerySchema,
  routineEditorQuerySchema,
  routineVersionsQuerySchema,
  routineWeekQuerySchema,
  routineWeekSaveSchema,
  substitutesQuerySchema,
  updateClassRoomSchema,
  updateRoutineVersionSchema,
  type ClassRoomView,
  type RoutineBellResponse,
  type RoutineEditor,
  type RoutineSaveResponse,
  type RoutineVersionView,
  type RoutineVersionsResponse,
  type RoutineWeek,
  type SubstitutesDay,
} from '@jantrik/shared';
import type { Response } from 'express';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { RecycleBinModule } from '../recycle-bin/recycle-bin.module.js';
import { RoutineBinAdapter } from './routine-bin.adapter.js';
import { RoutineEditorService } from './routine-editor.service.js';
import { StaffLeaveModule } from '../staff-leave/staff-leave.module.js';
import { RoutineSetupService } from './routine-setup.service.js';
import { RoutineSubstitutesService } from './routine-substitutes.service.js';
import { RoutineWeeksService } from './routine-weeks.service.js';

export class RoutineVersionsQueryDto extends zodDto(routineVersionsQuerySchema) {}
export class CreateRoutineVersionDto extends zodDto(createRoutineVersionSchema) {}
export class UpdateRoutineVersionDto extends zodDto(updateRoutineVersionSchema) {}
export class RoutineBellDto extends zodDto(routineBellSchema) {}
export class ClassRoomDto extends zodDto(classRoomSchema) {}
export class UpdateClassRoomDto extends zodDto(updateClassRoomSchema) {}
export class RoutineEditorQueryDto extends zodDto(routineEditorQuerySchema) {}
export class RoutineWeekSaveDto extends zodDto(routineWeekSaveSchema) {}
export class RoutineWeekQueryDto extends zodDto(routineWeekQuerySchema) {}
export class RoutineCsvQueryDto extends zodDto(routineCsvQuerySchema) {}
export class ChildRoutineQueryDto extends zodDto(childRoutineQuerySchema) {}
export class SubstitutesQueryDto extends zodDto(substitutesQuerySchema) {}
export class AssignSubstituteDto extends zodDto(assignSubstituteSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * The class routine (build program item 9, docs/plans/class-routine.md; module CORE). Setup and
 * editing: OWNER/ADMIN; the office's reads also ACCOUNTANT; a teacher reads their own week and
 * their sections' (RT-9). Each route names its roles.
 */
@Controller('routine')
export class RoutineController {
  constructor(
    private readonly setup: RoutineSetupService,
    private readonly editor: RoutineEditorService,
    private readonly weeks: RoutineWeeksService,
    private readonly substitutes: RoutineSubstitutesService,
  ) {}

  // ─────────────────────────── Substitutes (workload item 8) ───────────────────────────

  @Get('substitutes')
  @Roles('OWNER', 'ADMIN')
  substitutesDay(@Query() query: SubstitutesQueryDto): Promise<SubstitutesDay> {
    return this.substitutes.day(query.date);
  }

  @Put('substitutes')
  @Roles('OWNER', 'ADMIN')
  assignSubstitute(@Body() body: AssignSubstituteDto): Promise<SubstitutesDay> {
    return this.substitutes.assign(body);
  }

  @Delete('substitutes/:id')
  @HttpCode(204)
  @Roles('OWNER', 'ADMIN')
  async removeSubstitute(@Id() id: string): Promise<void> {
    await this.substitutes.remove(id);
  }

  // ─────────────────────────── Versions and the bell ───────────────────────────

  @Get('versions')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
  versions(@Query() query: RoutineVersionsQueryDto): Promise<RoutineVersionsResponse> {
    return this.setup.versions(query.yearId);
  }

  @Post('versions')
  @Roles('OWNER', 'ADMIN')
  createVersion(@Body() dto: CreateRoutineVersionDto): Promise<RoutineVersionView> {
    return this.setup.createVersion(dto);
  }

  @Patch('versions/:id')
  @Roles('OWNER', 'ADMIN')
  updateVersion(
    @Id() id: string,
    @Body() dto: UpdateRoutineVersionDto,
  ): Promise<RoutineVersionView> {
    return this.setup.updateVersion(id, dto.note);
  }

  @Delete('versions/:id')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(204)
  deleteVersion(@Id() id: string): Promise<void> {
    return this.setup.deleteVersion(id);
  }

  @Get('versions/:id/bell')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
  bell(@Id() id: string): Promise<RoutineBellResponse> {
    return this.setup.bell(id);
  }

  @Put('versions/:id/bell')
  @Roles('OWNER', 'ADMIN')
  saveBell(@Id() id: string, @Body() dto: RoutineBellDto): Promise<RoutineBellResponse> {
    return this.setup.saveBell(id, dto.periods);
  }

  // ─────────────────────────── A section's week: the editor ───────────────────────────

  @Get('versions/:id/editor')
  @Roles('OWNER', 'ADMIN')
  editorWeek(@Id() id: string, @Query() query: RoutineEditorQueryDto): Promise<RoutineEditor> {
    return this.editor.editor(id, query.sectionId);
  }

  /** The section's whole week (RT-14): 409 ROUTINE_CONFLICT, ROUTINE_CHANGED or READ_ONLY. */
  @Put('versions/:id/sections/:sectionId')
  @Roles('OWNER', 'ADMIN')
  saveWeek(
    @Id() id: string,
    @Id('sectionId') sectionId: string,
    @Body() dto: RoutineWeekSaveDto,
  ): Promise<RoutineSaveResponse> {
    return this.editor.save(id, sectionId, dto);
  }

  // ─────────────────────────── Class rooms ───────────────────────────

  @Get('rooms')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
  rooms(): Promise<ClassRoomView[]> {
    return this.setup.rooms();
  }

  @Post('rooms')
  @Roles('OWNER', 'ADMIN')
  createRoom(@Body() dto: ClassRoomDto): Promise<ClassRoomView> {
    return this.setup.createRoom(dto);
  }

  @Patch('rooms/:id')
  @Roles('OWNER', 'ADMIN')
  updateRoom(@Id() id: string, @Body() dto: UpdateClassRoomDto): Promise<ClassRoomView> {
    return this.setup.updateRoom(id, dto);
  }

  @Delete('rooms/:id')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(204)
  deleteRoom(@Id() id: string): Promise<void> {
    return this.setup.deleteRoom(id);
  }

  @Get('rooms/:id/week')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
  roomWeek(@Id() id: string, @Query() query: RoutineWeekQueryDto): Promise<RoutineWeek> {
    return this.weeks.roomWeek(id, query);
  }

  // ─────────────────────────── The weeks ───────────────────────────

  /** A teacher only for a section they teach in (403 NOT_ASSIGNED). */
  @Get('sections/:id/week')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT', 'TEACHER')
  sectionWeek(@Id() id: string, @Query() query: RoutineWeekQueryDto): Promise<RoutineWeek> {
    return this.weeks.sectionWeek(id, query);
  }

  /** A teacher only their own. */
  @Get('teachers/:userId/week')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT', 'TEACHER')
  teacherWeek(
    @Id('userId') userId: string,
    @Query() query: RoutineWeekQueryDto,
  ): Promise<RoutineWeek> {
    return this.weeks.teacherWeek(userId, query);
  }

  @Get('my-week')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT', 'TEACHER', 'STAFF')
  myWeek(@Query() query: RoutineWeekQueryDto): Promise<RoutineWeek> {
    return this.weeks.myWeek(query);
  }

  @Get('master')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
  master(@Query() query: RoutineWeekQueryDto): Promise<RoutineWeek> {
    return this.weeks.master(query);
  }

  /** A week as CSV (UTF-8 with a BOM, ASCII digits): whoever may open that week. */
  @Get('csv')
  @Roles('OWNER', 'ADMIN', 'ACCOUNTANT', 'TEACHER', 'STAFF')
  async csv(
    @Query() query: RoutineCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, csv } = await this.weeks.csv(query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }
}

/** A guardian's own child's section routine, read only (404 for anyone else's child). */
@Controller('me/children')
@Roles('GUARDIAN')
export class ChildRoutineController {
  constructor(private readonly weeks: RoutineWeeksService) {}

  @Get(':id/routine')
  child(@Id() id: string, @Query() query: ChildRoutineQueryDto): Promise<RoutineWeek> {
    return this.weeks.childWeek(id, query.date);
  }
}

@Module({
  // AttendanceSettingsService: today, the weekly off days and holidays. StaffLeaveModule: who is
  // on leave on a date (StaffLeaveCalendar, SL-12), for the substitutes (workload item 8).
  // RecycleBinModule: a version deleted before it came into force is kept 30 days (phase 2 item 7a).
  imports: [AttendanceModule, StaffLeaveModule, RecycleBinModule],
  controllers: [RoutineController, ChildRoutineController],
  providers: [
    RoutineBinAdapter,
    RoutineSetupService,
    RoutineEditorService,
    RoutineWeeksService,
    RoutineSubstitutesService,
  ],
})
export class RoutineModule {}
