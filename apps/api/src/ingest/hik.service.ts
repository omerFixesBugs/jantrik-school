import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEVICE_ONLINE_WINDOW_MS,
  HIK_KEY_RE,
  hikDeviceTime,
  interpretPunch,
  localTimeOf,
  nextClockOffset,
  outsideHours,
  punchDirection,
  wallClockToUtc,
  type DeviceDirection,
  type HikEvent,
  type IsoDate,
  type PunchDirection,
  type PunchFlag,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { Clock } from '../common/clock.js';
import type { IngestEnv } from '../config/ingest-env.js';
import {
  DEVICES_QUEUE,
  PROCESS_PUNCHES_JOB,
  processPunchesJobOptions,
  type ProcessPunchesJob,
} from '../devices/devices.constants.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { digestChallenge, newNonce, type DigestHeader, type DigestFields } from './hik-digest.js';
import { IngestPrismaService } from './ingest-prisma.service.js';
import { addressBucket } from './ingest.service.js';

/** How long a nonce may be used (P2-10.15): a terminal answers its 401 at once. */
export const HIK_NONCE_TTL_SEC = 120;
/** Recent refusals kept for support (`LRANGE ingest:refused`), shared with ZKTeco's. */
const REFUSED_LIST = 'ingest:refused';
const REFUSED_LIST_MAX = 500;
const REFUSAL_WINDOW_SEC = 600;
/** As for ZKTeco (ingest.service.ts): an address the device trusted skips the early budget check. */
const TRUSTED_CACHE_SEC = 7 * 24 * 3600;
/** A terminal's online run lasts while its accepted calls are at most this far apart. */
const ONLINE_RUN_SEC = Math.ceil(DEVICE_ONLINE_WINDOW_MS / 1000);

/** A key as the receiver names it in Redis and the logs: the start of its SHA-256, never the key. */
export interface HikKey {
  /** SHA-256 of the key, lower-case hex: what the database looks it up by. */
  hash: string;
  /** Its first 16 hex digits: Redis keys, logs and the refused list. */
  id: string;
}

export const hikKey = (key: string): HikKey => {
  const hash = createHash('sha256').update(key, 'utf8').digest('hex');
  return { hash, id: hash.slice(0, 16) };
};

/** An accepted Hikvision terminal as ingest_hik_resolve describes it, with the request's own. */
export interface HikDevice {
  key: HikKey;
  auth: DigestFields;
  ip: string | null;
  now: Date;
  timeZone: string;
  direction: DeviceDirection;
  clockOffsetSec: number | null;
  clockSamples: number[];
  registeredOn: IsoDate;
  hoursStart: string;
  hoursEnd: string;
  previousSeenAt: Date | null;
  /**
   * When the terminal's current online run began: its first accepted call after more than
   * DEVICE_ONLINE_WINDOW_MS without one (`ingest:hik-online:<keyId>`).
   */
  onlineSince: Date;
}

export type HikAdmission =
  | { kind: 'accepted'; device: HikDevice }
  | { kind: 'limited'; retryAfter: number }
  /** Not a key at all: 404, as an unknown path. */
  | { kind: 'not-found' }
  /** 401 with a fresh nonce (after the body is drained); `stale` when only the nonce was old. */
  | { kind: 'challenge'; key: HikKey; stale: boolean }
  /** 403: the right key and password, but the device, the institute or attendance is off. */
  | { kind: 'refused' };

interface ResolveRow {
  accepted: boolean;
  refusal: string | null;
  time_zone: string | null;
  direction: DeviceDirection | null;
  clock_offset_sec: number | null;
  clock_samples: number[] | null;
  registered_on: string | null;
  hours_start: string | null;
  hours_end: string | null;
  previous_seen_at: Date | null;
  ip_trusted: boolean | null;
}

interface PunchRow {
  device_user_id: string;
  device_time: string;
  punched_at: string;
  local_date: IsoDate;
  verify_type: number | null;
  state: number | null;
  direction: PunchDirection;
  flags: PunchFlag[];
}

