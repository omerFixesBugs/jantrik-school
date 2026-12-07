import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
} from '@nestjs/common';
import {
  boardCandidateUpdateSchema,
  boardExamYearSchema,
  boardListSettingsSchema,
  boardOrderSchema,
  boardRegisterSchema,
  boardRegisterStudentsQuerySchema,
  createBoardMarhalaSchema,
  createExamBoardSchema,
  updateBoardExamYearSchema,
  updateBoardMarhalaSchema,
  updateExamBoardSchema,
  type BoardListResponse,
  type BoardRegisterStudentsResponse,
  type BoardYearResponse,
  type ExamBoardsResponse,
  type ExamBoardView,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../files/files.module.js';
import { BoardListsService } from './board-lists.service.js';
import { ExamBoardsService } from './exam-boards.service.js';

export class CreateExamBoardDto extends zodDto(createExamBoardSchema) {}
export class UpdateExamBoardDto extends zodDto(updateExamBoardSchema) {}
export class CreateBoardMarhalaDto extends zodDto(createBoardMarhalaSchema) {}
export class UpdateBoardMarhalaDto extends zodDto(updateBoardMarhalaSchema) {}
export class BoardExamYearDto extends zodDto(boardExamYearSchema) {}
export class UpdateBoardExamYearDto extends zodDto(updateBoardExamYearSchema) {}
export class BoardListSettingsDto extends zodDto(boardListSettingsSchema) {}
export class BoardRegisterStudentsQueryDto extends zodDto(boardRegisterStudentsQuerySchema) {}
export class BoardRegisterDto extends zodDto(boardRegisterSchema) {}
export class BoardOrderDto extends zodDto(boardOrderSchema) {}
export class BoardCandidateUpdateDto extends zodDto(boardCandidateUpdateSchema) {}

const Id = () => Param('id', ParseUUIDPipe);
const MarhalaId = () => Param('marhalaId', ParseUUIDPipe);

/**
 * Board registration (build program item 7, docs/plans/board-registration.md): Befaq and other
 * boards, their marhalas and exam years, each year's lists of candidates and the printed forms.
 * Module EXAMS, OWNER and ADMIN only (BR-1): office work, as documents.
 */
@Controller('exam-boards')
@RequireModule('EXAMS')
@Roles('OWNER', 'ADMIN')
export class ExamBoardsController {
  constructor(
    private readonly boards: ExamBoardsService,
    private readonly lists: BoardListsService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Get()
  list(): Promise<ExamBoardsResponse> {
    return this.boards.list();
  }

  @Post()
  create(@Body() dto: CreateExamBoardDto): Promise<ExamBoardView> {
    return this.boards.createBoard(dto);
  }

  // ───── Marhalas, years and candidates first: their paths would otherwise read as a board id.

  @Patch('marhalas/:id')
  updateMarhala(@Id() id: string, @Body() dto: UpdateBoardMarhalaDto): Promise<ExamBoardView> {
    return this.boards.updateMarhala(id, dto);
  }

  @Delete('marhalas/:id')
  deleteMarhala(@Id() id: string): Promise<ExamBoardView> {
    return this.boards.deleteMarhala(id);
  }

  @Get('years/:id')
  year(@Id() id: string): Promise<BoardYearResponse> {
    return this.lists.year(id);
  }

  @Patch('years/:id')
  updateYear(@Id() id: string, @Body() dto: UpdateBoardExamYearDto): Promise<ExamBoardView> {
    return this.boards.updateYear(id, dto);
  }

  @Delete('years/:id')
  deleteYear(@Id() id: string): Promise<ExamBoardView> {
    return this.boards.deleteYear(id);
  }

  @Get('years/:id/marhalas/:marhalaId')
  getList(@Id() id: string, @MarhalaId() marhalaId: string): Promise<BoardListResponse> {
    return this.lists.get(id, marhalaId);
  }

  /** The markaz and the fees: information only, never a student's due (BR-5). */
  @Put('years/:id/marhalas/:marhalaId')
  saveList(
    @Id() id: string,
    @MarhalaId() marhalaId: string,
    @Body() dto: BoardListSettingsDto,
  ): Promise<BoardListResponse> {
    return this.lists.saveSettings(id, marhalaId, dto);
  }

  @Get('years/:id/marhalas/:marhalaId/students')
  students(
    @Id() id: string,
    @MarhalaId() marhalaId: string,
    @Query() query: BoardRegisterStudentsQueryDto,
  ): Promise<BoardRegisterStudentsResponse> {
    return this.lists.students(id, marhalaId, query.classLevelId, query.sectionId);
  }

  @Post('years/:id/marhalas/:marhalaId/candidates')
  register(
    @Id() id: string,
    @MarhalaId() marhalaId: string,
    @Body() dto: BoardRegisterDto,
  ): Promise<BoardListResponse> {
    return this.lists.register(id, marhalaId, dto.studentIds);
  }

  @Put('years/:id/marhalas/:marhalaId/order')
  reorder(
    @Id() id: string,
    @MarhalaId() marhalaId: string,
    @Body() dto: BoardOrderDto,
  ): Promise<BoardListResponse> {
    return this.lists.reorder(id, marhalaId, dto.candidateIds, dto.expectedIds);
  }

  @Post('years/:id/marhalas/:marhalaId/finalize')
  @HttpCode(200)
  finalize(@Id() id: string, @MarhalaId() marhalaId: string): Promise<BoardListResponse> {
    return this.lists.finalize(id, marhalaId);
  }

  @Post('years/:id/marhalas/:marhalaId/reopen')
  @HttpCode(200)
  reopen(@Id() id: string, @MarhalaId() marhalaId: string): Promise<BoardListResponse> {
    return this.lists.reopen(id, marhalaId);
  }

  @Patch('candidates/:id')
  updateCandidate(
    @Id() id: string,
    @Body() dto: BoardCandidateUpdateDto,
  ): Promise<BoardListResponse> {
    return this.lists.updateCandidate(id, dto);
  }

  @Delete('candidates/:id')
  removeCandidate(@Id() id: string): Promise<BoardListResponse> {
    return this.lists.removeCandidate(id);
  }

  // ───── A board.

  @Patch(':id')
  update(@Id() id: string, @Body() dto: UpdateExamBoardDto): Promise<ExamBoardView> {
    return this.boards.updateBoard(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Id() id: string): Promise<void> {
    return this.boards.deleteBoard(id);
  }

  @Get(':id/logo')
  async logo(@Id() id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await sendStoredImage(this.files, await this.boards.logoId(id), req, res);
  }

  /** multipart/form-data with `file` (JPEG, PNG or WebP, at most 5 MB); stored as a logo. */
  @Put(':id/logo')
  @OwnTransaction()
  @ImageUpload()
  setLogo(
    @Id() id: string,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<ExamBoardView> {
    return this.boards.setLogo(id, file);
  }

  @Delete(':id/logo')
  removeLogo(@Id() id: string): Promise<ExamBoardView> {
    return this.boards.removeLogo(id);
  }

  @Post(':id/marhalas')
  createMarhala(@Id() id: string, @Body() dto: CreateBoardMarhalaDto): Promise<ExamBoardView> {
    return this.boards.createMarhala(id, dto);
  }

  @Post(':id/years')
  createYear(@Id() id: string, @Body() dto: BoardExamYearDto): Promise<ExamBoardView> {
    return this.boards.createYear(id, dto);
  }
}

@Module({
  controllers: [ExamBoardsController],
  providers: [ExamBoardsService, BoardListsService],
})
export class ExamBoardsModule {}
