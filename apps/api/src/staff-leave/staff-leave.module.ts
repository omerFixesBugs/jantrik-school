import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  type PipeTransform,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  STAFF_ROLE_VALUES,
  createStaffLeaveSchema,
  decideStaffLeaveSchema,
  declineCancelStaffLeaveSchema,
  refuseStaffLeaveSchema,
  requestCancelStaffLeaveSchema,
  staffLeaveListQuerySchema,
  staffLeaveOverviewQuerySchema,
  staffLeavePreviewQuerySchema,
  staffLeaveRegisterCsvQuerySchema,
  staffLeaveTypeCreateSchema,
  staffLeaveTypeUpdateSchema,
  staffLeaveYearQuerySchema,
  withdrawStaffLeaveSchema,
  type StaffLeaveApplicationView,
  type StaffLeaveMine,
  type StaffLeaveOverview,
  type StaffLeavePerson,
  type StaffLeavePersonYear,
  type StaffLeavePreview,
  type StaffLeaveRegister,
  type StaffLeaveSummary,
  type StaffLeaveTypeView,
} from '@jantrik/shared';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { StaffLeaveCalendar } from './staff-leave-calendar.js';
import { StaffLeaveRegisterService } from './staff-leave-register.service.js';
import { StaffLeaveService } from './staff-leave.service.js';

class TypeCreateDto extends zodDto(staffLeaveTypeCreateSchema) {}
class TypeUpdateDto extends zodDto(staffLeaveTypeUpdateSchema) {}
class CreateDto extends zodDto(createStaffLeaveSchema) {}
class DecideDto extends zodDto(decideStaffLeaveSchema) {}
class RefuseDto extends zodDto(refuseStaffLeaveSchema) {}
class WithdrawDto extends zodDto(withdrawStaffLeaveSchema) {}
class RequestCancelDto extends zodDto(requestCancelStaffLeaveSchema) {}
class DeclineCancelDto extends zodDto(declineCancelStaffLeaveSchema) {}
class YearQueryDto extends zodDto(staffLeaveYearQuerySchema) {}
class ListQueryDto extends zodDto(staffLeaveListQuerySchema) {}
class PreviewQueryDto extends zodDto(staffLeavePreviewQuerySchema) {}
class RegisterCsvQueryDto extends zodDto(staffLeaveRegisterCsvQuerySchema) {}
class OverviewQueryDto extends zodDto(staffLeaveOverviewQuerySchema) {}

/** A route id, checked and in lower case as the database returns it (the service compares). */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe, lowerCase);

/**
 * Staff leave (build program item 10a, docs/staff-leave.md), module CORE. Every staff role has
 * its own leave; OWNER and ADMIN manage the types, decide others' applications and read the
 * register (SL-9, SL-15). Guardians and students have no route.
 */
@Controller('staff-leave')
@RequireModule('CORE')
@Roles(...STAFF_ROLE_VALUES)
export class StaffLeaveController {
  constructor(
    private readonly leave: StaffLeaveService,
    private readonly registers: StaffLeaveRegisterService,
  ) {}

  // ── Types ──

  /** Deciders: every type; anyone else: the active ones. */
  @Get('types')
  types(): Promise<StaffLeaveTypeView[]> {
    return this.leave.types();
  }

  @Post('types')
  @Roles('OWNER', 'ADMIN')
  createType(@Body() dto: TypeCreateDto): Promise<StaffLeaveTypeView> {
    return this.leave.createType(dto);
  }

  /** "Add the usual types": only while there is none (409 TYPES_EXIST). */
  @Post('types/defaults')
  @Roles('OWNER', 'ADMIN')
  addDefaults(): Promise<StaffLeaveTypeView[]> {
    return this.leave.addDefaults();
  }

  @Patch('types/:id')
  @Roles('OWNER', 'ADMIN')
  updateType(@Id() id: string, @Body() dto: TypeUpdateDto): Promise<StaffLeaveTypeView> {
    return this.leave.updateType(id, dto);
  }

  // ── One's own ──

  @Get('me')
  mine(@Query() q: YearQueryDto): Promise<StaffLeaveMine> {
    return this.leave.mine(q.year);
  }

