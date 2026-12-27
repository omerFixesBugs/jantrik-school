import { BullModule } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  Header,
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
  UseInterceptors,
  type PipeTransform,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  CARD_IMPORT_MAX_BYTES,
  DEVICE_IMPORT_MAX_BYTES,
  DEVICE_LOG_MAX_BYTES,
  addPersonCardSchema,
  cardAssignListQuerySchema,
  cardPersonQuerySchema,
  createDeviceSchema,
  deviceCommandsQuerySchema,
  deviceDefaultsSchema,
  deviceImportQuerySchema,
  deviceLogQuerySchema,
  devicePeopleCsvQuerySchema,
  devicePeopleQuerySchema,
  endPersonCardSchema,
  kioskPhotoTicketSchema,
  kioskTapsSchema,
  personCardsCsvQuerySchema,
  personCardsQuerySchema,
  punchFeedQuerySchema,
  removeFromDevicesSchema,
  reviewPunchSchema,
  setDeviceUserIdSchema,
  staffRangeCheckQuerySchema,
  updateDeviceSchema,
  type AddCardResult,
  type CardAssignList,
  type CardImportResult,
  type CloseFromDeviceResult,
  type CreatedDevice,
  type DeviceAddress,
  type DeviceAlert,
  type DeviceCommandView,
  type DeviceDefaultsResult,
  type DeviceIdCollisionView,
  type DeviceImportResult,
  type DeviceList,
  type DeviceLogImportView,
  type DeviceLogPreview,
  type DevicePeopleList,
  type DeviceSyncResult,
  type DeviceView,
  type FeedPunch,
  type HikCredentials,
  type KioskConfig,
  type KioskSeenResult,
  type KioskTapsResult,
  type KioskView,
  type PersonCards,
  type PersonCardsList,
  type PersonCardView,
  type PunchFeed,
  type RemoveFromDevicesResult,
  type SetDeviceIdResult,
  type StaffRangeCheck,
  type StaleDevicePerson,
  type TrustAddressResult,
  type UnknownDeviceId,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { apiError } from '../common/api-error.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { sendStoredImage } from '../files/files.module.js';
import { DeviceAlertsService } from './device-alerts.service.js';
import { DeviceAttendanceService } from './device-attendance.service.js';
import { DeviceLogImportService, type UploadedLog } from './device-log-import.service.js';
import { DevicePeopleCsvService } from './device-people-csv.service.js';
import { DevicePeopleRoster } from './device-people-roster.js';
import { DevicePeopleService } from './device-people.service.js';
import { DevicePunchesService } from './device-punches.service.js';
import { DeviceRegistersService } from './device-registers.service.js';
import { DeviceRetentionService } from './device-retention.service.js';
import { DEVICES_QUEUE } from './devices.constants.js';
import { DevicesProcessor } from './devices.processor.js';
import { DevicesService } from './devices.service.js';
import {
  KioskLoginController,
  KioskLoginsController,
  KioskPairController,
} from './kiosk-login.controller.js';
import { KioskAuthGuard } from './kiosk-login.guard.js';
import { KioskLoginService } from './kiosk-login.service.js';
import { KioskService } from './kiosk.service.js';
import { PersonCardsCsvService } from './person-cards-csv.service.js';
import { PersonCardsService } from './person-cards.service.js';
import { PunchProcessingService } from './punch-processing.service.js';
import { PunchReviewEffects } from './punch-review-effects.js';

export class CreateDeviceDto extends zodDto(createDeviceSchema) {}
export class UpdateDeviceDto extends zodDto(updateDeviceSchema) {}
export class DeviceCommandsQueryDto extends zodDto(deviceCommandsQuerySchema) {}
export class PunchFeedQueryDto extends zodDto(punchFeedQuerySchema) {}
export class ReviewPunchDto extends zodDto(reviewPunchSchema) {}
export class DevicePeopleQueryDto extends zodDto(devicePeopleQuerySchema) {}
export class SetDeviceUserIdDto extends zodDto(setDeviceUserIdSchema) {}
export class DeviceDefaultsDto extends zodDto(deviceDefaultsSchema) {}
export class DevicePeopleCsvQueryDto extends zodDto(devicePeopleCsvQuerySchema) {}
export class DeviceImportQueryDto extends zodDto(deviceImportQuerySchema) {}
export class RemoveFromDevicesDto extends zodDto(removeFromDevicesSchema) {}
export class StaffRangeCheckQueryDto extends zodDto(staffRangeCheckQuerySchema) {}
export class DeviceLogQueryDto extends zodDto(deviceLogQuerySchema) {}
export class PersonCardsQueryDto extends zodDto(personCardsQuerySchema) {}
export class CardPersonQueryDto extends zodDto(cardPersonQuerySchema) {}
export class CardAssignListQueryDto extends zodDto(cardAssignListQuerySchema) {}
export class AddPersonCardDto extends zodDto(addPersonCardSchema) {}
export class EndPersonCardDto extends zodDto(endPersonCardSchema) {}
export class PersonCardsCsvQueryDto extends zodDto(personCardsCsvQuerySchema) {}
export class KioskTapsDto extends zodDto(kioskTapsSchema) {}

