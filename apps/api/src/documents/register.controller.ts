import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  idCardIssueSchema,
  issuedRegisterQuerySchema,
  reissueDocumentSchema,
  revokeDocumentSchema,
  type IdCardIssueResult,
  type IssuedDocumentDetail,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DOCUMENTS_MODULE } from './documents.constants.js';
import { IdCardIssueService } from './id-card-issue.service.js';
import { IssuedDocumentsService } from './issued-documents.service.js';

class RegisterQueryDto extends zodDto(issuedRegisterQuerySchema) {}
class RevokeDto extends zodDto(revokeDocumentSchema) {}
class ReissueDto extends zodDto(reissueDocumentSchema) {}
class IdCardIssueDto extends zodDto(idCardIssueSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * The issued documents register (sprint 1 P9a, docs/documents.md → The register): OWNER and ADMIN
 * only (decision P9-B).
 */
@Controller('documents')
@RequireModule(DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class DocumentRegisterController {
  constructor(
    private readonly issued: IssuedDocumentsService,
    private readonly idCards: IdCardIssueService,
  ) {}

  @Get('issued')
  list(@Query() query: RegisterQueryDto): Promise<IssuedDocumentPage> {
    return this.issued.list(query);
  }

  @Get('issued/:id')
  detail(@Id() id: string): Promise<IssuedDocumentDetail> {
    return this.issued.detail(id);
  }

  @Post('issued/:id/print')
  @HttpCode(200)
  print(@Id() id: string): Promise<IssuedDocumentPrint> {
    return this.issued.print(id);
  }

  @Post('issued/:id/revoke')
  @HttpCode(200)
  revoke(@Id() id: string, @Body() body: RevokeDto): Promise<IssuedDocumentDetail> {
    return this.issued.revoke(id, body);
  }

  /** ID cards here (P9a); TCs and testimonials through their own routes (P9b). */
  @Post('issued/:id/reissue')
  @HttpCode(200)
  reissue(@Id() id: string, @Body() body: ReissueDto): Promise<IssuedDocumentDetail> {
    return this.idCards.reissue(id, body);
  }

  @Post('id-cards/issue')
  @HttpCode(200)
  issueIdCards(@Body() body: IdCardIssueDto): Promise<IdCardIssueResult> {
    return this.idCards.issue(body);
  }
}
