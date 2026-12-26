import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { KioskCredential } from '@jantrik/db';
import {
  KIOSK_LOGIN_COOKIE,
  KIOSK_LOGIN_IDLE_DAYS,
  KIOSK_LOGIN_LIST_MAX,
  KIOSK_LOGIN_MAX,
  KIOSK_PAIR_ADDRESS_TRIES,
  KIOSK_PAIR_ALPHABET,
  KIOSK_PAIR_CODE_LENGTH,
  KIOSK_PAIR_CODE_SEC,
  KIOSK_PAIR_STATE_SEC,
  KIOSK_PAIR_WINDOW_SEC,
  type KioskLoginList,
  type KioskLoginView,
  type KioskPairResult,
  type KioskPairingStatus,
  type KioskPairingView,
} from '@jantrik/shared';
import type { CookieOptions, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { ClsService } from 'nestjs-cls';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext, type JantrikClsStore } from '../common/request-context.js';
import { REVOKED_KIOSK_TTL_SEC, revokedKioskKey } from '../common/revocation.js';
import { refreshCookieSecure } from '../config/dev-lan.js';
import type { Env } from '../config/env.js';
import { addressBucket, clientAddress } from '../ingest/ingest.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { KioskTransaction, type KioskLoginClaim } from '../tenancy/kiosk-transaction.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { hashKioskToken } from './kiosk-login.guard.js';

/** The cookie lives this long, renewed by the page's config and heartbeat (browsers cap 400 days). */
export const KIOSK_COOKIE_MAX_AGE_SEC = 400 * 24 * 3600;
export const KIOSK_COOKIE_PATH = '/api/kiosk';

/**
 * What a pairing code stands for, in Redis for KIOSK_PAIR_CODE_SEC under `kiosk-pair:<HMAC of the
 * code>` (the code itself is never kept).
 */
