import { randomBytes } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { AttendanceDevice } from '@jantrik/db';
import {
  KIOSK_LOGIN_LOCK_SEC,
  KIOSK_LOGIN_TAPS_PER_HOUR,
  KIOSK_LOGIN_TAPS_PER_MIN,
  KIOSK_PAUSE_SEC,
  KIOSK_PHOTO_TICKET_SEC,
  KIOSK_TAPS_PER_MIN,
  KIOSK_UNKNOWN_LIMIT,
  KIOSK_UNKNOWN_WINDOW_SEC,
  STAFF_ROLE_VALUES,
  kioskDirection,
  kioskRepeatOf,
  kioskTapTime,
  localDateOf,
  localTimeOf,
  normalizeCardNo,
  type KioskConfig,
  type KioskLabel,
  type KioskPerson,
  type KioskPriorPunch,
  type KioskSeenResult,
  type KioskTapAnswer,
  type KioskTaps,
  type KioskTapsResult,
  type KioskView,
  type PunchDirection,
  type PunchFlag,
  type StaffRole,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { kioskLoginLockKey, recordKioskLock } from './kiosk-locks.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { Db } from '../tenancy/db.service.js';
import { raised } from './device-log-import.service.js';
import { DevicePeopleRoster } from './device-people-roster.js';
import {
  DEVICES_QUEUE,
  PROCESS_PUNCHES_JOB,
  listDevicesTenant,
  processPunchesJobOptions,
} from './devices.constants.js';

/** The words a kiosk's panel needs, by their tenant_labels keys. */
const LABEL_KEYS = ['class_level', 'section', 'roll'] as const;

/**
 * Who runs the kiosk: a person's session (9b-2: OWNER, ADMIN or STAFF) or a kiosk login (9c: a
 * tablet without a person, docs/devices.md → Kiosk login). The limits, the lock and the photo
 * tickets are the operator's.
 */
type Operator =
  | { kind: 'USER'; tenantId: string; userId: string }
  | { kind: 'LOGIN'; tenantId: string; credentialId: string };

/** The operator as photo tickets name it. */
const operatorKey = (o: Operator) =>
  o.kind === 'USER' ? `user:${o.userId}` : `login:${o.credentialId}`;

/** A photo ticket in Redis (P2-9.11): one person, the operator and institute that got it, 120 s. */
interface PhotoTicket {
  tenantId: string;
  /** operatorKey: the user or the kiosk login. */
  operator: string;
  deviceId: string;
  studentId: string;
}
const photoKey = (ticket: string) => `kiosk:photo:${ticket}`;

/**
 * Reserves a request's unknown cards in two 10-minute windows at once, the kiosk's and the
 * operator's (KEYS[1], KEYS[2]; their pauses KEYS[3], KEYS[4]). ARGV: the count, the limit, the
 * window, the kiosk's pause and the operator's in seconds (a kiosk login's is its 10-minute lock,
 * 9c). When either window would pass the limit, that window is spent to the limit (keeping its
 * end; a new one runs its full length), its pause is set and the request is refused whole. A
 * refusal says every number in it is nobody's, so it is not free: for the rest of that window any
 * request with an unknown card is refused. Otherwise both are counted (a window reaching the limit
 * pauses its owner). Answers {1 counted or 0 refused, 1 when the operator's pause was set now}.
 */
const RESERVE_UNKNOWN = `
local n = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local refused = 0
local paused = 0
for i = 1, 2 do
  if tonumber(redis.call('GET', KEYS[i]) or '0') + n > limit then
    if redis.call('EXISTS', KEYS[i]) == 1 then
      redis.call('SET', KEYS[i], limit, 'KEEPTTL')
    else
      redis.call('SET', KEYS[i], limit, 'EX', ARGV[3])
    end
    redis.call('SET', KEYS[i + 2], '1', 'EX', ARGV[3 + i])
    refused = 1
    if i == 2 then paused = 1 end
  end
end
if refused == 1 then return {0, paused} end
for i = 1, 2 do
  redis.call('SET', KEYS[i], 0, 'EX', ARGV[3], 'NX')
  if redis.call('INCRBY', KEYS[i], n) >= limit then
    redis.call('SET', KEYS[i + 2], '1', 'EX', ARGV[3 + i])
    if i == 2 then paused = 1 end
  end
end
return {1, paused}`;

/**
 * A kiosk login's taps (9c, P2-9.18): KEYS[1] the minute's, KEYS[2] the hour's; ARGV: the count,
 * the minute's limit, the hour's. Counts the request's taps in both only when both have room
 * (a refused request spends nothing); answers 0, else the seconds until the full window ends.
 */
const CONSUME_TAPS = `
local n = tonumber(ARGV[1])
local windows = {60, 3600}
for i = 1, 2 do
  if tonumber(redis.call('GET', KEYS[i]) or '0') + n > tonumber(ARGV[i + 1]) then
    local ttl = redis.call('TTL', KEYS[i])
    if ttl < 1 then ttl = windows[i] end
    return ttl
  end
end
for i = 1, 2 do
  redis.call('SET', KEYS[i], 0, 'EX', windows[i], 'NX')
  redis.call('INCRBY', KEYS[i], n)
end
return 0`;

/** A card's holder, as the tap needs them. */
interface Holder {
  deviceUserId: string | null;
  active: boolean;
  person: KioskPerson;
  /** A student's photo file (a ticket is made only for a panel that shows it). */
  studentId: string | null;
  hasPhoto: boolean;
}

/** A tap being decided: its place in the request, its time, and the answer once known. */
interface Work {
  index: number;
  id: string;
  at: Date;
  answer?: KioskTapAnswer;
  holder?: Holder;
  direction?: PunchDirection;
  /** Its row in the call to kiosk_store_punches. */
  row?: number;
}

/** A row kiosk_store_punches returned. */
interface Stored {
  stored: boolean;
  flags: string[] | null;
}

/**
 * The card kiosk (phase 2 item 9b-2, docs/devices.md → Card kiosk), run by an OWNER, ADMIN or
 * STAFF session, or by a kiosk login (9c: a paired tablet, no person; docs/devices.md → Kiosk
 * login): the kiosks, a kiosk's config and heartbeat, its taps and the tapped person's photo. A
 * tap's number is normalised with the institute's format, its active card gives the holder and
 * their device ID, the repeat and direction rules decide, and `kiosk_store_punches` (owned by
 * jantrik_ingest; the institute and the person, or the institute and the login, come from the
 * signed context and the login's id) stores the punches as the kiosk's; the existing
 * process-punches job then treats them as received punches. Nothing here can insert a punch for
 * an ID the API did not resolve from a card.
 */
@Injectable()
export class KioskService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly settings: AttendanceSettingsService,
    private readonly roster: DevicePeopleRoster,
    private readonly limiter: RateLimiter,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(DEVICES_QUEUE) private readonly queue: Queue,
  ) {}

  /** The institute's active kiosks, by name. */
  async list(): Promise<KioskView[]> {
    const rows = await this.db.tx.attendanceDevice.findMany({
      where: { isActive: true, kind: 'KIOSK' },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(kioskView);
  }

  /** What the kiosk page needs: the kiosk, the three settings, the server's clock, the words. */
  async config(deviceId: string): Promise<KioskConfig> {
    const kiosk = await this.findKiosk(deviceId);
    const { settings } = await this.settings.load();
    return {
      kiosk: kioskView(kiosk),
      repeatMinutes: settings.kioskRepeatMinutes,
      outFrom: settings.kioskOutFrom,
      cardFormat: settings.kioskCardFormat,
      serverTime: this.clock.now().toISOString(),
      labels: await this.labels(),
    };
  }

  /**
   * The page's heartbeat (every 60 s): the kiosk's last_seen_at, so the cutoff counts an open
   * kiosk as a device seen recently. Lists the institute for the minute tick again. Answers the
   * card format, so a page left open for days reads with the institute's format of now.
   */
  async seen(deviceId: string): Promise<KioskSeenResult> {
    const now = this.clock.now();
    const login = this.loginId();
    try {
      await this.db.tx.$executeRaw`
        SELECT public.kiosk_seen(${deviceId}::uuid, ${now}::timestamptz, ${login}::uuid)`;
    } catch (error) {
      throw kioskRefusal(error);
    }
    await this.listInstitute(now);
    const { settings } = await this.settings.load();
    return { serverTime: now.toISOString(), cardFormat: settings.kioskCardFormat };
  }

  /**
   * Up to 50 taps, answered in the order sent (P2-9.11). Decided in time order: the time (only in
   * the past, up to 12 hours), the number (`normalizeCardNo` with the tap's own format, else the
   * institute's), the active card's holder, whether they are active, their device ID, the repeat
   * (P2-9.7), the direction (P2-9.8); the rest are stored in one call under the kiosk's row lock,
   * so one kiosk's requests run one at a time.
   * Limits (P2-9.13): a paused kiosk or operator is 429 KIOSK_SLOW_DOWN; 120 requests a minute
   * per kiosk; a request whose unknown cards would pass 30 in 10 minutes (the kiosk's or the
   * operator's) is refused whole. A kiosk login (9c) also sends at most 60 taps a minute and 600
   * an hour (429 KIOSK_TOO_MANY_TAPS), and its 30 unknown cards lock it for 10 minutes, shown to
   * the OWNERs and ADMINs as a device alert.
   */
  async taps(deviceId: string, input: KioskTaps, res: Response): Promise<KioskTapsResult> {
    const operator = this.operator();
    const tenantId = operator.tenantId;
    // Under the kiosk's lock, so a pause set by a request this one waited for is seen. The limits'
    // keys come from the database's id (lower case), never the route's spelling.
    const kiosk = await this.lockKiosk(deviceId);
    const limits = limitKeys(tenantId, kiosk.id, operator);
    await this.checkLimits(limits, res);
    if (operator.kind === 'LOGIN') await this.consumeTaps(limits, input.taps.length, res);
    const now = this.clock.now();
    const { settings, timezone } = await this.settings.load();

    const work: Work[] = input.taps.map((t, index) => ({ index, id: t.id, at: t.at ?? now }));
    const numbers = new Map<Work, string>();
    for (const w of work) {
      const time = kioskTapTime(input.taps[w.index]!.at ?? null, now);
      if (!time.ok) {
        w.answer = { id: w.id, outcome: 'REFUSED', at: w.at.toISOString(), reason: time.reason };
        continue;
      }
      w.at = time.at;
      // The tap's own format (the page sends its stored decimal as DECIMAL), else the institute's.
      const sent = input.taps[w.index]!;
      const cardNo = normalizeCardNo(sent.cardNo, sent.format ?? settings.kioskCardFormat);
      if (cardNo === null) {
        w.answer = { id: w.id, outcome: 'REFUSED', at: w.at.toISOString(), reason: 'CARD_FORMAT' };
        continue;
      }
      numbers.set(w, cardNo);
    }

    const holders = await this.holders([...new Set(numbers.values())]);
    let unknown = 0;
    for (const [w, cardNo] of numbers) {
      const holder = holders.get(cardNo);
      const at = w.at.toISOString();
      if (!holder) {
        unknown += 1;
        w.answer = { id: w.id, outcome: 'UNKNOWN_CARD', at };
      } else if (!holder.active) {
        w.answer = { id: w.id, outcome: 'NOT_ACTIVE', at, person: holder.person };
      } else if (holder.deviceUserId === null) {
        w.answer = {
          id: w.id,
          outcome: 'REFUSED',
          at,
          person: holder.person,
          reason: 'NO_DEVICE_ID',
        };
      } else {
        w.holder = holder;
      }
    }

    // Before anything is stored or anyone shown: more unknown cards than the windows have room
    // for refuse the whole request (P2-9.13).
    if (unknown > 0) await this.reserveUnknown(limits, unknown, res, operator, kiosk.id);

    // In time order (a queued batch may come in any order): the repeat check sees the punches
    // stored before and the taps of this request decided before it.
    const pending = work.filter((w) => w.holder).sort((a, b) => +a.at - +b.at || a.index - b.index);
    const prior = await this.priorPunches(pending, settings.kioskRepeatMinutes);
    const rows: { u: string; t: string; d: PunchDirection }[] = [];
    for (const w of pending) {
      const holder = w.holder!;
      const id = holder.deviceUserId!;
      const direction = kioskDirection(
        kiosk.direction,
        localTimeOf(w.at, timezone),
        settings.kioskOutFrom,
      );
      const punches = prior.get(id) ?? [];
      const repeat = kioskRepeatOf({ at: w.at, direction }, punches, settings.kioskRepeatMinutes);
      if (repeat) {
        w.answer = { id: w.id, outcome: 'REPEAT', at: repeat.punchedAt.toISOString() };
        continue;
      }
      w.direction = direction;
      w.row = rows.length;
      rows.push({ u: id, t: wallClock(w.at, timezone), d: direction });
      punches.push({ punchedAt: w.at, direction, flags: [], review: null });
      prior.set(id, punches);
    }

    const stored = await this.store(kiosk.id, now, rows, this.loginId());
    for (const w of pending) {
      if (w.answer) continue;
      const result = stored[w.row!]!;
      const at = w.at.toISOString();
      if (result.stored) w.answer = { id: w.id, outcome: w.direction!, at };
      // The same second stored already (a double read): a repeat of it.
      else if (result.flags !== null) w.answer = { id: w.id, outcome: 'REPEAT', at };
      else w.answer = { id: w.id, outcome: 'REFUSED', at, reason: 'DROPPED' };
    }
    // The panel: who it is, with a photo ticket where the panel shows the photo.
    for (const w of pending) {
      const answer = w.answer!;
      if (answer.outcome === 'REFUSED') {
        answer.person = w.holder!.person;
        continue;
      }
      answer.person = await this.withPhoto(w.holder!, operator, kiosk.id);
    }

    if (stored.some((r) => r.stored)) {
      await this.context.afterCommit(async () => {
        await listDevicesTenant(this.redis, tenantId, now);
        await this.queue.add(PROCESS_PUNCHES_JOB, { tenantId }, processPunchesJobOptions(tenantId));
      });
    }
    return {
      taps: work.sort((a, b) => a.index - b.index).map((w) => w.answer!),
      serverTime: now.toISOString(),
    };
  }

  /**
   * The photo file of the ticket's student, for GET …/photo/:ticket: only for the operator (the
   * user, or the kiosk login) and the institute that got the ticket, on the same kiosk, within its
   * 120 seconds; otherwise 404, as for a ticket that never was. The photo is read now (a removed
   * one is 404).
   */
  async photoFileId(deviceId: string, ticket: string): Promise<string | null> {
    const operator = this.operator();
    const raw = await this.redis.get(photoKey(ticket));
    const t = raw ? (JSON.parse(raw) as PhotoTicket) : null;
    if (
      !t ||
      t.tenantId !== operator.tenantId ||
      t.operator !== operatorKey(operator) ||
      t.deviceId !== deviceId
    ) {
      throw apiError(404, 'NOT_FOUND', 'No image');
    }
    await this.findKiosk(deviceId);
    const student = await this.db.tx.student.findFirst({
      where: { id: t.studentId },
      select: { photoFileId: true },
    });
    return student?.photoFileId ?? null;
  }

  // ─────────────────────────── Operator ───────────────────────────

  /** The request's operator: a kiosk login (9c) or the signed-in person. */
  private operator(): Operator {
    const login = this.context.kiosk;
    if (login) {
      return { kind: 'LOGIN', tenantId: login.tenantId, credentialId: login.credentialId };
    }
    const me = this.context.requirePrincipal();
    return { kind: 'USER', tenantId: me.tenantId!, userId: me.userId };
  }

  /** The kiosk login's id for the database functions, null for a person (9c). */
  private loginId(): string | null {
    return this.context.kiosk?.credentialId ?? null;
  }

  // ─────────────────────────── Limits ───────────────────────────

  /**
   * A paused kiosk or operator (too many unknown cards) answers 429 KIOSK_SLOW_DOWN until the
   * pause ends; otherwise one of the kiosk's 120 requests a minute is counted (429 with
   * Retry-After past it). Keys carry the institute, so another institute's requests to this id
   * never spend its budget.
   */
  private async checkLimits(keys: LimitKeys, res: Response): Promise<void> {
    const ttls = await this.redis.multi().ttl(keys.kioskPause).ttl(keys.operatorPause).exec();
    const paused = Math.max(0, ...(ttls ?? []).map(([, ttl]) => Number(ttl)));
    if (paused > 0) slowDown(res, paused);
    await this.limiter.consume({ key: keys.taps, limit: KIOSK_TAPS_PER_MIN, windowSec: 60 });
  }

  /**
   * A kiosk login's taps (9c): 60 a minute and 600 an hour, counted by the taps a request sends
   * (a refused request spends nothing); past either, 429 KIOSK_TOO_MANY_TAPS with Retry-After.
   * The page keeps its queue and sends it once the wait is over.
   */
  private async consumeTaps(keys: LimitKeys, n: number, res: Response): Promise<void> {
    const wait = Number(
      await this.redis.eval(
        CONSUME_TAPS,
        2,
        keys.loginTapsMinute!,
        keys.loginTapsHour!,
        n,
        KIOSK_LOGIN_TAPS_PER_MIN,
        KIOSK_LOGIN_TAPS_PER_HOUR,
      ),
    );
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      throw apiError(429, 'KIOSK_TOO_MANY_TAPS', 'Too many taps: the kiosk waits a moment', {
        retryAfter: wait,
      });
    }
  }

  /**
   * Reserves this request's unknown cards, atomically, in the kiosk's 10-minute window and the
   * operator's (the same 30 across every kiosk of the institute, so one account cannot multiply
   * the budget; a kiosk login's is keyed on the login, 9c). When either would pass 30, that one is
   * spent to 30 for the rest of its window and pauses for 2 minutes, and the whole request is
   * refused (P2-9.13): the transaction rolls back, so nothing is stored and nobody is named. So
   * guessing numbers can neither fish out more than 30 names in 10 minutes nor learn, through
   * refusals, more than about 31 unassigned numbers a window; known cards pass once the pause is
   * over. A window reaching 30 pauses its owner too; a pause does not reset the window. Counted
   * before the commit: a request that then fails (409 BUSY, say) has its unknown cards counted
   * again when retried, which errs on the safe side. Redis is called under the kiosk's row lock:
   * a hung Redis holds that kiosk's requests until the transaction's timeout, no other kiosk's.
   * A kiosk login's pause is its 10-minute lock (9c): recorded for the devices screen's alerts
   * (Redis, so a refused request's rollback keeps it).
   */
  private async reserveUnknown(
    keys: LimitKeys,
    n: number,
    res: Response,
    operator: Operator,
    deviceId: string,
  ): Promise<void> {
    const operatorPause = operator.kind === 'LOGIN' ? KIOSK_LOGIN_LOCK_SEC : KIOSK_PAUSE_SEC;
    const [reserved, paused] = (await this.redis.eval(
      RESERVE_UNKNOWN,
      4,
      keys.kioskUnknown,
      keys.operatorUnknown,
      keys.kioskPause,
      keys.operatorPause,
      n,
      KIOSK_UNKNOWN_LIMIT,
      KIOSK_UNKNOWN_WINDOW_SEC,
      KIOSK_PAUSE_SEC,
      operatorPause,
    )) as [number, number];
    if (Number(paused) === 1 && operator.kind === 'LOGIN') {
      await recordKioskLock(this.redis, operator.tenantId, {
        credentialId: operator.credentialId,
        deviceId,
        at: this.clock.now(),
      });
    }
    if (Number(reserved) !== 1) slowDown(res, KIOSK_PAUSE_SEC);
  }

  // ─────────────────────────── Reading ───────────────────────────

  /** An active kiosk of this institute (404 otherwise, another institute's included). */
  private async findKiosk(id: string): Promise<AttendanceDevice> {
    const kiosk = await this.db.tx.attendanceDevice.findFirst({
      where: { id, isActive: true, kind: 'KIOSK' },
    });
    if (!kiosk) throw kioskNotFound();
    return kiosk;
  }

  /**
   * The kiosk's row, locked until the request ends (kiosk_store_punches locks it too), so the
   * repeat check and the store of one kiosk's requests never interleave.
   */
  private async lockKiosk(id: string): Promise<AttendanceDevice> {
    const locked = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM attendance_devices
      WHERE id = ${id}::uuid AND is_active AND kind = 'KIOSK'
      FOR NO KEY UPDATE`;
    if (locked.length === 0) throw kioskNotFound();
    return this.findKiosk(id);
  }

  /** The active cards' holders by number: who they are, whether active, their device ID. */
  private async holders(numbers: string[]): Promise<Map<string, Holder>> {
    const out = new Map<string, Holder>();
    if (numbers.length === 0) return out;
    const tx = this.db.tx;
    const cards = await tx.personCard.findMany({
      where: { cardNo: { in: numbers }, endedAt: null },
      select: {
        cardNo: true,
        staffUserId: true,
        student: {
          select: {
            id: true,
            nameBn: true,
            nameEn: true,
            status: true,
            deletedAt: true,
            photoFileId: true,
            enrolments: {
              where: { academicYear: { isCurrent: true } },
              take: 1,
              select: {
                roll: true,
                classLevel: { select: { nameBn: true, nameEn: true } },
                section: { select: { name: true } },
              },
            },
          },
        },
        staffProfile: { select: { name: true, nameBn: true } },
      },
    });
    const studentIds = cards.flatMap((c) => (c.student ? [c.student.id] : []));
    const staffIds = cards.flatMap((c) => (c.staffUserId ? [c.staffUserId] : []));
    const ids = await tx.devicePerson.findMany({
      where: {
        OR: [{ studentId: { in: studentIds } }, { staffUserId: { in: staffIds } }],
      },
      select: { deviceUserId: true, studentId: true, staffUserId: true },
    });
    const idOf = new Map(ids.map((r) => [(r.studentId ?? r.staffUserId)!, r.deviceUserId]));
    const roles =
      staffIds.length > 0
        ? await this.roster.activeStaffRoles(staffIds)
        : new Map<string, Set<StaffRole>>();
    for (const c of cards) {
      if (c.student) {
        const s = c.student;
        const enrolment = s.enrolments[0];
        out.set(c.cardNo, {
          deviceUserId: idOf.get(s.id) ?? null,
          // As processing decides (punch-processing.service.ts): not deleted, ACTIVE, enrolled
          // this year.
          active: s.deletedAt === null && s.status === 'ACTIVE' && enrolment !== undefined,
          person: {
            kind: 'STUDENT',
            name: s.nameEn || s.nameBn || '',
            nameBn: s.nameBn,
            classLevel: enrolment?.classLevel ?? null,
            section: enrolment?.section?.name ?? null,
            roll: enrolment?.roll ?? null,
            photo: null,
          },
          studentId: s.id,
          hasPhoto: s.photoFileId !== null,
        });
      } else if (c.staffUserId && c.staffProfile) {
        const mine = roles.get(c.staffUserId) ?? new Set<StaffRole>();
        out.set(c.cardNo, {
          deviceUserId: idOf.get(c.staffUserId) ?? null,
          active: mine.size > 0,
          person: {
            kind: 'STAFF',
            name: c.staffProfile.name,
            nameBn: c.staffProfile.nameBn,
            roles: STAFF_ROLE_VALUES.filter((r) => mine.has(r)),
          },
          studentId: null,
          hasPhoto: false,
        });
      }
    }
    return out;
  }

  /**
   * The punches, on any device, of the people these taps are for, from the repeat minutes before
   * the earliest tap up to the latest, by device ID.
   */
  private async priorPunches(
    taps: Work[],
    minutes: number,
  ): Promise<Map<string, KioskPriorPunch[]>> {
    const out = new Map<string, KioskPriorPunch[]>();
    if (taps.length === 0) return out;
    const times = taps.map((w) => w.at.getTime());
    const rows = await this.db.tx.devicePunch.findMany({
      where: {
        deviceUserId: { in: [...new Set(taps.map((w) => w.holder!.deviceUserId!))] },
        punchedAt: {
          gte: new Date(Math.min(...times) - minutes * 60_000),
          lte: new Date(Math.max(...times)),
        },
      },
      select: { deviceUserId: true, punchedAt: true, direction: true, flags: true, review: true },
    });
    for (const r of rows) {
      const list = out.get(r.deviceUserId) ?? [];
      list.push({ ...r, flags: r.flags as PunchFlag[] });
      out.set(r.deviceUserId, list);
    }
    return out;
  }

  /** The institute's words for class, section and roll in both languages (own, else its type's). */
  private async labels(): Promise<KioskConfig['labels']> {
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { instituteTypeId: true } });
    const keys = [...LABEL_KEYS];
    const own = await tx.tenantLabel.findMany({ where: { key: { in: keys } } });
    const defaults = await tx.templateLabel.findMany({
      where: { instituteTypeId: tenant.instituteTypeId, key: { in: keys } },
    });
    const out: Partial<Record<(typeof LABEL_KEYS)[number], KioskLabel>> = {};
    for (const key of LABEL_KEYS) {
      const row = own.find((x) => x.key === key) ?? defaults.find((x) => x.key === key);
      if (row) out[key] = { bn: row.valueBn, en: row.valueEn };
    }
    return out;
  }

  // ─────────────────────────── Writing ───────────────────────────

  /**
   * The rows through kiosk_store_punches (one per row, in order); with none, the kiosk's
   * heartbeat instead, so a request of repeats and unknown cards still shows it open.
   */
  private async store(
    deviceId: string,
    now: Date,
    rows: { u: string; t: string; d: PunchDirection }[],
    login: string | null,
  ): Promise<Stored[]> {
    const tx = this.db.tx;
    try {
      if (rows.length === 0) {
        await tx.$executeRaw`
          SELECT public.kiosk_seen(${deviceId}::uuid, ${now}::timestamptz, ${login}::uuid)`;
        return [];
      }
      return await tx.$queryRaw<Stored[]>`
        SELECT stored, flags
        FROM public.kiosk_store_punches(${deviceId}::uuid, ${now}::timestamptz,
          ${JSON.stringify(rows)}::jsonb, ${login}::uuid)`;
    } catch (error) {
      throw kioskRefusal(error);
    }
  }

  /** The person for the panel, with a photo ticket when the student has a photo. */
  private async withPhoto(holder: Holder, operator: Operator, deviceId: string) {
    if (holder.person.kind !== 'STUDENT' || !holder.hasPhoto) return holder.person;
    const ticket = randomBytes(32).toString('base64url');
    const value: PhotoTicket = {
      tenantId: operator.tenantId,
      operator: operatorKey(operator),
      deviceId,
      studentId: holder.studentId!,
    };
    await this.redis.set(photoKey(ticket), JSON.stringify(value), 'EX', KIOSK_PHOTO_TICKET_SEC);
    return { ...holder.person, photo: ticket };
  }

  /** Lists the institute for the minute tick and retention once the request commits. */
  private async listInstitute(at: Date): Promise<void> {
    const tenantId = this.context.requireTenantId();
    await this.context.afterCommit(() => listDevicesTenant(this.redis, tenantId, at));
  }
}

const kioskNotFound = () => new NotFoundException('Kiosk not found');

/**
 * What the kiosk functions' refusals answer: a kiosk that is not (or no longer) an active kiosk
 * here is 404; a kiosk login revoked meanwhile (the guard found it active when the request came)
 * is 401, as a revoked login's next request is.
 */
const kioskRefusal = (error: unknown): unknown => {
  if (raised(error, 'KIOSK_DEVICE_NOT_FOUND')) return kioskNotFound();
  if (raised(error, 'KIOSK_LOGIN_REFUSED')) return new UnauthorizedException();
  return error;
};

/** The Redis keys of one operator's requests to one kiosk (P2-9.13). */
interface LimitKeys {
  /** The kiosk's requests a minute (RateLimiter adds `rl:`). */
  taps: string;
  kioskUnknown: string;
  operatorUnknown: string;
  kioskPause: string;
  /** A person's 2-minute pause, or a kiosk login's 10-minute lock (9c). */
  operatorPause: string;
  /** A kiosk login's taps a minute and an hour (9c). */
  loginTapsMinute?: string;
  loginTapsHour?: string;
}
const limitKeys = (tenantId: string, kioskId: string, operator: Operator): LimitKeys => {
  const kiosk = {
    taps: `kiosk-taps:${tenantId}:${kioskId}`,
    kioskUnknown: `rl:kiosk-unknown:${tenantId}:${kioskId}`,
    kioskPause: `rl:kiosk-pause:${tenantId}:${kioskId}`,
  };
  if (operator.kind === 'USER') {
    return {
      ...kiosk,
      operatorUnknown: `rl:kiosk-unknown-user:${tenantId}:${operator.userId}`,
      operatorPause: `rl:kiosk-pause-user:${tenantId}:${operator.userId}`,
    };
  }
  const login = operator.credentialId;
  return {
    ...kiosk,
    operatorUnknown: `rl:kiosk-unknown-login:${tenantId}:${login}`,
    operatorPause: kioskLoginLockKey(tenantId, login),
    loginTapsMinute: `rl:kiosk-login-taps-min:${tenantId}:${login}`,
    loginTapsHour: `rl:kiosk-login-taps-hour:${tenantId}:${login}`,
  };
};

/** 429 KIOSK_SLOW_DOWN with Retry-After: the kiosk or its operator waits out a pause. */
const slowDown = (res: Response, seconds: number): never => {
  res.setHeader('Retry-After', String(seconds));
  throw apiError(429, 'KIOSK_SLOW_DOWN', 'Too many unknown cards: the kiosk waits a moment', {
    retryAfter: seconds,
  });
};

const kioskView = (d: AttendanceDevice): KioskView => ({
  id: d.id,
  name: d.name,
  gate: d.gate,
  direction: d.direction,
  lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
});

/** An instant as the institute's wall clock, `YYYY-MM-DD HH:MM:SS` (kiosk_store_punches' `t`). */
const wallClock = (at: Date, timeZone: string) =>
  `${localDateOf(at, timeZone)} ${localTimeOf(at, timeZone)}`;
