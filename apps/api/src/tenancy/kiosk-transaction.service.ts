import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { withContext, type TenantTx } from '@jantrik/db';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { RequestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CALL_TIMEOUT_MS, withRedisDeadline } from '../redis/redis-deadline.js';
import { REDIS } from '../redis/redis.constants.js';
import { REQUEST_TX_TIMEOUT_MS } from './request-transaction.service.js';

/**
 * What the kiosk guard read from a request's `jantrik_kiosk` cookie (phase 2 item 9c): the
 * institute it names and its token's SHA-256. Not yet checked against the database.
 */
export interface KioskLoginClaim {
  tenantId: string;
  tokenHash: string;
  /** The request's address (a valid IP, else null), for the login's last_ip. */
  ip: string | null;
}

/** A request the kiosk guard let through carries its claim. */
export type KioskClaimRequest = Request & { kioskClaim?: KioskLoginClaim };

/** last_used_at and last_ip are written at most this often per login. */
export const KIOSK_LOGIN_TOUCH_SEC = 300;
const touchKey = (credentialId: string) => `kiosk-login-used:${credentialId}`;

/**
 * A kiosk login's request (phase 2 item 9c, Tier C; docs/auth.md → Kiosk logins): one RLS
 * transaction signed with the cookie's institute and no person, `withContext({ tenantId })`. In
 * it, first, the login is found by its token's hash through RLS (so only in the institute the
 * cookie names): not revoked, of an active KIOSK device; the institute open (ACTIVE or TRIAL) and
 * its ATTENDANCE module on. Otherwise 401 (no such login: the page asks to pair again) or 403.
 * Then the request runs with the login as the request context's kiosk principal (never a
 * person's), `Db.tx` and `afterCommit` as usual; the kiosk functions check the login again.
 */
@Injectable()
export class KioskTransaction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async around<T>(claim: KioskLoginClaim, fn: () => Promise<T>): Promise<T> {
    let committed: (() => unknown)[] = [];
    const result = await withContext(
      this.prisma.client,
      { tenantId: claim.tenantId },
      async (tx) => {
        // Schema-qualified, like the person's request check (P1-J8 review).
        const [row] = await tx.$queryRaw<
          { id: string; device_id: string; name: string; status: string; module: boolean }[]
        >`
          SELECT c.id, c.device_id, c.name, t.status::text AS status,
                 EXISTS (SELECT 1 FROM public.tenant_modules m
                         WHERE m.module_key = 'ATTENDANCE' AND m.enabled) AS module
          FROM public.kiosk_credentials c
          JOIN public.attendance_devices d ON d.tenant_id = c.tenant_id AND d.id = c.device_id
          CROSS JOIN public.tenants t
          WHERE c.token_hash = ${claim.tokenHash} AND c.revoked_at IS NULL
            AND d.is_active AND d.kind = 'KIOSK'`;
        if (!row) throw new UnauthorizedException();
        if (!['ACTIVE', 'TRIAL'].includes(row.status) || !row.module) {
          throw new ForbiddenException('No access to this tenant');
        }
        this.context.setKiosk({
          tenantId: claim.tenantId,
          credentialId: row.id,
          deviceId: row.device_id,
          name: row.name,
        });
        await this.touch(tx, row.id, claim.ip);
        this.context.beginTransaction(tx);
        try {
          const value = await fn();
          committed = this.context.endTransaction();
          return value;
        } catch (error) {
          this.context.endTransaction(); // rollback: drop side effects
          throw error;
        }
      },
      { timeout: REQUEST_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
    await this.context.runAfterCommit(committed);
    return result;
  }

  /** last_used_at and last_ip, at most every KIOSK_LOGIN_TOUCH_SEC (a heartbeat comes a minute). */
  private async touch(tx: TenantTx, credentialId: string, ip: string | null): Promise<void> {
    const due = await withRedisDeadline(
      () => this.redis.set(touchKey(credentialId), '1', 'EX', KIOSK_LOGIN_TOUCH_SEC, 'NX'),
      REDIS_CALL_TIMEOUT_MS,
      'SERVICE_UNAVAILABLE',
    );
    if (due !== 'OK') return;
    await tx.$executeRaw`
      UPDATE public.kiosk_credentials
      SET last_used_at = now(), last_ip = ${ip}::inet, updated_at = now()
      WHERE id = ${credentialId}::uuid`;
  }
}

/**
 * The kiosk login's routes (`@UseInterceptors` on KioskLoginController, after KioskAuthGuard):
 * every request in KioskTransaction. Without the guard's claim nothing runs (401).
 */
@Injectable()
export class KioskContextInterceptor implements NestInterceptor {
  constructor(private readonly transaction: KioskTransaction) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const claim = ctx.switchToHttp().getRequest<KioskClaimRequest>().kioskClaim;
    if (!claim) throw new UnauthorizedException();
    return from(
      this.transaction.around(claim, () =>
        lastValueFrom(next.handle(), { defaultValue: undefined }),
      ),
    );
  }
}