/**
 * One file, no other fields; the device and the mapping travel in the query. Browsers send the
 * file name as UTF-8 without saying so; multer would read it as latin1 ("হাজিরা.xlsx" garbled).
 */
const logUpload = () =>
  FileInterceptor('file', {
    defParamCharset: 'utf8',
    limits: { fileSize: DEVICE_LOG_MAX_BYTES, files: 1, fields: 0 },
  });

/** Attendance devices: OWNER/ADMIN, module ATTENDANCE. */
@Controller('attendance/devices')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly punches: DevicePunchesService,
    private readonly alertsService: DeviceAlertsService,
  ) {}

  /** Every device with its state, and the server and port the setup guide shows. */
  @Get()
  list(): Promise<DeviceList> {
    return this.devices.list();
  }

  /** A Hikvision terminal's key, user name and password come back here once (never cached). */
  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Body() dto: CreateDeviceDto): Promise<CreatedDevice> {
    return this.devices.create(dto);
  }

  /** The live feed, newest first; `after` for the poll, `flagged=1` for the review list. */
  @Get('punches')
  feed(@Query() query: PunchFeedQueryDto): Promise<PunchFeed> {
    return this.punches.feed(query);
  }

  @Post('punches/:id/review')
  @HttpCode(200)
  review(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewPunchDto): Promise<FeedPunch> {
    return this.punches.review(id, dto.action);
  }

  @Get('unknown-ids')
  unknownIds(): Promise<UnknownDeviceId[]> {
    return this.punches.unknownIds();
  }

  @Get('alerts')
  alerts(): Promise<DeviceAlert[]> {
    return this.alertsService.alerts();
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDeviceDto,
  ): Promise<DeviceView> {
    return this.devices.update(id, dto);
  }

  /** Send every active person's ID and name to the device. */
  @Post(':id/sync')
  @HttpCode(200)
  sync(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceSyncResult> {
    return this.devices.sync(id);
  }

  /** A Hikvision terminal's new key, user name and password (the old ones stop at once). */
  @Post(':id/hik-key')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  newHikKey(@Param('id', ParseUUIDPipe) id: string): Promise<HikCredentials> {
    return this.devices.newHikKey(id);
  }

  @Get(':id/commands')
  commands(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DeviceCommandsQueryDto,
  ): Promise<DeviceCommandView[]> {
    return this.devices.commands(id, query.status);
  }

  @Get(':id/ips')
  addresses(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceAddress[]> {
    return this.devices.addresses(id);
  }

  @Post(':id/ips/:ipId/trust')
  @HttpCode(200)
  trust(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ipId', ParseUUIDPipe) ipId: string,
  ): Promise<TrustAddressResult> {
    return this.devices.trust(id, ipId);
  }

  @Post(':id/ips/:ipId/revoke')
  @HttpCode(200)
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ipId', ParseUUIDPipe) ipId: string,
  ): Promise<DeviceAddress> {
    return this.devices.revoke(id, ipId);
  }
}

/** Registers from device punches: OWNER/ADMIN, module ATTENDANCE. */
@Controller('attendance/sections')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class DeviceRegistersController {
  constructor(private readonly registers: DeviceRegistersService) {}

  /** Today's register of a section the cutoff held back, from its punches (after a confirm). */
  @Post(':id/close-from-device')
  closeFromDevice(@Param('id', ParseUUIDPipe) id: string): Promise<CloseFromDeviceResult> {
    return this.registers.closeFromDevice(id);
  }
}

