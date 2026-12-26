import { BullModule } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Delete,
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
import type { Response } from 'express';
import {
  admitCardsQuerySchema,
  addInvigilationSchema,
  addRemarkSnippetSchema,
  allocateSeatsSchema,
  schemePreviewSchema,
  correctMarksSchema,
  sendResultSmsSchema,
  type ChildResultItem,
  type ExamsSummary,
  type FallingMarksReport,
  type ResultSmsPreview,
  type ResultSmsRun,
  type ResultSmsStatus,
  publishResultsSchema,
  remarksQuerySchema,
  reportCardsQuerySchema,
  saveRemarksSchema,
  resultsSummaryQuerySchema,
  tabulationQuerySchema,
  unpublishResultsSchema,
  setAssessmentTermSchema,
  type PublishCheck,
  type RemarksView,
  type ReportCards,
  type ExamResultsSummary,
  type Tabulation,
  markSheetQuerySchema,
  returnMarkSheetSchema,
  saveMarkSheetSchema,
  unlockMarkSheetSchema,
  type ExamSheetsGrid,
  type LockAllResult,
  type MarkSheetHistoryEntry,
  type MarkSheetView,
  type MySheet,
  type SaveMarkSheetResult,
  createExamSchema,
  examCandidatesQuerySchema,
  examClassSubjectsSchema,
  examClassesSchema,
  examSubjectSetupSchema,
  examsQuerySchema,
  generateInvigilationSchema,
  swapInvigilationSchema,
  syncCandidatesSchema,
  updateExamSchema,
  updateInvigilationSchema,
  orderRemarkSnippetsSchema,
  updateRemarkSnippetSchema,
  type AdmitCards,
  type CandidateSyncResult,
  type ExamCandidateView,
  type ExamDetail,
  type ExamListItem,
  type ExamSubjectView,
  type InvigilationRoster,
  type MyInvigilationDuty,
  type RemarkBank,
  type SchemePreview,
  type SeatPlan,
  examRoomSchema,
  examSetupSubjectsQuerySchema,
  gradingRulesSchema,
  sectionSubjectTeachersSchema,
  subjectChoicesSchema,
  subjectMarksSchema,
  type ExamRoomView,
  type ExamSetupSubjects,
  type ExamStaffMember,
  type GradingSchemeView,
  type LoadTemplateMarksResult,
  type SectionSubjectTeachersView,
  type SubjectChoicesView,
  type SubjectMarksView,
} from '@jantrik/shared';
import { AssessmentModule } from '../assessment/assessment.module.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { DocumentDataModule } from '../documents/document-data.module.js';
import { StaffLeaveModule } from '../staff-leave/staff-leave.module.js';
import { StudentsModule } from '../students/students.module.js';
import { zodDto } from '../common/zod.js';
import { ExamAccessService } from './exam-access.service.js';
import { ExamRosterService } from './marks/exam-roster.service.js';
import { MarkSheetService } from './marks/mark-sheet.service.js';
import { ChildResultsService } from './guardian/child-results.service.js';
import { ExamResultsService } from './results/exam-results.service.js';
import { ExamResultsReader } from './results/exam-results-reader.js';
import { ExamDocumentsReader } from './exam-documents-reader.js';
import { SubjectChoicesModule } from './setup/subject-choices-copier.js';
import { ExamSummaryService } from './results/exam-summary.service.js';
import { ExamAttentionService } from './results/exam-attention.service.js';
import { ResultSmsProcessor } from './results/result-sms.processor.js';
import { EXAMS_QUEUE, ResultSmsService } from './results/result-sms.service.js';
import { ExamInvigilationService } from './invigilation/exam-invigilation.service.js';
import { QuestionBankController } from './question-bank/question-bank.controller.js';
import { QuestionBankService } from './question-bank/question-bank.service.js';
import { QuestionBinAdapter } from './question-bank/question-bin.adapter.js';
import { PaperBinAdapter } from './question-papers/paper-bin.adapter.js';
import { RecycleBinModule } from '../recycle-bin/recycle-bin.module.js';
import { QuestionPapersController } from './question-papers/question-papers.controller.js';
import { QuestionPapersService } from './question-papers/question-papers.service.js';
import { OmrController } from './omr/omr.controller.js';
import { OmrService } from './omr/omr.service.js';
import { RemarkBankService } from './remark-bank/remark-bank.service.js';
import { ExamRoutineController } from './routine/exam-routine.controller.js';
import { ExamRoutineService } from './routine/exam-routine.service.js';
import { SeatPlanService } from './seats/seat-plan.service.js';
import { ExamSetupService } from './setup/exam-setup.service.js';
import { ExamStaffService } from './setup/exam-staff.service.js';
import { ExamService } from './structure/exam.service.js';

