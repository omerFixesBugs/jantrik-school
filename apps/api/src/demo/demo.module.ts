import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Query,
  Res,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  DEMO_ACCOUNTS,
  DEMO_LOCKED,
  DEMO_STAFF_PASSWORD,
  normalizeBdPhone,
  type DemoInboxMessage,
  type DemoInfo,
} from '@jantrik/shared';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { apiError } from '../common/api-error.js';
import { DEMO_LOCKED_ROUTE, Public } from '../common/decorators.js';
import type { Env } from '../config/env.js';
import { REDIS } from '../redis/redis.constants.js';
import { readDemoInbox } from '../sms/sms.providers.js';

/**
 * The demo server's locks (JANTRIK_DEMO, docs/deploy-demo.md): a `@DemoLocked()` route answers
 * 403 DEMO_LOCKED there, so one visitor cannot spoil the shared institutes for the next one before
 * the nightly reset (a password, a role, the payment gateway). Runs after authentication, so a
 * signed-out request still gets its 401 first. Elsewhere it lets everything through.
 */
@Injectable()
export class DemoLockGuard implements CanActivate {
  private readonly demo: boolean;

  constructor(
    private readonly reflector: Reflector,
    config: ConfigService<Env, true>,
  ) {
    this.demo = config.get('JANTRIK_DEMO', { infer: true });
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.demo) return true;
    const locked = this.reflector.getAllAndOverride<boolean | undefined>(DEMO_LOCKED_ROUTE, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (locked) {
      throw apiError(403, DEMO_LOCKED, 'This change is switched off on the demo');
    }
    return true;
  }
}

/**
 * The demo server's public endpoints (no login), 404 anywhere else:
 * - `GET /public/demo`: the "Try Jantrik" page's accounts and the seeded staff password (public);
 * - `GET /public/demo/inbox[?phone=]`: the demo inbox, the last 15 minutes' messages to the seed's
 *   phones (sign-in codes included), newest first.
 * Never cached. The ordinary per-address limit for requests without a login applies.
 */
@Controller('public/demo')
@Public()
export class DemoController {
  private readonly demo: boolean;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.demo = config.get('JANTRIK_DEMO', { infer: true });
  }

  @Get()
  info(@Res({ passthrough: true }) res: Response): DemoInfo {
    this.assertDemo(res);
    return { accounts: [...DEMO_ACCOUNTS], password: DEMO_STAFF_PASSWORD };
  }

  @Get('inbox')
  inbox(
    @Res({ passthrough: true }) res: Response,
    @Query('phone') phone?: unknown,
  ): Promise<DemoInboxMessage[]> {
    this.assertDemo(res);
    if (phone === undefined || phone === '') return readDemoInbox(this.redis, new Date());
    if (typeof phone !== 'string') return Promise.resolve([]);
    const e164 = normalizeBdPhone(phone);
    if (!e164) return Promise.resolve([]);
    return readDemoInbox(this.redis, new Date(), e164);
  }

  private assertDemo(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    if (!this.demo) throw new NotFoundException();
  }
}

@Module({ controllers: [DemoController], providers: [DemoLockGuard], exports: [DemoLockGuard] })
export class DemoModule {}
