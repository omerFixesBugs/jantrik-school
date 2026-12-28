import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  marksheetIssueSchema,
  type DocumentTemplateItem,
  type MarksheetIssueResult,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { MarksheetIssueService } from './marksheet-issue.service.js';

class MarksheetIssueDto extends zodDto(marksheetIssueSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * Issuing a published class's marksheets (sprint 1 P9b, Task 14): an exam's route, served by the
 * documents module, which issues through the register. OWNER and ADMIN (P9-B). Module EXAMS only
 * (the owner's decision of 28 Dec 2026, MK-1): a marksheet is the exam's paper, not a document the
 * DOCUMENTS module sells. Editing the designs and the register's list, revoke and reissue stay
 * DOCUMENTS (MK-5).
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class MarksheetsController {
  constructor(private readonly marksheets: MarksheetIssueService) {}

  /**
   * The designs a marksheet may print with (MK-2), read only: the live MARKSHEET templates on A4
   * portrait, the default first. Two segments, as `GET /exams/:id` (the exams module registers its
   * routes first) would take `/exams/marksheet-designs` for an exam's id.
   */
  @Get('marksheets/designs')
  designs(): Promise<DocumentTemplateItem[]> {
    return this.marksheets.designs();
  }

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
