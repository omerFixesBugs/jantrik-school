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
  Res,
} from '@nestjs/common';
import {
  createTemplateSchema,
  documentPhotosSchema,
  idCardPrintSchema,
  presetListQuerySchema,
  previewDataQuerySchema,
  saveTemplateSchema,
  templateListQuerySchema,
  versionListQuerySchema,
  type DocumentData,
  type IdCardPrintData,
  type DocumentPresetItem,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type DocumentTemplateVersionDetail,
  type DocumentTemplateVersionPage,
} from '@jantrik/shared';
import type { Response } from 'express';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { ExamsModule } from '../exams/exams.module.js';
import { FeesModule } from '../fees/fees.module.js';
import { InstituteProfileModule } from '../institute/institute-profile.module.js';
import { StudentsModule } from '../students/students.module.js';
import { DocumentDataModule } from './document-data.module.js';
import { DocumentDataService } from './document-data.service.js';
import { documentCodesProvider } from './document-codes.js';
import { DOCUMENTS_MODULE } from './documents.constants.js';
import { IdCardIssueService } from './id-card-issue.service.js';
import { IssuedDocumentsService } from './issued-documents.service.js';
import { LeavingPapersController } from './leaving.controller.js';
import {
  ChildDocumentRequestsController,
  DocumentRequestsController,
} from './document-requests.controller.js';
import { DocumentRequestsService } from './document-requests.service.js';
import { MarksheetIssueService } from './marksheet-issue.service.js';
import { MarksheetsController } from './marksheets.controller.js';
import { DocumentVerifyController } from './public/verify.controller.js';
import { DocumentVerifyService } from './public/verify.service.js';
import { DocumentRegisterController } from './register.controller.js';
import { IdCardsService } from './id-cards.service.js';
import { DocumentPhotos } from './photos.js';
import { TcService } from './tc.service.js';
import { TemplatesService } from './templates.service.js';
import { TestimonialService } from './testimonial.service.js';

export { DOCUMENTS_MODULE } from './documents.constants.js';

class CreateTemplateDto extends zodDto(createTemplateSchema) {}
class SaveTemplateDto extends zodDto(saveTemplateSchema) {}
class TemplateListQueryDto extends zodDto(templateListQuerySchema) {}
class PresetListQueryDto extends zodDto(presetListQuerySchema) {}
class PreviewDataQueryDto extends zodDto(previewDataQuerySchema) {}
class IdCardPrintDto extends zodDto(idCardPrintSchema) {}
class DocumentPhotosDto extends zodDto(documentPhotosSchema) {}
class VersionListQueryDto extends zodDto(versionListQuerySchema) {}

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
  versions(
    @Id() id: string,
    @Query() query: VersionListQueryDto,
  ): Promise<DocumentTemplateVersionPage> {
    return this.templates.versions(id, query);
  }

  @Get('templates/:id/versions/:version')
  version(
    @Id() id: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<DocumentTemplateVersionDetail> {
    return this.templates.version(id, version);
  }
}

/** Print data and photos for documents (sprint 1 P8): OWNER and ADMIN only (P8-E). */
@Controller('documents')
@RequireModule(DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class DocumentPrintController {
  constructor(
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly idCards: IdCardsService,
    private readonly photos: DocumentPhotos,
  ) {}

  /** One student's values for a kind (the designer's live preview). */
  @Get('preview-data')
  async previewData(@Query() query: PreviewDataQueryDto): Promise<DocumentData> {
    await this.templates.requireKind(query.kind);
    return this.data.preview(query.kind, query.studentId);
  }

  @Post('id-cards/print-data')
  @HttpCode(200)
  printData(@Body() body: IdCardPrintDto): Promise<IdCardPrintData> {
    return this.idCards.printData(body);
  }

  /**
   * multipart/form-data: one part per student with a photo, named by the student's id. Module CORE
   * (SS-2a.6): exams' printed papers (admit cards, report cards) load their photos here too.
   */
  @Post('photos')
  @RequireModule('CORE')
  @HttpCode(200)
  async photoBatch(@Body() body: DocumentPhotosDto, @Res() res: Response): Promise<void> {
    const answer = await this.photos.batch(body.studentIds);
    res.setHeader('Content-Type', answer.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(answer.body);
  }
}

/**
 * Documents: templates, presets, print data (sprint 1 P8); the register and verification (P9a);
 * transfer certificates, testimonials and issued marksheets (P9b: leaving through StudentsModule,
 * dues through FeesModule, published exams and report cards through ExamsModule, each module's own
 * exported service).
 */
@Module({
  imports: [InstituteProfileModule, DocumentDataModule, StudentsModule, FeesModule, ExamsModule],
  controllers: [
    DocumentTemplatesController,
    DocumentPrintController,
    DocumentRegisterController,
    DocumentVerifyController,
    LeavingPapersController,
    DocumentRequestsController,
    ChildDocumentRequestsController,
    MarksheetsController,
  ],
  providers: [
    TemplatesService,
    IdCardsService,
    DocumentPhotos,
    documentCodesProvider,
    IssuedDocumentsService,
    IdCardIssueService,
    DocumentVerifyService,
    TcService,
    TestimonialService,
    DocumentRequestsService,
    MarksheetIssueService,
  ],
  exports: [TemplatesService, DocumentDataModule, IssuedDocumentsService],
})
export class DocumentsModule {}