class ExamSetupSubjectsQueryDto extends zodDto(examSetupSubjectsQuerySchema) {}
class SubjectMarksDto extends zodDto(subjectMarksSchema) {}
class GradingRulesDto extends zodDto(gradingRulesSchema) {}
class SectionSubjectTeachersDto extends zodDto(sectionSubjectTeachersSchema) {}
class SubjectChoicesDto extends zodDto(subjectChoicesSchema) {}
class ExamRoomDto extends zodDto(examRoomSchema) {}
class ExamsQueryDto extends zodDto(examsQuerySchema) {}
class CreateExamDto extends zodDto(createExamSchema) {}
class UpdateExamDto extends zodDto(updateExamSchema) {}
class ExamClassesDto extends zodDto(examClassesSchema) {}
class ExamClassSubjectsDto extends zodDto(examClassSubjectsSchema) {}
class ExamSubjectSetupDto extends zodDto(examSubjectSetupSchema) {}
class SyncCandidatesDto extends zodDto(syncCandidatesSchema) {}
class AllocateSeatsDto extends zodDto(allocateSeatsSchema) {}
class GenerateInvigilationDto extends zodDto(generateInvigilationSchema) {}
class AddInvigilationDto extends zodDto(addInvigilationSchema) {}
class UpdateInvigilationDto extends zodDto(updateInvigilationSchema) {}
class SwapInvigilationDto extends zodDto(swapInvigilationSchema) {}
class AddRemarkSnippetDto extends zodDto(addRemarkSnippetSchema) {}
class UpdateRemarkSnippetDto extends zodDto(updateRemarkSnippetSchema) {}
class OrderRemarkSnippetsDto extends zodDto(orderRemarkSnippetsSchema) {}
class SchemePreviewDto extends zodDto(schemePreviewSchema) {}
class AdmitCardsQueryDto extends zodDto(admitCardsQuerySchema) {}
class ExamCandidatesQueryDto extends zodDto(examCandidatesQuerySchema) {}
class MarkSheetQueryDto extends zodDto(markSheetQuerySchema) {}
export class SaveMarkSheetDto extends zodDto(saveMarkSheetSchema) {}
class ReturnMarkSheetDto extends zodDto(returnMarkSheetSchema) {}
class UnlockMarkSheetDto extends zodDto(unlockMarkSheetSchema) {}
class CorrectMarksDto extends zodDto(correctMarksSchema) {}
class PublishResultsDto extends zodDto(publishResultsSchema) {}
class UnpublishResultsDto extends zodDto(unpublishResultsSchema) {}
class SetAssessmentTermDto extends zodDto(setAssessmentTermSchema) {}
class TabulationQueryDto extends zodDto(tabulationQuerySchema) {}
class ResultsSummaryQueryDto extends zodDto(resultsSummaryQuerySchema) {}
class ReportCardsQueryDto extends zodDto(reportCardsQuerySchema) {}
class RemarksQueryDto extends zodDto(remarksQuerySchema) {}
class SaveRemarksDto extends zodDto(saveRemarksSchema) {}
class SendResultSmsDto extends zodDto(sendResultSmsSchema) {}

