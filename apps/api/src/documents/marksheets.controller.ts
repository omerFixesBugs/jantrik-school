import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { marksheetIssueSchema, type MarksheetIssueResult } from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DOCUMENTS_MODULE } from './documents.constants.js';
import { MarksheetIssueService } from './marksheet-issue.service.js';

class MarksheetIssueDto extends zodDto(marksheetIssueSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * Issuing a published class's marksheets (sprint 1 P9b, Task 14): an exam's route (module EXAMS),
 * served by the documents module, which issues through the register. OWNER and ADMIN (P9-B).
 * DOCUMENTS too (self-serve 2a, SS-2a.6): a marksheet's design, serial and QR are the register's.
 */
@Controller('exams')
@RequireModule('EXAMS', DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class MarksheetsController {
  constructor(private readonly marksheets: MarksheetIssueService) {}

  @Post(':id/classes/:examClassId/marksheets')
  @HttpCode(200)
  issue(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() body: MarksheetIssueDto,
  ): Promise<MarksheetIssueResult> {
    return this.marksheets.issue(id, examClassId, body);
  }
}
