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
  advanceSchema,
  approveRunSchema,
  componentSchema,
  componentUpdateSchema,
  createRunSchema,
  employeeSchema,
  employeeUpdateSchema,
  manualLineSchema,
  payManySchema,
  payoutListQuerySchema,
  payoutSchema,
  payrollSettingsSchema,
  payslipFundSchema,
  reasonSchema,
  repaymentSchema,
  structureSchema,
  walletQuerySchema,
  type MyAdvanceSummary,
  type MyPayslipSummary,
  type PayrollAdvanceDetail,
  type PayrollAdvanceView,
  type PayrollBankAdviceView,
  type PayrollPayManyResult,
  type PayrollPayoutListView,
  type PayrollPayoutView,
  type PayrollRepaymentView,
  type PayrollRunPaymentsView,
  type PayrollWalletListView,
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
import { AccountsFundsReaderModule } from '../accounts/accounts-funds-reader.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { DonationTrxIdsModule } from '../donations/donation-trx-ids.js';
import { FeesModule } from '../fees/fees.module.js';
import { zodDto } from '../common/zod.js';
import { PayrollAccess } from './payroll-access.js';
import { PayrollAdvancesService } from './payroll-advances.service.js';
import { PayrollPayoutsService } from './payroll-payouts.service.js';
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
class PayoutDto extends zodDto(payoutSchema) {}
class PayManyDto extends zodDto(payManySchema) {}
class AdvanceDto extends zodDto(advanceSchema) {}
class RepaymentDto extends zodDto(repaymentSchema) {}
class PayoutListDto extends zodDto(payoutListQuerySchema) {}
class WalletDto extends zodDto(walletQuerySchema) {}
class PayslipFundDto extends zodDto(payslipFundSchema) {}

function sendCsv(res: Response, file: { filename: string; csv: string }): string {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  return file.csv;
}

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
    private readonly payouts: PayrollPayoutsService,
    private readonly advances: PayrollAdvancesService,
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

  /** 4c: the fund that pays a draft payslip (null: the person's own); audited and flagged. */
  @Put('payslips/:id/fund')
  fund(@Id() id: string, @Body() dto: PayslipFundDto): Promise<PayrollRunView> {
    return this.runs.setFund(id, dto.fundId);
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

  // ── 4b: payouts recorded only, the bank advice, the wallet lists ──

  @Get('runs/:id/payments')
  payments(@Id() id: string): Promise<PayrollRunPaymentsView> {
    return this.payouts.runPayments(id);
  }

  @Post('payslips/:id/payouts')
  pay(@Id() id: string, @Body() dto: PayoutDto): Promise<PayrollPayoutView> {
    return this.payouts.record(id, dto);
  }

  @Post('runs/:id/pay-many')
  payMany(@Id() id: string, @Body() dto: PayManyDto): Promise<PayrollPayManyResult> {
    return this.payouts.payMany(id, dto);
  }

  @Get('runs/:id/bank-advice')
  bankAdvice(@Id() id: string): Promise<PayrollBankAdviceView> {
    return this.payouts.bankAdvice(id);
  }

  @Get('runs/:id/bank-advice/csv')
  async bankAdviceCsv(
    @Id() id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.payouts.bankAdviceCsv(id));
  }

  @Get('runs/:id/wallet-list')
  walletList(@Id() id: string, @Query() q: WalletDto): Promise<PayrollWalletListView> {
    return this.payouts.walletList(id, q.method);
  }

  @Get('runs/:id/wallet-list/csv')
  async walletListCsv(
    @Id() id: string,
    @Query() q: WalletDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.payouts.walletListCsv(id, q.method));
  }

  @Get('payouts')
  payoutList(@Query() q: PayoutListDto): Promise<PayrollPayoutListView> {
    return this.payouts.list(q.from, q.to);
  }

  // ── 4b: advances and loans (giving and voiding: PayrollAdminController) ──

  @Get('advances')
  advanceList(): Promise<PayrollAdvanceView[]> {
    return this.advances.list();
  }

  @Get('advances/:id')
  advance(@Id() id: string): Promise<PayrollAdvanceDetail> {
    return this.advances.detail(id);
  }

  @Post('advances/:id/repayments')
  repay(@Id() id: string, @Body() dto: RepaymentDto): Promise<PayrollRepaymentView> {
    return this.advances.repay(id, dto);
  }
}

/** Setup, employees, payout accounts and structures: OWNER and ADMIN (PY-6, PY-29). */
@Controller('payroll')
@RequireModule('PAYROLL')
@Roles('OWNER', 'ADMIN')
@UseInterceptors(NoStoreInterceptor)
export class PayrollAdminController {
  constructor(
    private readonly payroll: PayrollService,
    private readonly payouts: PayrollPayoutsService,
    private readonly advances: PayrollAdvancesService,
  ) {}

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

  // ── 4b: voids, and giving advances and loans (PY-20) ──

  @Post('payouts/:id/void')
  @HttpCode(200)
  voidPayout(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollPayoutView> {
    return this.payouts.voidPayout(id, dto.reason);
  }

  @Post('advances')
  give(@Body() dto: AdvanceDto): Promise<PayrollAdvanceDetail> {
    return this.advances.give(dto);
  }

  @Post('advances/:id/void')
  @HttpCode(200)
  voidAdvance(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollAdvanceDetail> {
    return this.advances.voidAdvance(id, dto.reason);
  }

  @Post('repayments/:id/void')
  @HttpCode(200)
  voidRepayment(@Id() id: string, @Body() dto: ReasonDto): Promise<PayrollAdvanceDetail> {
    return this.advances.voidRepayment(id, dto.reason);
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
  constructor(
    private readonly runs: PayrollRunsService,
    private readonly advances: PayrollAdvancesService,
  ) {}

  @Get()
  list(): Promise<MyPayslipSummary[]> {
    return this.runs.myPayslips();
  }

  /** 4b: the person's own advances and loans, the balance only (before `:id`). */
  @Get('advances')
  myAdvances(): Promise<MyAdvanceSummary[]> {
    return this.advances.mine();
  }

  @Get(':id')
  one(@Id() id: string): Promise<PayrollPayslipView> {
    return this.runs.myPayslip(id);
  }
}

@Module({
  // 4c: the books' funds (which may pay salaries), read through accounts' own reader. A
  // repayment's bKash or Nagad TrxID is checked against fees and donations through their own
  // services (FeeTrxIds, DonationTrxIds: MD-26), never their tables (review round 1 of #82).
  imports: [AccountsFundsReaderModule, FeesModule, DonationTrxIdsModule],
  controllers: [PayrollController, PayrollAdminController, MyPayslipsController],
  providers: [
    PayrollAccess,
    PayrollService,
    PayrollRunsService,
    PayrollPayoutsService,
    PayrollAdvancesService,
    NoStoreInterceptor,
  ],
  exports: [PayrollRunsService],
})
export class PayrollModule {}