/** A CSV download (attendance's pattern): UTF-8 with BOM, an ASCII filename, never cached. */
function sendCsv(res: Response, file: { filename: string; csv: string }): string {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  return file.csv;
}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/** Exams setup (docs/exams.md): subject marks, subject teachers, choices, rooms, grading. */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamSetupController {
  constructor(
    private readonly setup: ExamSetupService,
    private readonly staff: ExamStaffService,
  ) {}

  @Get('setup/subjects')
  subjects(@Query() query: ExamSetupSubjectsQueryDto): Promise<ExamSetupSubjects> {
    return this.setup.subjects(query.classLevelId);
  }

  @Put('setup/subjects/:id/marks')
  saveSubjectMarks(@Id() id: string, @Body() dto: SubjectMarksDto): Promise<SubjectMarksView> {
    return this.setup.saveSubjectMarks(id, dto);
  }

  @Post('setup/subjects/load-template')
  @HttpCode(200)
  loadTemplateMarks(): Promise<LoadTemplateMarksResult> {
    return this.setup.loadTemplateMarks();
  }

  @Get('setup/sections/:id/subject-teachers')
  subjectTeachers(@Id() id: string): Promise<SectionSubjectTeachersView> {
    return this.staff.subjectTeachers(id);
  }

  @Put('setup/sections/:id/subject-teachers')
  setSubjectTeachers(
    @Id() id: string,
    @Body() dto: SectionSubjectTeachersDto,
  ): Promise<SectionSubjectTeachersView> {
    return this.staff.setSubjectTeachers(id, dto);
  }

  @Get('setup/sections/:id/subject-choices')
  subjectChoices(@Id() id: string): Promise<SubjectChoicesView> {
    return this.staff.subjectChoices(id);
  }

  @Put('setup/sections/:id/subject-choices')
  setSubjectChoices(@Id() id: string, @Body() dto: SubjectChoicesDto): Promise<SubjectChoicesView> {
    return this.staff.setSubjectChoices(id, dto);
  }

  /** Staff who can be given subjects (/attendance/staff belongs to the ATTENDANCE module). */
  @Get('staff')
  staffList(): Promise<ExamStaffMember[]> {
    return this.staff.staff();
  }

  @Get('rooms')
  rooms(): Promise<ExamRoomView[]> {
    return this.setup.rooms();
  }

  @Post('rooms')
  createRoom(@Body() dto: ExamRoomDto): Promise<ExamRoomView> {
    return this.setup.createRoom(dto);
  }

  @Patch('rooms/:id')
  updateRoom(@Id() id: string, @Body() dto: ExamRoomDto): Promise<ExamRoomView> {
    return this.setup.updateRoom(id, dto);
  }

  @Delete('rooms/:id')
  @HttpCode(204)
  async deleteRoom(@Id() id: string): Promise<void> {
    await this.setup.deleteRoom(id);
  }

  @Get('grading')
  gradingSchemes(): Promise<GradingSchemeView[]> {
    return this.setup.gradingSchemes();
  }

  @Put('grading/:id')
  saveGradingRules(@Id() id: string, @Body() dto: GradingRulesDto): Promise<GradingSchemeView> {
    return this.setup.saveGradingRules(id, dto);
  }
}

