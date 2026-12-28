import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  admissionLeadContactSchema,
  admissionLeadFollowUpsQuerySchema,
  admissionLeadProgressSchema,
  admissionLeadReportQuerySchema,
  admissionLeadsQuerySchema,
  createAdmissionLeadSchema,
  createAdmissionLeadSourceSchema,
  orderAdmissionLeadSourcesSchema,
  staffAdmissionApplicationSchema,
  updateAdmissionLeadSchema,
  updateAdmissionLeadSourceSchema,
  type AdmissionLeadConverted,
  type AdmissionLeadCounselor,
  type AdmissionLeadDetail,
  type AdmissionLeadFollowUps,
  type AdmissionLeadReport,
  type AdmissionLeadSourceView,
  type AdmissionLeadsPage,
} from '@jantrik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequireModule, Roles } from '../../common/decorators.js';
import { zodDto } from '../../common/zod.js';
import { AdmissionLeadSourcesService } from './lead-sources.service.js';
import { AdmissionLeadsService } from './leads.service.js';

class LeadsQueryDto extends zodDto(admissionLeadsQuerySchema) {}
class LeadsCsvQueryDto extends zodDto(
  admissionLeadsQuerySchema.extend({ locale: z.enum(['bn', 'en']).default('bn') }),
) {}
class FollowUpsQueryDto extends zodDto(admissionLeadFollowUpsQuerySchema) {}
class ReportQueryDto extends zodDto(admissionLeadReportQuerySchema) {}
class CreateLeadDto extends zodDto(createAdmissionLeadSchema) {}
class UpdateLeadDto extends zodDto(updateAdmissionLeadSchema) {}
class ContactDto extends zodDto(admissionLeadContactSchema) {}
class ProgressDto extends zodDto(admissionLeadProgressSchema) {}
class ConvertDto extends zodDto(staffAdmissionApplicationSchema) {}
class CreateSourceDto extends zodDto(createAdmissionLeadSourceSchema) {}
class UpdateSourceDto extends zodDto(updateAdmissionLeadSourceSchema) {}
class OrderSourcesDto extends zodDto(orderAdmissionLeadSourcesSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * The admission CRM (phase 2 item 3, docs/admission.md → Leads). Every staff role reaches the
 * reading and follow-up routes; the service narrows anyone but OWNER/ADMIN to the leads assigned
 * to them (another's is 404, P2-3.8). Making, editing, assigning, converting, the CSV and the report
 * are OWNER/ADMIN's. Module ADMISSION_CRM (its own key since the owner's decision of 20 Dec 2026),
 * and ADMISSION too (self-serve 2a, SS-2a.6): its forms read admission's classes and cycles, and
 * converting makes an application.
 */
@Controller('admission/leads')
@RequireModule('ADMISSION_CRM', 'ADMISSION')
@Roles('OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF')
export class AdmissionLeadsController {
  constructor(private readonly leads: AdmissionLeadsService) {}

  @Get()
  list(@Query() q: LeadsQueryDto): Promise<AdmissionLeadsPage> {
    return this.leads.list(q);
  }

  /** Today's and overdue follow-ups (declared before ':id'). */
  @Get('follow-ups')
  followUps(@Query() q: FollowUpsQueryDto): Promise<AdmissionLeadFollowUps> {
    return this.leads.followUps(q);
  }

  @Get('counselors')
  @Roles('OWNER', 'ADMIN')
  counselors(): Promise<AdmissionLeadCounselor[]> {
    return this.leads.counselors();
  }

  @Get('report')
  @Roles('OWNER', 'ADMIN')
  report(@Query() q: ReportQueryDto): Promise<AdmissionLeadReport> {
    return this.leads.report(q);
  }

  /**
   * The same filter as CSV (UTF-8 with a BOM, ASCII digits, the stage by name): the oldest 10 000
   * rows at most, with `X-Rows-Truncated: true` when the filter matched more.
   */
  @Get('export.csv')
  @Roles('OWNER', 'ADMIN')
  async csv(
    @Query() q: LeadsCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { text, truncated } = await this.leads.csv(q, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="admission-leads.csv"');
    res.setHeader('Cache-Control', 'no-store');
    if (truncated) res.setHeader('X-Rows-Truncated', 'true');
    return text;
  }

  @Post()
  @Roles('OWNER', 'ADMIN')
  create(@Body() dto: CreateLeadDto): Promise<AdmissionLeadDetail> {
    return this.leads.create(dto);
  }

  @Get(':id')
  detail(@Id() id: string): Promise<AdmissionLeadDetail> {
    return this.leads.detail(id);
  }

  @Patch(':id')
  @Roles('OWNER', 'ADMIN')
  update(@Id() id: string, @Body() dto: UpdateLeadDto): Promise<AdmissionLeadDetail> {
    return this.leads.update(id, dto);
  }

  @Post(':id/contacts')
  addContact(@Id() id: string, @Body() dto: ContactDto): Promise<AdmissionLeadDetail> {
    return this.leads.addContact(id, dto);
  }

  @Post(':id/progress')
  @HttpCode(200)
  progress(@Id() id: string, @Body() dto: ProgressDto): Promise<AdmissionLeadDetail> {
    return this.leads.progress(id, dto);
  }

  /** The walk-in application's body (POST /admission/applications), pre-filled from the lead. */
  @Post(':id/convert')
  @Roles('OWNER', 'ADMIN')
  convert(@Id() id: string, @Body() dto: ConvertDto): Promise<AdmissionLeadConverted> {
    return this.leads.convert(id, dto);
  }
}

/**
 * Where leads come from (P2-3.2): every staff role reads the list; OWNER/ADMIN keep it. The CRM's
 * modules, as the leads.
 */
@Controller('admission/lead-sources')
@RequireModule('ADMISSION_CRM', 'ADMISSION')
@Roles('OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF')
export class AdmissionLeadSourcesController {
  constructor(private readonly sources: AdmissionLeadSourcesService) {}

  @Get()
  list(): Promise<AdmissionLeadSourceView[]> {
    return this.sources.list();
  }

  @Post()
  @Roles('OWNER', 'ADMIN')
  create(@Body() dto: CreateSourceDto): Promise<AdmissionLeadSourceView[]> {
    return this.sources.create(dto);
  }

  /** Every source once, in the new order (declared before ':id'). */
  @Put('order')
  @Roles('OWNER', 'ADMIN')
  order(@Body() dto: OrderSourcesDto): Promise<AdmissionLeadSourceView[]> {
    return this.sources.order(dto.ids);
  }

  @Patch(':id')
  @Roles('OWNER', 'ADMIN')
  update(@Id() id: string, @Body() dto: UpdateSourceDto): Promise<AdmissionLeadSourceView[]> {
    return this.sources.update(id, dto);
  }
}
