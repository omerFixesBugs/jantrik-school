import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
  type PipeTransform,
} from '@nestjs/common';
import {
  KIOSK_LOGIN_CLIENT,
  KIOSK_LOGIN_COOKIE,
  kioskPairSchema,
  kioskPairingSchema,
  kioskPhotoTicketSchema,
  kioskTapsSchema,
  type KioskLoginConfig,
  type KioskLoginList,
  type KioskLoginView,
  type KioskPairResult,
  type KioskPairingStatus,
  type KioskPairingView,
  type KioskSeenResult,
  type KioskTapsResult,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { WEB_CLIENT_HEADER } from '../auth/auth.controller.js';
import { apiError } from '../common/api-error.js';
import { NoRateLimit, Public, RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { sendStoredImage } from '../files/files.module.js';
import { KioskContextInterceptor } from '../tenancy/kiosk-transaction.service.js';
import { KioskAuthGuard, readKioskCookie } from './kiosk-login.guard.js';
import { KioskLoginService } from './kiosk-login.service.js';
import { KioskService } from './kiosk.service.js';

export class KioskLoginTapsDto extends zodDto(kioskTapsSchema) {}
export class KioskPairingDto extends zodDto(kioskPairingSchema) {}
export class KioskPairDto extends zodDto(kioskPairSchema) {}

/** An id, checked and in lower case as the database returns it (KioskController's pattern). */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};

/**
 * The kiosk login's own routes (phase 2 item 9c, Tier C; docs/devices.md → Kiosk login), for a
 * tablet paired with a kiosk: the kiosk's config, taps, heartbeat and photos, the same as a
 * person's kiosk page gets them (KioskService), for the login's own kiosk only (no id in the
 * path). No person's session reaches them (`@Public`: no token is read; KioskAuthGuard refuses an
 * Authorization header), and the login reaches nothing else. The address's limit is the guard's
 * (300 a minute), the login's taps' KioskService's.
 */
@Controller('kiosk')
@Public()
@NoRateLimit()
@UseGuards(KioskAuthGuard)
@UseInterceptors(KioskContextInterceptor)
export class KioskLoginController {
  constructor(
    private readonly kiosk: KioskService,
    private readonly logins: KioskLoginService,
    private readonly context: RequestContext,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  /** The kiosk's config and the login's name; the cookie is set again. */
  @Get('config')
  async config(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<KioskLoginConfig> {
    const login = this.context.requireKiosk();
    const config = await this.kiosk.config(login.deviceId);
    this.logins.renewCookie(req, res);
    res.setHeader('Cache-Control', 'no-store');
    return { ...config, login: { id: login.credentialId, name: login.name } };
  }

  /** As POST /attendance/kiosk/:deviceId/taps, with the login's own limits too. */
  @Post('taps')
  @HttpCode(200)
  taps(
    @Body() dto: KioskLoginTapsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<KioskTapsResult> {
    return this.kiosk.taps(this.context.requireKiosk().deviceId, dto, res);
  }

  /** The page's heartbeat, every 60 seconds; the cookie is set again. */
  @Post('seen')
  @HttpCode(200)
  async seen(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<KioskSeenResult> {
    const result = await this.kiosk.seen(this.context.requireKiosk().deviceId);
    this.logins.renewCookie(req, res);
    return result;
  }

  /** The tapped student's photo through the tap's ticket (120 seconds, this login only). */
  @Get('photo/:ticket')
  async photo(
    @Param('ticket') ticket: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!kioskPhotoTicketSchema.safeParse(ticket).success) {
      throw apiError(404, 'NOT_FOUND', 'No image');
    }
    const deviceId = this.context.requireKiosk().deviceId;
    await sendStoredImage(this.files, await this.kiosk.photoFileId(deviceId, ticket), req, res);
  }
}

/**
 * POST /kiosk/pair (no session): a tablet trades a pairing code for its kiosk login, set as the
 * `jantrik_kiosk` cookie. `X-Jantrik-Client: kiosk`, JSON only and Fetch Metadata (configureApp),
 * the address's ordinary limit and the wrong codes' limits (KioskLoginService).
 */
@Controller('kiosk')
@Public()
export class KioskPairController {
  constructor(private readonly logins: KioskLoginService) {}

  @Post('pair')
  @HttpCode(200)
  async pair(
    @Body() dto: KioskPairDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<KioskPairResult> {
    if (req.get(WEB_CLIENT_HEADER) !== KIOSK_LOGIN_CLIENT) {
      throw apiError(403, 'KIOSK_CLIENT_REQUIRED', 'Kiosk requests come from the kiosk page');
    }
    // A tablet paired again sends its old cookie (Path=/api/kiosk): that login is given up.
    const old = readKioskCookie(req.cookies?.[KIOSK_LOGIN_COOKIE]);
    const { result, cookie } = await this.logins.pair(dto.code, req.ip, res, old);
    res.cookie(KIOSK_LOGIN_COOKIE, cookie, this.logins.cookieOptions());
    res.setHeader('Cache-Control', 'no-store');
    return result;
  }
}

/**
 * A kiosk's tablet logins on the devices screen (OWNER/ADMIN, module ATTENDANCE): a pairing code
 * and its state, the list, and revoking one at once.
 */
@Controller('attendance/devices')
@RequireModule('ATTENDANCE')
@Roles('OWNER', 'ADMIN')
export class KioskLoginsController {
  constructor(private readonly logins: KioskLoginService) {}

  /** `{name}`: a code for one tablet (shown once; 10 minutes; a new one replaces it). */
  @Post(':id/kiosk-pairing')
  @HttpCode(200)
  makePairing(
    @Param('id', ParseUUIDPipe, lowerCase) id: string,
    @Body() dto: KioskPairingDto,
  ): Promise<KioskPairingView> {
    return this.logins.makePairing(id, dto.name);
  }

  /** A code's state: pending, used (when, which login), expired or ended unused. Never the code. */
  @Get(':id/kiosk-pairing/:pairingId')
  pairingStatus(
    @Param('id', ParseUUIDPipe, lowerCase) id: string,
    @Param('pairingId', ParseUUIDPipe, lowerCase) pairingId: string,
  ): Promise<KioskPairingStatus> {
    return this.logins.pairingStatus(id, pairingId);
  }

  @Get(':id/kiosk-logins')
  list(@Param('id', ParseUUIDPipe, lowerCase) id: string): Promise<KioskLoginList> {
    return this.logins.list(id);
  }

  @Post(':id/kiosk-logins/:loginId/revoke')
  @HttpCode(200)
  revoke(
    @Param('id', ParseUUIDPipe, lowerCase) id: string,
    @Param('loginId', ParseUUIDPipe, lowerCase) loginId: string,
  ): Promise<KioskLoginView> {
    return this.logins.revoke(id, loginId);
  }
}
