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
  addAssetLogSchema,
  assetListQuerySchema,
  assetSettingsSchema,
  closeAssetProblemSchema,
  createAssetListNameSchema,
  createAssetSchema,
  orderAssetListSchema,
  updateAssetListNameSchema,
  updateAssetSchema,
  type AssetAccess,
  type AssetCreated,
  type AssetDetail,
  type AssetLabels,
  type AssetList,
  type AssetListNameView,
  type AssetProblems,
  type AssetServiceDue,
  type AssetSettingsView,
  type AssetStaffOption,
  type AssetSummary,
  type AssetTagLookup,
} from '@jantrik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { AssetsAccessService } from './assets-access.service.js';
import { AssetsListsService, type AssetListKind } from './assets-lists.service.js';
import { AssetsLogService } from './assets-log.service.js';
import { AssetsService } from './assets.service.js';

class ListQueryDto extends zodDto(assetListQuerySchema) {}
class CsvQueryDto extends zodDto(
  assetListQuerySchema.extend({ locale: z.enum(['bn', 'en']).default('bn') }),
) {}
class CreateAssetDto extends zodDto(createAssetSchema) {}
class UpdateAssetDto extends zodDto(updateAssetSchema) {}
class AddLogDto extends zodDto(addAssetLogSchema) {}
class CloseProblemDto extends zodDto(closeAssetProblemSchema) {}
class SettingsDto extends zodDto(assetSettingsSchema) {}
class CreateNameDto extends zodDto(createAssetListNameSchema) {}
class UpdateNameDto extends zodDto(updateAssetListNameSchema) {}
class OrderDto extends zodDto(orderAssetListSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * The asset register (phase 2 item 6, docs/assets.md). Module ASSETS (its own key since the
 * owner's decision of 20 Dec 2026); every staff role reaches the routes, and the services narrow
 * them (P2-6.2): every staff member finds and views assets and adds a note or a problem;
 * OWNER/ADMIN add and edit assets, write the other log entries, close problems, print labels, take
 * the CSV and keep the prefix, categories and locations.
 */
@Controller('assets')
@RequireModule('ASSETS')
@Roles('OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF')
export class AssetsController {
  constructor(
    private readonly access: AssetsAccessService,
    private readonly assets: AssetsService,
    private readonly log: AssetsLogService,
    private readonly lists: AssetsListsService,
  ) {}

  // Static paths first: each is declared before ':id'.

  /** What the signed-in person may do here (the screens hide what they may not). */
  @Get('access')
  async myAccess(): Promise<AssetAccess> {
    const { manage } = await this.access.caller();
    return { manage, today: await this.access.today() };
  }

  @Get()
  list(@Query() q: ListQueryDto): Promise<AssetList> {
    return this.assets.list(q);
  }

  @Post()
  create(@Body() dto: CreateAssetDto): Promise<AssetCreated> {
    return this.assets.create(dto);
  }

  @Get('summary')
  summary(): Promise<AssetSummary> {
    return this.assets.summary();
  }

  @Get('service-due')
  serviceDue(): Promise<AssetServiceDue> {
    return this.assets.serviceDue();
  }

  @Get('problems')
  problems(): Promise<AssetProblems> {
    return this.log.problems();
  }

  @Post('problems/:entryId/close')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  closeProblem(@Id('entryId') entryId: string, @Body() dto: CloseProblemDto): Promise<AssetDetail> {
    return this.log.close(entryId, dto);
  }

  @Get('labels')
  labels(@Query() q: ListQueryDto): Promise<AssetLabels> {
    return this.assets.labels(q);
  }

  /**
   * The list as CSV (UTF-8 with a BOM, ASCII digits, formula-safe): at most 5000 rows, with
   * `X-Rows-Truncated: true` when more matched.
   */
  @Get('export.csv')
  async csv(@Query() q: CsvQueryDto, @Res({ passthrough: true }) res: Response): Promise<string> {
    const { text, truncated } = await this.assets.csv(q, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="assets.csv"');
    res.setHeader('Cache-Control', 'no-store');
    if (truncated) res.setHeader('X-Rows-Truncated', 'true');
    return text;
  }

  @Get('settings')
  settings(): Promise<AssetSettingsView> {
    return this.lists.settings();
  }

  @Put('settings')
  @Roles('OWNER', 'ADMIN')
  saveSettings(@Body() dto: SettingsDto): Promise<AssetSettingsView> {
    return this.lists.saveSettings(dto);
  }

  @Get('custodians')
  custodians(): Promise<AssetStaffOption[]> {
    return this.lists.custodians();
  }

  /** A scanned label's tag (the QR's `/assets/tag/<code>`), in the signed-in institute. */
  @Get('tag/:code')
  byTag(@Param('code') code: string): Promise<AssetTagLookup> {
    return this.assets.byTag(code);
  }

  // ─────────────────────────── Categories and locations ───────────────────────────

  @Get('categories')
  categories(): Promise<AssetListNameView[]> {
    return this.lists.list('category');
  }

  @Post('categories')
  @Roles('OWNER', 'ADMIN')
  createCategory(@Body() dto: CreateNameDto): Promise<AssetListNameView[]> {
    return this.lists.create('category', dto);
  }

  @Put('categories/order')
  @Roles('OWNER', 'ADMIN')
  orderCategories(@Body() dto: OrderDto): Promise<AssetListNameView[]> {
    return this.lists.order('category', dto.ids);
  }

  @Patch('categories/:id')
  @Roles('OWNER', 'ADMIN')
  updateCategory(@Id() id: string, @Body() dto: UpdateNameDto): Promise<AssetListNameView[]> {
    return this.lists.update('category', id, dto);
  }

  @Get('locations')
  locations(): Promise<AssetListNameView[]> {
    return this.lists.list('location');
  }

  @Post('locations')
  @Roles('OWNER', 'ADMIN')
  createLocation(@Body() dto: CreateNameDto): Promise<AssetListNameView[]> {
    return this.lists.create('location', dto);
  }

  @Put('locations/order')
  @Roles('OWNER', 'ADMIN')
  orderLocations(@Body() dto: OrderDto): Promise<AssetListNameView[]> {
    return this.lists.order('location', dto.ids);
  }

  @Patch('locations/:id')
  @Roles('OWNER', 'ADMIN')
  updateLocation(@Id() id: string, @Body() dto: UpdateNameDto): Promise<AssetListNameView[]> {
    return this.lists.update('location' satisfies AssetListKind, id, dto);
  }

  // ─────────────────────────── One asset ───────────────────────────

  @Get(':id')
  detail(@Id() id: string): Promise<AssetDetail> {
    return this.assets.detail(id);
  }

  @Patch(':id')
  @Roles('OWNER', 'ADMIN')
  update(@Id() id: string, @Body() dto: UpdateAssetDto): Promise<AssetDetail> {
    return this.assets.update(id, dto);
  }

  @Post(':id/log')
  addLog(@Id() id: string, @Body() dto: AddLogDto): Promise<AssetDetail> {
    return this.log.add(id, dto);
  }
}

@Module({
  controllers: [AssetsController],
  providers: [AssetsAccessService, AssetsListsService, AssetsService, AssetsLogService],
})
export class AssetsModule {}
