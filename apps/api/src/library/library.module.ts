import {
  Body,
  Controller,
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
  addLibraryCopiesSchema,
  addLibraryKeeperSchema,
  createLibraryCategorySchema,
  createLibraryTitleSchema,
  issueLibraryLoanSchema,
  libraryCopyStateSchema,
  libraryLabelsQuerySchema,
  libraryLookupQuerySchema,
  libraryMembersQuerySchema,
  libraryOverdueQuerySchema,
  libraryReportQuerySchema,
  librarySettingsSchema,
  libraryTitlesQuerySchema,
  orderLibraryCategoriesSchema,
  renewLibraryLoanSchema,
  returnLibraryCopySchema,
  returnLibraryLoanSchema,
  updateLibraryCategorySchema,
  updateLibraryTitleSchema,
  type LibraryAccess,
  type LibraryCategoryView,
  type LibraryClassOption,
  type LibraryCopyLookup,
  type LibraryKeeperView,
  type LibraryLabel,
  type LibraryLoanResult,
  type LibraryMemberDetail,
  type LibraryMemberHit,
  type LibraryMostBorrowed,
  type LibraryOverdue,
  type LibrarySettingsView,
  type LibraryStaffOption,
  type LibrarySummary,
  type LibraryTitleDetail,
  type LibraryTitlesPage,
} from '@jantrik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { LibraryAccessService } from './library-access.service.js';
import { LibraryCatalogueService } from './library-catalogue.service.js';
import { LibraryLoansService } from './library-loans.service.js';
import { LibraryMembersService } from './library-members.service.js';
import { LibrarySettingsService } from './library-settings.service.js';

