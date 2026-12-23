import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  recycleBinListQuerySchema,
  recycleBinRestoreSchema,
  type RecycleBinList,
  type RecycleBinPreview,
  type RecycleBinRestored,
} from '@jantrik/shared';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { RecycleBinRegistry } from './recycle-bin.registry.js';
import { RecycleBinService } from './recycle-bin.service.js';

class RecycleBinListQueryDto extends zodDto(recycleBinListQuerySchema) {}
class RecycleBinRestoreDto extends zodDto(recycleBinRestoreSchema) {}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * The recycle bin (phase 2 item 7a, docs/recycle-bin.md), module CORE: OWNER/ADMIN see and restore
 * every item; a teacher only the items they deleted themselves (the owner's decision of 20 Dec
 * 2026, which replaced P2-7a.9; another's is 404 to them), of the kinds teachers restore.
 * Restoring a kind also needs its own module on (P2-7a.3). Deleting stays in each module's own
 * routes, which write the item first.
 */
@Controller('recycle-bin')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN', 'TEACHER')
export class RecycleBinController {
  constructor(private readonly bin: RecycleBinService) {}

  @Get()
  list(@Query() query: RecycleBinListQueryDto): Promise<RecycleBinList> {
    return this.bin.list(query);
  }

  @Get(':id')
  preview(@Id() id: string): Promise<RecycleBinPreview> {
    return this.bin.preview(id);
  }

  /**
   * 409 ALREADY_RESTORED, RESTORE_TAKEN, RESTORE_PARENT_GONE (with `parent`), RESTORE_TOO_LATE,
   * RESTORE_SCHEMA_CHANGED; 403 MODULE_OFF; 403 INSTITUTE_READ_ONLY like every write; a teacher's:
   * 403 RESTORE_ADMIN_ONLY (a kind teachers never restore) or the module's own (NOT_ASSIGNED).
   * A student into a full section: 409 SECTION_FULL unless `overrideCapacity` (the body is
   * optional).
   */
  @Post(':id/restore')
  @HttpCode(200)
  restore(@Id() id: string, @Body() body: RecycleBinRestoreDto): Promise<RecycleBinRestored> {
    return this.bin.restore(id, body);
  }
}

/**
 * The bin's service and adapters' registry. Modules whose deletes keep their work (the exams'
 * question bank and papers, the routine) import this and register their kind's adapter at
 * start-up; it imports none of them. The log retention job imports it for the purge.
 */
@Module({
  controllers: [RecycleBinController],
  providers: [RecycleBinService, RecycleBinRegistry],
  exports: [RecycleBinService, RecycleBinRegistry],
})
export class RecycleBinModule {}
