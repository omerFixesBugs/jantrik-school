import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  platformCreatePackageSchema,
  platformMovePackageSchema,
  platformUpdatePackageSchema,
  type PlatformPackage,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { PlatformRoute } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { PlatformDb, platformDbError } from './platform-db.js';

class CreatePackageDto extends zodDto(platformCreatePackageSchema) {}
class UpdatePackageDto extends zodDto(platformUpdatePackageSchema) {}
class MovePackageDto extends zodDto(platformMovePackageSchema) {}

/**
 * The list's packages (self-serve step 2c, docs/plans/self-serve-saas.md → SS-2c.1 to SS-2c.3):
 * Jantrik's own, made and changed by a platform admin, never deleted (off sale hides one). Each
 * change goes through an audited platform function that validates it again (PLATFORM_BAD_PACKAGE).
 * The times are passed on as the database wrote them (microseconds kept): an edit sends its
 * `updatedAt` back and the database compares it exactly.
 */
@Injectable()
export class PlatformPackagesService {
  constructor(private readonly db: PlatformDb) {}

  async list(): Promise<PlatformPackage[]> {
    const [row] = await this.db.tx.$queryRaw<{ v: PlatformPackage[] }[]>`
      SELECT platform_list_packages() AS v`;
    return row?.v ?? [];
  }

  private async one(id: string): Promise<PlatformPackage> {
    const found = (await this.list()).find((p) => p.id === id);
    if (!found) throw new Error('A package just written is not in the list');
    return found;
  }

  async create(
    input: z.output<typeof platformCreatePackageSchema>,
    ip: string,
  ): Promise<PlatformPackage> {
    const [row] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT platform_create_package(${input.nameBn}, ${input.nameEn},
        ${JSON.stringify(input.modules)}::jsonb, ${JSON.stringify(input.bands)}::jsonb,
        ${input.onSale}, ${ip})::text AS id`.catch(platformDbError);
    return this.one(row!.id);
  }

  async update(
    id: string,
    input: z.output<typeof platformUpdatePackageSchema>,
    ip: string,
  ): Promise<PlatformPackage> {
    await this.busyAfter5s();
    await this.db.tx.$executeRaw`
      SELECT platform_update_package(${id}::uuid, ${input.nameBn}, ${input.nameEn},
        ${JSON.stringify(input.modules)}::jsonb, ${JSON.stringify(input.bands)}::jsonb,
        ${input.onSale}, ${input.updatedAt}::timestamptz, ${ip})`.catch(platformDbError);
    return this.one(id);
  }

  async move(id: string, direction: 'UP' | 'DOWN', ip: string): Promise<PlatformPackage[]> {
    await this.busyAfter5s();
    await this.db.tx.$executeRaw`
      SELECT platform_move_package(${id}::uuid, ${direction}, ${ip})`.catch(platformDbError);
    return this.list();
  }

  /**
   * An edit or move waits for a package that a new institute's request holds (`FOR SHARE`, up to
   * 60 s while the institute is made): 5 s at most, then 409 BUSY with Retry-After (55P03, the
   * global PrismaErrorFilter), instead of running into the request's own time limit (a 500).
   */
  private async busyAfter5s(): Promise<void> {
    await this.db.tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  }
}

/** Platform session routes only: an institute's token is refused by the platform guard. */
@Controller('platform/packages')
@PlatformRoute()
export class PlatformPackagesController {
  constructor(private readonly packages: PlatformPackagesService) {}

  @Get()
  list(): Promise<PlatformPackage[]> {
    return this.packages.list();
  }

  @Post()
  create(@Body() dto: CreatePackageDto, @Req() req: Request): Promise<PlatformPackage> {
    return this.packages.create(dto, req.ip ?? 'unknown');
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePackageDto,
    @Req() req: Request,
  ): Promise<PlatformPackage> {
    return this.packages.update(id, dto, req.ip ?? 'unknown');
  }

  /** One place up or down the list (SS-2c.3); the whole list in its new order. */
  @Post(':id/move')
  @HttpCode(200)
  move(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MovePackageDto,
    @Req() req: Request,
  ): Promise<PlatformPackage[]> {
    return this.packages.move(id, dto.direction, req.ip ?? 'unknown');
  }
}
