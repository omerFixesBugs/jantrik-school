import {
  Body,
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  Module,
  type NestInterceptor,
  Param,
  ParseUUIDPipe,
  Patch,
  type PipeTransform,
  Post,
  Put,
  Query,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { z } from 'zod';
import {
  acceptArrearsSchema,
  approveRunSchema,
  componentSchema,
  componentUpdateSchema,
  createRunSchema,
  employeeSchema,
  employeeUpdateSchema,
  manualLineSchema,
  payrollSettingsSchema,
  reasonSchema,
  structureSchema,
  type MyPayslipSummary,
  type PayrollComponentView,
  type PayrollEmployeeDetail,
  type PayrollEmployeeView,
  type PayrollPayslipView,
  type PayrollRunSummary,
  type PayrollRunView,
  type PayrollSettingsView,
  type PayrollSetupView,
  type PayrollSheetView,
  type PayrollStaffCandidate,
  type PayrollStructureView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { PayrollAccess } from './payroll-access.js';
import { PayrollRunsService } from './payroll-runs.service.js';
import { PayrollService } from './payroll.service.js';

class SettingsDto extends zodDto(payrollSettingsSchema) {}
class ComponentDto extends zodDto(componentSchema) {}
class ComponentUpdateDto extends zodDto(componentUpdateSchema) {}
class EmployeeDto extends zodDto(employeeSchema) {}
class EmployeeUpdateDto extends zodDto(employeeUpdateSchema) {}
class StructureDto extends zodDto(structureSchema) {}
class CreateRunDto extends zodDto(createRunSchema) {}
class ManualLineDto extends zodDto(manualLineSchema) {}
class ReasonDto extends zodDto(reasonSchema) {}
class AcceptArrearsDto extends zodDto(acceptArrearsSchema) {}
class ApproveDto extends zodDto(approveRunSchema) {}
class LocaleDto extends zodDto(z.object({ locale: z.enum(['bn', 'en']).default('bn') })) {}

const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe, lowerCase);

/** Salaries are never cached by a browser or a proxy (docs/payroll.md → Privacy). */
@Injectable()
export class NoStoreInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    ctx.switchToHttp().getResponse<Response>().setHeader('Cache-Control', 'no-store');
    return next.handle();
  }
}

/**
 * Payroll (build program item 4, docs/payroll.md), module PAYROLL: what the people who prepare
 * salaries do (OWNER, ADMIN, ACCOUNTANT: PY-3, PY-29). Approval is the OWNER's (an ADMIN's when
 * the setting allows) and voids the OWNER's: the service checks. Teachers, staff and guardians
 * have no route here; a person's own payslips are under /me/payslips.
 */
@Controller('payroll')
@RequireModule('PAYROLL')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
@UseInterceptors(NoStoreInterceptor)
export class PayrollController {
  constructor(
    private readonly payroll: PayrollService,
    private readonly runs: PayrollRunsService,
  ) {}

  @Get('setup')
  setup(): Promise<PayrollSetupView> {
    return this.payroll.setup();
  }

  @Get('employees')
  employees(): Promise<PayrollEmployeeView[]> {
    return this.payroll.employees();
  }

  @Get('employees/:id')
  employee(@Id() id: string): Promise<PayrollEmployeeDetail> {
    return this.payroll.employee(id);
  }

  @Get('runs')
  list(): Promise<PayrollRunSummary[]> {
    return this.runs.runs();
  }

  @Post('runs')
  create(@Body() dto: CreateRunDto): Promise<PayrollRunView> {
    return this.runs.create(dto);
  }

  @Get('runs/:id')
  run(@Id() id: string): Promise<PayrollRunView> {
    return this.runs.run(id);
  }