/** Refusals a terminal with the wrong key or password causes; only the database tells them apart. */
const REFUSED_BY_DIGEST = new Set(['UNKNOWN', 'DIGEST']);

/**
 * Hikvision terminals (ISAPI HTTP Listening, phase 2 item 10a): the order of checks (P2-10.16),
 * the digest's nonces (P2-10.15), the database's answer (only through ingest_hik_resolve and
 * ingest_hik_store_events) and the shared rules. The key itself never reaches Redis, the database
 * or a log: only its SHA-256 (and that hash's first 16 digits). No body, header or query string is
 * ever logged. The controller does the HTTP.
 */
@Injectable()
export class HikService {
  private readonly logger = new Logger('DeviceReceiver');
  private readonly limits: {
    perIp: number;
    perDevice: number;
    untrustedPerDevice: number;
    refusedPerIp: number;
  };

  constructor(
    config: ConfigService<IngestEnv, true>,
    private readonly db: IngestPrismaService,
    private readonly limiter: RateLimiter,
    private readonly clock: Clock,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(DEVICES_QUEUE) private readonly queue: Queue<ProcessPunchesJob>,
  ) {
    this.limits = {
      perIp: config.get('INGEST_PER_IP_PER_MIN', { infer: true }),
      perDevice: config.get('INGEST_PER_DEVICE_PER_MIN', { infer: true }),
      untrustedPerDevice: config.get('INGEST_PER_DEVICE_ALL_PER_MIN', { infer: true }),
      refusedPerIp: config.get('INGEST_REFUSED_PER_IP_PER_10MIN', { infer: true }),
    };
  }