interface Pairing {
  /** The pairing's id: its state key (the devices screen asks about it), not the code. */
  id: string;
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

/** A pairing's state for the devices screen, for KIOSK_PAIR_STATE_SEC. */
interface PairingState {
  deviceId: string;
  name: string;
  expiresAt: string;
  /** Its code's key: still there while the code is pending. */
  codeKey: string;
  usedAt: string | null;
  login: { id: string; name: string } | null;
}

/** The kiosk's current code (its key), so a new code replaces it and a switch-off ends it. */
const pointerKey = (tenantId: string, deviceId: string) => `kiosk-pair-of:${tenantId}:${deviceId}`;
/** A pairing's state (PairingState), under its institute. */
const stateKey = (tenantId: string, pairingId: string) =>
  `kiosk-pair-state:${tenantId}:${pairingId}`;

/** How a kiosk's pairing names it, to check a code a pointer names is still this kiosk's. */
const kioskMark = (deviceId: string) => `"deviceId":${JSON.stringify(deviceId)}`;

/** A new code: KIOSK_PAIR_CODE_LENGTH characters of KIOSK_PAIR_ALPHABET (5 random bits each). */
const newCode = () =>
  Array.from(
    { length: KIOSK_PAIR_CODE_LENGTH },
    () => KIOSK_PAIR_ALPHABET[randomInt(0, KIOSK_PAIR_ALPHABET.length)],
  ).join('');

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
 * spent code's key may have gone to another kiosk since), and the pointer too.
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
 * kiosk's previous code (KEYS[2] points at it). ARGV: the pairing, its life in seconds, the
 * kiosk's mark.
 */
const SET_CODE = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
local old = redis.call('GET', KEYS[2])
if old then
  local raw = redis.call('GET', old)
  if raw and string.find(raw, ARGV[3], 1, true) then redis.call('DEL', old) end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
redis.call('SET', KEYS[2], KEYS[1], 'EX', ARGV[2])
return 1`;

/**
 * One try at a code, atomically (review of 9c, finding 1: tries read before the code and counted
 * after a miss let guesses sent together all through). KEYS: the address limits' counters
 * (ARGV[1] of them), then the code. ARGV: that count, each counter's limit, the window. An
 * address counter full: {'WAIT', seconds left}, nothing read or counted. The code there: {'OK',
 * its pairing}, spent. Else one more on each address counter: {'WRONG', 0}. Nothing else is
 * counted: a wrong code never ends or refuses a pending one (review of 9c, rounds 2 and 3).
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
local raw = redis.call('GET', KEYS[n + 1])
if raw then
  redis.call('DEL', KEYS[n + 1])
  return {'OK', raw}
end
for i = 1, n do
  redis.call('SET', KEYS[i], 0, 'EX', window, 'NX')
  redis.call('INCR', KEYS[i])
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
  private readonly logger = new Logger(KioskLoginService.name);
  private readonly pepper: string;
  private readonly secure: boolean;

  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly jobs: TenantJobRunner,
    private readonly kioskTx: KioskTransaction,
    private readonly cls: ClsService<JantrikClsStore>,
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
   * A pairing code for one tablet (12 characters of Crockford base32, 10 minutes, once): only its
   * HMAC is kept, with the kiosk, the institute, the maker and the tablet's name. A new code
   * replaces the kiosk's last. An active kiosk of this institute only (404); at most
   * KIOSK_LOGIN_MAX active logins (409 KIOSK_LOGIN_LIMIT: revoke one first). Answers the pairing's
   * id too, to ask about its state. Audited (entity kiosk_pairing: who, which kiosk, until when,
   * never the code; review of #185, nit 7), in the request's transaction before the code exists.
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
    const pairing: Pairing = {
      id: randomUUID(),
      tenantId,
      deviceId: kiosk.id,
      userId: me.userId,
      name,
      deviceVersion: kiosk.updatedAt.toISOString(),
    };
    const expiresAt = new Date(this.clock.now().getTime() + KIOSK_PAIR_CODE_SEC * 1000);
    await this.audit.record({
      entity: 'kiosk_pairing',
      entityId: pairing.id,
      action: 'CREATE',
      newValues: { deviceId: kiosk.id, name, expiresAt: expiresAt.toISOString() },
    });
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const codeKey = this.codeKey(code);
      const set = await this.redis.eval(
        SET_CODE,
        2,
        codeKey,
        pointerKey(tenantId, kiosk.id),
        JSON.stringify(pairing),
        KIOSK_PAIR_CODE_SEC,
        kioskMark(kiosk.id),
      );
      if (Number(set) === 1) {
        const state: PairingState = {
          deviceId: kiosk.id,
          name,
          expiresAt: expiresAt.toISOString(),
          codeKey,
          usedAt: null,
          login: null,
        };
        await this.redis.set(
          stateKey(tenantId, pairing.id),
          JSON.stringify(state),
          'EX',
          KIOSK_PAIR_STATE_SEC,
        );
        return { id: pairing.id, code, expiresAt: state.expiresAt, name };
      }
    }
    throw apiError(503, 'SERVICE_UNAVAILABLE', 'Try again shortly');
  }

  /**
   * A code's state on the devices screen (for KIOSK_PAIR_STATE_SEC): pending, used (when, which
   * login), expired unused, or ended unused (a newer code, the kiosk switched off, refused). Its
   * kiosk's only (404 otherwise, another institute's included: the key is the institute's).
   */
  async pairingStatus(deviceId: string, pairingId: string): Promise<KioskPairingStatus> {
    const tenantId = this.context.requireTenantId();
    const raw = await this.redis.get(stateKey(tenantId, pairingId));
    const state = raw ? (JSON.parse(raw) as PairingState) : null;
    if (!state || state.deviceId !== deviceId) throw new NotFoundException('Pairing not found');
    const view = {
      id: pairingId,
      name: state.name,
      expiresAt: state.expiresAt,
      usedAt: state.usedAt,
      login: state.login,
    };
    if (state.usedAt !== null) return { ...view, state: 'USED' };
    if ((await this.redis.exists(state.codeKey)) === 1) return { ...view, state: 'PENDING' };
    const expired = this.clock.now().getTime() >= Date.parse(state.expiresAt);
    return { ...view, state: expired ? 'EXPIRED' : 'ENDED' };
  }

  /**
   * A kiosk's logins, newest first (at most KIOSK_LOGIN_LIST_MAX). Any kiosk of this institute.
   * An expired, unrevoked login is left out once the kiosk has a login paired after it expired
   * (its last use, or its pairing, plus KIOSK_LOGIN_IDLE_DAYS): the tablet was paired again (the
   * owner's answer of 24 Dec 2026). Expired with no such login, it stays: it says to pair again.
   * Only the list: nothing is revoked, and the limit and the database's rules are unchanged.
   */
  async list(deviceId: string): Promise<KioskLoginList> {
    await this.findKioskAnyState(deviceId);
    const listed = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT c.id::text FROM kiosk_credentials c
      WHERE c.device_id = ${deviceId}::uuid
        AND NOT (c.revoked_at IS NULL
                 AND NOT public.kiosk_credential_active(c.revoked_at, c.last_used_at, c.created_at)
                 AND EXISTS (
                   SELECT 1 FROM kiosk_credentials n
                   WHERE n.device_id = c.device_id AND n.id <> c.id
                     AND n.created_at > coalesce(c.last_used_at, c.created_at)
                                        + make_interval(days => ${KIOSK_LOGIN_IDLE_DAYS}::int)))
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ${KIOSK_LOGIN_LIST_MAX + 1}::int`;
    const ids = listed.slice(0, KIOSK_LOGIN_LIST_MAX).map((r) => r.id);
    const rows =
      ids.length === 0
        ? []
        : await this.db.tx.kioskCredential.findMany({
            where: { id: { in: ids } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          });
    return { logins: await this.views(rows), truncated: listed.length > KIOSK_LOGIN_LIST_MAX };
  }