class TitlesQueryDto extends zodDto(libraryTitlesQuerySchema) {}
class CreateTitleDto extends zodDto(createLibraryTitleSchema) {}
class UpdateTitleDto extends zodDto(updateLibraryTitleSchema) {}
class AddCopiesDto extends zodDto(addLibraryCopiesSchema) {}
class CopyStateDto extends zodDto(libraryCopyStateSchema) {}
class LookupQueryDto extends zodDto(libraryLookupQuerySchema) {}
class LabelsQueryDto extends zodDto(libraryLabelsQuerySchema) {}
class MembersQueryDto extends zodDto(libraryMembersQuerySchema) {}
class IssueDto extends zodDto(issueLibraryLoanSchema) {}
class ReturnCopyDto extends zodDto(returnLibraryCopySchema) {}
class ReturnLoanDto extends zodDto(returnLibraryLoanSchema) {}
class RenewDto extends zodDto(renewLibraryLoanSchema) {}
class OverdueQueryDto extends zodDto(libraryOverdueQuerySchema) {}
class OverdueCsvQueryDto extends zodDto(
  libraryOverdueQuerySchema.extend({ locale: z.enum(['bn', 'en']).default('bn') }),
) {}
class ReportQueryDto extends zodDto(libraryReportQuerySchema) {}
class SettingsDto extends zodDto(librarySettingsSchema) {}
class AddKeeperDto extends zodDto(addLibraryKeeperSchema) {}
class CreateCategoryDto extends zodDto(createLibraryCategorySchema) {}
class UpdateCategoryDto extends zodDto(updateLibraryCategorySchema) {}
class OrderCategoriesDto extends zodDto(orderLibraryCategoriesSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * The library (phase 2 item 4, docs/library.md). Module LIBRARY (its own key since the owner's
 * decision of 20 Dec 2026); every staff role reaches the routes, and the services narrow them
 * (P2-4.2): the catalogue is every staff member's to read; lending, members, the overdue list,
 * labels and the home page are OWNER/ADMIN's and the keepers'; the settings, keepers, categories
 * and titles' details are OWNER/ADMIN's to change.
 */
@Controller('library')
@RequireModule('LIBRARY')
@Roles('OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF')
export class LibraryController {
  constructor(
    private readonly access: LibraryAccessService,
    private readonly catalogue: LibraryCatalogueService,
    private readonly loans: LibraryLoansService,
    private readonly members: LibraryMembersService,
    private readonly settings: LibrarySettingsService,
  ) {}

  /** What the signed-in person may do here (the screens hide what they may not). */
  @Get('access')
  async myAccess(): Promise<LibraryAccess> {
    const { manage, keeper, circulate } = await this.access.caller();
    return { manage, keeper, circulate };
  }

  @Get('summary')
  summary(): Promise<LibrarySummary> {
    return this.loans.summary();
  }

  @Get('most-borrowed')
  mostBorrowed(@Query() q: ReportQueryDto): Promise<LibraryMostBorrowed> {
    return this.loans.mostBorrowed(q);
  }

  // ─────────────────────────── The catalogue ───────────────────────────

  @Get('titles')
  titles(@Query() q: TitlesQueryDto): Promise<LibraryTitlesPage> {
    return this.catalogue.list(q);
  }

  @Post('titles')
  createTitle(@Body() dto: CreateTitleDto): Promise<LibraryTitleDetail> {
    return this.catalogue.create(dto);
  }

  @Get('titles/:id')
  title(@Id() id: string): Promise<LibraryTitleDetail> {
    return this.catalogue.detail(id);
  }

  @Patch('titles/:id')
  updateTitle(@Id() id: string, @Body() dto: UpdateTitleDto): Promise<LibraryTitleDetail> {
    return this.catalogue.update(id, dto);
  }

  @Post('titles/:id/copies')
  addCopies(@Id() id: string, @Body() dto: AddCopiesDto): Promise<LibraryTitleDetail> {
    return this.catalogue.addCopies(id, dto);
  }

  /** A scanned copy (declared before 'copies/:id/…'). */
  @Get('copies/lookup')
  lookup(@Query() q: LookupQueryDto): Promise<LibraryCopyLookup> {
    return this.catalogue.lookup(q.accessionNo);
  }

  @Post('copies/:id/state')
  @HttpCode(200)
  copyState(@Id() id: string, @Body() dto: CopyStateDto): Promise<LibraryTitleDetail> {
    return this.loans.setCopyState(id, dto);
  }

  @Get('labels')
  labels(@Query() q: LabelsQueryDto): Promise<LibraryLabel[]> {
    return this.catalogue.labels(q);
  }

  // ─────────────────────────── Members ───────────────────────────

  @Get('classes')
  classes(): Promise<LibraryClassOption[]> {
    return this.members.classes();
  }

  @Get('members')
  findMembers(@Query() q: MembersQueryDto): Promise<LibraryMemberHit[]> {
    return this.members.search(q);
  }

  @Get('members/students/:id')
  student(@Id() id: string): Promise<LibraryMemberDetail> {
    return this.members.detail('STUDENT', id);
  }

  @Get('members/staff/:userId')
  staff(@Id('userId') userId: string): Promise<LibraryMemberDetail> {
    return this.members.detail('STAFF', userId);
  }

  // ─────────────────────────── Lending ───────────────────────────

  @Post('loans')
  issue(@Body() dto: IssueDto): Promise<LibraryLoanResult> {
    return this.loans.issue(dto);
  }

  /** A scanned copy back (declared before 'loans/:id/…'). */
  @Post('loans/return')
  @HttpCode(200)
  returnCopy(@Body() dto: ReturnCopyDto): Promise<LibraryLoanResult> {
    return this.loans.returnByAccession(dto);
  }

  @Post('loans/:id/return')
  @HttpCode(200)
  returnLoan(@Id() id: string, @Body() dto: ReturnLoanDto): Promise<LibraryLoanResult> {
    return this.loans.returnLoan(id, dto);
  }

  @Post('loans/:id/renew')
  @HttpCode(200)
  renew(@Id() id: string, @Body() dto: RenewDto): Promise<LibraryLoanResult> {
    return this.loans.renew(id, dto);
  }

  @Get('overdue')
  overdue(@Query() q: OverdueQueryDto): Promise<LibraryOverdue> {
    return this.loans.overdue(q);
  }

  /**
   * The overdue list as CSV (UTF-8 with a BOM, ASCII digits): the oldest 5000 rows at most, with
   * `X-Rows-Truncated: true` when more are late.
   */
  @Get('overdue.csv')
  async overdueCsv(
    @Query() q: OverdueCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { text, truncated } = await this.loans.overdueCsv(q, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="library-overdue.csv"');
    res.setHeader('Cache-Control', 'no-store');
    if (truncated) res.setHeader('X-Rows-Truncated', 'true');
    return text;
  }

  // ─────────────────────────── Settings, keepers, categories ───────────────────────────

  @Get('settings')
  settingsView(): Promise<LibrarySettingsView> {
    return this.settings.view();
  }

  @Put('settings')
  @Roles('OWNER', 'ADMIN')
  saveSettings(@Body() dto: SettingsDto): Promise<LibrarySettingsView> {
    return this.settings.save(dto);
  }

  @Get('keepers')
  keepers(): Promise<LibraryKeeperView[]> {
    return this.settings.keepers();
  }

  @Get('keepers/candidates')
  @Roles('OWNER', 'ADMIN')
  candidates(): Promise<LibraryStaffOption[]> {
    return this.settings.candidates();
  }

  @Post('keepers')
  @Roles('OWNER', 'ADMIN')
  addKeeper(@Body() dto: AddKeeperDto): Promise<LibraryKeeperView[]> {
    return this.settings.addKeeper(dto.userId);
  }

  @Post('keepers/:userId/remove')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  removeKeeper(@Id('userId') userId: string): Promise<LibraryKeeperView[]> {
    return this.settings.removeKeeper(userId);
  }

  @Get('categories')
  categories(): Promise<LibraryCategoryView[]> {
    return this.settings.categories();
  }

  @Post('categories')
  @Roles('OWNER', 'ADMIN')
  createCategory(@Body() dto: CreateCategoryDto): Promise<LibraryCategoryView[]> {
    return this.settings.createCategory(dto);
  }

  /** Declared before 'categories/:id'. */
  @Put('categories/order')
  @Roles('OWNER', 'ADMIN')
  orderCategories(@Body() dto: OrderCategoriesDto): Promise<LibraryCategoryView[]> {
    return this.settings.orderCategories(dto.ids);
  }

  @Patch('categories/:id')
  @Roles('OWNER', 'ADMIN')
  updateCategory(@Id() id: string, @Body() dto: UpdateCategoryDto): Promise<LibraryCategoryView[]> {
    return this.settings.updateCategory(id, dto);
  }
}

@Module({
  controllers: [LibraryController],
  providers: [
    LibraryAccessService,
    LibrarySettingsService,
    LibraryMembersService,
    LibraryCatalogueService,
    LibraryLoansService,
  ],
})
export class LibraryModule {}
