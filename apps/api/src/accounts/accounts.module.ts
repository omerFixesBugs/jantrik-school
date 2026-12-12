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
  type PipeTransform,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  createAccountFundSchema,
  createAccountGroupSchema,
  createAccountSchema,
  createFundTransferSchema,
  createVoucherSchema,
  dayBookQuerySchema,
  fundsReportQuerySchema,
  incomeExpenseQuerySchema,
  ledgerQuerySchema,
  openingBalancesSchema,
  startBooksSchema,
  trialBalanceQuerySchema,
  updateAccountFundSchema,
  updateAccountGroupSchema,
  updateAccountSchema,
  updateAccountsSettingsSchema,
  voucherVoidSchema,
  vouchersQuerySchema,
  type AccountFundView,
  type AccountsOverview,
  type AccountsSetup,
  type DayBook,
  type FundsReport,
  type IncomeExpenseReport,
  type LedgerReport,
  type TrialBalanceReport,
  type VoucherView,
  type VouchersPage,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { AccountsReportsService } from './accounts-reports.service.js';
import { AccountsService } from './accounts.service.js';

class StartBooksDto extends zodDto(startBooksSchema) {}
class UpdateSettingsDto extends zodDto(updateAccountsSettingsSchema) {}
class CreateAccountDto extends zodDto(createAccountSchema) {}
class UpdateAccountDto extends zodDto(updateAccountSchema) {}
class CreateGroupDto extends zodDto(createAccountGroupSchema) {}
class UpdateGroupDto extends zodDto(updateAccountGroupSchema) {}
class CreateFundDto extends zodDto(createAccountFundSchema) {}
class UpdateFundDto extends zodDto(updateAccountFundSchema) {}
class OpeningDto extends zodDto(openingBalancesSchema) {}
class CreateVoucherDto extends zodDto(createVoucherSchema) {}
class CreateFundTransferDto extends zodDto(createFundTransferSchema) {}
class VoucherVoidDto extends zodDto(voucherVoidSchema) {}
class VouchersQueryDto extends zodDto(vouchersQuerySchema) {}
class LedgerQueryDto extends zodDto(ledgerQuerySchema) {}
class DayBookQueryDto extends zodDto(dayBookQuerySchema) {}
class TrialBalanceQueryDto extends zodDto(trialBalanceQuerySchema) {}
class IncomeExpenseQueryDto extends zodDto(incomeExpenseQuerySchema) {}
class FundsReportQueryDto extends zodDto(fundsReportQuerySchema) {}

/** A route id, checked and in lower case as the database returns it (donations' pattern). */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
const Id = () => Param('id', ParseUUIDPipe, lowerCase);

/** A CSV download (fees' pattern): UTF-8 with BOM, an ASCII filename, never cached. */
function sendCsv(res: Response, file: { filename: string; csv: string }): string {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  return file.csv;
}

/**
 * The books (build program item 3, docs/accounts.md), module ACCOUNTS: what the accountant does
 * (enter vouchers and fund transfers, read the books and every report). Teachers, staff and
 * guardians have no route at all (AC-9).
 */
