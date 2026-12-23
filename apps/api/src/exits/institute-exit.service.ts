import { getQueueToken, InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { todayAt, type IsoDate } from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { ClsService } from 'nestjs-cls';
import { AuditService } from '../audit/audit.module.js';
import { ACCESS_TOKEN_TTL_SEC } from '../auth/token.service.js';
import { Clock } from '../common/clock.js';
import { revokedSessionKey } from '../common/revocation.js';
import { REDIS } from '../redis/redis.constants.js';
import { Db } from '../tenancy/db.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { DROPPED_QUEUES, EXIT_DROP_JOB, EXITS_OPEN_KEY, EXITS_QUEUE } from './exit-queues.js';

/** Where an institute's exit stands for the move to read-only. */
export type ExitMove = 'ARCHIVED' | 'NOT_DUE' | 'NONE';

interface Moved {
  revoked: string[];
  /** When read-only started (the exit's archived_at): it names this move's drop job. */
  archivedAt: Date;
}

/** The drop job's data: the institute and the move that queued it (its archived_at, ISO). */
export interface DropJob {
  tenantId: string;
  archivedAt: string;
}

/** Forgets a listed institute only if it was not listed again meanwhile (its score unchanged). */
const FORGET =
  "if redis.call('zscore', KEYS[1], ARGV[1]) == ARGV[2] then return redis.call('zrem', KEYS[1], ARGV[1]) else return 0 end";

const isoDate = (d: Date): IsoDate => d.toISOString().slice(0, 10) as IsoDate;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The move of an institute to read-only (ARCHIVED) on its exit's access_ends_on (docs/exit.md →
 * Read-only; decisions X-B, X-N, X-O, X-P). In the institute's own signed context, one
 * transaction: auth_archive_due_exit (the status, what it was, everyone but the owners signed out
 * of it), its devices unlinked so punches stop and its kiosk logins revoked, its payment gateway
 * switched off, its SMS not yet sent cancelled, each audited (no actor: the move is the exit's,
 * recorded by the platform).
 * After commit: the revoked sessions' access tokens stop at once and its queued jobs are dropped.
 * Nothing is deleted.
 *
 * It happens at the first of: the daily sweep (00:05 in Dhaka), the platform recording an exit
 * whose access ends today, or a sign-in or refresh of one of its members on the day (so it is
 * never later than anyone's next use, and jobs are refused from then on by the job runner).
 */
@Injectable()
export class InstituteExitService {
  private readonly logger = new Logger(InstituteExitService.name);

  constructor(
    private readonly jobs: TenantJobRunner,
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly moduleRef: ModuleRef,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(EXITS_QUEUE) private readonly exitsQueue: Queue,
    private readonly cls: ClsService,
  ) {}

  /** Lists the institute for the daily sweep (before its exit is stored: a lost list is healed
   * by the sign-in check and by the platform's next look). */
  async track(tenantId: string): Promise<void> {
    await this.redis.zadd(EXITS_OPEN_KEY, Date.now(), tenantId.toLowerCase());
  }

  /** The daily sweep: every listed institute, one by one; one failing stops none of the rest. */
  async sweep(): Promise<void> {
    const listed = await this.redis.zrange(EXITS_OPEN_KEY, 0, -1, 'WITHSCORES');
    let moved = 0;
    let failures = 0;
    for (let i = 0; i < listed.length; i += 2) {
      const tenantId = listed[i]!;
      const score = listed[i + 1]!;
      // Only institute ids are ever listed; anything else is dropped, never queried.
      if (!UUID.test(tenantId)) {
        await this.redis.eval(FORGET, 1, EXITS_OPEN_KEY, tenantId, score);
        continue;
      }
      try {
        const state = await this.archiveIfDue(tenantId);
        if (state === 'ARCHIVED') moved++;
        // Read-only now, cancelled or gone: nothing left for the sweep to do.
        if (state !== 'NOT_DUE') await this.redis.eval(FORGET, 1, EXITS_OPEN_KEY, tenantId, score);
      } catch (error) {
        failures++;
        // Not the message: database errors can contain row values.
        this.logger.error(`Exit sweep failed for ${tenantId}: ${(error as Error).name}`);
      }
    }
    this.logger.log(
      `Exit sweep: ${listed.length / 2} institutes, ${moved} read-only, ${failures} failures`,
    );
  }

  /**
   * Of a person's institutes with an exit not yet read-only (auth_my_pending_exits, read by the
   * sign-in), those whose access has ended by their own day become read-only now: before the
   * sign-in, refresh or switch is answered, so the move is never later than anyone's next use.
   *
   * One failing stops none of the rest (review round 2): returned (lower-case ids), and the caller
   * leaves those institutes out of its answer, since their access has ended (the request check
   * reads only the status, so it would let an unmoved one in). Tried again at the next sign-in,
   * refresh, switch or sweep.
   */
  async settle(
    pending: { tenantId: string; accessEndsOn: IsoDate; timezone: string }[],
  ): Promise<Set<string>> {
    const failed = new Set<string>();
    for (const p of pending) {
      if (p.accessEndsOn > todayAt(p.timezone, this.clock.now())) continue;
      try {
        await this.archiveIfDue(p.tenantId);
      } catch (error) {
        failed.add(p.tenantId.toLowerCase());
        // Not the message: database errors can contain row values.
        this.logger.error(`Exit: the move failed for ${p.tenantId}: ${(error as Error).name}`);
      }
    }
    return failed;
  }

  /** The move, if the institute's open exit's access has ended by its own day. Idempotent. */
  async archiveIfDue(instituteId: string): Promise<ExitMove> {
    // The canonical (lower-case) id: jobs name their institute so (ParseUUIDPipe takes either).
    const tenantId = instituteId.toLowerCase();
    // A request context of its own: made inside a person's request (a switch of institute), the
    // move would otherwise inherit their principal, so its audit entries would name them and the
    // institute they have selected (review round 2, nit 1). The move has no actor.
    const result = await this.cls.run({ ifNested: 'override' }, () =>
      this.jobs.run(tenantId, () => this.moveInTransaction(tenantId), { allowClosed: true }),
    );
    if (typeof result === 'string') return result;
    await this.afterMove(tenantId, result);
    return 'ARCHIVED';
  }

  private async moveInTransaction(
    tenantId: string,
  ): Promise<Exclude<ExitMove, 'ARCHIVED'> | Moved> {
    const tx = this.db.tx;
    const [exit] = await tx.$queryRaw<{ access_ends_on: Date; archived_at: Date | null }[]>`
      SELECT access_ends_on, archived_at FROM public.auth_my_institute_exit()`;
    if (!exit || exit.archived_at) return 'NONE';
    const tenant = await tx.tenant.findFirstOrThrow({ select: { status: true, timezone: true } });
    const today = todayAt(tenant.timezone, this.clock.now());
    if (isoDate(exit.access_ends_on) > today) return 'NOT_DUE';
    const [row] = await tx.$queryRaw<{ archived: boolean; revoked: string[] }[]>`
      SELECT archived, revoked_session_ids::text[] AS revoked
      FROM public.auth_archive_due_exit(${today}::date)`;
    if (!row?.archived) return 'NONE';
    // This move's time, set just now: the drop job is named by it (review round 2, SF1).
    const [moved] = await tx.$queryRaw<{ archived_at: Date }[]>`
      SELECT archived_at FROM public.auth_my_institute_exit()`;
    const exitNote = { exit: true, reason: 'INSTITUTE_ARCHIVED' } as const;

    // X-O: devices unlinked, so the receiver refuses their punches (their rows stay).
    const devices = await tx.attendanceDevice.findMany({
      where: { isActive: true },
      select: { id: true },
    });
    for (const d of devices) {
      await tx.attendanceDevice.update({ where: { id: d.id }, data: { isActive: false } });
      await this.audit.record({
        entity: 'attendance_device',
        entityId: d.id,
        action: 'UPDATE',
        oldValues: { isActive: true },
        newValues: { isActive: false, ...exitNote },
      });
    }
    // X-O, the kiosks' tablets (phase 2 item 9c): every unrevoked kiosk login revoked, naming no
    // one (a job may: kiosk_credentials_guard), so a kiosk switched on again later takes none
    // back, as when a kiosk is switched off by hand. After the kiosks' rows, as every path locks.
    const logins = await tx.$queryRaw<{ id: string; revoked_at: Date }[]>`
      UPDATE public.kiosk_credentials SET revoked_at = now(), updated_at = now()
      WHERE revoked_at IS NULL
      RETURNING id::text, revoked_at`;
    for (const l of logins) {
      await this.audit.record({
        entity: 'kiosk_credential',
        entityId: l.id,
        action: 'UPDATE',
        oldValues: { revokedAt: null },
        newValues: { revokedAt: l.revoked_at.toISOString(), ...exitNote },
      });
    }
    // X-P: the payment gateway switched off (its credentials stay until the purge).
    const accounts = await tx.paymentGatewayAccount.findMany({
      where: { enabled: true },
      select: { id: true },
    });
    for (const a of accounts) {
      await tx.paymentGatewayAccount.update({ where: { id: a.id }, data: { enabled: false } });
      await this.audit.record({
        entity: 'payment_gateway_account',
        entityId: a.id,
        action: 'UPDATE',
        oldValues: { enabled: true },
        newValues: { enabled: false, ...exitNote },
      });
    }
    // X-N: no SMS from read-only on: those not sent yet are cancelled (their jobs are dropped).
    const sms = await tx.smsLog.updateMany({
      where: { status: { in: ['QUEUED', 'HELD_OVER_LIMIT'] } },
      data: { status: 'CANCELLED' },
    });
    await this.audit.record({
      entity: 'tenant',
      entityId: tenantId,
      action: 'UPDATE',
      oldValues: { status: tenant.status },
      newValues: {
        status: 'ARCHIVED',
        ...exitNote,
        sessionsRevoked: row.revoked.length,
        sessionIds: row.revoked,
        devicesUnlinked: devices.length,
        kioskLoginsRevoked: logins.length,
        gatewayAccountsOff: accounts.length,
        smsCancelled: sms.count,
      },
    });
    return { revoked: row.revoked, archivedAt: moved!.archived_at };
  }

  /**
   * After commit, never failing the move (it stands): access tokens of the revoked sessions stop
   * at once (else at most 15 minutes later: their refresh fails already), queued jobs dropped
   * (else refused by the job runner when they come due).
   */
  private async afterMove(tenantId: string, moved: Moved): Promise<void> {
    try {
      if (moved.revoked.length > 0) {
        // One round trip for all of them (review round 1, nit 1).
        const pipeline = this.redis.pipeline();
        for (const id of moved.revoked) {
          pipeline.set(revokedSessionKey(id), '1', 'EX', ACCESS_TOKEN_TTL_SEC);
        }
        const results = await pipeline.exec();
        if (results?.some(([error]) => error)) throw new Error('RevocationPipelineFailed');
      }
    } catch (error) {
      this.logger.error(`Exit: revocation list not updated: ${(error as Error).name}`);
    }
    // Dropping reads every waiting job of eleven queues: a job of its own, never in the sign-in
    // or refresh that made the move (review round 1, nit 1). One per move: a later move (after a
    // cancel) is never de-duplicated by an earlier move's job still waiting (review round 2, SF1).
    try {
      const data: DropJob = { tenantId, archivedAt: moved.archivedAt.toISOString() };
      await this.exitsQueue.add(EXIT_DROP_JOB, data, {
        jobId: `drop-${tenantId}-${moved.archivedAt.getTime()}`,
        removeOnComplete: true,
        removeOnFail: true,
        attempts: 3,
      });
    } catch (error) {
      this.logger.error(`Exit: queued jobs not dropped: ${(error as Error).name}`);
    }
    this.logger.log(
      `Institute ${tenantId} is read-only (exit): ${moved.revoked.length} sessions ended`,
    );
  }

  /**
   * The drop job (`drop-queued`), only while the move that queued it stands: the institute still
   * read-only from that move (its open exit's archived_at), or deleted since. A job held past a
   * cancel (a busy or stopped worker) would otherwise remove the jobs of an institute that is live
   * again (review round 2, SF1); it drops nothing then. Left open: a cancel during the drop's own
   * few seconds.
   */
  async dropAfterMove(job: DropJob): Promise<number> {
    const tenantId = job.tenantId.toLowerCase();
    const stands = await this.jobs.run(
      tenantId,
      async () => {
        const tx = this.db.tx;
        const tenant = await tx.tenant.findFirst({ select: { status: true } });
        if (tenant?.status === 'DELETED') return true;
        if (tenant?.status !== 'ARCHIVED') return false;
        const [exit] = await tx.$queryRaw<{ archived_at: Date | null }[]>`
          SELECT archived_at FROM public.auth_my_institute_exit()`;
        return exit?.archived_at?.getTime() === new Date(job.archivedAt).getTime();
      },
      { allowClosed: true },
    );
    if (!stands) {
      this.logger.log(`Exit: queued jobs of ${tenantId} kept: the move was cancelled`);
      return 0;
    }
    return this.dropQueuedJobs(tenantId);
  }

  /** The institute's waiting and delayed jobs in every queue that acts for one (X-N). */
  async dropQueuedJobs(tenantId: string): Promise<number> {
    let dropped = 0;
    for (const name of DROPPED_QUEUES) {
      const queue = this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
      const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized']);
      for (const job of jobs) {
        const data = job?.data as { tenantId?: unknown } | undefined;
        if (!job || data?.tenantId !== tenantId) continue;
        // A job a worker took meanwhile cannot be removed: the job runner refuses it.
        await job.remove().then(
          () => dropped++,
          () => undefined,
        );
      }
    }
    return dropped;
  }
}