/**
 * Marks entry: subject teachers for their own subject and section, OWNER/ADMIN for any (the
 * service checks the assignment).
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class MarkSheetController {
  constructor(private readonly sheets: MarkSheetService) {}

  @Get('my-sheets')
  mySheets(): Promise<MySheet[]> {
    return this.sheets.mySheets();
  }

  @Get('sheets')
  sheet(@Query() query: MarkSheetQueryDto): Promise<MarkSheetView> {
    return this.sheets.sheet(query.examSubjectId, query.sectionId);
  }

  @Put('sheets')
  save(@Body() dto: SaveMarkSheetDto): Promise<SaveMarkSheetResult> {
    return this.sheets.save(dto);
  }
}

/** Marks, the office's side (OWNER/ADMIN): return, lock, unlock, corrections, history, overview. */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class MarkSheetAdminController {
  constructor(private readonly sheets: MarkSheetService) {}

  @Post('sheets/:id/return')
  @HttpCode(200)
  returnSheet(@Id() id: string, @Body() dto: ReturnMarkSheetDto): Promise<MarkSheetView> {
    return this.sheets.returnSheet(id, dto.note);
  }

  @Post('sheets/:id/lock')
  @HttpCode(200)
  lock(@Id() id: string): Promise<MarkSheetView> {
    return this.sheets.lock(id);
  }

  @Post('sheets/:id/unlock')
  @HttpCode(200)
  unlock(@Id() id: string, @Body() dto: UnlockMarkSheetDto): Promise<MarkSheetView> {
    return this.sheets.unlock(id, dto.reason);
  }

  @Put('sheets/:id/corrections')
  correct(@Id() id: string, @Body() dto: CorrectMarksDto): Promise<MarkSheetView> {
    return this.sheets.correct(id, dto);
  }

  @Get('sheets/:id/history')
  history(@Id() id: string): Promise<MarkSheetHistoryEntry[]> {
    return this.sheets.history(id);
  }

  @Get(':id/sheets')
  grid(@Id() id: string): Promise<ExamSheetsGrid> {
    return this.sheets.grid(id);
  }

  @Post(':id/classes/:examClassId/lock-all')
  @HttpCode(200)
  lockAll(@Id() id: string, @Id('examClassId') examClassId: string): Promise<LockAllResult> {
    return this.sheets.lockAll(id, examClassId);
  }
}

/**
 * Results for staff: tabulation and report cards (OWNER/ADMIN, or the section's teachers),
 * remarks (the class teacher or an admin). The service checks the section.
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class ExamResultsController {
  constructor(private readonly results: ExamResultsService) {}

  /** Pass/fail and the fail list (workload item c): admins, or a class teacher's own section. */
  @Get(':id/results-summary')
  resultsSummary(
    @Id() id: string,
    @Query() query: ResultsSummaryQueryDto,
  ): Promise<ExamResultsSummary> {
    return this.results.resultsSummary(id, query);
  }

  @Get(':id/classes/:examClassId/tabulation')
  tabulation(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Query() query: TabulationQueryDto,
  ): Promise<Tabulation> {
    return this.results.tabulation(id, examClassId, query.sectionId);
  }

  @Get(':id/classes/:examClassId/tabulation/csv')
  async tabulationCsv(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Query() query: TabulationQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(
      res,
      await this.results.tabulationCsv(id, examClassId, query.sectionId, query.locale),
    );
  }

  @Get(':id/classes/:examClassId/scheme-breakdown/csv')
  async schemeBreakdownCsv(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Query() query: TabulationQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return sendCsv(
      res,
      await this.results.schemeBreakdownCsv(id, examClassId, query.sectionId, query.locale),
    );
  }

  @Get(':id/report-cards')
  reportCards(@Id() id: string, @Query() query: ReportCardsQueryDto): Promise<ReportCards> {
    return this.results.reportCards(id, query);
  }

  @Get(':id/remarks')
  remarks(@Id() id: string, @Query() query: RemarksQueryDto): Promise<RemarksView> {
    return this.results.remarks(id, query.sectionId);
  }

  @Put(':id/remarks')
  saveRemarks(@Id() id: string, @Body() dto: SaveRemarksDto): Promise<RemarksView> {
    return this.results.saveRemarks(id, dto);
  }
}

/** The dashboard's exam card (staff). */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class ExamSummaryController {
  constructor(private readonly summary: ExamSummaryService) {}

  @Get('summary')
  get(): Promise<ExamsSummary> {
    return this.summary.summary();
  }
}

/** Students needing attention, falling marks (workload item d; OWNER/ADMIN). Before exams/:id. */
@Controller('exams/reports')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamReportsController {
  constructor(private readonly attention: ExamAttentionService) {}

  @Get('falling')
  falling(): Promise<FallingMarksReport> {
    return this.attention.falling();
  }
}