/** People ↔ device IDs: OWNER/ADMIN, module ATTENDANCE. */
@Controller('attendance/device-people')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class DevicePeopleController {
  constructor(
    private readonly people: DevicePeopleService,
    private readonly csv: DevicePeopleCsvService,
  ) {}

  /** This year's students and the staff, each with their ID, suggested default and sync state. */
  @Get()
  list(@Query() query: DevicePeopleQueryDto): Promise<DevicePeopleList> {
    return this.people.list(query);
  }

  /** Set or clear one person's ID; a new ID is sent to every active device. */
  @Put()
  set(@Body() dto: SetDeviceUserIdDto): Promise<SetDeviceIdResult> {
    return this.people.set(dto);
  }

  @Get('collisions')
  collisions(): Promise<DeviceIdCollisionView[]> {
    return this.people.collisions();
  }

  /** Default IDs for people without one: a dry run, then the same with dryRun false. */
  @Post('defaults')
  @HttpCode(200)
  defaults(@Body() dto: DeviceDefaultsDto): Promise<DeviceDefaultsResult> {
    return this.people.defaults(dto);
  }

  /** Everyone with their ID or suggested default: UTF-8 with a BOM, ASCII digits. */
  @Get('csv')
  async exportCsv(
    @Query() query: DevicePeopleCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, csv } = await this.csv.exportCsv(query.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }

  /** multipart/form-data with `file` (.csv, at most 1 MB); apply=1 writes the OK rows. */
  @Post('import')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: DEVICE_IMPORT_MAX_BYTES, files: 1, fields: 0 } }),
  )
  importCsv(
    @Query() query: DeviceImportQueryDto,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
  ): Promise<DeviceImportResult> {
    return this.csv.importCsv(file, query.apply);
  }

  /** People no longer active whose ID a device still has. */
  @Get('stale')
  stale(): Promise<StaleDevicePerson[]> {
    return this.people.stale();
  }

  @Post('remove-from-devices')
  @HttpCode(200)
  removeFromDevices(@Body() dto: RemoveFromDevicesDto): Promise<RemoveFromDevicesResult> {
    return this.people.removeFromDevices(dto.deviceUserIds);
  }

  /** For the settings form: current students' code numbers within a staff start's 1000. */
  @Get('staff-range-check')
  staffRangeCheck(@Query() query: StaffRangeCheckQueryDto): Promise<StaffRangeCheck> {
    return this.people.staffRangeCheck(query.start);
  }
}

/**
 * Device log files (docs/devices.md → Importing a log file): OWNER/ADMIN, module ATTENDANCE.
 * multipart/form-data with `file` (attlog.dat, .csv or .xlsx, at most 8 MB).
 */
@Controller('attendance/device-imports')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class DeviceLogImportsController {
  constructor(private readonly imports: DeviceLogImportService) {}

  @Get()
  list(): Promise<DeviceLogImportView[]> {
    return this.imports.list();
  }

  /** Every row's group, totals and samples; nothing is stored. */
  @Post('preview')
  @HttpCode(200)
  @UseInterceptors(logUpload())
  preview(
    @Query() query: DeviceLogQueryDto,
    @UploadedFile() file: UploadedLog | undefined,
  ): Promise<DeviceLogPreview> {
    return this.imports.preview(file, query);
  }

  /** Stores the new punches in one batch (the same file again stores nothing). */
  @Post()
  @UseInterceptors(logUpload())
  confirm(
    @Query() query: DeviceLogQueryDto,
    @UploadedFile() file: UploadedLog | undefined,
  ): Promise<DeviceLogImportView> {
    return this.imports.confirm(file, query);
  }
}

/** One CSV file, no other fields (more than 1 MB is a plain 413). */
const cardsUpload = () =>
  FileInterceptor('file', { limits: { fileSize: CARD_IMPORT_MAX_BYTES, files: 1, fields: 0 } });

/**
 * RFID cards for students and staff (phase 2 item 9b-1, docs/devices.md → Cards): OWNER/ADMIN,
 * module ATTENDANCE. Card numbers are read only through these routes.
 */
@Controller('attendance')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class PersonCardsController {
  constructor(
    private readonly cards: PersonCardsService,
    private readonly csv: PersonCardsCsvService,
  ) {}

  /** Find a card number, a name or a code; active, ended or all; students or staff; paged. */
  @Get('cards')
  list(@Query() query: PersonCardsQueryDto): Promise<PersonCardsList> {
    return this.cards.list(query);
  }

  /** One student's or staff member's cards (`?studentId=` or `?staffUserId=`). */
  @Get('cards/person')
  person(@Query() query: CardPersonQueryDto): Promise<PersonCards> {
    return this.cards.person(query);
  }

  /**
   * Tap to assign on the kiosk (P2-9.17): this year's sections and a section's students in roll
   * order (`?sectionId=`) or the staff (`?staff=true`), with their device IDs and active cards.
   */
  @Get('cards/assign-list')
  assignList(@Query() query: CardAssignListQueryDto): Promise<CardAssignList> {
    return this.cards.assignList(query);
  }

  /** Everyone with their active cards: UTF-8 with a BOM, ASCII digits. */
  @Get('cards.csv')
  async exportCsv(
    @Query() query: PersonCardsCsvQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, csv } = await this.csv.exportCsv(query.locale);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }

  /** Add a card; someone without a device ID gets the default one. */
  @Post('cards')
  add(@Body() dto: AddPersonCardDto): Promise<AddCardResult> {
    return this.cards.add(dto);
  }

  /** End a card with a reason, from the copy last read (`updatedAt`). */
  @Post('cards/:id/end')
  @HttpCode(200)
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EndPersonCardDto,
  ): Promise<PersonCardView> {
    return this.cards.end(id, dto);
  }

  /** multipart/form-data with `file` (.csv, at most 1 MB): what each row would do. */
  @Post('cards/import/preview')
  @HttpCode(200)
  @UseInterceptors(cardsUpload())
  preview(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
  ): Promise<CardImportResult> {
    return this.csv.importCsv(file, false);
  }

  /** The same file again: its OK rows are written (checked again under the lock). */
  @Post('cards/import/apply')
  @HttpCode(200)
  @UseInterceptors(cardsUpload())
  apply(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
  ): Promise<CardImportResult> {
    return this.csv.importCsv(file, true);
  }
}

