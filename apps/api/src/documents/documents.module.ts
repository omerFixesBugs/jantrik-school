import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { ModuleKey } from '@jantrik/db';
import {
  createTemplateSchema,
  presetListQuerySchema,
  saveTemplateSchema,
  templateListQuerySchema,
  type DocumentPresetItem,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type DocumentTemplateVersionDetail,
  type DocumentTemplateVersionItem,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { TemplatesService } from './templates.service.js';

/**
 * The module every documents route belongs to (S3: documents sit under CORE). Sprint 2's
 * DOCUMENTS key (M0/M-3) is a change here only.
 */
export const DOCUMENTS_MODULE: ModuleKey = 'CORE';

class CreateTemplateDto extends zodDto(createTemplateSchema) {}
class SaveTemplateDto extends zodDto(saveTemplateSchema) {}
class TemplateListQueryDto extends zodDto(templateListQuerySchema) {}
class PresetListQueryDto extends zodDto(presetListQuerySchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/** Templates and presets (sprint 1 P8, docs/documents.md): OWNER and ADMIN only (P8-E). */
@Controller('documents')
@RequireModule(DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class DocumentTemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get('presets')
  presets(@Query() query: PresetListQueryDto): Promise<DocumentPresetItem[]> {
    return this.templates.presets(query.kind);
  }

  @Get('templates')
  list(@Query() query: TemplateListQueryDto): Promise<DocumentTemplateItem[]> {
    return this.templates.list(query);
  }

  @Post('templates')
  create(@Body() body: CreateTemplateDto): Promise<DocumentTemplateDetail> {
    return this.templates.create(body);
  }

  @Get('templates/:id')
  detail(@Id() id: string): Promise<DocumentTemplateDetail> {
    return this.templates.detail(id);
  }

  @Put('templates/:id')
  save(@Id() id: string, @Body() body: SaveTemplateDto): Promise<DocumentTemplateDetail> {
    return this.templates.save(id, body);
  }

  @Post('templates/:id/default')
  @HttpCode(200)
  makeDefault(@Id() id: string): Promise<DocumentTemplateDetail> {
    return this.templates.makeDefault(id);
  }

  @Post('templates/:id/archive')
  @HttpCode(200)
  archive(@Id() id: string): Promise<DocumentTemplateDetail> {
    return this.templates.archive(id);
  }

  @Post('templates/:id/restore')
  @HttpCode(200)
  restore(@Id() id: string): Promise<DocumentTemplateDetail> {
    return this.templates.restore(id);
  }

  @Get('templates/:id/versions')
  versions(@Id() id: string): Promise<DocumentTemplateVersionItem[]> {
    return this.templates.versions(id);
  }

  @Get('templates/:id/versions/:version')
  version(
    @Id() id: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<DocumentTemplateVersionDetail> {
    return this.templates.version(id, version);
  }
}

/** Documents: templates, presets, print data (sprint 1 P8). */
@Module({
  controllers: [DocumentTemplatesController],
  providers: [TemplatesService],
  exports: [TemplatesService],
})
export class DocumentsModule {}