  @Post('runs/:id/recompute')
  @HttpCode(200)
  recompute(@Id() id: string): Promise<PayrollRunView> {
    return this.runs.recompute(id);
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  cancel(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollRunView> {
    return this.runs.cancel(id, dto.reason);
  }

  @Post('runs/:id/approve')
  @HttpCode(200)
  approve(@Id() id: string, @Body() dto: ApproveDto): Promise<PayrollRunView> {
    return this.runs.approve(id, dto.previewToken);
  }

  @Get('runs/:id/sheet')
  sheet(@Id() id: string): Promise<PayrollSheetView> {
    return this.runs.sheet(id);
  }

  @Get('runs/:id/sheet/csv')
  async sheetCsv(
    @Id() id: string,
    @Query() q: LocaleDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const file = await this.runs.sheetCsv(id, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return file.csv;
  }

  @Get('payslips/:id')
  payslip(@Id() id: string): Promise<PayrollPayslipView> {
    return this.runs.payslip(id);
  }

  @Post('payslips/:id/lines')
  addLine(@Id() id: string, @Body() dto: ManualLineDto): Promise<PayrollRunView> {
    return this.runs.addManualLine(id, dto);
  }

  @Delete('payslips/:id/lines/:lineId')
  removeLine(@Id() id: string, @Id('lineId') lineId: string): Promise<PayrollRunView> {
    return this.runs.removeLine(id, lineId);
  }

  @Post('payslips/:id/arrears')
  @HttpCode(200)
  arrears(@Id() id: string, @Body() dto: AcceptArrearsDto): Promise<PayrollRunView> {
    return this.runs.acceptArrears(id, dto.month);
  }

  @Post('payslips/:id/exclude')
  @HttpCode(200)
  exclude(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollRunView> {
    return this.runs.exclude(id, dto.reason);
  }

  @Post('payslips/:id/include')
  @HttpCode(200)
  include(@Id() id: string): Promise<PayrollRunView> {
    return this.runs.exclude(id, null);
  }

  @Post('payslips/:id/void')
  @HttpCode(200)
  voidPayslip(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollPayslipView> {
    return this.runs.voidPayslip(id, dto.reason);
  }
}

/** Setup, employees, payout accounts and structures: OWNER and ADMIN (PY-6, PY-29). */
@Controller('payroll')
@RequireModule('PAYROLL')
@Roles('OWNER', 'ADMIN')
@UseInterceptors(NoStoreInterceptor)
export class PayrollAdminController {
  constructor(private readonly payroll: PayrollService) {}

  @Put('settings')
  settings(@Body() dto: SettingsDto): Promise<PayrollSettingsView> {
    return this.payroll.saveSettings(dto);
  }

  @Post('components')
  createComponent(@Body() dto: ComponentDto): Promise<PayrollComponentView> {
    return this.payroll.createComponent(dto);
  }

  @Post('components/defaults')
  defaults(): Promise<{ created: number }> {
    return this.payroll.createDefaults();
  }

  @Patch('components/:id')
  updateComponent(
    @Id() id: string,
    @Body() dto: ComponentUpdateDto,
  ): Promise<PayrollComponentView> {
    return this.payroll.updateComponent(id, dto);
  }

  @Get('staff')
  candidates(): Promise<PayrollStaffCandidate[]> {
    return this.payroll.candidates();
  }

  @Post('employees')
  createEmployee(@Body() dto: EmployeeDto): Promise<PayrollEmployeeView> {
    return this.payroll.createEmployee(dto);
  }

  @Patch('employees/:id')
  updateEmployee(@Id() id: string, @Body() dto: EmployeeUpdateDto): Promise<PayrollEmployeeView> {
    return this.payroll.updateEmployee(id, dto);
  }

  @Post('employees/:id/structures')
  addStructure(@Id() id: string, @Body() dto: StructureDto): Promise<PayrollStructureView> {
    return this.payroll.addStructure(id, dto);
  }
}

/**
 * A person's own payslips (PY-3): any staff role, while PAYROLL is on; only their own ISSUED or
 * VOID ones, another's or a draft is 404. Guardians and students: 403.
 */
@Controller('me/payslips')
@RequireModule('PAYROLL')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT', 'TEACHER', 'STAFF')
@UseInterceptors(NoStoreInterceptor)
export class MyPayslipsController {
  constructor(private readonly runs: PayrollRunsService) {}

  @Get()
  list(): Promise<MyPayslipSummary[]> {
    return this.runs.myPayslips();
  }

  @Get(':id')
  one(@Id() id: string): Promise<PayrollPayslipView> {
    return this.runs.myPayslip(id);
  }
}

@Module({
  controllers: [PayrollController, PayrollAdminController, MyPayslipsController],
  providers: [PayrollAccess, PayrollService, PayrollRunsService, NoStoreInterceptor],
  exports: [PayrollRunsService],
})
export class PayrollModule {}
