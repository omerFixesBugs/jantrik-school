import {
  BadRequestException,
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
  UploadedFile,
  type PipeTransform,
} from '@nestjs/common';
import {
  createQuestionSchema,
  questionChaptersQuerySchema,
  questionListQuerySchema,
  saveQuestionChaptersSchema,
  updateQuestionSchema,
  type CreateQuestion,
  type QuestionBankSubjects,
  type QuestionChapters,
  type QuestionList,
  type QuestionView,
  type UpdateQuestion,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { OwnTransaction, RequireModule, Roles } from '../../common/decorators.js';
import { zodDto } from '../../common/zod.js';
import { FILE_STORE, type FileStore } from '../../files/file-store.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../../files/files.module.js';
import { QuestionBankService } from './question-bank.service.js';

class QuestionChaptersQueryDto extends zodDto(questionChaptersQuerySchema) {}
class SaveQuestionChaptersDto extends zodDto(saveQuestionChaptersSchema) {}
class QuestionListQueryDto extends zodDto(questionListQuerySchema) {}

/** A question's body: a union by kind, so a pipe of its own (zodDto takes an object schema). */
function unionBody<T extends z.ZodType>(schema: T): PipeTransform<unknown, z.output<T>> {
  return {
    transform(value: unknown) {
      const result = schema.safeParse(value ?? {});
      if (!result.success) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Validation failed',
          errors: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      return result.data;
    },
  };
}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * The question bank (phase 2 item 2a, docs/exams.md → The question bank): a subject's chapters and
 * questions. OWNER/ADMIN for every subject; a teacher for the subjects they teach this year (the
 * service checks, P2-2.1). Staff only: no guardian or student route reads it (P2-2.11).
 */
@Controller('question-bank')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class QuestionBankController {
  constructor(
    private readonly bank: QuestionBankService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get('subjects')
  subjects(): Promise<QuestionBankSubjects> {
    return this.bank.subjects();
  }

  @Get('chapters')
  chapters(@Query() query: QuestionChaptersQueryDto): Promise<QuestionChapters> {
    return this.bank.chapters(query.subjectId);
  }

  @Put('chapters')
  saveChapters(@Body() dto: SaveQuestionChaptersDto): Promise<QuestionChapters> {
    return this.bank.saveChapters(dto);
  }

  @Get('questions')
  list(@Query() query: QuestionListQueryDto): Promise<QuestionList> {
    return this.bank.list(query);
  }

  @Post('questions')
  create(@Body(unionBody(createQuestionSchema)) dto: CreateQuestion): Promise<QuestionView> {
    return this.bank.create(dto);
  }

  @Get('questions/:id')
  get(@Id() id: string): Promise<QuestionView> {
    return this.bank.get(id);
  }

  @Patch('questions/:id')
  update(
    @Id() id: string,
    @Body(unionBody(updateQuestionSchema)) dto: UpdateQuestion,
  ): Promise<QuestionView> {
    return this.bank.update(id, dto);
  }

  @Delete('questions/:id')
  @HttpCode(204)
  remove(@Id() id: string): Promise<void> {
    return this.bank.remove(id);
  }

  @Post('questions/:id/archive')
  @HttpCode(200)
  archive(@Id() id: string): Promise<QuestionView> {
    return this.bank.setArchived(id, true);
  }

  @Post('questions/:id/unarchive')
  @HttpCode(200)
  unarchive(@Id() id: string): Promise<QuestionView> {
    return this.bank.setArchived(id, false);
  }

  /** The question's picture (PNG or JPEG), for those who may read the question. */
  @Get('questions/:id/picture')
  async picture(@Id() id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await sendStoredImage(this.files, await this.bank.pictureFileId(id), req, res);
  }

  /** multipart/form-data with `file` (JPEG, PNG or WebP, at most 5 MB); stored as PNG or JPEG. */
  @Put('questions/:id/picture')
  @OwnTransaction()
  @ImageUpload()
  setPicture(
    @Id() id: string,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<QuestionView> {
    return this.bank.setPicture(id, file);
  }

  @Delete('questions/:id/picture')
  removePicture(@Id() id: string): Promise<QuestionView> {
    return this.bank.removePicture(id);
  }
}
