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

/** Options of KioskTransaction.around. */
export interface KioskRunOptions {
  /**
   * After the handler, read the login again and record its use when due (default true). False
   * only for a login giving itself up (a tablet paired again), whose handler revokes it.
   */
  touch?: boolean;
}

/**
 * A kiosk login's request (phase 2 item 9c, Tier C; docs/auth.md → Kiosk logins).
 *
 * 1. The login is found by its token's hash through RLS, so only in the institute the cookie
 *    names: one fixed statement in that institute's job context (find), before anything else.
 * 2. The request runs in one RLS transaction signed as that kiosk login, its institute and its
 *    login and no person, `withContext({ tenantId, kioskCredentialId })` (review of #185): the
 *    database tells it from our own jobs, so no check that lets a job through lets it through,
 *    and the kiosk functions read the login from the context. In it the login is read again (the
 *    token's hash too): active (not revoked, and used within KIOSK_LOGIN_IDLE_DAYS: the database's
 *    kiosk_credential_active, the owner's answer of 23 Dec), of an active KIOSK device; the
 *    institute open (ACTIVE or TRIAL) and its ATTENDANCE module on. Otherwise 401 (no such login:
 *    the page asks to pair again) or 403. Then the request runs with the login as the request context's kiosk
 *    principal (never a person's), `Db.tx` and `afterCommit` as usual.
 * 3. After the handler, every request reads its login again, and writes its use (last_used_at,
 *    last_ip) when due, at most every 5 minutes (review round 2 of #185): a login revoked while
 *    the request ran makes it fail (401) and roll back, so nothing it did is kept (a revoke not
 *    yet committed is ordered after it). The write locks the login's row last and the read locks
 *    nothing: every path takes the kiosk's row before the login's (a batch of taps, kiosk_seen,
 *    revoking, switching the kiosk off), so none waits for another in the opposite order (a
 *    deadlock).
 */
@Injectable()
export class KioskTransaction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async around<T>(
    claim: KioskLoginClaim,
    fn: () => Promise<T>,
    options: KioskRunOptions = {},
  ): Promise<T> {
    const loginId = await this.find(claim);
    if (!loginId) throw new UnauthorizedException();
    let committed: (() => unknown)[] = [];
    const result = await withContext(
      this.prisma.client,
      { tenantId: claim.tenantId, kioskCredentialId: loginId },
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
          WHERE c.id = (SELECT public.app_current_kiosk_credential_id())
            AND c.token_hash = ${claim.tokenHash}
            AND public.kiosk_credential_active(c.revoked_at, c.last_used_at, c.created_at)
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
        this.context.beginTransaction(tx);
        try {
          const value = await fn();
          if (options.touch !== false) await this.touch(tx, row.id, claim.ip);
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

  /**
   * The active login (kiosk_credential_active: not revoked, nor unused for KIOSK_LOGIN_IDLE_DAYS)
   * the cookie's token names, in the institute the cookie names (RLS), or null:
   * one fixed statement in a transaction of its own, signed as that institute's job (the login's
   * own context needs its id first). Nothing else runs in it, and it is read-only (review round 2
   * of #185, nit 3): signed as a job, it could otherwise write as one.
   */
  private async find(claim: KioskLoginClaim): Promise<string | null> {
    const [row] = await withContext(
      this.prisma.client,
      { tenantId: claim.tenantId },
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return tx.$queryRaw<{ id: string }[]>`
          SELECT c.id FROM public.kiosk_credentials c
          WHERE c.token_hash = ${claim.tokenHash}
            AND public.kiosk_credential_active(c.revoked_at, c.last_used_at, c.created_at)`;
      },
      { timeout: REQUEST_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
    return row?.id ?? null;
  }

  /**
   * After the handler, on every request: the login still active by kiosk_credential_active (a new
   * statement under READ COMMITTED, so it sees a revoke that committed while the handler waited),
   * else 401 and the whole request rolls back. Its use (last_used_at, last_ip) is written at most
   * every KIOSK_LOGIN_TOUCH_SEC (a heartbeat comes a minute) by the same statement, which moves
   * the login's KIOSK_LOGIN_IDLE_DAYS on; otherwise a plain read, which locks nothing.
   */
  private async touch(tx: TenantTx, credentialId: string, ip: string | null): Promise<void> {
    const due = await withRedisDeadline(
      () => this.redis.set(touchKey(credentialId), '1', 'EX', KIOSK_LOGIN_TOUCH_SEC, 'NX'),
      REDIS_CALL_TIMEOUT_MS,
      'SERVICE_UNAVAILABLE',
    );
    // As the login itself: kiosk_credentials_guard lets only it (or a job) record a use.
    const active =
      due === 'OK'
        ? await tx.$executeRaw`
            UPDATE public.kiosk_credentials
            SET last_used_at = now(), last_ip = ${ip}::inet, updated_at = now()
            WHERE id = ${credentialId}::uuid
              AND public.kiosk_credential_active(revoked_at, last_used_at, created_at)`
        : (
            await tx.$queryRaw<{ one: number }[]>`
              SELECT 1 AS one FROM public.kiosk_credentials
              WHERE id = ${credentialId}::uuid
                AND public.kiosk_credential_active(revoked_at, last_used_at, created_at)`
          ).length;
    if (active === 0) throw new UnauthorizedException();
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