  /** The applicant opened their leave: decisions so far are seen. */
  @Post('me/seen')
  @HttpCode(204)
  async seen(): Promise<void> {
    await this.leave.markSeen();
  }

  @Get('preview')
  preview(@Query() q: PreviewQueryDto): Promise<StaffLeavePreview> {
    return this.leave.preview(q);
  }

  @Get('summary')
  summary(): Promise<StaffLeaveSummary> {
    return this.leave.summary();
  }

  /** Who may have leave (for an application entered on someone's behalf). */
  @Get('people')
  @Roles('OWNER', 'ADMIN')
  people(): Promise<StaffLeavePerson[]> {
    return this.leave.people();
  }

  // ── Applications ──

  @Post('applications')
  create(@Body() dto: CreateDto): Promise<StaffLeaveApplicationView> {
    return this.leave.create(dto);
  }

  /** Deciders: everyone's, filtered; anyone else: their own. */
  @Get('applications')
  list(@Query() q: ListQueryDto): Promise<StaffLeaveApplicationView[]> {
    return this.leave.list(q);
  }

  @Get('applications/:id')
  get(@Id() id: string): Promise<StaffLeaveApplicationView> {
    return this.leave.get(id);
  }

  @Post('applications/:id/approve')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  approve(@Id() id: string, @Body() dto: DecideDto): Promise<StaffLeaveApplicationView> {
    return this.leave.approve(id, dto.note);
  }

  @Post('applications/:id/refuse')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  refuse(@Id() id: string, @Body() dto: RefuseDto): Promise<StaffLeaveApplicationView> {
    return this.leave.refuse(id, dto.note);
  }

  @Post('applications/:id/withdraw')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  withdraw(@Id() id: string, @Body() dto: WithdrawDto): Promise<StaffLeaveApplicationView> {
    return this.leave.withdraw(id, dto.reason);
  }

  @Post('applications/:id/cancel')
  @HttpCode(200)
  cancel(@Id() id: string): Promise<StaffLeaveApplicationView> {
    return this.leave.cancel(id);
  }

  @Post('applications/:id/cancel-request')
  @HttpCode(200)
  requestCancel(
    @Id() id: string,
    @Body() dto: RequestCancelDto,
  ): Promise<StaffLeaveApplicationView> {
    return this.leave.requestCancel(id, dto.reason);
  }

  @Post('applications/:id/cancel-request/accept')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  acceptCancel(@Id() id: string): Promise<StaffLeaveApplicationView> {
    return this.leave.acceptCancel(id);
  }

  @Post('applications/:id/cancel-request/decline')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  declineCancel(
    @Id() id: string,
    @Body() dto: DeclineCancelDto,
  ): Promise<StaffLeaveApplicationView> {
    return this.leave.declineCancel(id, dto.note);
  }

  // ── The register ──

  @Get('register')
  @Roles('OWNER', 'ADMIN')
  register(@Query() q: YearQueryDto): Promise<StaffLeaveRegister> {
    return this.registers.register(q.year);
  }

  /** The year as CSV: UTF-8 with a BOM, ASCII digits. */
  @Get('register/csv')
  @Roles('OWNER', 'ADMIN')
  async registerCsv(
    @Query() q: RegisterCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, csv } = await this.registers.csv(q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }

  /** A person's year: deciders for anyone, anyone else for themselves (else 404). */
  @Get('register/:userId')
  personYear(
    @Id('userId') userId: string,
    @Query() q: YearQueryDto,
  ): Promise<StaffLeavePersonYear> {
    return this.registers.personYear(userId, q.year);
  }

  @Get('overview')
  @Roles('OWNER', 'ADMIN')
  overview(@Query() q: OverviewQueryDto): Promise<StaffLeaveOverview> {
    return this.registers.overview(q.month);
  }
}

@Module({
  // AttendanceModule: the attendance calendar (weekly off days and today) leave days count on.
  imports: [AttendanceModule],
  controllers: [StaffLeaveController],
  providers: [StaffLeaveService, StaffLeaveRegisterService, StaffLeaveCalendar],
  // StaffLeaveCalendar: the staff attendance views read approved leaves through it (SL-12).
  exports: [StaffLeaveCalendar],
})
export class StaffLeaveModule {}
