import { Injectable } from '@nestjs/common';
import { withContext, type TenantTx } from '@jantrik/db';
import { UnrecoverableError } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import type { JantrikClsStore } from '../common/request-context.js';
import { RequestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';

const JOB_TX_TIMEOUT_MS = 15_000;

export interface JobRunOptions {
  /** See run(). */
  actorUserId?: string;
  /** The transaction's time limit (default 15 s). */
  timeoutMs?: number;
  /**
   * One read-only REPEATABLE READ transaction: every query sees the same moment and nothing can
   * be written (the full export, docs/exit.md). The only job (or request) transaction that is not
   * READ COMMITTED (MD-31): nothing that locks and then reads, or writes, may use it.
   */
  snapshot?: boolean;
  /**
   * Run even for a closed institute (read-only ARCHIVED, or DELETED): the full export (its job,
   * download and sweep), the move to read-only itself, and log retention (X3: it continues during
   * the export window; it never visits a DELETED one). Every other job of a closed institute is
   * refused (InstituteClosedError): no SMS and no jobs from read-only on (X-N, docs/exit.md).
   */
  allowClosed?: boolean;
}

/**
 * A job for an institute that is read-only (ARCHIVED) or deleted: refused before its work runs.
 * Unrecoverable, so BullMQ does not try it again; a sweep that visits institutes one by one
 * catches it per institute (`isInstituteClosed`).
 */
export class InstituteClosedError extends UnrecoverableError {
  constructor(readonly status: string) {
    super(`The institute is ${status}: no jobs run for it`);
    this.name = 'InstituteClosedError';
  }
}

export const isInstituteClosed = (error: unknown): error is InstituteClosedError =>
  error instanceof InstituteClosedError;

/** Statuses for which no job runs (unless `allowClosed`). */
const CLOSED = new Set(['ARCHIVED', 'DELETED']);

/**
 * Runs background work (queue jobs) for one tenant exactly like a request: inside one RLS
 * transaction for that tenant, with `Db.tx` and `RequestContext.afterCommit` working as usual,
 * so services need no job-specific code.
 *
 * The tenant id must come from a job we enqueued ourselves (e.g. `{ tenantId, smsLogId }`),
 * never from user input. Without an actor there is no user in the context:
 * `app_current_user_id()` is NULL.
 */
@Injectable()
export class TenantJobRunner {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
    private readonly cls: ClsService<JantrikClsStore>,
  ) {}

  /**
   * `actorUserId`: work done on behalf of a person (e.g. the admin who started an import). It
   * becomes the principal, so audit entries name them; it must come from our own records (the
   * import row), and the caller must check that person still has the right role.
   */
  run<T>(tenantId: string, fn: () => Promise<T>, opts: JobRunOptions = {}): Promise<T> {
    return this.cls.run(async () => {
      this.cls.set('jobTenantId', tenantId);
      if (opts.actorUserId) {
        this.context.setPrincipal({ userId: opts.actorUserId, sessionId: 'job', tenantId });
      }
      let committed: (() => unknown)[] = [];
      const result = await withContext(
        this.prisma.client,
        { tenantId, userId: opts.actorUserId ?? null },
        async (tx) => {
          if (!opts.allowClosed) {
            // The institute's own row (RLS), schema-qualified like the request's check.
            const [row] = await tx.$queryRaw<{ status: string }[]>`
              SELECT status::text AS status FROM public.tenants`;
            if (row && CLOSED.has(row.status)) throw new InstituteClosedError(row.status);
          }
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
        {
          timeout: opts.timeoutMs ?? JOB_TX_TIMEOUT_MS,
          maxWait: 5_000,
          // READ COMMITTED, or one read-only REPEATABLE READ snapshot (withContext, MD-31): the
          // database refuses any write in a snapshot.
          snapshot: opts.snapshot === true,
        },
      );
      await this.context.runAfterCommit(committed);
      return result;
    });
  }

  /**
   * One transaction with no institute and no person (the empty context), for the definer
   * functions that refuse any context: retention_institutes(), the institutes the daily log
   * retention visits, each then run in its own signed context (run()). RLS shows no institute's
   * rows in it.
   */
  runWithoutContext<T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withContext(this.prisma.client, {}, fn, { timeout: JOB_TX_TIMEOUT_MS, maxWait: 5_000 });
  }
}
