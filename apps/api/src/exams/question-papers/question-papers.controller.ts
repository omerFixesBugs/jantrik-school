import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  createQuestionPaperSchema,
  drawQuestionsSchema,
  lockQuestionPaperSchema,
  questionPaperPrintQuerySchema,
  saveQuestionPaperItemsSchema,
  unlockQuestionPaperSchema,
  updateQuestionPaperSchema,
  type DrawnQuestions,
  type QuestionPaperList,
  type QuestionPaperOverview,
  type QuestionPaperPrint,
  type QuestionPaperView,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { RequireModule, Roles } from '../../common/decorators.js';
import { zodDto } from '../../common/zod.js';
import { FILE_STORE, type FileStore } from '../../files/file-store.js';
import { sendStoredImage } from '../../files/files.module.js';
import { QuestionPapersService } from './question-papers.service.js';

class CreateQuestionPaperDto extends zodDto(createQuestionPaperSchema) {}
class UpdateQuestionPaperDto extends zodDto(updateQuestionPaperSchema) {}
class SaveQuestionPaperItemsDto extends zodDto(saveQuestionPaperItemsSchema) {}
class DrawQuestionsDto extends zodDto(drawQuestionsSchema) {}
class LockQuestionPaperDto extends zodDto(lockQuestionPaperSchema) {}
class UnlockQuestionPaperDto extends zodDto(unlockQuestionPaperSchema) {}
class QuestionPaperPrintQueryDto extends zodDto(questionPaperPrintQuerySchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const PAPERS = ':id/subjects/:examSubjectId/papers';
const PAPER = `${PAPERS}/:paperId`;

/**
 * Question papers (phase 2 item 2b, docs/exams.md → Question papers): an exam subject's papers
 * built from the question bank, locked by OWNER/ADMIN before printing (ET-4). Staff only: the
 * roles refuse a guardian or a student (P2-2.13); the service narrows a teacher to the subjects
 * they teach in the exam's year. `exams/papers` is a static route, declared before `exams/:id`.
 */
@Controller('exams')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class QuestionPapersController {
  constructor(
    private readonly papers: QuestionPapersService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get('papers')
  overview(): Promise<QuestionPaperOverview> {
    return this.papers.overview();
  }

  @Get(PAPERS)
  list(@Id() id: string, @Id('examSubjectId') examSubjectId: string): Promise<QuestionPaperList> {
    return this.papers.list(id, examSubjectId);
  }

  @Post(PAPERS)
  create(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Body() dto: CreateQuestionPaperDto,
  ): Promise<QuestionPaperView> {
    return this.papers.create(id, examSubjectId, dto);
  }

  @Get(PAPER)
  get(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
  ): Promise<QuestionPaperView> {
    return this.papers.get(id, examSubjectId, paperId);
  }

  @Patch(PAPER)
  update(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Body() dto: UpdateQuestionPaperDto,
  ): Promise<QuestionPaperView> {
    return this.papers.update(id, examSubjectId, paperId, dto);
  }

  @Delete(PAPER)
  @HttpCode(204)
  remove(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
  ): Promise<void> {
    return this.papers.remove(id, examSubjectId, paperId);
  }

  @Put(`${PAPER}/items`)
  saveItems(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Body() dto: SaveQuestionPaperItemsDto,
  ): Promise<QuestionPaperView> {
    return this.papers.saveItems(id, examSubjectId, paperId, dto);
  }

  /** Questions at random for the builder: nothing is saved. */
  @Post(`${PAPER}/draw`)
  @HttpCode(200)
  draw(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Body() dto: DrawQuestionsDto,
  ): Promise<DrawnQuestions> {
    return this.papers.draw(id, examSubjectId, paperId, dto);
  }

  /** ET-4: the head (OWNER/ADMIN) locks a paper before it is printed. */
  @Post(`${PAPER}/lock`)
  @HttpCode(200)
  @Roles('OWNER', 'ADMIN')
  lock(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Body() dto: LockQuestionPaperDto,
  ): Promise<QuestionPaperView> {
    return this.papers.lock(id, examSubjectId, paperId, dto);
  }

  /** P2-2.18: only before the exam's first day, with a reason. */
  @Post(`${PAPER}/unlock`)
  @HttpCode(200)
  @Roles('OWNER', 'ADMIN')
  unlock(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Body() dto: UnlockQuestionPaperDto,
  ): Promise<QuestionPaperView> {
    return this.papers.unlock(id, examSubjectId, paperId, dto.reason);
  }

  /** What the print page reads: a locked paper as one set prints (audited). */
  @Get(`${PAPER}/print`)
  print(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Query() query: QuestionPaperPrintQueryDto,
  ): Promise<QuestionPaperPrint> {
    return this.papers.print(id, examSubjectId, paperId, query.set);
  }

  /** An item's question's picture (a diagram), for those who may read the paper. */
  @Get(`${PAPER}/items/:itemId/picture`)
  async picture(
    @Id() id: string,
    @Id('examSubjectId') examSubjectId: string,
    @Id('paperId') paperId: string,
    @Id('itemId') itemId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const fileId = await this.papers.pictureFileId(id, examSubjectId, paperId, itemId);
    await sendStoredImage(this.files, fileId, req, res);
  }
}
