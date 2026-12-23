import {
  Body,
  Controller,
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
import {
  assignTransportSchema,
  createTransportRouteSchema,
  createTransportStopSchema,
  createTransportVehicleSchema,
  endTransportAssignmentSchema,
  orderTransportStopsSchema,
  transportCandidatesQuerySchema,
  transportRosterCsvQuerySchema,
  updateTransportRouteSchema,
  updateTransportStopSchema,
  updateTransportVehicleSchema,
  type ChildTransport,
  type StudentTransport,
  type TransportAssignResult,
  type TransportCandidate,
  type TransportClassOption,
  type TransportRouteDetail,
  type TransportRouteListItem,
  type TransportStopView,
  type TransportVehicleView,
} from '@jantrik/shared';
import type { Response } from 'express';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { TransportAccessService } from './transport-access.service.js';
import { TransportFleetService } from './transport-fleet.service.js';
import { TransportRidersService } from './transport-riders.service.js';

class CreateVehicleDto extends zodDto(createTransportVehicleSchema) {}
class UpdateVehicleDto extends zodDto(updateTransportVehicleSchema) {}
class CreateRouteDto extends zodDto(createTransportRouteSchema) {}
class UpdateRouteDto extends zodDto(updateTransportRouteSchema) {}
class CreateStopDto extends zodDto(createTransportStopSchema) {}
class UpdateStopDto extends zodDto(updateTransportStopSchema) {}
class OrderStopsDto extends zodDto(orderTransportStopsSchema) {}
class AssignDto extends zodDto(assignTransportSchema) {}
class EndDto extends zodDto(endTransportAssignmentSchema) {}
class CandidatesQueryDto extends zodDto(transportCandidatesQuerySchema) {}
class RosterCsvQueryDto extends zodDto(transportRosterCsvQuerySchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

/**
 * Transport (phase 2 item 5, docs/transport.md). Module TRANSPORT (the owner's decision of 20 Dec
 * 2026, docs/plans/phase2.md → Module keys, P2-MK.5). Every staff role reads the vehicles, routes,
 * rosters and a student's stop; OWNER and ADMIN write, and only they get the guardians' phones,
 * the CSV and the picker (P2-5.2).
 */
@Controller('transport')
@RequireModule('TRANSPORT')
@Roles('OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF')
export class TransportController {
  constructor(
    private readonly fleet: TransportFleetService,
    private readonly riders: TransportRidersService,
  ) {}

  // ─────────────────────────── Vehicles ───────────────────────────

  @Get('vehicles')
  vehicles(): Promise<TransportVehicleView[]> {
    return this.fleet.vehicles();
  }

  @Post('vehicles')
  @Roles('OWNER', 'ADMIN')
  createVehicle(@Body() dto: CreateVehicleDto): Promise<TransportVehicleView> {
    return this.fleet.createVehicle(dto);
  }

  @Patch('vehicles/:id')
  @Roles('OWNER', 'ADMIN')
  updateVehicle(@Id() id: string, @Body() dto: UpdateVehicleDto): Promise<TransportVehicleView> {
    return this.fleet.updateVehicle(id, dto);
  }

  // ─────────────────────────── Routes and stops ───────────────────────────

  @Get('routes')
  routes(): Promise<TransportRouteListItem[]> {
    return this.fleet.routes();
  }

  @Post('routes')
  @Roles('OWNER', 'ADMIN')
  createRoute(@Body() dto: CreateRouteDto): Promise<TransportRouteListItem> {
    return this.fleet.createRoute(dto);
  }

  @Get('routes/:id')
  route(@Id() id: string): Promise<TransportRouteDetail> {
    return this.riders.detail(id);
  }

  @Patch('routes/:id')
  @Roles('OWNER', 'ADMIN')
  updateRoute(@Id() id: string, @Body() dto: UpdateRouteDto): Promise<TransportRouteListItem> {
    return this.fleet.updateRoute(id, dto);
  }

  /**
   * The roster as CSV (UTF-8 with a BOM, ASCII digits; the guardians' phones); at most
   * `TRANSPORT_LIMITS.rosterRows` students, with `X-Rows-Truncated: true` when more ride.
   */
  @Get('routes/:id/roster.csv')
  @Roles('OWNER', 'ADMIN')
  async rosterCsv(
    @Id() id: string,
    @Query() q: RosterCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { text, truncated } = await this.riders.rosterCsv(id, q.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="transport-roster.csv"');
    res.setHeader('Cache-Control', 'no-store');
    if (truncated) res.setHeader('X-Rows-Truncated', 'true');
    return text;
  }

  @Post('routes/:id/stops')
  @Roles('OWNER', 'ADMIN')
  addStop(@Id() id: string, @Body() dto: CreateStopDto): Promise<TransportStopView> {
    return this.fleet.addStop(id, dto);
  }

  @Put('routes/:id/stops/order')
  @Roles('OWNER', 'ADMIN')
  orderStops(@Id() id: string, @Body() dto: OrderStopsDto): Promise<TransportRouteListItem> {
    return this.fleet.orderStops(id, dto.ids);
  }

  @Patch('stops/:id')
  @Roles('OWNER', 'ADMIN')
  updateStop(@Id() id: string, @Body() dto: UpdateStopDto): Promise<TransportStopView> {
    return this.fleet.updateStop(id, dto);
  }

  // ─────────────────────────── Students ───────────────────────────

  @Get('classes')
  @Roles('OWNER', 'ADMIN')
  classes(): Promise<TransportClassOption[]> {
    return this.riders.classes();
  }

  @Get('candidates')
  @Roles('OWNER', 'ADMIN')
  candidates(@Query() q: CandidatesQueryDto): Promise<TransportCandidate[]> {
    return this.riders.candidates(q);
  }

  @Post('assignments')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  assign(@Body() dto: AssignDto): Promise<TransportAssignResult> {
    return this.riders.assign(dto);
  }

  @Post('assignments/:id/end')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  end(@Id() id: string, @Body() dto: EndDto): Promise<StudentTransport> {
    return this.riders.end(id, dto);
  }

  @Get('students/:id')
  student(@Id() id: string): Promise<StudentTransport> {
    return this.riders.student(id);
  }
}

/**
 * A guardian's own child's route, stop and driver, read only (404 for anyone else's child). Module
 * TRANSPORT too: without it the child card shows no transport line.
 */
@Controller('me/children')
@RequireModule('TRANSPORT')
@Roles('GUARDIAN')
export class ChildTransportController {
  constructor(private readonly riders: TransportRidersService) {}

  @Get(':id/transport')
  child(@Id() id: string): Promise<ChildTransport> {
    return this.riders.child(id);
  }
}

@Module({
  controllers: [TransportController, ChildTransportController],
  providers: [TransportAccessService, TransportFleetService, TransportRidersService],
})
export class TransportModule {}