/**
 * A kiosk's id, checked and in lower case as the database returns it (donations' pattern): the
 * kiosk's limit keys and photo tickets compare ids as strings (review round 1 of #183).
 */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
const KioskId = () => Param('deviceId', ParseUUIDPipe, lowerCase);

/**
 * The card kiosk (phase 2 item 9b-2, docs/devices.md → Card kiosk): OWNER, ADMIN and STAFF (P2-9.10:
 * a dedicated STAFF account per kiosk is advised; teachers are not operators), module ATTENDANCE.
 * A tap answers only what the kiosk's panel shows; the photo comes through a short ticket, since
 * STAFF cannot read GET /students/:id/photo.
 */
@Controller('attendance')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN', 'STAFF')
export class KioskController {
  constructor(
    private readonly kiosk: KioskService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  /** The institute's active kiosks (the page's picker). */
  @Get('kiosks')
  list(): Promise<KioskView[]> {
    return this.kiosk.list();
  }

  @Get('kiosk/:deviceId/config')
  config(@KioskId() deviceId: string): Promise<KioskConfig> {
    return this.kiosk.config(deviceId);
  }

  /** `{taps: [{id, cardNo, at?}]}` (1 to 50): each answered IN, OUT, REPEAT, … in this order. */
  @Post('kiosk/:deviceId/taps')
  @HttpCode(200)
  taps(
    @KioskId() deviceId: string,
    @Body() dto: KioskTapsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<KioskTapsResult> {
    return this.kiosk.taps(deviceId, dto, res);
  }

  /** The page's heartbeat, every 60 seconds. */
  @Post('kiosk/:deviceId/seen')
  @HttpCode(200)
  seen(@KioskId() deviceId: string): Promise<KioskSeenResult> {
    return this.kiosk.seen(deviceId);
  }

  /** The tapped student's photo (JPEG) through the tap's ticket (120 seconds, this user only). */
  @Get('kiosk/:deviceId/photo/:ticket')
  async photo(
    @KioskId() deviceId: string,
    @Param('ticket') ticket: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!kioskPhotoTicketSchema.safeParse(ticket).success) {
      throw apiError(404, 'NOT_FOUND', 'No image');
    }
    await sendStoredImage(this.files, await this.kiosk.photoFileId(deviceId, ticket), req, res);
  }
}

@Module({
  // AttendanceSettingsService: the timezone, the device settings and working days.
  // AbsentSmsService: the absent SMS of device registers and the guardians' phones.
  // DEVICES_QUEUE: the receiver's process-punches jobs, the devices-tick and expire-punches
  // schedulers.
  imports: [AttendanceModule, BullModule.registerQueue({ name: DEVICES_QUEUE })],
  controllers: [
    DevicesController,
    DeviceRegistersController,
    DevicePeopleController,
    DeviceLogImportsController,
    PersonCardsController,
    KioskController,
    // 9c: a kiosk's own login (the tablet's routes, its pairing, and the devices screen's list).
    KioskLoginController,
    KioskPairController,
    KioskLoginsController,
  ],
  providers: [
    DevicesService,
    DevicePunchesService,
    DeviceAlertsService,
    PunchReviewEffects,
    DevicePeopleRoster,
    DevicePeopleService,
    DevicePeopleCsvService,
    PersonCardsService,
    PersonCardsCsvService,
    KioskService,
    KioskLoginService,
    KioskAuthGuard,
    DeviceAttendanceService,
    DeviceLogImportService,
    DeviceRegistersService,
    DeviceRetentionService,
    PunchProcessingService,
    DevicesProcessor,
  ],
  // For staff attendance: the punch lock a manual day takes, and who is active staff.
  exports: [DeviceAttendanceService, DevicePeopleRoster],
})
export class DevicesModule {}
