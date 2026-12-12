import { Body, Controller, Get, HttpCode, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  bookIssueSchema,
  bookReturnSchema,
  booksQuerySchema,
  chandaMonthQuerySchema,
  createCollectorSchema,
  createPledgeSchema,
  donorReportQuerySchema,
  endPledgeSchema,
  leafCancelSchema,
  pledgesQuerySchema,
  pledgeTermSchema,
  receiptBookSchema,
  updateCollectorSchema,
  updatePledgeSchema,
  type ChandaMonthList,
  type CollectorView,
  type DonorReport,
  type PledgeDetail,
  type PledgesResponse,
  type ReceiptBookDetail,
  type ReceiptBookView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { ChandaService } from './chanda.service.js';
import { Id, sendCsv } from './donations-http.js';
import { ReceiptBooksService } from './receipt-books.service.js';

class CreateCollectorDto extends zodDto(createCollectorSchema) {}
class UpdateCollectorDto extends zodDto(updateCollectorSchema) {}
class PledgesQueryDto extends zodDto(pledgesQuerySchema) {}
class CreatePledgeDto extends zodDto(createPledgeSchema) {}
class UpdatePledgeDto extends zodDto(updatePledgeSchema) {}
class PledgeTermDto extends zodDto(pledgeTermSchema) {}
class EndPledgeDto extends zodDto(endPledgeSchema) {}
class ChandaMonthQueryDto extends zodDto(chandaMonthQuerySchema) {}
class DonorReportQueryDto extends zodDto(donorReportQuerySchema) {}
class BooksQueryDto extends zodDto(booksQuerySchema) {}
class ReceiptBookDto extends zodDto(receiptBookSchema) {}
class BookIssueDto extends zodDto(bookIssueSchema) {}
class BookReturnDto extends zodDto(bookReturnSchema) {}
class LeafCancelDto extends zodDto(leafCancelSchema) {}

/**
 * Monthly chanda and paper receipt books (build program item 6, docs/donations.md → Monthly
 * chanda), module DONATIONS: what an accountant does too (see pledges and books, the month's list,
 * the donor-wise report; collecting chanda is POST /donations/receipts with a pledge). Teachers
 * and guardians have no route at all (MD-15).
 */
@Controller('donations')
@RequireModule('DONATIONS')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class ChandaController {
  constructor(
    private readonly chanda: ChandaService,
    private readonly books: ReceiptBooksService,
  ) {}

  @Get('collectors')
  collectors(): Promise<CollectorView[]> {
    return this.chanda.listCollectors();
  }

  @Get('pledges')
  pledges(@Query() q: PledgesQueryDto): Promise<PledgesResponse> {
    return this.chanda.listPledges(q);
  }

  @Get('pledges/:id')
  pledge(@Id() id: string): Promise<PledgeDetail> {
    return this.chanda.pledge(id);
  }

  @Get('chanda/month')
  month(@Query() q: ChandaMonthQueryDto): Promise<ChandaMonthList> {
    return this.chanda.monthList(q);
  }

  @Get('chanda/month/csv')
  async monthCsv(
    @Query() q: ChandaMonthQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.chanda.monthCsv(q));
  }

  @Get('reports/donors')
  donorReport(@Query() q: DonorReportQueryDto): Promise<DonorReport> {
    return this.chanda.donorReport(q);
  }

  @Get('reports/donors/csv')
  async donorReportCsv(
    @Query() q: DonorReportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(res, await this.chanda.donorReportCsv(q));
  }

  @Get('books')
  listBooks(@Query() q: BooksQueryDto): Promise<ReceiptBookView[]> {
    return this.books.listBooks(q);
  }

  @Get('books/:id')
  book(@Id() id: string): Promise<ReceiptBookDetail> {
    return this.books.book(id);
  }
}

/** Collectors, pledges and their changes, books, issues, returns and cancelled leaves: managers. */
@Controller('donations')
@RequireModule('DONATIONS')
@Roles('OWNER', 'ADMIN')
export class ChandaAdminController {
  constructor(
    private readonly chanda: ChandaService,
    private readonly books: ReceiptBooksService,
  ) {}

  /** A staff member or a named person; the same again is the same collector. */
  @Post('collectors')
  createCollector(@Body() dto: CreateCollectorDto): Promise<CollectorView> {
    return this.chanda.createCollector(dto);
  }

  @Patch('collectors/:id')
  updateCollector(@Id() id: string, @Body() dto: UpdateCollectorDto): Promise<CollectorView> {
    return this.chanda.updateCollector(id, dto);
  }

  /** A regular donor's monthly chanda. Idempotent per clientRequestId. */
  @Post('pledges')
  createPledge(@Body() dto: CreatePledgeDto): Promise<PledgeDetail> {
    return this.chanda.createPledge(dto);
  }

  @Patch('pledges/:id')
  updatePledge(@Id() id: string, @Body() dto: UpdatePledgeDto): Promise<PledgeDetail> {
    return this.chanda.updatePledge(id, dto);
  }

  /** From a month on: a new amount (or a resume), or a pause. Idempotent per clientRequestId. */
  @Post('pledges/:id/terms')
  @HttpCode(200)
  term(@Id() id: string, @Body() dto: PledgeTermDto): Promise<PledgeDetail> {
    return this.chanda.addTerm(id, dto);
  }

  /** The last month it asks for, or none (opened again). */
  @Post('pledges/:id/end')
  @HttpCode(200)
  end(@Id() id: string, @Body() dto: EndPledgeDto): Promise<PledgeDetail> {
    return this.chanda.endPledge(id, dto);
  }

  @Post('books')
  createBook(@Body() dto: ReceiptBookDto): Promise<ReceiptBookDetail> {
    return this.books.createBook(dto);
  }

  @Post('books/:id/issue')
  @HttpCode(200)
  issue(@Id() id: string, @Body() dto: BookIssueDto): Promise<ReceiptBookDetail> {
    return this.books.issue(id, dto);
  }

  @Post('books/:id/return')
  @HttpCode(200)
  giveBack(@Id() id: string, @Body() dto: BookReturnDto): Promise<ReceiptBookDetail> {
    return this.books.giveBack(id, dto);
  }

  /** A spoiled or lost leaf, with its reason. */
  @Post('books/:id/leaves')
  @HttpCode(200)
  cancelLeaf(@Id() id: string, @Body() dto: LeafCancelDto): Promise<ReceiptBookDetail> {
    return this.books.cancelLeaf(id, dto);
  }
}