  /**
   * Revokes one login at once (409 KIOSK_LOGIN_REVOKED when it already is). The kiosk's row is
   * locked first, as a batch of taps locks it (kiosk_store_punches): a batch in flight is stored
   * before the revoke commits, and none after it (review of #185, nit 5).
   */
  async revoke(deviceId: string, loginId: string): Promise<KioskLoginView> {
    await this.lockKiosk(deviceId);
    const me = this.context.requirePrincipal();
    const [locked] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM kiosk_credentials
      WHERE id = ${loginId}::uuid AND device_id = ${deviceId}::uuid
      FOR UPDATE`;
    if (!locked) throw new NotFoundException('Login not found');
    const before = await this.db.tx.kioskCredential.findUniqueOrThrow({ where: { id: loginId } });
    if (before.revokedAt !== null) {
      throw apiError(409, 'KIOSK_LOGIN_REVOKED', 'This login is revoked already');
    }
    const [row] = await this.revokeRows([before], 'REVOKED', me.userId);
    const [view] = await this.views([row!]);
    return view!;
  }

  /**
   * Every unrevoked login of a kiosk switched off (DevicesService.update, in its transaction),
   * expired ones too: revoked with the same actor, audited one by one, and its pending code ended after commit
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
    await this.revokeRows(rows, 'KIOSK_SWITCHED_OFF', this.context.requirePrincipal().userId);
    return rows.length;
  }

  // ─────────────────────────── The tablet (no session) ───────────────────────────

  /**
   * POST /kiosk/pair: the code as typed (normalised by kioskPairSchema). Wrong codes are only
   * throttled per address: KIOSK_PAIR_ADDRESS_TRIES from an address (an IPv6 one by its /64, /56
   * and /48) in KIOSK_PAIR_WINDOW_SEC make it wait (429 KIOSK_PAIR_WAIT), a right code included;
   * they never end or refuse a pending code (60 bits need no more). The check, the code and the
   * counts are one Redis script. A right code is spent at once, whatever follows. The login is
   * made in the code's institute, signed as the person who made the code, who must still be an
   * active OWNER or ADMIN there, the institute open with ATTENDANCE on, the kiosk active,
   * unchanged since the code was made and with room for another login (403 KIOSK_PAIR_REFUSED
   * otherwise: make a new code). Answers the cookie's value too. Once paired, the login of the
   * tablet's old cookie (`old`) is given up (review of #185, nit 6), and the devices screen's note
   * that the code was used is written; neither can fail the pairing (finding 4).
   */
  async pair(
    code: string,
    ip: string | undefined,
    res: Response,
    old: Omit<KioskLoginClaim, 'ip'> | null = null,
  ): Promise<{ result: KioskPairResult; cookie: string }> {
    const limits = pairAddressLimits(ip);
    const [outcome, value] = (await this.redis.eval(
      TRY_CODE,
      limits.length + 1,
      ...limits.map((l) => l.key),
      this.codeKey(code),
      limits.length,
      ...limits.map((l) => l.limit),
      KIOSK_PAIR_WINDOW_SEC,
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
    if (old) await this.giveUp({ ...old, ip: clientAddress(ip) });
    await this.markUsed(pairing, result.login);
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

  /** A code's key: its HMAC (the code is never kept). */
  private codeKey(code: string): string {
    const mac = createHmac('sha256', this.pepper).update(`kiosk-pair:${code}`).digest('hex');
    return `kiosk-pair:${mac}`;
  }

  /**
   * The pairing's state says when its code was used and the login it made (after the login's
   * commit). Only for the devices screen: losing it (Redis) loses nothing else, so an error is
   * logged and the tablet still gets its cookie (review of #185, finding 4: the code is spent and
   * the login made by now).
   */
  private async markUsed(pairing: Pairing, login: { id: string; name: string }): Promise<void> {
    try {
      const key = stateKey(pairing.tenantId, pairing.id);
      const raw = await this.redis.get(key);
      if (!raw) return;
      const state = JSON.parse(raw) as PairingState;
      const used: PairingState = { ...state, usedAt: this.clock.now().toISOString(), login };
      await this.redis.set(key, JSON.stringify(used), 'KEEPTTL');
    } catch (error) {
      this.logger.warn(`A pairing's state was not updated: ${(error as Error).message}`);
    }
  }

  /**
   * The login a tablet's old cookie names gives itself up, as that login (its own kiosk context:
   * kiosk_credentials_guard lets a login revoke itself, naming no one), audited as PAIRED_AGAIN.
   * Nothing when it is not an active login of an open institute; an error is logged, never
   * thrown: the tablet is paired already.
   */
  private async giveUp(claim: KioskLoginClaim): Promise<void> {
    try {
      await this.cls.run(() =>
        this.kioskTx.around(claim, () => this.revokeOwn(), { touch: false }),
      );
    } catch (error) {
      if (error instanceof HttpException) return;
      this.logger.warn(`An old kiosk login was not given up: ${(error as Error).message}`);
    }
  }

  /** In the login's own transaction (KioskTransaction): it revokes itself. */
  private async revokeOwn(): Promise<void> {
    const login = this.context.requireKiosk();
    await this.lockKiosk(login.deviceId);
    const before = await this.db.tx.kioskCredential.findUniqueOrThrow({
      where: { id: login.credentialId },
    });
    if (before.revokedAt === null) await this.revokeRows([before], 'PAIRED_AGAIN', null);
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
    if ((await this.activeCount(kiosk.id)) >= KIOSK_LOGIN_MAX) throw pairRefused();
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

  /**
   * A kiosk's active logins: not revoked, nor unused for KIOSK_LOGIN_IDLE_DAYS (the database's
   * kiosk_credential_active, the rule its kiosk functions use). An expired login takes no room.
   */
  private async activeCount(deviceId: string): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM kiosk_credentials
      WHERE device_id = ${deviceId}::uuid
        AND public.kiosk_credential_active(revoked_at, last_used_at, created_at)`;
    return row?.n ?? 0;
  }

  /** At most KIOSK_LOGIN_MAX active logins a kiosk. */
  private async assertRoom(deviceId: string): Promise<void> {
    if ((await this.activeCount(deviceId)) >= KIOSK_LOGIN_MAX) {
      throw apiError(
        409,
        'KIOSK_LOGIN_LIMIT',
        `A kiosk has at most ${KIOSK_LOGIN_MAX} tablet logins: revoke one first`,
      );
    }
  }

  /**
   * A kiosk of this institute, on or off, its row locked as a batch of taps locks it (404
   * otherwise, another institute's included).
   */
  private async lockKiosk(id: string): Promise<void> {
    const [kiosk] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM attendance_devices
      WHERE id = ${id}::uuid AND kind = 'KIOSK'
      FOR NO KEY UPDATE`;
    if (!kiosk) throw kioskNotFound();
  }

  /** A kiosk of this institute, on or off (404 otherwise, another institute's included). */
  private async findKioskAnyState(id: string): Promise<void> {
    const kiosk = await this.db.tx.attendanceDevice.findFirst({
      where: { id, kind: 'KIOSK' },
      select: { id: true },
    });
    if (!kiosk) throw kioskNotFound();
  }

  /**
   * Revokes the rows (active ones, locked or of a kiosk being switched off), audited. `by`: the
   * signed person who revokes, or null for a login giving itself up (kiosk_credentials_guard).
   */
  private async revokeRows(
    rows: KioskCredential[],
    reason: 'REVOKED' | 'KIOSK_SWITCHED_OFF' | 'PAIRED_AGAIN',
    by: string | null,
  ): Promise<KioskCredential[]> {
    const now = this.clock.now();
    const out: KioskCredential[] = [];
    for (const before of rows) {
      out.push(
        await this.db.tx.kioskCredential.update({
          where: { id: before.id },
          data: { revokedAt: now, revokedById: by },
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

  /**
   * The logins as the devices screen shows them. `expired`: not revoked, but unused for
   * KIOSK_LOGIN_IDLE_DAYS, by the database's own rule and clock (kiosk_credential_active).
   */
  private async views(rows: KioskCredential[]): Promise<KioskLoginView[]> {
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.createdById, ...(r.revokedById ? [r.revokedById] : [])])),
    ]);
    const unrevoked = rows.filter((r) => r.revokedAt === null).map((r) => r.id);
    const expired = new Set(
      unrevoked.length === 0
        ? []
        : (
            await this.db.tx.$queryRaw<{ id: string }[]>`
              SELECT id::text FROM kiosk_credentials
              WHERE id = ANY(${unrevoked}::uuid[])
                AND NOT public.kiosk_credential_active(revoked_at, last_used_at, created_at)`
          ).map((r) => r.id),
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.createdAt.toISOString(),
      createdBy: staffRef(names, r.createdById),
      lastUsedAt: iso(r.lastUsedAt),
      lastIp: r.lastIp,
      revokedAt: iso(r.revokedAt),
      revokedBy: r.revokedById ? staffRef(names, r.revokedById) : null,
      expired: expired.has(r.id),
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
