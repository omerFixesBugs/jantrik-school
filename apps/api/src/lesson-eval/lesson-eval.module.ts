import {
  Body,
  Controller,
  Get,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  childLessonEvalQuerySchema,
  createLessonBookSchema,
  lessonEvalBooksQuerySchema,
  lessonEvalEntrySchema,
  lessonEvalSheetQuerySchema,
  updateLessonBookSchema,
  type ChildLessonEval,
  type LessonEvalBook,
  type LessonEvalBooksResponse,
  type LessonEvalEntryResponse,
  type LessonEvalSectionsResponse,
  type LessonEvalSheet,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { LessonBooksService } from './lesson-books.service.js';
import { LessonEvalService } from './lesson-eval.service.js';

export class LessonEvalEntryDto extends zodDto(lessonEvalEntrySchema) {}
export class LessonEvalSheetQueryDto extends zodDto(lessonEvalSheetQuerySchema) {}
export class ChildLessonEvalQueryDto extends zodDto(childLessonEvalQuerySchema) {}
export class LessonEvalBooksQueryDto extends zodDto(lessonEvalBooksQuerySchema) {}
export class CreateLessonBookDto extends zodDto(createLessonBookSchema) {}
export class UpdateLessonBookDto extends zodDto(updateLessonBookSchema) {}

/** Marking lessons: a section's and its subjects' teachers (theirs), OWNER/ADMIN (all). */
@Controller('lesson-eval')
@RequireModule('LESSON_EVAL')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class LessonEvalController {
  constructor(private readonly lessons: LessonEvalService) {}

  @Get('sections')
  sections(): Promise<LessonEvalSectionsResponse> {
    return this.lessons.sections();
  }

  @Get('sheet')
  sheet(@Query() query: LessonEvalSheetQueryDto): Promise<LessonEvalSheet> {
    return this.lessons.sheet(query);
  }

  /** One student's mark on a day (null clears it). Idempotent per submissionId (safe to retry). */
  @Put('entries')
  save(@Body() dto: LessonEvalEntryDto): Promise<LessonEvalEntryResponse> {
    return this.lessons.save(dto);
  }
}

/** A subject's books (setup): OWNER/ADMIN only. */
@Controller('lesson-eval/books')
@RequireModule('LESSON_EVAL')
@Roles('OWNER', 'ADMIN')
export class LessonBooksController {
  constructor(private readonly books: LessonBooksService) {}

  @Get()
  list(@Query() query: LessonEvalBooksQueryDto): Promise<LessonEvalBooksResponse> {
    return this.books.list(query.classLevelId);
  }

  @Post()
  create(@Body() dto: CreateLessonBookDto): Promise<LessonEvalBook> {
    return this.books.create(dto);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLessonBookDto,
  ): Promise<LessonEvalBook> {
    return this.books.update(id, dto);
  }
}

/** A guardian's own child's lesson marks (404 for anyone else's). */
@Controller('me/children')
@RequireModule('LESSON_EVAL')
@Roles('GUARDIAN')
export class ChildLessonEvalController {
  constructor(private readonly lessons: LessonEvalService) {}

  @Get(':id/lesson-eval')
  child(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChildLessonEvalQueryDto,
  ): Promise<ChildLessonEval> {
    return this.lessons.childReport(id, query.month);
  }
}

@Module({
  controllers: [LessonEvalController, LessonBooksController, ChildLessonEvalController],
  providers: [LessonEvalService, LessonBooksService],
  // LessonEvalService.marksFor: an assessment scheme's lesson evaluation feed (FA4).
  exports: [LessonEvalService],
})
export class LessonEvalModule {}