@Controller('accounts')
@RequireModule('ACCOUNTS')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class AccountsController {
  constructor(
    private readonly books: AccountsService,
    private readonly reports: AccountsReportsService,
  ) {}

  @Get('overview')
  overview(): Promise<AccountsOverview> {
    return this.reports.overview();
  }

  @Get('setup')
  setup(): Promise<AccountsSetup> {
    return this.books.setup();
  }

  @Get('funds')
  funds(): Promise<AccountFundView[]> {
    return this.books.funds();
  }

  @Get('vouchers')
  vouchers(@Query() q: VouchersQueryDto): Promise<VouchersPage> {
    return this.books.listVouchers(q);
  }

  @Get('vouchers/:id')
  voucher(@Id() id: string): Promise<VoucherView> {
    return this.books.voucher(id);
  }

  @Post('vouchers')
  createVoucher(@Body() dto: CreateVoucherDto): Promise<VoucherView> {
    return this.books.createVoucher(dto);
  }

  @Post('fund-transfers')
  createFundTransfer(@Body() dto: CreateFundTransferDto): Promise<VoucherView> {
    return this.books.createFundTransfer(dto);
  }

  @Get('reports/ledger')
  ledger(@Query() q: LedgerQueryDto): Promise<LedgerReport> {
    return this.reports.ledger(q);
  }

  @Get('reports/ledger/csv')
  async ledgerCsv(
    @Query() q: LedgerQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.ledgerCsv(q, q.locale));
  }

  @Get('reports/day-book')
  dayBook(@Query() q: DayBookQueryDto): Promise<DayBook> {
    return this.reports.dayBook(q.date);
  }

  @Get('reports/day-book/csv')
  async dayBookCsv(
    @Query() q: DayBookQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.dayBookCsv(q.date, q.locale));
  }

  @Get('reports/trial-balance')
  trialBalance(@Query() q: TrialBalanceQueryDto): Promise<TrialBalanceReport> {
    return this.reports.trialBalance(q);
  }

  @Get('reports/trial-balance/csv')
  async trialBalanceCsv(
    @Query() q: TrialBalanceQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.trialBalanceCsv(q, q.locale));
  }

  @Get('reports/income-expense')
  incomeExpense(@Query() q: IncomeExpenseQueryDto): Promise<IncomeExpenseReport> {
    return this.reports.incomeExpense(q);
  }

  @Get('reports/income-expense/csv')
  async incomeExpenseCsv(
    @Query() q: IncomeExpenseQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.incomeExpenseCsv(q, q.locale));
  }

  @Get('reports/funds')
  fundsReport(@Query() q: FundsReportQueryDto): Promise<FundsReport> {
    return this.reports.fundsReport(q);
  }

  @Get('reports/funds/csv')
  async fundsReportCsv(
    @Query() q: FundsReportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.fundsReportCsv(q, q.locale));
  }
}

/**
 * The books' setup and voids (OWNER/ADMIN, AC-9): starting the books, the chart, the funds, the
 * opening balances and voiding a voucher. The lock date is the owner's alone (checked in the
 * service, AC-7).
 */
@Controller('accounts')
@RequireModule('ACCOUNTS')
@Roles('OWNER', 'ADMIN')
export class AccountsAdminController {
  constructor(private readonly books: AccountsService) {}

  @Post('setup/start')
  start(@Body() dto: StartBooksDto): Promise<AccountsSetup> {
    return this.books.start(dto.booksStartDate);
  }

  @Patch('setup')
  updateSettings(@Body() dto: UpdateSettingsDto): Promise<AccountsSetup> {
    return this.books.updateSettings(dto);
  }

  @Post('chart')
  createAccount(@Body() dto: CreateAccountDto): Promise<AccountsSetup> {
    return this.books.createAccount(dto);
  }

  @Patch('chart/:id')
  updateAccount(@Id() id: string, @Body() dto: UpdateAccountDto): Promise<AccountsSetup> {
    return this.books.updateAccount(id, dto);
  }

  @Delete('chart/:id')
  deleteAccount(@Id() id: string): Promise<AccountsSetup> {
    return this.books.deleteAccount(id);
  }

  @Post('groups')
  createGroup(@Body() dto: CreateGroupDto): Promise<AccountsSetup> {
    return this.books.createGroup(dto);
  }

  @Patch('groups/:id')
  updateGroup(@Id() id: string, @Body() dto: UpdateGroupDto): Promise<AccountsSetup> {
    return this.books.updateGroup(id, dto);
  }

  @Delete('groups/:id')
  deleteGroup(@Id() id: string): Promise<AccountsSetup> {
    return this.books.deleteGroup(id);
  }

  @Post('funds')
  createFund(@Body() dto: CreateFundDto): Promise<AccountFundView[]> {
    return this.books.createFund(dto);
  }

  @Patch('funds/:id')
  updateFund(@Id() id: string, @Body() dto: UpdateFundDto): Promise<AccountFundView[]> {
    return this.books.updateFund(id, dto);
  }

  @Put('opening')
  setOpening(@Body() dto: OpeningDto): Promise<VoucherView> {
    return this.books.setOpening(dto);
  }

  @Post('vouchers/:id/void')
  @HttpCode(200)
  voidVoucher(@Id() id: string, @Body() dto: VoucherVoidDto): Promise<VoucherView> {
    return this.books.voidVoucher(id, dto.reason);
  }
}

@Module({
  controllers: [AccountsController, AccountsAdminController],
  providers: [AccountsService, AccountsReportsService],
  exports: [AccountsService],
})
export class AccountsModule {}
