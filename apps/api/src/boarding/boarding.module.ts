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
  Query,
  type OnModuleInit,
} from '@nestjs/common';
import {
  allotmentsQuerySchema,
  boardingDateQuerySchema,
  createAllotmentSchema,
  createBoardingRoomSchema,
  createMealAbsenceSchema,
  createMealMemberSchema,
  createMealPlanSchema,
  endAllotmentSchema,
  endPreviewQuerySchema,
  endMealMemberSchema,
  moveAllotmentSchema,
  updateBoardingRoomSchema,
  updateMealPlanSchema,
  type BoarderView,
  type BoardingAllotmentView,
  type BoardingChangeResult,
  type BoardingEndPreview,
  type BoardingRoomsResponse,
  type BoardingRoomView,
  type KitchenCountView,
  type MealAbsenceSheet,
  type MealAbsenceView,
  type MealPlanMemberView,
  type MealPlanView,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FeeAudienceRoster } from '../fees/fee-audience.js';
import { FeesModule } from '../fees/fees.module.js';
import { BazarController } from './bazar.controller.js';
import { BazarService } from './bazar.service.js';
import { BoardingRoster } from './boarding-roster.service.js';
import { BoardingService } from './boarding.service.js';

class CreateRoomDto extends zodDto(createBoardingRoomSchema) {}
class UpdateRoomDto extends zodDto(updateBoardingRoomSchema) {}
class AllotmentsQueryDto extends zodDto(allotmentsQuerySchema) {}
class CreateAllotmentDto extends zodDto(createAllotmentSchema) {}
class MoveAllotmentDto extends zodDto(moveAllotmentSchema) {}
class EndAllotmentDto extends zodDto(endAllotmentSchema) {}
class CreateMealPlanDto extends zodDto(createMealPlanSchema) {}
class UpdateMealPlanDto extends zodDto(updateMealPlanSchema) {}
class CreateMealMemberDto extends zodDto(createMealMemberSchema) {}
class EndMealMemberDto extends zodDto(endMealMemberSchema) {}
class BoardingDateQueryDto extends zodDto(boardingDateQuerySchema) {}
class CreateMealAbsenceDto extends zodDto(createMealAbsenceSchema) {}
class EndPreviewQueryDto extends zodDto(endPreviewQuerySchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * Boarding and food (madrasa pack 2b, docs/boarding.md), module BOARDING: what an accountant may
 * read (rooms and who is where, allotments, meal plans and members, the absence sheet, the kitchen
 * count, one boarder). Teachers and guardians have no route (MB-13).
 */
@Controller('boarding')
@RequireModule('BOARDING')
@Roles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class BoardingController {
  constructor(private readonly boarding: BoardingService) {}

  @Get('rooms')
  rooms(): Promise<BoardingRoomsResponse> {
    return this.boarding.rooms();
  }

  @Get('allotments')
  allotments(@Query() q: AllotmentsQueryDto): Promise<BoardingAllotmentView[]> {
    return this.boarding.allotments(q);
  }

  @Get('meal-plans')
  mealPlans(): Promise<MealPlanView[]> {
    return this.boarding.mealPlans();
  }

  @Get('meal-plans/:id/members')
  members(@Id() id: string): Promise<MealPlanMemberView[]> {
    return this.boarding.members(id);
  }

  @Get('absences')
  absences(@Query() q: BoardingDateQueryDto): Promise<MealAbsenceSheet> {
    return this.boarding.absenceSheet(q.date);
  }

  @Get('kitchen')
  kitchen(@Query() q: BoardingDateQueryDto): Promise<KitchenCountView> {
    return this.boarding.kitchen(q.date);
  }

  @Get('students/:id')
  boarder(@Id() id: string): Promise<BoarderView> {
    return this.boarding.boarder(id);
  }
}

/** The writes: OWNER/ADMIN only (a hostel superintendent is an ADMIN for now, MB-13). */
@Controller('boarding')
@RequireModule('BOARDING')
@Roles('OWNER', 'ADMIN')
export class BoardingAdminController {
  constructor(private readonly boarding: BoardingService) {}

  @Post('rooms')
  createRoom(@Body() dto: CreateRoomDto): Promise<BoardingRoomView> {
    return this.boarding.createRoom(dto);
  }

  @Patch('rooms/:id')
  updateRoom(@Id() id: string, @Body() dto: UpdateRoomDto): Promise<BoardingRoomView> {
    return this.boarding.updateRoom(id, dto);
  }

  @Post('allotments')
  allot(@Body() dto: CreateAllotmentDto): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    return this.boarding.allot(dto);
  }

  @Post('allotments/:id/move')
  move(
    @Id() id: string,
    @Body() dto: MoveAllotmentDto,
  ): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    return this.boarding.move(id, dto);
  }

  /** What an end on that day would cancel, and what would refuse it (changes nothing). */
  @Get('allotments/:id/end-preview')
  endPreview(@Id() id: string, @Query() q: EndPreviewQueryDto): Promise<BoardingEndPreview> {
    return this.boarding.endPreview(id, q.toDate);
  }

  @Get('meal-members/:id/end-preview')
  memberEndPreview(@Id() id: string, @Query() q: EndPreviewQueryDto): Promise<BoardingEndPreview> {
    return this.boarding.memberEndPreview(id, q.toDate);
  }

  @Patch('allotments/:id/end')
  end(
    @Id() id: string,
    @Body() dto: EndAllotmentDto,
  ): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    return this.boarding.end(id, dto);
  }

  @Post('meal-plans')
  createMealPlan(@Body() dto: CreateMealPlanDto): Promise<MealPlanView> {
    return this.boarding.createMealPlan(dto);
  }

  @Patch('meal-plans/:id')
  updateMealPlan(@Id() id: string, @Body() dto: UpdateMealPlanDto): Promise<MealPlanView> {
    return this.boarding.updateMealPlan(id, dto);
  }

  @Post('meal-plans/:id/members')
  addMember(
    @Id() id: string,
    @Body() dto: CreateMealMemberDto,
  ): Promise<BoardingChangeResult<MealPlanMemberView>> {
    return this.boarding.addMember(id, dto);
  }

  @Patch('meal-members/:id/end')
  endMember(
    @Id() id: string,
    @Body() dto: EndMealMemberDto,
  ): Promise<BoardingChangeResult<MealPlanMemberView>> {
    return this.boarding.endMember(id, dto);
  }

  @Post('absences')
  addAbsence(@Body() dto: CreateMealAbsenceDto): Promise<MealAbsenceView> {
    return this.boarding.addAbsence(dto);
  }

  @Delete('absences/:id')
  @HttpCode(200)
  async removeAbsence(@Id() id: string): Promise<{ ok: true }> {
    await this.boarding.removeAbsence(id);
    return { ok: true };
  }
}

@Module({
  imports: [FeesModule],
  controllers: [BoardingController, BoardingAdminController, BazarController],
  providers: [BoardingService, BoardingRoster, BazarService],
})
export class BoardingModule implements OnModuleInit {
  constructor(
    private readonly roster: FeeAudienceRoster,
    private readonly boardingRoster: BoardingRoster,
  ) {}

  /** The module's part in fees (FeeAudienceRoster), registered once at start. */
  onModuleInit(): void {
    this.roster.register(this.boardingRoster);
  }
}
