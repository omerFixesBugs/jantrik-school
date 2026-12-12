import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  tcCheckQuerySchema,
  tcIssueSchema,
  tcReissueSchema,
  testimonialBatchSchema,
  testimonialIssueSchema,
  testimonialReissueSchema,
  type IssuedDocumentPrint,
  type TcCheck,
  type TestimonialBatchResult,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { DOCUMENTS_MODULE } from './documents.constants.js';
import { TcService } from './tc.service.js';
import { TestimonialService } from './testimonial.service.js';

class TcCheckQueryDto extends zodDto(tcCheckQuerySchema) {}
class TcIssueDto extends zodDto(tcIssueSchema) {}
class TcReissueDto extends zodDto(tcReissueSchema) {}
class TestimonialIssueDto extends zodDto(testimonialIssueSchema) {}
class TestimonialReissueDto extends zodDto(testimonialReissueSchema) {}
class TestimonialBatchDto extends zodDto(testimonialBatchSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * Transfer certificates and testimonials (sprint 1 P9b, docs/documents.md): issued through the
 * register with a serial and the verification QR; OWNER and ADMIN only (decision P9-B). Each
 * answer is the paper to print at once (the issue is its first print).
 */
@Controller('documents')
@RequireModule(DOCUMENTS_MODULE)
@Roles('OWNER', 'ADMIN')
export class LeavingPapersController {
  constructor(
    private readonly tc: TcService,
    private readonly testimonials: TestimonialService,
  ) {}

  @Get('tc/check')
  check(@Query() query: TcCheckQueryDto): Promise<TcCheck> {
    return this.tc.check(query.studentId);
  }

  @Post('tc')
  issueTc(@Body() body: TcIssueDto): Promise<IssuedDocumentPrint> {
    return this.tc.issue(body);
  }

  @Post('tc/:id/reissue')
  @HttpCode(200)
  reissueTc(@Id() id: string, @Body() body: TcReissueDto): Promise<IssuedDocumentPrint> {
    return this.tc.reissue(id, body);
  }

  @Post('testimonials')
  issueTestimonial(@Body() body: TestimonialIssueDto): Promise<IssuedDocumentPrint> {
    return this.testimonials.issue(body);
  }

  /** Many students at once (workload item 3): the issued papers, the ones left out and why. */
  @Post('testimonials/batch')
  @HttpCode(200)
  issueTestimonials(@Body() body: TestimonialBatchDto): Promise<TestimonialBatchResult> {
    return this.testimonials.issueBatch(body);
  }

  @Post('testimonials/:id/reissue')
  @HttpCode(200)
  reissueTestimonial(
    @Id() id: string,
    @Body() body: TestimonialReissueDto,
  ): Promise<IssuedDocumentPrint> {
    return this.testimonials.reissue(id, body);
  }
}
