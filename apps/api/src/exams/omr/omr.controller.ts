import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  omrConfirmSchema,
  omrKeysFromPaperSchema,
  omrPreviewSchema,
  omrPrintQuerySchema,
  omrRescoreSchema,
  omrResultsQuerySchema,
  saveOmrKeySchema,
  type OmrConfirmResult,
  type OmrCsvPreview,
  type OmrPrintView,
  type OmrRescoreResult,
  type OmrResultsView,
  type OmrSubjectView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../../common/decorators.js';
import { zodDto } from '../../common/zod.js';
import { OmrService } from './omr.service.js';

class SaveOmrKeyDto extends zodDto(saveOmrKeySchema) {}
class OmrKeysFromPaperDto extends zodDto(omrKeysFromPaperSchema) {}
class OmrResultsQueryDto extends zodDto(omrResultsQuerySchema) {}
class OmrPreviewDto extends zodDto(omrPreviewSchema) {}
class OmrConfirmDto extends zodDto(omrConfirmSchema) {}
class OmrPrintQueryDto extends zodDto(omrPrintQuerySchema) {}
class OmrRescoreDto extends zodDto(omrRescoreSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const OMR = ':id/subjects/:examSubjectId/omr';

/**
 * OMR sheets (exam tools part 3a, docs/exams.md → OMR sheets): answer keys per MCQ part and set,
 * results typed or from a CSV into the MCQ part of the marks sheet, and the sheets' print. Staff
 * only: the roles refuse a guardian or a student; the service narrows a teacher to the subject's
 * sections they mark (ET-3a.5).
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class OmrController {
  constructor(private readonly omr: OmrService) {}

  @Get(OMR)
  overview(@Id() id: string, @Id('examSubjectId') examSubjectId: string): Promise<OmrSubjectView> {
    return this.omr.overview(id, examSubjectId);
  }

  @Put(`${OMR}/keys`)
  saveKey(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: SaveOmrKeyDto,
  ): Promise<OmrSubjectView> {
    return this.omr.saveKey(id, examSubjectId, dto);
  }

  @Post(`${OMR}/keys/from-paper`)
  @HttpCode(200)
  keysFromPaper(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: OmrKeysFromPaperDto,
  ): Promise<OmrSubjectView> {
    return this.omr.keysFromPaper(id, examSubjectId, dto);
  }

  @Post(`${OMR}/keys/rescore`)
  @HttpCode(200)
  rescore(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: OmrRescoreDto,
  ): Promise<OmrRescoreResult> {
    return this.omr.rescore(id, examSubjectId, dto);
  }

  @Get(`${OMR}/results`)
  results(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Query() query: OmrResultsQueryDto,
  ): Promise<OmrResultsView> {
    return this.omr.results(id, examSubjectId, query.sectionId, query.part);
  }

  @Post(`${OMR}/results/preview`)
  @HttpCode(200)
  preview(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: OmrPreviewDto,
  ): Promise<OmrCsvPreview> {
    return this.omr.preview(id, examSubjectId, dto);
  }

  @Post(`${OMR}/results/confirm`)
  @HttpCode(200)
  confirm(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: OmrConfirmDto,
  ): Promise<OmrConfirmResult> {
    return this.omr.confirm(id, examSubjectId, dto);
  }

  @Get(`${OMR}/print`)
  print(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Query() query: OmrPrintQueryDto,
  ): Promise<OmrPrintView> {
    return this.omr.print(id, examSubjectId, query.sectionId);
  }
}
