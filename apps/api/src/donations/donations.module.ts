import { Body, Controller, Get, HttpCode, Module, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  createDisbursementSchema,
  createDonationFundSchema,
  createDonationSchema,
  createTransferSchema,
  donationClosingQuerySchema,
  donationReceiptsQuerySchema,
  donationVoidSchema,
  donorSchema,
  donorSearchSchema,
  fundStatementQuerySchema,
  receiptBatchQuerySchema,
  updateDonationFundSchema,
  updateDonorSchema,
  type DonationClosing,
  type DonationFundsResponse,
  type DonationFundView,
  type DonationReceipt,
  type DonationReceiptsPage,
  type DonorView,
  type FundDisbursementView,
  type FundStatement,
  type FundTransferView,
  type ReceiptBatch,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FeesModule } from '../fees/fees.module.js';
import { ChandaPayments } from './chanda-payments.js';
import { ChandaAdminController, ChandaController } from './chanda.controller.js';
import { ChandaService } from './chanda.service.js';
import { DonationReportsService } from './donation-reports.service.js';
import { DonationTrxIdsModule } from './donation-trx-ids.js';
import { Id, sendCsv } from './donations-http.js';
import { DonationsService } from './donations.service.js';
import { ReceiptBooksService } from './receipt-books.service.js';

class CreateDonationFundDto extends zodDto(createDonationFundSchema) {}
class UpdateDonationFundDto extends zodDto(updateDonationFundSchema) {}
class DonorDto extends zodDto(donorSchema) {}
class UpdateDonorDto extends zodDto(updateDonorSchema) {}
class DonorSearchDto extends zodDto(donorSearchSchema) {}
export class CreateDonationDto extends zodDto(createDonationSchema) {}
class DonationVoidDto extends zodDto(donationVoidSchema) {}
class DonationReceiptsQueryDto extends zodDto(donationReceiptsQuerySchema) {}
class CreateDisbursementDto extends zodDto(createDisbursementSchema) {}
class CreateTransferDto extends zodDto(createTransferSchema) {}
class FundStatementQueryDto extends zodDto(fundStatementQuerySchema) {}
class DonationClosingQueryDto extends zodDto(donationClosingQuerySchema) {}
class ReceiptBatchQueryDto extends zodDto(receiptBatchQuerySchema) {}

/**
 * Donations (madrasa pack 2a, docs/donations.md), module DONATIONS: what an accountant does too
 * (record donations, donors, receipts, statements, their own closing). Teachers and guardians
 * have no route at all (MD-15).
 */
@Controller('donations')
@RequireModule('DONATIONS')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class DonationsController {
  constructor(
    private readonly donations: DonationsService,
    private readonly reports: DonationReportsService,
    private readonly chanda: ChandaService,
  ) {}

  @Get('funds')
  funds(): Promise<DonationFundsResponse> {
    return this.donations.listFunds();
  }

  @Get('funds/:id/statement')
  statement(@Id() id: string, @Query() q: FundStatementQueryDto): Promise<FundStatement> {
    return this.reports.statement(id, q.from, q.to);
  }

  @Get('funds/:id/statement/csv')
  async statementCsv(
    @Id() id: string,
    @Query() q: FundStatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.reports.statementCsv(id, q.from, q.to, q.locale));
  }

  @Get('donors')
  donors(@Query() q: DonorSearchDto): Promise<DonorView[]> {
    return this.donations.searchDonors(q.q);
  }

  @Post('donors')
  createDonor(@Body() dto: DonorDto): Promise<DonorView> {
    return this.donations.createDonor(dto);
  }

  /** Record a donation and get its receipt. Idempotent per clientRequestId (safe to retry). */
  @Post('receipts')
  record(@Body() dto: CreateDonationDto): Promise<DonationReceipt> {
    return this.donations.record(dto);
  }

  @Get('receipts')
  receipts(@Query() q: DonationReceiptsQueryDto): Promise<DonationReceiptsPage> {
    return this.donations.listReceipts(q);
  }

  /**
   * Recorded receipts printed together (build program item 6, DC-16): a selection, or a day's
   * (of who recorded them, or of a field collector). Declared before receipts/:id.
   */
  @Get('receipts/batch')
  batch(@Query() q: ReceiptBatchQueryDto): Promise<ReceiptBatch> {
    return this.chanda.batch(q);
  }

  @Get('receipts/:id')
  receipt(@Id() id: string): Promise<DonationReceipt> {
    return this.donations.receipt(id);
  }

  @Get('closing')
  closing(@Query() q: DonationClosingQueryDto): Promise<DonationClosing> {
    return this.reports.closing(q);
  }
}

/** Setup, donor edits, voids, disbursements and transfers: OWNER/ADMIN only (MD-15). */
@Controller('donations')
@RequireModule('DONATIONS')
@Roles('OWNER', 'ADMIN')
export class DonationsAdminController {
  constructor(private readonly donations: DonationsService) {}

  @Post('funds')
  createFund(@Body() dto: CreateDonationFundDto): Promise<DonationFundView> {
    return this.donations.createFund(dto);
  }

  /** Create the usual funds (zakat, lillah, general) that are missing; safe to repeat. */
  @Post('funds/defaults')
  defaults(): Promise<{ created: number }> {
    return this.donations.createDefaultFunds();
  }

  @Patch('funds/:id')
  updateFund(@Id() id: string, @Body() dto: UpdateDonationFundDto): Promise<DonationFundView> {
    return this.donations.updateFund(id, dto);
  }

  @Patch('donors/:id')
  updateDonor(@Id() id: string, @Body() dto: UpdateDonorDto): Promise<DonorView> {
    return this.donations.updateDonor(id, dto);
  }

  @Post('receipts/:id/void')
  @HttpCode(200)
  voidDonation(@Id() id: string, @Body() dto: DonationVoidDto): Promise<DonationReceipt> {
    return this.donations.voidDonation(id, dto.reason);
  }

  @Post('disbursements')
  disburse(@Body() dto: CreateDisbursementDto): Promise<FundDisbursementView> {
    return this.donations.disburse(dto);
  }

  @Post('disbursements/:id/void')
  @HttpCode(200)
  voidDisbursement(@Id() id: string, @Body() dto: DonationVoidDto): Promise<FundDisbursementView> {
    return this.donations.voidDisbursement(id, dto.reason);
  }

  @Post('transfers')
  transfer(@Body() dto: CreateTransferDto): Promise<FundTransferView> {
    return this.donations.transfer(dto);
  }

  @Post('transfers/:id/void')
  @HttpCode(200)
  voidTransfer(@Id() id: string, @Body() dto: DonationVoidDto): Promise<FundTransferView> {
    return this.donations.voidTransfer(id, dto.reason);
  }
}

@Module({
  // FeeTrxIds: whether a bKash/Nagad TrxID is already a fee (MD-26), through the fees module.
  // DonationTrxIds: the donations module's own reader of live TrxIDs, which the fees module asks
  // the reverse (MD-26); a module of its own so the fees module imports it with no cycle.
  imports: [FeesModule, DonationTrxIdsModule],
  // Monthly chanda and paper receipt books (build program item 6): their own controllers and
  // services; ChandaPayments is the donations service's part of a chanda donation.
  controllers: [
    DonationsController,
    DonationsAdminController,
    ChandaController,
    ChandaAdminController,
  ],
  providers: [
    DonationsService,
    DonationReportsService,
    ChandaPayments,
    ChandaService,
    ReceiptBooksService,
  ],
  exports: [DonationsService],
})
export class DonationsModule {}
