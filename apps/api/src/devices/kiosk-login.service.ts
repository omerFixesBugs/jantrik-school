import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { KioskCredential } from '@jantrik/db';
import {
  KIOSK_LOGIN_COOKIE,
  KIOSK_LOGIN_LIST_MAX,
  KIOSK_LOGIN_MAX,
  KIOSK_PAIR_ADDRESS_TRIES,
  KIOSK_PAIR_CODE_SEC,
  KIOSK_PAIR_TRIES,
  KIOSK_PAIR_WINDOW_SEC,
  type KioskLoginList,
  type KioskLoginView,
  type KioskPairResult,
  type KioskPairingView,
} from '@jantrik/shared';
import type { CookieOptions, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { REVOKED_KIOSK_TTL_SEC, revokedKioskKey } from '../common/revocation.js';
import { refreshCookieSecure } from '../config/dev-lan.js';
import type { Env } from '../config/env.js';
import { addressBucket, clientAddress } from '../ingest/ingest.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { hashKioskToken } from './kiosk-login.guard.js';

/** The cookie lives this long, renewed by the page's config and heartbeat (browsers cap 400 days). */
export const KIOSK_COOKIE_MAX_AGE_SEC = 400 * 24 * 3600;
export const KIOSK_COOKIE_PATH = '/api/kiosk';

/**
 * What a pairing code stands for, in Redis for KIOSK_PAIR_CODE_SEC under
 * `kiosk-pair:<slug>:<HMAC of slug and code>`: the institute the tablet must name, then the code.
 */
interface Pairing {
  tenantId: string;
  deviceId: string;
  /** The OWNER or ADMIN who made it: the login's created_by, its audit row's actor. */
  userId: string;
  name: string;
  /**
   * The kiosk's updated_at when the code was made: any change to the kiosk since (switched off
   * and on, renamed) refuses the code, even if Redis lost the switch-off's cleanup (review of 9c,
   * finding 3).
   */
  deviceVersion: string;
}

/** The kiosk's current code (its key), so a new code replaces it and a switch-off ends it. */
const pointerKey = (tenantId: string, deviceId: string) => `kiosk-pair-of:${tenantId}:${deviceId}`;
/** An institute's pending codes (their keys), ended together after KIOSK_PAIR_TRIES wrong ones. */
const pendingKey = (slug: string) => `kiosk-pair-set:${slug}`;
/** The wrong codes that named an institute (a slug nobody has too) in KIOSK_PAIR_WINDOW_SEC. */
const triesKey = (slug: string) => `rl:kiosk-pair-tries:${slug}`;

/** How a kiosk's pairing names it, to check a code a pointer names is still this kiosk's. */
const kioskMark = (deviceId: string) => `"deviceId":${JSON.stringify(deviceId)}`;

/**
 * The address limits on wrong codes (review of 9c, finding 2 and round 2): an IPv4 address, or an
 * IPv6 address's /64 (addressBucket, as the device receiver counts), /56 and /48, each with its
 * own limit (KIOSK_PAIR_ADDRESS_TRIES). One host holds a /64; one customer often a /56 or a /48.
 */
export function pairAddressLimits(ip: string | undefined): { key: string; limit: number }[] {
  const bucket = addressBucket(clientAddress(ip));
  const rules = [{ key: `rl:kiosk-pair-ip:${bucket}`, limit: KIOSK_PAIR_ADDRESS_TRIES[64] }];
  if (!bucket.endsWith('::/64')) return rules;
  const [a, b, c, d] = bucket.slice(0, -'::/64'.length).split(':') as [
    string,
    string,
    string,
    string,
  ];
  const d56 = (parseInt(d, 16) & 0xff00).toString(16);
  return [
    ...rules,
    { key: `rl:kiosk-pair-ip:${a}:${b}:${c}:${d56}::/56`, limit: KIOSK_PAIR_ADDRESS_TRIES[56] },
    { key: `rl:kiosk-pair-ip:${a}:${b}:${c}::/48`, limit: KIOSK_PAIR_ADDRESS_TRIES[48] },
  ];
}

/**
 * Drops the code the pointer (KEYS[1]) names if it is still this kiosk's (ARGV[1], its mark; a
 * spent code's value may have gone to another kiosk of the institute since), and the pointer too.
 * The institute's pending set may keep the dead key: ending it later deletes nothing.
 */
const DROP_CODE = `
local old = redis.call('GET', KEYS[1])
if old then
  local raw = redis.call('GET', old)
  if raw and string.find(raw, ARGV[1], 1, true) then redis.call('DEL', old) end
  redis.call('DEL', KEYS[1])
end
return 1`;

/**
 * Sets a new code (KEYS[1]) unless that code is live already (0: make another), dropping the
 * kiosk's previous code (KEYS[2] points at it), adding it to the institute's pending codes
 * (KEYS[3]) and starting the institute's wrong tries again (KEYS[4]). ARGV: the pairing, its life
 * in seconds, the kiosk's mark.
 */
const SET_CODE = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
local old = redis.call('GET', KEYS[2])
if old then
  local raw = redis.call('GET', old)
  if not raw or string.find(raw, ARGV[3], 1, true) then
    redis.call('DEL', old)
    redis.call('SREM', KEYS[3], old)
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
redis.call('SET', KEYS[2], KEYS[1], 'EX', ARGV[2])
redis.call('SADD', KEYS[3], KEYS[1])
redis.call('EXPIRE', KEYS[3], ARGV[2])
redis.call('DEL', KEYS[4])
return 1`;

/**
 * One try at a code, atomically (review of 9c, finding 1 and round 2). KEYS: the address limits'
 * counters (ARGV[1] of them), the named institute's wrong tries, its pending codes, the code.
 * ARGV: that count, each counter's limit, the window, KIOSK_PAIR_TRIES. An address counter full:
 * {'WAIT', seconds left}, nothing read or counted. The code there: {'OK', its pairing}, spent.
 * Else one more on each address counter and on the institute's tries: {'WRONG', 0}; at
 * KIOSK_PAIR_TRIES the institute's pending codes all end. No global counter: wrong codes for one
 * institute never hold up another's. A slug nobody has takes this same path.
 */
const TRY_CODE = `
local n = tonumber(ARGV[1])
local window = tonumber(ARGV[n + 2])
for i = 1, n do
  local c = tonumber(redis.call('GET', KEYS[i]) or '0')
  if c >= tonumber(ARGV[i + 1]) then
    local ttl = redis.call('TTL', KEYS[i])
    if ttl < 1 then ttl = window end
    return {'WAIT', ttl}
  end
end
local raw = redis.call('GET', KEYS[n + 3])
if raw then
  redis.call('DEL', KEYS[n + 3])
  redis.call('SREM', KEYS[n + 2], KEYS[n + 3])
  return {'OK', raw}
end
for i = 1, n do
  redis.call('SET', KEYS[i], 0, 'EX', window, 'NX')
  redis.call('INCR', KEYS[i])
end
redis.call('SET', KEYS[n + 1], 0, 'EX', window, 'NX')
if redis.call('INCR', KEYS[n + 1]) >= tonumber(ARGV[n + 3]) then
  for _, key in ipairs(redis.call('SMEMBERS', KEYS[n + 2])) do redis.call('DEL', key) end
  redis.call('DEL', KEYS[n + 2], KEYS[n + 1])
end
return {'WRONG', 0}`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * A kiosk's own logins (phase 2 item 9c, Tier C; docs/devices.md → Kiosk login): OWNER/ADMIN make
 * a one-time pairing code on the kiosk's device, the tablet trades it for a login (a random token
 * in its cookie, only the token's SHA-256 stored), and they list and revoke the logins. Everything
 * is audited (entity kiosk_credential); a revoked login is refused at once (the database and the
 * revoked list the guard reads).
 */
@Injectable()
export class KioskLoginService {
  private readonly pepper: string;
  private readonly secure: boolean;

  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly jobs: TenantJobRunner,
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.pepper = config.get('OTP_PEPPER', { infer: true });
    this.secure = refreshCookieSecure({
      NODE_ENV: config.get('NODE_ENV', { infer: true }),
      DEV_LAN: config.get('DEV_LAN', { infer: true }),
      COOKIE_SECURE: config.get('COOKIE_SECURE', { infer: true }),
    });
  }

  // ─────────────────────────── The devices screen (OWNER/ADMIN) ───────────────────────────

  /**
   * A pairing code for one tablet (8 digits, 10 minutes, once): only its HMAC (with the
   * institute's slug) is kept, with the kiosk, the institute, the maker and the tablet's name. A
   * new code replaces the kiosk's last and gives the institute its KIOSK_PAIR_TRIES again. An
   * active kiosk of this institute only (404); at most KIOSK_LOGIN_MAX active logins (409
   * KIOSK_LOGIN_LIMIT: revoke one first). Answers the slug too, for the link to /kiosk/pair.
   */
  async makePairing(deviceId: string, name: string): Promise<KioskPairingView> {
    const me = this.context.requirePrincipal();
    const tenantId = me.tenantId!;
    const kiosk = await this.db.tx.attendanceDevice.findFirst({
      where: { id: deviceId, isActive: true, kind: 'KIOSK' },
      select: { id: true, updatedAt: true },
    });
    if (!kiosk) throw kioskNotFound();
    await this.assertRoom(kiosk.id);
    const [institute] = await this.db.tx.$queryRaw<{ slug: string }[]>`
      SELECT slug FROM public.tenants WHERE id = ${tenantId}::uuid`;
    const slug = institute!.slug;
    const pairing: Pairing = {
      tenantId,
      deviceId: kiosk.id,
      userId: me.userId,
      name,
      deviceVersion: kiosk.updatedAt.toISOString(),
    };
    for (let i = 0; i < 5; i++) {
      const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const set = await this.redis.eval(
        SET_CODE,
        4,
        this.codeKey(slug, code),
        pointerKey(tenantId, kiosk.id),
        pendingKey(slug),
        triesKey(slug),
        JSON.stringify(pairing),
        KIOSK_PAIR_CODE_SEC,
        kioskMark(kiosk.id),
      );
      if (Number(set) === 1) {
        const expiresAt = new Date(this.clock.now().getTime() + KIOSK_PAIR_CODE_SEC * 1000);
        return { code, expiresAt: expiresAt.toISOString(), name, institute: slug };
      }
    }
    throw apiError(503, 'SERVICE_UNAVAILABLE', 'Try again shortly');
  }

  /** A kiosk's logins, newest first (at most KIOSK_LOGIN_LIST_MAX). Any kiosk of this institute. */
  async list(deviceId: string): Promise<KioskLoginList> {
    await this.findKioskAnyState(deviceId);
    const rows = await this.db.tx.kioskCredential.findMany({
      where: { deviceId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: KIOSK_LOGIN_LIST_MAX + 1,
    });
    const shown = rows.slice(0, KIOSK_LOGIN_LIST_MAX);
    return { logins: await this.views(shown), truncated: rows.length > KIOSK_LOGIN_LIST_MAX };
  }

  /** Revokes one login at once (409 KIOSK_LOGIN_REVOKED when it already is). */
  async revoke(deviceId: string, loginId: string): Promise<KioskLoginView> {
    await this.findKioskAnyState(deviceId);
    const [locked] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM kiosk_credentials
      WHERE id = ${loginId}::uuid AND device_id = ${deviceId}::uuid
      FOR UPDATE`;
    if (!locked) throw new NotFoundException('Login not found');
    const before = await this.db.tx.kioskCredential.findUniqueOrThrow({ where: { id: loginId } });
    if (before.revokedAt !== null) {
      throw apiError(409, 'KIOSK_LOGIN_REVOKED', 'This login is revoked already');
    }
    const [row] = await this.revokeRows([before], 'REVOKED');
    const [view] = await this.views([row!]);
    return view!;
  }

  /**
   * Every active login of a kiosk switched off (DevicesService.update, in its transaction):
   * revoked with the same actor, audited one by one, and its pending code ended after commit
   * (review of 9c, finding 3; if that cleanup fails, the code's kiosk version refuses it).
   * Switching it on again restores none.
   */
  async revokeAllOf(deviceId: string): Promise<number> {
    const pointer = pointerKey(this.context.requireTenantId(), deviceId);
    await this.context.afterCommit(() =>
      this.redis.eval(DROP_CODE, 1, pointer, kioskMark(deviceId)),
    );
    const rows = await this.db.tx.kioskCredential.findMany({
      where: { deviceId, revokedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (rows.length === 0) return 0;
    await this.revokeRows(rows, 'KIOSK_SWITCHED_OFF');
    return rows.length;
  }

  // ─────────────────────────── The tablet (no session) ───────────────────────────

  /**
   * POST /kiosk/pair: the institute's slug and the code as typed, looked up under that slug only
   * (no database read before: a slug nobody has gets the same answer, 400 KIOSK_PAIR_CODE_WRONG,
   * by the same path). KIOSK_PAIR_TRIES wrong codes naming an institute in KIOSK_PAIR_WINDOW_SEC
   * end all its pending codes; never another institute's. KIOSK_PAIR_ADDRESS_TRIES wrong codes
   * from an address (an IPv6 one by its /64, /56 and /48) make it wait (429 KIOSK_PAIR_WAIT), a
   * right code included. The check, the code and the counts are one Redis script. A right code is
   * spent at once, whatever follows. The login is made in the code's institute, signed as the
   * person who made the code, who must still be an active OWNER or ADMIN there, the institute open
   * with ATTENDANCE on, the kiosk active, unchanged since the code was made and with room for
   * another login (403 KIOSK_PAIR_REFUSED otherwise: make a new code). Answers the cookie's value.
   */
  async pair(
    institute: string,
    code: string,
    ip: string | undefined,
    res: Response,
  ): Promise<{ result: KioskPairResult; cookie: string }> {
    const limits = pairAddressLimits(ip);
    const [outcome, value] = (await this.redis.eval(
      TRY_CODE,
      limits.length + 3,
      ...limits.map((l) => l.key),
      triesKey(institute),
      pendingKey(institute),
      this.codeKey(institute, code),
      limits.length,
      ...limits.map((l) => l.limit),
      KIOSK_PAIR_WINDOW_SEC,
      KIOSK_PAIR_TRIES,
    )) as [string, string | number];
    if (outcome === 'WAIT') pairWait(res, Math.max(Number(value), 1));
    if (outcome !== 'OK') throw apiError(400, 'KIOSK_PAIR_CODE_WRONG', 'Wrong or expired code');
    const pairing = JSON.parse(String(value)) as Pairing;
    const token = randomBytes(32).toString('base64url');
    const result = await this.jobs.run(
      pairing.tenantId,
      () => this.createLogin(pairing, hashKioskToken(token), clientAddress(ip)),
      // The person who made the code, from our own record; checked again inside. A closed
      // institute is refused there (403), not as a job.
      { actorUserId: pairing.userId, allowClosed: true },
    );
    return { result, cookie: `${pairing.tenantId}.${token}` };
  }

  /** The kiosk login's cookie: HttpOnly, Secure, SameSite=Strict, host-only, Path=/api/kiosk. */
  cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'strict',
      path: KIOSK_COOKIE_PATH,
      maxAge: KIOSK_COOKIE_MAX_AGE_SEC * 1000,
    };
  }

  /** Sets the cookie again (the config and the heartbeat), so a used tablet never loses it. */
  renewCookie(req: Request, res: Response): void {
    const value: unknown = req.cookies?.[KIOSK_LOGIN_COOKIE];
    if (typeof value === 'string') res.cookie(KIOSK_LOGIN_COOKIE, value, this.cookieOptions());
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /** A code's key: under its institute's slug, the HMAC of both (the code is never kept). */
  private codeKey(slug: string, code: string): string {
    const mac = createHmac('sha256', this.pepper)
      .update(`kiosk-pair:${slug}:${code}`)
      .digest('hex');
    return `kiosk-pair:${slug}:${mac}`;
  }

  /** In the code's institute, as its maker (TenantJobRunner): the checks, the login, its audit. */
  private async createLogin(
    pairing: Pairing,
    tokenHash: string,
    ip: string | null,
  ): Promise<KioskPairResult> {
    const tx = this.db.tx;
    const [access] = await tx.$queryRaw<{ status: string; admin: boolean; module: boolean }[]>`
      SELECT t.status::text AS status,
             EXISTS (SELECT 1 FROM public.memberships m
                     WHERE m.user_id = (SELECT public.app_current_user_id())
                       AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')) AS admin,
             EXISTS (SELECT 1 FROM public.tenant_modules m
                     WHERE m.module_key = 'ATTENDANCE' AND m.enabled) AS module
      FROM public.tenants t`;
    if (
      !access ||
      !['ACTIVE', 'TRIAL'].includes(access.status) ||
      !access.admin ||
      !access.module
    ) {
      throw pairRefused();
    }
    // The kiosk's row first (as a tap's), so two pairings at once count each other's login.
    const locked = await tx.$queryRaw<{ id: string; name: string; updated_at: Date }[]>`
      SELECT id, name, updated_at FROM attendance_devices
      WHERE id = ${pairing.deviceId}::uuid AND is_active AND kind = 'KIOSK'
      FOR NO KEY UPDATE`;
    const kiosk = locked[0];
    // Switched off (and maybe on again) or changed since the code was made: refused.
    if (!kiosk || kiosk.updated_at.toISOString() !== pairing.deviceVersion) throw pairRefused();
    const active = await tx.kioskCredential.count({
      where: { deviceId: kiosk.id, revokedAt: null },
    });
    if (active >= KIOSK_LOGIN_MAX) throw pairRefused();
    const row = await tx.kioskCredential.create({
      data: {
        tenantId: pairing.tenantId,
        deviceId: kiosk.id,
        tokenHash,
        name: pairing.name,
        createdById: pairing.userId,
      },
    });
    await this.audit.record({
      entity: 'kiosk_credential',
      entityId: row.id,
      action: 'CREATE',
      newValues: { deviceId: kiosk.id, name: row.name, pairedFrom: ip },
    });
    return { kiosk: { name: kiosk.name }, login: { id: row.id, name: row.name } };
  }

  /** At most KIOSK_LOGIN_MAX active logins a kiosk. */
  private async assertRoom(deviceId: string): Promise<void> {
    const active = await this.db.tx.kioskCredential.count({ where: { deviceId, revokedAt: null } });
    if (active >= KIOSK_LOGIN_MAX) {
      throw apiError(
        409,
        'KIOSK_LOGIN_LIMIT',
        `A kiosk has at most ${KIOSK_LOGIN_MAX} tablet logins: revoke one first`,
      );
    }
  }

  /** A kiosk of this institute, on or off (404 otherwise, another institute's included). */
  private async findKioskAnyState(id: string): Promise<void> {
    const kiosk = await this.db.tx.attendanceDevice.findFirst({
      where: { id, kind: 'KIOSK' },
      select: { id: true },
    });
    if (!kiosk) throw kioskNotFound();
  }

  /** Revokes the rows (active ones, locked or of a kiosk being switched off), audited. */
  private async revokeRows(
    rows: KioskCredential[],
    reason: 'REVOKED' | 'KIOSK_SWITCHED_OFF',
  ): Promise<KioskCredential[]> {
    const me = this.context.requirePrincipal();
    const now = this.clock.now();
    const out: KioskCredential[] = [];
    for (const before of rows) {
      out.push(
        await this.db.tx.kioskCredential.update({
          where: { id: before.id },
          data: { revokedAt: now, revokedById: me.userId },
        }),
      );
    }
    await this.audit.recordMany(
      rows.map((r) => ({
        entity: 'kiosk_credential' as const,
        entityId: r.id,
        action: 'UPDATE' as const,
        oldValues: { revokedAt: null },
        newValues: { revokedAt: now.toISOString(), reason },
      })),
    );
    const hashes = rows.map((r) => r.tokenHash);
    await this.context.afterCommit(async () => {
      for (const hash of hashes) {
        await this.redis.set(revokedKioskKey(hash), '1', 'EX', REVOKED_KIOSK_TTL_SEC);
      }
    });
    return out;
  }

  private async views(rows: KioskCredential[]): Promise<KioskLoginView[]> {
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.createdById, ...(r.revokedById ? [r.revokedById] : [])])),
    ]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.createdAt.toISOString(),
      createdBy: staffRef(names, r.createdById),
      lastUsedAt: iso(r.lastUsedAt),
      lastIp: r.lastIp,
      revokedAt: iso(r.revokedAt),
      revokedBy: r.revokedById ? staffRef(names, r.revokedById) : null,
    }));
  }
}

const kioskNotFound = () => new NotFoundException('Kiosk not found');

const pairRefused = () =>
  apiError(403, 'KIOSK_PAIR_REFUSED', 'This code can no longer pair a tablet: make a new one');

/** 429 KIOSK_PAIR_WAIT with Retry-After. */
const pairWait = (res: Response, retryAfter: number): never => {
  res.setHeader('Retry-After', String(retryAfter));
  throw apiError(429, 'KIOSK_PAIR_WAIT', 'Too many wrong codes: wait a little', { retryAfter });
};
