import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { KIOSK_LOGIN_CLIENT, KIOSK_LOGIN_COOKIE } from '@jantrik/shared';
import type { Redis } from 'ioredis';
import { WEB_CLIENT_HEADER } from '../auth/auth.controller.js';
import { apiError } from '../common/api-error.js';
import { revokedKioskKey } from '../common/revocation.js';
import { addressBucket, clientAddress } from '../ingest/ingest.service.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { REDIS_CALL_TIMEOUT_MS, withRedisDeadline } from '../redis/redis-deadline.js';
import { REDIS } from '../redis/redis.constants.js';
import type { KioskClaimRequest, KioskLoginClaim } from '../tenancy/kiosk-transaction.service.js';

/** Requests to the kiosk login's routes per address and minute, before the database. */
export const KIOSK_REQUESTS_PER_IP_PER_MIN = 300;

/** `<institute id>.<token>`: a UUID and 32 random bytes in base64url. */
const COOKIE_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

/** A kiosk login token's SHA-256, hex: what kiosk_credentials.token_hash holds. */
export const hashKioskToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The cookie's institute and token hash, or null for anything else. */
export function readKioskCookie(value: unknown): Omit<KioskLoginClaim, 'ip'> | null {
  if (typeof value !== 'string') return null;
  const match = COOKIE_RE.exec(value);
  if (!match) return null;
  return { tenantId: match[1]!, tokenHash: hashKioskToken(match[2]!) };
}

/**
 * The kiosk login's routes (phase 2 item 9c, Tier C; docs/auth.md → Kiosk logins), on
 * KioskLoginController: `X-Jantrik-Client: kiosk` (with the SameSite=Strict cookie, the CSRF
 * defence; Fetch Metadata and JSON-only run before, in configureApp), no Authorization header (a
 * person's session never reaches these routes), the address's limit (an IPv6 one by its /64)
 * before anything is looked up, a `jantrik_kiosk` cookie of the right shape and not on the revoked
 * list. The database check follows in KioskTransaction (KioskContextInterceptor). The cookie
 * (Path=/api/kiosk) is never sent to any other route, and a person's routes would not read it.
 */
@Injectable()
export class KioskAuthGuard implements CanActivate {
  constructor(
    private readonly limiter: RateLimiter,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<KioskClaimRequest>();
    if (req.get(WEB_CLIENT_HEADER) !== KIOSK_LOGIN_CLIENT) {
      throw apiError(403, 'KIOSK_CLIENT_REQUIRED', 'Kiosk requests come from the kiosk page');
    }
    if (req.headers.authorization !== undefined) throw new UnauthorizedException();
    const ip = clientAddress(req.ip);
    await withRedisDeadline(
      () =>
        this.limiter.consume({
          // An IPv6 address by its /64 (review of 9c, finding 2).
          key: `kiosk-ip:${addressBucket(ip)}`,
          limit: KIOSK_REQUESTS_PER_IP_PER_MIN,
          windowSec: 60,
        }),
      REDIS_CALL_TIMEOUT_MS,
      'SERVICE_UNAVAILABLE',
    );
    const cookie = readKioskCookie(req.cookies?.[KIOSK_LOGIN_COOKIE]);
    if (!cookie) throw new UnauthorizedException();
    const revoked = await withRedisDeadline(
      () => this.redis.exists(revokedKioskKey(cookie.tokenHash)),
      REDIS_CALL_TIMEOUT_MS,
      'SERVICE_UNAVAILABLE',
    );
    if (revoked) throw new UnauthorizedException();
    req.kioskClaim = { ...cookie, ip };
    return true;
  }
}
