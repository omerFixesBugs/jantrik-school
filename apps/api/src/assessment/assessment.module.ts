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
  createAssessmentSchemeSchema,
  putAssessmentAssignmentSchema,
  updateAssessmentSchemeSchema,
  type AssessmentAssignmentsResponse,
  type AssessmentSchemeView,
  type AssessmentSchemesResponse,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { AssessmentSchemesService } from './assessment-schemes.service.js';

export class CreateAssessmentSchemeDto extends zodDto(createAssessmentSchemeSchema) {}
export class UpdateAssessmentSchemeDto extends zodDto(updateAssessmentSchemeSchema) {}
export class AssessmentAssignmentsQueryDto extends zodDto(assessmentAssignmentsQuerySchema) {}
export class PutAssessmentAssignmentDto extends zodDto(putAssessmentAssignmentSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/** Flexible assessment FA1: the schemes and their assignments (docs/plans/flexible-assessment.md). */
@Controller('assessment')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class AssessmentSchemesController {
  constructor(private readonly schemes: AssessmentSchemesService) {}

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
}

@Module({
  controllers: [AssessmentSchemesController],
  providers: [AssessmentSchemesService],
  exports: [AssessmentSchemesService],
})
export class AssessmentModule {}