/** Publishing results and the result SMS (OWNER/ADMIN). */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamPublishController {
  constructor(
    private readonly results: ExamResultsService,
    private readonly sms: ResultSmsService,
  ) {}

  @Post(':id/classes/:examClassId/sms/preview')
  @HttpCode(200)
  smsPreview(@Id() id: string, @Id('examClassId') examClassId: string): Promise<ResultSmsPreview> {
    return this.sms.preview(id, examClassId);
  }

  @Post(':id/classes/:examClassId/sms')
  @HttpCode(202)
  sendSms(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: SendResultSmsDto,
  ): Promise<ResultSmsRun> {
    return this.sms.send(id, examClassId, dto.expectedRecipients);
  }

  @Get('result-sms/:runId')
  smsStatus(@Id('runId') runId: string): Promise<ResultSmsStatus> {
    return this.sms.status(runId);
  }

  @Get(':id/classes/:examClassId/publish-check')
  publishCheck(@Id() id: string, @Id('examClassId') examClassId: string): Promise<PublishCheck> {
    return this.results.publishCheck(id, examClassId);
  }

  /** FA3b-2: the class's results if an override were approved or a scheme had new numbers. */
  @Post(':id/classes/:examClassId/scheme-preview')
  @HttpCode(200)
  schemePreview(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: SchemePreviewDto,
  ): Promise<SchemePreview> {
    return this.results.schemePreview(id, examClassId, dto);
  }

  @Post(':id/classes/:examClassId/publish')
  @HttpCode(200)
  publish(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: PublishResultsDto,
  ): Promise<PublishCheck> {
    return this.results.publish(id, examClassId, dto.baseVersion);
  }

  @Post(':id/classes/:examClassId/unpublish')
  @HttpCode(200)
  unpublish(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: UnpublishResultsDto,
  ): Promise<PublishCheck> {
    return this.results.unpublish(id, examClassId, dto.reason);
  }
}

/** Exams, read: staff (teachers see open and archived exams; the service decides). */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class ExamsReadController {
  constructor(private readonly exams: ExamService) {}

  @Get()
  list(@Query() query: ExamsQueryDto): Promise<ExamListItem[]> {
    return this.exams.list(query.academicYearId);
  }

  @Get(':id')
  detail(@Id() id: string): Promise<ExamDetail> {
    return this.exams.detail(id);
  }
}

/** A teacher's own invigilation duties from today (workload item 9: their "my day"). */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class MyInvigilationController {
  constructor(private readonly invigilation: ExamInvigilationService) {}

  @Get('invigilation/mine')
  mine(): Promise<MyInvigilationDuty[]> {
    return this.invigilation.mine();
  }
}

/**
 * The report card comment bank (workload item 10a): read by everyone who writes remarks, edited by
 * the office (CB-1). Static routes, so it comes before exams/:id.
 */
@Controller('exams/remark-snippets')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class RemarkBankController {
  constructor(private readonly bank: RemarkBankService) {}

  @Get()
  @Roles('OWNER', 'ADMIN', 'TEACHER')
  list(): Promise<RemarkBank> {
    return this.bank.list();
  }

  @Post()
  add(@Body() dto: AddRemarkSnippetDto): Promise<RemarkBank> {
    return this.bank.add(dto);
  }

  @Put('order')
  order(@Body() dto: OrderRemarkSnippetsDto): Promise<RemarkBank> {
    return this.bank.order(dto);
  }

  @Patch(':id')
  update(@Id() id: string, @Body() dto: UpdateRemarkSnippetDto): Promise<RemarkBank> {
    return this.bank.update(id, dto);
  }
}

