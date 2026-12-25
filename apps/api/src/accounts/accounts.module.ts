import { BullModule } from '@nestjs/bullmq';
import {
  BadRequestException,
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
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  balanceSheetQuerySchema,
  cashFlowQuerySchema,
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
  payrollAccountSchema,
  postingMapSchema,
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
  type BalanceSheetReport,
  type CashFlowReport,
  type DayBook,
  type FundsReport,
  type IncomeExpenseReport,
  type LedgerReport,
  type OpeningPayrollView,
  type PostingMapsView,
  type PostingRunView,
  type PostingStatusView,
  type TrialBalanceReport,
  type VoucherView,
  type VouchersPage,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DonationMoneyEventsModule } from '../donations/donation-money-events.js';
import { PayrollMoneyEventsModule } from '../payroll/payroll-money-events.js';
import { FeeMoneyEventsModule } from '../fees/fee-money-events.js';
import { PostFirstGuard, PostNowGuard, type WithPostNow } from './accounts-posting-first.guard.js';
import { AccountsPostingMaps } from './accounts-posting-maps.service.js';
import { ACCOUNTS_POSTING_QUEUE, AccountsPostingProcessor } from './accounts-posting.processor.js';
import { AccountsPostingService } from './accounts-posting.service.js';
import { AccountsReportsService } from './accounts-reports.service.js';
import { AccountsStatementsService } from './accounts-statements.service.js';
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
class BalanceSheetQueryDto extends zodDto(balanceSheetQuerySchema) {}
class CashFlowQueryDto extends zodDto(cashFlowQuerySchema) {}
class PayrollAccountDto extends zodDto(payrollAccountSchema) {}
type PostingMapBody = z.output<typeof postingMapSchema>;

