import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  applyExamRoutinePatternSchema,
  applyExamRoutineSchema,
  examRoutinePatternSchema,
  examRoutineRulesSchema,
  type ExamDetail,
  type ExamRoutineConflicts,
  type ExamRoutinePatternSources,
  type ExamRoutinePreview,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../../common/decorators.js';
import { zodDto } from '../../common/zod.js';
import { ExamRoutineService } from './exam-routine.service.js';

class ExamRoutineRulesDto extends zodDto(examRoutineRulesSchema) {}
class ApplyExamRoutineDto extends zodDto(applyExamRoutineSchema) {}
class ExamRoutinePatternDto extends zodDto(examRoutinePatternSchema) {}
class ApplyExamRoutinePatternDto extends zodDto(applyExamRoutinePatternSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * The exam routine generator (exam tools part 4): preview a draft from rules, or from another
 * exam's date sheet (ET-6), apply it, and the saved routine's conflicts. OWNER/ADMIN, as the
 * setup route that sets a paper's date and time.
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamRoutineController {
  constructor(private readonly routine: ExamRoutineService) {}

  @Post(':id/routine/preview')
  @HttpCode(200)
  preview(@Id() id: string, @Body() dto: ExamRoutineRulesDto): Promise<ExamRoutinePreview> {
    return this.routine.preview(id, dto);
  }

  @Post(':id/routine/apply')
  @HttpCode(200)
  apply(@Id() id: string, @Body() dto: ApplyExamRoutineDto): Promise<ExamDetail> {
    return this.routine.apply(id, dto);
  }

  /** ET-6: the exams whose date sheet this one can start from, the default first. */
  @Get(':id/routine/pattern-sources')
  patternSources(@Id() id: string): Promise<ExamRoutinePatternSources> {
    return this.routine.patternSources(id);
  }

  @Post(':id/routine/pattern/preview')
  @HttpCode(200)
  patternPreview(
    @Id() id: string,
    @Body() dto: ExamRoutinePatternDto,
  ): Promise<ExamRoutinePreview> {
    return this.routine.patternPreview(id, dto);
  }

  @Post(':id/routine/pattern/apply')
  @HttpCode(200)
  patternApply(@Id() id: string, @Body() dto: ApplyExamRoutinePatternDto): Promise<ExamDetail> {
    return this.routine.patternApply(id, dto);
  }

  @Get(':id/routine/conflicts')
  conflicts(@Id() id: string): Promise<ExamRoutineConflicts> {
    return this.routine.conflicts(id);
  }
}