  /**
   * Every Hikvision request, in this order (P2-10.16; the first check that fails answers):
   * 1. requests from the address (an IPv6 /64), shared with ZKTeco;
   * 2. the brake on an address with too many refusals (429, no database call), shared too;
   * 3. the key's form (404 otherwise);
   * 4. one key from one address;
   * 5. the Authorization header: none → 401, not counted (every exchange starts so); malformed →
   *    401, counted;
   * 6. the nonce: unknown, expired or another key's, or an `nc` not above the last one accepted
   *    with it (a replay, or a terminal reusing an nc) → 401 `stale` with a fresh nonce, not
   *    counted (a terminal that reuses an nc must not get its address braked); the same for a
   *    (nonce, nc, response) already seen, reserved just before the database call;
   * 7. the untrusted budget's early check (as ZKTeco's: an address not remembered as trusted is
   *    refused before the database once the key's untrusted addresses spent their minute);
   * 8. ingest_hik_resolve: an unknown key and a wrong password both → the same 401, counted; only
   *    a response the database accepted raises the nonce's `nc` (so a forged `nc` with a made-up
   *    response moves nothing); the right password but the device switched off, the institute
   *    not active or attendance off → 403, counted;
   * 9. the untrusted budget, charged for an address the device does not trust.
   * A wrong key and a wrong password are answered alike (status, headers, drain, one database
   * call each, counted the same), so an outsider cannot tell them apart.
   */
  async admit(input: {
    ip: string | null;
    key: string | undefined;
    digest: DigestHeader;
  }): Promise<HikAdmission> {
    const ip = input.ip;
    const bucket = addressBucket(ip);
    const perIp = await this.limiter.hit({
      key: `ingest-ip:${bucket}`,
      limit: this.limits.perIp,
      windowSec: 60,
    });
    if (!perIp.allowed) return { kind: 'limited', retryAfter: perIp.retryAfter };
    const refusals = await this.limiter.peek(`ingest-refused-ip:${bucket}`);
    if (refusals.count >= this.limits.refusedPerIp) {
      return { kind: 'limited', retryAfter: refusals.retryAfter };
    }
    if (input.key === undefined || !HIK_KEY_RE.test(input.key)) return { kind: 'not-found' };
    const key = hikKey(input.key);
    const perKey = await this.limiter.hit({
      key: `ingest-hik:${key.id}:${bucket}`,
      limit: this.limits.perDevice,
      windowSec: 60,
    });
    if (!perKey.allowed) return { kind: 'limited', retryAfter: perKey.retryAfter };

    const now = this.clock.now();
    const { digest } = input;
    if (digest.kind === 'none') return { kind: 'challenge', key, stale: false };
    if (digest.kind === 'malformed') {
      await this.recordRefusal(key, 'AUTH_MALFORMED', ip, now);
      return { kind: 'challenge', key, stale: false };
    }
    const auth = digest.fields;
    const nonceKey = `ingest:hik-nonce:${auth.nonce}`;
    if ((await this.redis.zscore(nonceKey, `k:${key.id}`)) === null) {
      return { kind: 'challenge', key, stale: true };
    }
    // Only read here: the nc moves once the database has accepted the response (below).
    const lastNc = await this.redis.zscore(nonceKey, 'nc');
    if (lastNc !== null && auth.count <= Number(lastNc)) {
      return { kind: 'challenge', key, stale: true };
    }

    const untrustedKey = `ingest-hik:${key.id}:untrusted`;
    const trustedKey = `ingest:trusted:hik-${key.id}:${bucket}`;
    if ((await this.redis.exists(trustedKey)) === 0) {
      const spent = await this.limiter.peek(untrustedKey);
      if (spent.count >= this.limits.untrustedPerDevice) {
        return { kind: 'limited', retryAfter: spent.retryAfter };
      }
    }

    // Each (nonce, nc, response) reaches the database once: reserved before the call, so two
    // copies of one request sent at once cannot both be recorded before one loses the raise below.
    // A forged response with the same nonce and nc is another tuple and cannot block the real one.
    // Only the tuple's hash is kept, never the response.
    const use = createHash('sha256')
      .update(`${auth.nonce}:${auth.nc}:${auth.response}`, 'utf8')
      .digest('hex')
      .slice(0, 32);
    const reserved = await this.redis.set(
      `ingest:hik-use:${use}`,
      '1',
      'EX',
      HIK_NONCE_TTL_SEC,
      'NX',
    );
    if (reserved !== 'OK') return { kind: 'challenge', key, stale: true };

    const [row] = await this.db.client.$queryRaw<ResolveRow[]>`
      SELECT accepted, refusal, time_zone, direction::text AS direction, clock_offset_sec,
             clock_samples, registered_on::text AS registered_on,
             to_char(hours_start, 'HH24:MI') AS hours_start,
             to_char(hours_end, 'HH24:MI') AS hours_end, previous_seen_at, ip_trusted
      FROM ingest_hik_resolve(${key.hash}::text, ${auth.user}::text, ${auth.nonce}::text,
                              ${auth.nc}::text, ${auth.cnonce}::text, ${auth.ha2}::text,
                              ${auth.response}::text, ${ip}::inet, ${now}::timestamptz)`;
    // From here on ingest_hik_resolve has already recorded the call (`last_seen_at`, `last_ip`,
    // the address), also before a lost raise or a 403 below: harmless, since only a request with
    // a valid response gets past the digest check to be recorded.
    const refusal = row?.accepted ? null : (row?.refusal ?? 'UNKNOWN');
    if (refusal !== null && REFUSED_BY_DIGEST.has(refusal)) {
      await this.recordRefusal(key, refusal, ip, now);
      return { kind: 'challenge', key, stale: false };
    }
    // The response was right: only now does the nonce's nc move, strictly increasing and
    // atomically (XX never brings an expired nonce back, GT only raises, CH counts the raise). A
    // request that lost the race for this nc (another with a higher one came first) is a replay:
    // a fresh nonce, not counted, but charged to the untrusted budget like any call from an
    // address the device does not trust, so a race buys no free database calls.
    const raised = await this.redis.zadd(nonceKey, 'XX', 'GT', 'CH', auth.count, 'nc');
    if (Number(raised) !== 1) {
      if (row?.ip_trusted !== true) {
        await this.limiter.hit({
          key: untrustedKey,
          limit: this.limits.untrustedPerDevice,
          windowSec: 60,
        });
      }
      return { kind: 'challenge', key, stale: true };
    }
    if (!row?.accepted) {
      await this.recordRefusal(key, refusal ?? 'UNKNOWN', ip, now);
      return { kind: 'refused' };
    }
    if (row.ip_trusted === true) {
      await this.redis.set(trustedKey, '1', 'EX', TRUSTED_CACHE_SEC);
    } else {
      const untrusted = await this.limiter.hit({
        key: untrustedKey,
        limit: this.limits.untrustedPerDevice,
        windowSec: 60,
      });
      if (!untrusted.allowed) return { kind: 'limited', retryAfter: untrusted.retryAfter };
    }
    return {
      kind: 'accepted',
      device: {
        key,
        auth,
        ip,
        now,
        timeZone: row.time_zone!,
        direction: row.direction!,
        clockOffsetSec: row.clock_offset_sec,
        clockSamples: row.clock_samples ?? [],
        registeredOn: row.registered_on!,
        hoursStart: row.hours_start!,
        hoursEnd: row.hours_end!,
        previousSeenAt: row.previous_seen_at,
        onlineSince: await this.onlineSince(key, now, row.previous_seen_at),
      },
    };
  }