/** A posting map's body: a union by kind, so a pipe of its own (zodDto takes an object schema). */
const postingMapBody: PipeTransform<unknown, PostingMapBody> = {
  transform(value: unknown) {
    const result = postingMapSchema.safeParse(value ?? {});
    if (!result.success) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Validation failed',
        errors: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return result.data;
  },
};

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
    private readonly posting: AccountsPostingService,
    private readonly maps: AccountsPostingMaps,
    private readonly statements: AccountsStatementsService,
  ) {}

  /** A report's answer with what still waits to be posted, as of it (3b: the banner on paper). */
  private async withStatus<T extends object>(
    report: Promise<T>,
  ): Promise<T & { posting: PostingStatusView }> {
    const value = await report;
    return { ...value, posting: await this.posting.status() };
  }

  // The overview and every report first post what waits (PostFirstGuard, before the transaction).

  @Get('overview')
  @UseGuards(PostFirstGuard)
  overview(): Promise<AccountsOverview> {
    return this.withStatus(this.reports.overview());
  }

  @Get('postings')
  postings(): Promise<PostingStatusView> {
    return this.posting.status();
  }

  // "Post now": the run first (PostNowGuard, before the transaction, as no one), then the status.
  @Post('postings/sync')
  @HttpCode(200)
  @UseGuards(PostNowGuard)
  sync(@Req() req: WithPostNow): Promise<PostingRunView> {
    return this.posting.runView(req.postNow ?? { posted: 0, skipped: 0, held: 0 });
  }

  @Get('postings/maps')
  postingMaps(): Promise<PostingMapsView> {
    return this.maps.view();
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
  @UseGuards(PostFirstGuard)
  ledger(@Query() q: LedgerQueryDto): Promise<LedgerReport> {
    return this.withStatus(this.reports.ledger(q));
  }

  @Get('reports/ledger/csv')
  @UseGuards(PostFirstGuard)
  async ledgerCsv(
    @Query() q: LedgerQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.ledgerCsv(q, q.locale));
  }

  @Get('reports/day-book')
  @UseGuards(PostFirstGuard)
  dayBook(@Query() q: DayBookQueryDto): Promise<DayBook> {
    return this.withStatus(this.reports.dayBook(q.date));
  }

  @Get('reports/day-book/csv')
  @UseGuards(PostFirstGuard)
  async dayBookCsv(
    @Query() q: DayBookQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.dayBookCsv(q.date, q.locale));
  }

  @Get('reports/trial-balance')
  @UseGuards(PostFirstGuard)
  trialBalance(@Query() q: TrialBalanceQueryDto): Promise<TrialBalanceReport> {
    return this.withStatus(this.reports.trialBalance(q));
  }

  @Get('reports/trial-balance/csv')
  @UseGuards(PostFirstGuard)
  async trialBalanceCsv(
    @Query() q: TrialBalanceQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.trialBalanceCsv(q, q.locale));
  }

  @Get('reports/income-expense')
  @UseGuards(PostFirstGuard)
  incomeExpense(@Query() q: IncomeExpenseQueryDto): Promise<IncomeExpenseReport> {
    return this.withStatus(this.reports.incomeExpense(q));
  }

  @Get('reports/income-expense/csv')
  @UseGuards(PostFirstGuard)
  async incomeExpenseCsv(
    @Query() q: IncomeExpenseQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.incomeExpenseCsv(q, q.locale));
  }

  @Get('reports/funds')
  @UseGuards(PostFirstGuard)
  fundsReport(@Query() q: FundsReportQueryDto): Promise<FundsReport> {
    return this.withStatus(this.reports.fundsReport(q));
  }

  @Get('reports/funds/csv')
  @UseGuards(PostFirstGuard)
  async fundsReportCsv(
    @Query() q: FundsReportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.fundsReportCsv(q, q.locale));
  }

  // Phase 2 item 7c: the balance sheet and the cash flow statement (read-only, as every report).

  @Get('reports/balance-sheet')
  @UseGuards(PostFirstGuard)
  balanceSheet(@Query() q: BalanceSheetQueryDto): Promise<BalanceSheetReport> {
    return this.withStatus(this.statements.balanceSheet(q));
  }

  @Get('reports/balance-sheet/csv')
  @UseGuards(PostFirstGuard)
  async balanceSheetCsv(
    @Query() q: BalanceSheetQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.statements.balanceSheetCsv(q, q.locale));
  }

  @Get('reports/cash-flow')
  @UseGuards(PostFirstGuard)
  cashFlow(@Query() q: CashFlowQueryDto): Promise<CashFlowReport> {
    return this.withStatus(this.statements.cashFlow(q));
  }

  @Get('reports/cash-flow/csv')
  @UseGuards(PostFirstGuard)
  async cashFlowCsv(
    @Query() q: CashFlowQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.statements.cashFlowCsv(q, q.locale));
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
  constructor(
    private readonly books: AccountsService,
    private readonly maps: AccountsPostingMaps,
    private readonly posting: AccountsPostingService,
  ) {}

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

  @Put('postings/maps')
  putPostingMap(@Body(postingMapBody) dto: PostingMapBody): Promise<PostingMapsView> {
    return this.maps.put(dto);
  }

  /** Payroll's payable or deductions account made (or picked) and mapped (review round 1 of #84). */
  @Post('postings/maps/payroll-account')
  payrollAccount(@Body() dto: PayrollAccountDto): Promise<PostingMapsView> {
    return this.maps.createPayrollAccount(dto.kind);
  }

  /**
   * Payroll's part of the opening balances: staff advances and salaries payable at the books'
   * start per fund, and the opening advances a voucher by hand settles (PB-69, PB-82, PB-83).
   */
  @Get('postings/opening-payroll')
  openingPayroll(): Promise<OpeningPayrollView> {
    return this.posting.openingPayroll();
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
  // 3b: the fees' and the donations' money events (their own read-only modules) and posting's
  // queue; 4c: payroll's money events.
  imports: [
    BullModule.registerQueue({ name: ACCOUNTS_POSTING_QUEUE }),
    FeeMoneyEventsModule,
    DonationMoneyEventsModule,
    PayrollMoneyEventsModule,
  ],
  controllers: [AccountsController, AccountsAdminController],
  providers: [
    AccountsService,
    AccountsReportsService,
    AccountsStatementsService,
    AccountsPostingMaps,
    AccountsPostingService,
    AccountsPostingProcessor,
    PostFirstGuard,
    PostNowGuard,
  ],
  exports: [AccountsService],
})
export class AccountsModule {}