/** Exams, write (OWNER/ADMIN): setup, opening, rosters, seats and admit cards. */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamsAdminController {
  constructor(
    private readonly exams: ExamService,
    private readonly seats: SeatPlanService,
    private readonly invigilation: ExamInvigilationService,
  ) {}

  @Post()
  create(@Body() dto: CreateExamDto): Promise<ExamDetail> {
    return this.exams.create(dto);
  }

  @Patch(':id')
  update(@Id() id: string, @Body() dto: UpdateExamDto): Promise<ExamDetail> {
    return this.exams.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Id() id: string): Promise<void> {
    await this.exams.remove(id);
  }

  @Put(':id/classes')
  setClasses(@Id() id: string, @Body() dto: ExamClassesDto): Promise<ExamDetail> {
    return this.exams.setClasses(id, dto.classLevelIds);
  }

  @Put(':id/classes/:examClassId/subjects')
  setClassSubjects(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: ExamClassSubjectsDto,
  ): Promise<ExamDetail> {
    return this.exams.setClassSubjects(id, examClassId, dto.subjectIds);
  }

  @Put(':id/classes/:examClassId/assessment-term')
  setAssessmentTerm(
    @Id() id: string,
    @Id('examClassId') examClassId: string,
    @Body() dto: SetAssessmentTermDto,
  ): Promise<ExamDetail> {
    return this.exams.setAssessmentTerm(id, examClassId, dto.termKey);
  }

  @Put(':id/subjects/:examSubjectId')
  setSubject(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: ExamSubjectSetupDto,
  ): Promise<ExamSubjectView> {
    return this.exams.setSubject(id, examSubjectId, dto);
  }

  @Post(':id/open')
  @HttpCode(200)
  open(@Id() id: string): Promise<ExamDetail> {
    return this.exams.open(id);
  }

  @Post(':id/archive')
  @HttpCode(200)
  archive(@Id() id: string): Promise<ExamDetail> {
    return this.exams.setArchived(id, true);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  reopen(@Id() id: string): Promise<ExamDetail> {
    return this.exams.setArchived(id, false);
  }

  @Get(':id/candidates')
  candidates(
    @Id() id: string,
    @Query() query: ExamCandidatesQueryDto,
  ): Promise<ExamCandidateView[]> {
    return this.exams.candidates(id, query.sectionId);
  }

  @Post(':id/candidates/sync')
  @HttpCode(200)
  sync(@Id() id: string, @Body() dto: SyncCandidatesDto): Promise<CandidateSyncResult> {
    return this.exams.syncCandidates(id, dto.dryRun);
  }

  @Get(':id/seats')
  seatPlan(@Id() id: string): Promise<SeatPlan> {
    return this.seats.plan(id);
  }

  @Post(':id/seats')
  @HttpCode(200)
  allocate(@Id() id: string, @Body() dto: AllocateSeatsDto): Promise<SeatPlan> {
    return this.seats.allocate(id, dto.roomIds);
  }

  @Delete(':id/seats')
  @HttpCode(204)
  async clearSeats(@Id() id: string): Promise<void> {
    await this.seats.clear(id);
  }

  @Get(':id/admit-cards')
  admitCards(@Id() id: string, @Query() query: AdmitCardsQueryDto): Promise<AdmitCards> {
    return this.seats.admitCards(id, query);
  }

  // The invigilation roster (workload item 9).
  @Get(':id/invigilation')
  invigilationRoster(@Id() id: string): Promise<InvigilationRoster> {
    return this.invigilation.roster(id);
  }

  @Post(':id/invigilation/generate')
  @HttpCode(200)
  generateInvigilation(
    @Id() id: string,
    @Body() dto: GenerateInvigilationDto,
  ): Promise<InvigilationRoster> {
    return this.invigilation.generate(id, dto);
  }

  @Post(':id/invigilation/duties')
  addInvigilation(@Id() id: string, @Body() dto: AddInvigilationDto): Promise<InvigilationRoster> {
    return this.invigilation.add(id, dto);
  }

  @Post(':id/invigilation/swap')
  @HttpCode(200)
  swapInvigilation(
    @Id() id: string,
    @Body() dto: SwapInvigilationDto,
  ): Promise<InvigilationRoster> {
    return this.invigilation.swap(id, dto);
  }

  @Patch(':id/invigilation/duties/:dutyId')
  updateInvigilation(
    @Id() id: string,
    @Id('dutyId') dutyId: string,
    @Body() dto: UpdateInvigilationDto,
  ): Promise<InvigilationRoster> {
    return this.invigilation.update(id, dutyId, dto);
  }

  @Delete(':id/invigilation/duties/:dutyId')
  @HttpCode(204)
  async removeInvigilation(@Id() id: string, @Id('dutyId') dutyId: string): Promise<void> {
    await this.invigilation.remove(id, dutyId);
  }
}

/** A guardian's own child's published results (decision #19 allows their parents' names). */
@Controller('me/children')
@RequireModule('EXAMS')
@Roles('GUARDIAN')
export class ChildResultsController {
  constructor(private readonly children: ChildResultsService) {}

  @Get(':id/results')
  list(@Id() id: string): Promise<ChildResultItem[]> {
    return this.children.list(id);
  }

  @Get(':id/results/:examClassId')
  card(@Id() id: string, @Id('examClassId') examClassId: string): Promise<ReportCards> {
    return this.children.card(id, examClassId);
  }
}

@Module({
  // AttendanceModule: present % for report cards. StudentsModule: StudentAccess (decision #19).
  // DocumentDataModule: the layouts and profile fields admit cards and report cards print with
  // (sprint 1 P9b; it imports nothing from exams, so the documents module may import this one).
  imports: [
    BullModule.registerQueue({ name: EXAMS_QUEUE }),
    AttendanceModule,
    StudentsModule,
    SubjectChoicesModule,
    DocumentDataModule,
    // FA3: subjects graded by an assessment scheme (AssessmentResultsService).
    AssessmentModule,
    // Workload item 9: teachers on approved leave are not given an invigilation duty.
    StaffLeaveModule,
    // Phase 2 item 7a: a deleted question or draft paper is kept in the recycle bin.
    RecycleBinModule,
  ],
  // Static routes (exams/setup/…, rooms, grading, staff, my-sheets, sheets) are declared before
  // exams/:id so they are never taken for an exam id.
  controllers: [
    ExamSetupController,
    RemarkBankController,
    MarkSheetController,
    MarkSheetAdminController,
    ExamSummaryController,
    ExamReportsController,
    ExamResultsController,
    ExamPublishController,
    MyInvigilationController,
    // Phase 2 item 2b: question papers (exams/papers before exams/:id; exams/:id/subjects/…/papers).
    QuestionPapersController,
    // Exam tools part 3a: OMR sheets (exams/:id/subjects/…/omr/…).
    OmrController,
    ExamsReadController,
    ExamsAdminController,
    // Exam tools part 4: the routine generator (exams/:id/routine/…).
    ExamRoutineController,
    // Phase 2 item 2a (exam tools part 1): the question bank (question-bank/…).
    QuestionBankController,
    ChildResultsController,
  ],
  providers: [
    ExamSetupService,
    ExamStaffService,
    ExamAccessService,
    ExamService,
    SeatPlanService,
    ExamInvigilationService,
    ExamRoutineService,
    QuestionBankService,
    QuestionPapersService,
    OmrService,
    // Phase 2 item 7a: the recycle bin's kinds for questions and draft papers.
    QuestionBinAdapter,
    PaperBinAdapter,
    RemarkBankService,
    ExamRosterService,
    MarkSheetService,
    ExamResultsService,
    ResultSmsService,
    ResultSmsProcessor,
    ExamSummaryService,
    ExamAttentionService,
    ChildResultsService,
    ExamResultsReader,
    ExamDocumentsReader,
  ],
  // MarkSheetService: test-only routes (rollback checks) inject it. ExamResultsReader: promotion.
  // ExamDocumentsReader: documents (sprint 1 P9b, the TC's last exam).
  exports: [MarkSheetService, ExamResultsReader, ExamDocumentsReader, SubjectChoicesModule],
})
export class ExamsModule {}
