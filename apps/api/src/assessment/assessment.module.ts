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
} from '@nestjs/common';
import {
  assessmentAssignmentsQuerySchema,
  assessmentGridQuerySchema,
  createAssessmentSchema,
  createAssessmentSchemeSchema,
  putAssessmentAssignmentSchema,
  saveAssessmentMarksSchema,
  updateAssessmentSchema,
  updateAssessmentSchemeSchema,
  type AssessmentAssignmentsResponse,
  type AssessmentGridView,
  type AssessmentMineItem,
  type AssessmentInstanceView,
  type AssessmentSchemeView,
  type AssessmentSchemesResponse,
  type SaveAssessmentMarksResult,
  assessmentOverridesQuerySchema,
  decideAssessmentOverrideSchema,
  proposeAssessmentOverrideSchema,
  updateAssessmentOverrideSchema,
  withdrawAssessmentOverrideSchema,
  type AssessmentOverrideView,
  type AssessmentOverridesResponse,
  type AssessmentSectionSchemeView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { HifzModule } from '../hifz/hifz.module.js';
import { LessonEvalModule } from '../lesson-eval/lesson-eval.module.js';
import { AssessmentEntryService } from './assessment-entry.service.js';
import { AssessmentOverridesService } from './assessment-overrides.service.js';
import { AssessmentResultsService } from './assessment-results.service.js';
import { AssessmentSchemesService } from './assessment-schemes.service.js';

export class CreateAssessmentSchemeDto extends zodDto(createAssessmentSchemeSchema) {}
export class UpdateAssessmentSchemeDto extends zodDto(updateAssessmentSchemeSchema) {}
export class AssessmentAssignmentsQueryDto extends zodDto(assessmentAssignmentsQuerySchema) {}
export class PutAssessmentAssignmentDto extends zodDto(putAssessmentAssignmentSchema) {}
export class AssessmentGridQueryDto extends zodDto(assessmentGridQuerySchema) {}
export class CreateAssessmentDto extends zodDto(createAssessmentSchema) {}
export class UpdateAssessmentDto extends zodDto(updateAssessmentSchema) {}
export class SaveAssessmentMarksDto extends zodDto(saveAssessmentMarksSchema) {}
export class AssessmentOverridesQueryDto extends zodDto(assessmentOverridesQuerySchema) {}
export class ProposeAssessmentOverrideDto extends zodDto(proposeAssessmentOverrideSchema) {}
export class UpdateAssessmentOverrideDto extends zodDto(updateAssessmentOverrideSchema) {}
export class DecideAssessmentOverrideDto extends zodDto(decideAssessmentOverrideSchema) {}
export class WithdrawAssessmentOverrideDto extends zodDto(withdrawAssessmentOverrideSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/** Flexible assessment FA1: the schemes and their assignments (docs/plans/flexible-assessment.md). */
@Controller('assessment')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class AssessmentSchemesController {
  constructor(
    private readonly schemes: AssessmentSchemesService,
    private readonly overrides: AssessmentOverridesService,
  ) {}

  @Get('schemes')
  list(): Promise<AssessmentSchemesResponse> {
    return this.schemes.list();
  }

  @Get('schemes/:id')
  one(@Id() id: string): Promise<AssessmentSchemeView> {
    return this.schemes.one(id);
  }

  @Post('schemes')
  create(@Body() dto: CreateAssessmentSchemeDto): Promise<AssessmentSchemeView> {
    return this.schemes.create(dto);
  }

  @Patch('schemes/:id')
  update(@Id() id: string, @Body() dto: UpdateAssessmentSchemeDto): Promise<AssessmentSchemeView> {
    return this.schemes.update(id, dto);
  }

  @Delete('schemes/:id')
  @HttpCode(204)
  remove(@Id() id: string): Promise<void> {
    return this.schemes.remove(id);
  }

  @Get('assignments')
  assignments(
    @Query() query: AssessmentAssignmentsQueryDto,
  ): Promise<AssessmentAssignmentsResponse> {
    return this.schemes.assignments(query.academicYearId);
  }

  @Put('assignments')
  putAssignment(@Body() dto: PutAssessmentAssignmentDto): Promise<AssessmentAssignmentsResponse> {
    return this.schemes.putAssignment(dto);
  }

  /** FA3b: a year's teacher overrides, and the head teacher's decision on one. */
  @Get('overrides')
  listOverrides(@Query() query: AssessmentOverridesQueryDto): Promise<AssessmentOverridesResponse> {
    return this.overrides.list(query.academicYearId);
  }

  @Post('overrides/:id/decision')
  @HttpCode(200)
  decide(
    @Id() id: string,
    @Body() dto: DecideAssessmentOverrideDto,
  ): Promise<AssessmentOverrideView> {
    return this.overrides.decide(id, dto);
  }
}

/**
 * FA3b: a teacher's override of their subject's scheme for a section (the numbers only). The
 * service lets a teacher reach only a subject they teach in that section.
 */
@Controller('assessment/overrides')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class AssessmentOverridesController {
  constructor(private readonly overrides: AssessmentOverridesService) {}

  @Get('section')
  section(@Query() query: AssessmentGridQueryDto): Promise<AssessmentSectionSchemeView> {
    return this.overrides.section(query.sectionId, query.subjectId);
  }

  @Post()
  propose(@Body() dto: ProposeAssessmentOverrideDto): Promise<AssessmentOverrideView> {
    return this.overrides.propose(dto);
  }

  @Patch(':id')
  update(
    @Id() id: string,
    @Body() dto: UpdateAssessmentOverrideDto,
  ): Promise<AssessmentOverrideView> {
    return this.overrides.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  withdraw(@Id() id: string, @Query() query: WithdrawAssessmentOverrideDto): Promise<void> {
    return this.overrides.withdraw(id, query.version);
  }
}

/**
 * Flexible assessment FA2: the small assessments and their marks. Teachers too: the service lets
 * a teacher reach only a subject they teach in that section.
 */
@Controller('assessment')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class AssessmentEntryController {
  constructor(private readonly entry: AssessmentEntryService) {}

  @Get('mine')
  mine(): Promise<AssessmentMineItem[]> {
    return this.entry.mine();
  }

  @Get('grid')
  grid(@Query() query: AssessmentGridQueryDto): Promise<AssessmentGridView> {
    return this.entry.grid(query.sectionId, query.subjectId);
  }

  @Post('instances')
  create(@Body() dto: CreateAssessmentDto): Promise<AssessmentInstanceView> {
    return this.entry.create(dto);
  }

  @Patch('instances/:id')
  update(@Id() id: string, @Body() dto: UpdateAssessmentDto): Promise<AssessmentInstanceView> {
    return this.entry.update(id, dto);
  }

  @Delete('instances/:id')
  @HttpCode(204)
  remove(@Id() id: string): Promise<void> {
    return this.entry.remove(id);
  }

  @Put('instances/:id/marks')
  saveMarks(
    @Id() id: string,
    @Body() dto: SaveAssessmentMarksDto,
  ): Promise<SaveAssessmentMarksResult> {
    return this.entry.saveMarks(id, dto);
  }
}

@Module({
  // The lesson evaluation feed (FA4) is read through its service.
  imports: [LessonEvalModule, HifzModule],
  controllers: [
    AssessmentSchemesController,
    AssessmentEntryController,
    AssessmentOverridesController,
  ],
  providers: [
    AssessmentSchemesService,
    AssessmentEntryService,
    AssessmentResultsService,
    AssessmentOverridesService,
  ],
  // AssessmentResultsService: the exams module grades and publishes with schemes through it.
  exports: [AssessmentSchemesService, AssessmentResultsService],
})
export class AssessmentModule {}