  /**
   * The start of the terminal's current online run, kept in Redis: a call more than
   * ONLINE_RUN_SEC after the previous one (the database's answer) starts a new run; any other
   * keeps the run's start (set only if missing) and extends its expiry.
   */
  private async onlineSince(key: HikKey, now: Date, previousSeenAt: Date | null): Promise<Date> {
    const runKey = `ingest:hik-online:${key.id}`;
    const since = now.getTime() - (previousSeenAt?.getTime() ?? Number.NEGATIVE_INFINITY);
    const continuing = since >= 0 && since <= DEVICE_ONLINE_WINDOW_MS;
    const value = String(now.getTime());
    const multi = this.redis.multi();
    if (continuing)
      multi.set(runKey, value, 'EX', ONLINE_RUN_SEC, 'NX').expire(runKey, ONLINE_RUN_SEC);
    else multi.set(runKey, value, 'EX', ONLINE_RUN_SEC);
    const results = await multi.get(runKey).exec();
    const started = Number(results?.at(-1)?.[1]);
    return Number.isFinite(started) && started <= now.getTime() ? new Date(started) : now;
  }

  /**
   * A fresh nonce for a 401, bound to the key it is for, kept HIK_NONCE_TTL_SEC: a sorted set
   * whose `nc` member holds the highest `nc` used with it (0 until then).
   */
  async challenge(key: HikKey, stale: boolean): Promise<string> {
    const nonce = newNonce();
    const nonceKey = `ingest:hik-nonce:${nonce}`;
    await this.redis
      .multi()
      .zadd(nonceKey, 0, 'nc', 0, `k:${key.id}`)
      .expire(nonceKey, HIK_NONCE_TTL_SEC)
      .exec();
    return digestChallenge(nonce, stale);
  }

  /**
   * A refusal: counted against the address (the brake in `admit`), logged once per key per 10
   * minutes by the start of its hash, and kept in the short Redis list. Nothing is written to the
   * database.
   */
  private async recordRefusal(key: HikKey, reason: string, ip: string | null, now: Date) {
    await this.limiter.hit({
      key: `ingest-refused-ip:${addressBucket(ip)}`,
      limit: this.limits.refusedPerIp,
      windowSec: REFUSAL_WINDOW_SEC,
    });
    const first = await this.redis.set(
      `ingest:refused-log:hik-${key.id}`,
      '1',
      'EX',
      REFUSAL_WINDOW_SEC,
      'NX',
    );
    if (first === 'OK') {
      this.logger.warn(`device refused: hik ${key.id} (${reason}) from ${ip ?? 'unknown'}`);
    }
    await this.redis
      .multi()
      .lpush(REFUSED_LIST, JSON.stringify({ hik: key.id, reason, ip, at: now.toISOString() }))
      .ltrim(REFUSED_LIST, 0, REFUSED_LIST_MAX - 1)
      .exec();
  }

