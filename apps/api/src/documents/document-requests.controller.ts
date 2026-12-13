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
  createDocumentRequestSchema,
  documentRequestFeesSchema,
  documentRequestsQuerySchema,
  rejectDocumentRequestSchema,
  type DocumentRequestFeesView,
  type DocumentRequestsResponse,
  type DocumentRequestView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DocumentRequestsService } from './document-requests.service.js';
import { DOCUMENTS_MODULE } from './documents.constants.js';

class CreateDocumentRequestDto extends zodDto(createDocumentRequestSchema) {}
class RejectDocumentRequestDto extends zodDto(rejectDocumentRequestSchema) {}
class DocumentRequestsQueryDto extends zodDto(documentRequestsQuerySchema) {}
class DocumentRequestFeesDto extends zodDto(documentRequestFeesSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/** The office's side of TC and testimonial requests (workload item 2, DR-A): OWNER and ADMIN. */
@Controller('documents/requests')
@RequireModule(DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class DocumentRequestsController {
  constructor(private readonly requests: DocumentRequestsService) {}

  @Get()
  list(@Query() query: DocumentRequestsQueryDto): Promise<DocumentRequestsResponse> {
    return this.requests.list(query.status);
  }

  /** Each kind's fee and the heads it may use (DR-B). Before ':id', which would take "fees". */
  @Get('fees')
  fees(): Promise<DocumentRequestFeesView> {
    return this.requests.fees();
  }

  @Put('fees')
  setFees(@Body() body: DocumentRequestFeesDto): Promise<DocumentRequestFeesView> {
    return this.requests.setFees(body);
  }

  @Get(':id')
  one(@Id() id: string): Promise<DocumentRequestView> {
    return this.requests.one(id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Id() id: string): Promise<DocumentRequestView> {
    return this.requests.approve(id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Id() id: string, @Body() body: RejectDocumentRequestDto): Promise<DocumentRequestView> {
    return this.requests.reject(id, body.reason);
  }
}

/** A guardian's own child's requests (404 for anyone else's; DR-1). */
@Controller('me/children')
@RequireModule(DOCUMENTS_MODULE)
@Roles('GUARDIAN')
export class ChildDocumentRequestsController {
  constructor(private readonly requests: DocumentRequestsService) {}

  @Get(':id/document-requests')
  list(@Id() id: string): Promise<DocumentRequestsResponse> {
    return this.requests.childList(id);
  }

  @Post(':id/document-requests')
  create(@Id() id: string, @Body() body: CreateDocumentRequestDto): Promise<DocumentRequestView> {
    return this.requests.create(id, body);
  }

  @Post(':id/document-requests/:requestId/cancel')
  @HttpCode(200)
  cancel(
    @Id() id: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ): Promise<DocumentRequestView> {
    return this.requests.cancel(id, requestId);
  }
}