  /**
   * One accepted post's event (P2-10.4 to P2-10.7, P2-10.19). A heartbeat or an empty body ends at
   * `admit` (ingest_hik_resolve marked the terminal seen). A punch is stored as a ZKTeco punch
   * is, by the shared rules; anything else is counted under its code. False when the device was
   * refused between the two calls.
   */
  async store(
    device: HikDevice,
    event: HikEvent | null,
    problem: 'UNREADABLE' | null,
  ): Promise<boolean> {
    const rows: PunchRow[] = [];
    const dropped: Record<string, number> = {};
    let samples = device.clockSamples;
    let offset = device.clockOffsetSec;
    if (problem) dropped[problem] = 1;
    else if (event === null || event.kind === 'heartbeat') return true;
    else if (event.kind === 'dropped') dropped[event.code] = 1;
    else {
      const { now, timeZone } = device;
      const deviceTime = hikDeviceTime(event.time, timeZone);
      const punch = interpretPunch({
        deviceTime,
        receivedAt: now,
        timeZone,
        clockOffsetSec: device.clockOffsetSec,
        registeredOn: device.registeredOn,
      });
      // Before the device was registered (an old event sent again): not stored, as for ZKTeco.
      if (punch.skip) return true;
      const flags = [...punch.flags];
      const hours = { start: device.hoursStart, end: device.hoursEnd };
      if (outsideHours(localTimeOf(punch.punchedAt, timeZone), hours)) flags.push('OUTSIDE_HOURS');
      rows.push({
        device_user_id: event.deviceUserId,
        device_time: deviceTime,
        punched_at: punch.punchedAt.toISOString(),
        local_date: punch.localDate,
        verify_type: event.verify,
        state: event.state,
        direction: punchDirection(device.direction, event.state),
        flags,
      });
      // A terminal that was online posts in real time: the event shows its clock error. Only an
      // event newer than the start of the terminal's online run: it posts one event per request,
      // so a backlog sent after a time offline comes seconds apart, each event older than the
      // run, and would agree on an offset of hours. A clock X minutes slow is measured once the
      // run is longer than X minutes. (A backlog after a gap shorter than the run's window gives
      // samples under 2 minutes, below what is corrected; live ones set it right.)
      const previous = device.previousSeenAt;
      const eventAt = wallClockToUtc(deviceTime, timeZone);
      const sinceSeen = previous === null ? null : now.getTime() - previous.getTime();
      if (
        sinceSeen !== null &&
        sinceSeen >= 0 &&
        sinceSeen <= DEVICE_ONLINE_WINDOW_MS &&
        eventAt.getTime() > device.onlineSince.getTime()
      ) {
        const sample = Math.round((eventAt.getTime() - now.getTime()) / 1000);
        ({ samples, offset } = nextClockOffset(samples, offset, sample));
      }
    }

    const { key, auth, ip, now } = device;
    const [stored] = await this.db.client.$queryRaw<{ tenant_id: string; inserted: number }[]>`
      SELECT tenant_id, inserted
      FROM ingest_hik_store_events(${key.hash}::text, ${auth.user}::text, ${auth.nonce}::text,
                                   ${auth.nc}::text, ${auth.cnonce}::text, ${auth.ha2}::text,
                                   ${auth.response}::text, ${ip}::inet, ${now}::timestamptz,
                                   ${JSON.stringify(rows)}::jsonb, ${JSON.stringify(dropped)}::jsonb,
                                   ${samples}::int[], ${offset}::int)`;
    if (!stored) return false;
    if (stored.inserted > 0) {
      // The institute comes from the database's answer, never from the request.
      await this.queue.add(
        PROCESS_PUNCHES_JOB,
        { tenantId: stored.tenant_id },
        processPunchesJobOptions(stored.tenant_id),
      );
    }
    return true;
  }
}
