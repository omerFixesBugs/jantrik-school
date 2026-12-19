import { Injectable, Logger } from '@nestjs/common';
import {
  AUDIT_RETENTION_YEARS,
  Prisma,
  AUDIT_TWO_YEAR_ENTITIES,
  SMS_ROW_MONTHS,
  SMS_TEXT_DAYS,
  SMS_TEXT_REMOVED,
} from '@jantrik/db';
import { recycleBinPurgeCutoff } from '@jantrik/shared';
import {
  BIN_PURGE_BATCH,
  RecycleBinService,
  type BinPurged,
} from '../recycle-bin/recycle-bin.service.js';
import { Db } from '../tenancy/db.service.js';
import { isInstituteClosed, TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { RETENTION_BATCH, type RetentionStep } from './log-retention.constants.js';

/**
 * The marker as an SQL literal, not a parameter: the partial index sms_logs_text_kept (the texts
 * not yet removed) then serves the check whatever plan the database caches.
 */
const TEXT_REMOVED = Prisma.raw(`'${SMS_TEXT_REMOVED.replaceAll("'", "''")}'`);

/** How far past a limit a row must be for the check after the steps to report it. */
export const CHECK_MARGIN_HOURS = 1;

/** What one institute's run did, and what it left. */
export interface InstituteRetention {
  /** SMS rows 13 months old, deleted. */
  smsDeleted: number;
  /** SMS texts 90 days old, replaced by the marker. */
  textsRemoved: number;
  /** Audit entries past 7 years (money and marks) or 2 years (the rest), deleted. */
  auditDeleted: number;
  /** SMS 90 days old still waiting to be sent (QUEUED, HELD_OVER_LIMIT): their text kept. */
  textsKeptUnsent: number;
  /** Rows still past their limit after the run: never expected, an error when not 0. */
  leftBehind: number;
}

/** What the recycle bin's purge did in one institute (phase 2 item 7a, P2-7a.5). */
export interface InstituteBinPurge extends BinPurged {
  /** Items still past their 30 days after the purge: never expected, an error when not 0. */
  leftBehind: number;
}

/**
 * Retention of the SMS log and the audit log (institute exit X3; decisions X-J and X-K; docs/exit.md
 * → Retention). The limits live in the database functions (migration 20261130220000_log_retention):
 * this only calls them, for one institute at a time in its own signed context, RETENTION_BATCH rows
 * per transaction, until a call does less; read-only institutes too (`allowClosed`). After the
 * steps it counts, with the app's own reads, what is still past a limit: anything but an SMS that
 * waits to be sent is logged as an error, so nothing is passed over silently.
 */
@Injectable()
export class LogRetentionService {
  private readonly logger = new Logger(LogRetentionService.name);

  constructor(
    private readonly jobs: TenantJobRunner,
    private readonly db: Db,
    private readonly bin: RecycleBinService,
  ) {}

  /** The database's time (the bin's times are the database's, so is the run's). */
  private async databaseNow(): Promise<Date> {
    const [row] = await this.jobs.runWithoutContext(
      (tx) => tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`,
    );
    return row!.now;
  }

  /** Every institute's id (retention_institutes, outside any context). */
  async institutes(): Promise<string[]> {
    const rows = await this.jobs.runWithoutContext(
      (tx) => tx.$queryRaw<{ id: string }[]>`
        SELECT institute_id::text AS id FROM public.retention_institutes()`,
    );
    return rows.map((r) => r.id);
  }

  /**
   * The daily job: every institute, one after the other; one failing stops none of the rest. Then,
   * for each, the recycle bin's purge (phase 2 item 7a, P2-7a.5), a step of its own: it fails or
   * is skipped (read-only) on its own, and has its own run line, so X3's line stays as it was.
   */
  async sweep(batch = RETENTION_BATCH, binBatch = BIN_PURGE_BATCH): Promise<void> {
    const institutes = await this.institutes();
    // One time for the whole run: the bin's cutoff is its window's, however long the sweep takes.
    const runAt = await this.databaseNow();
    const total = { textsRemoved: 0, smsDeleted: 0, auditDeleted: 0, failures: 0 };
    const bin = { items: 0, files: 0, readOnly: 0, failures: 0 };
    for (const tenantId of institutes) {
      await this.binStep(tenantId, binBatch, runAt, bin);
      try {
        const done = await this.runInstitute(tenantId, batch);
        total.textsRemoved += done.textsRemoved;
        total.smsDeleted += done.smsDeleted;
        total.auditDeleted += done.auditDeleted;
        if (done.leftBehind > 0) {
          total.failures++;
          this.logger.error(
            `Log retention for ${tenantId} left ${done.leftBehind} rows past their limit`,
          );
        }
      } catch (error) {
        total.failures++;
        // Not the message: database errors can contain row values.
        this.logger.error(`Log retention failed for ${tenantId}: ${(error as Error).name}`);
      }
    }
    this.logger.log(
      `Log retention: ${institutes.length} institutes, ${total.textsRemoved} SMS texts removed, ` +
        `${total.smsDeleted} SMS deleted, ${total.auditDeleted} audit entries deleted, ` +
        `${total.failures} failures`,
    );
    this.logger.log(
      `Recycle bin purge: ${institutes.length} institutes, ${bin.items} items purged, ` +
        `${bin.files} files deleted, ${bin.readOnly} read-only skipped, ${bin.failures} failures`,
    );
  }

  /** One institute's purge inside the sweep, its outcome counted and logged (never the message). */
  private async binStep(
    tenantId: string,
    batch: number,
    runAt: Date,
    total: { items: number; files: number; readOnly: number; failures: number },
  ): Promise<void> {
    try {
      const done = await this.purgeRecycleBin(tenantId, batch, runAt);
      if (!done) {
        total.readOnly++;
        return;
      }
      total.items += done.items;
      total.files += done.files;
      if (done.items > 0) {
        this.logger.log(
          `Recycle bin for ${tenantId}: ${done.items} items purged, ${done.files} files deleted`,
        );
      }
      if (done.leftBehind > 0) {
        total.failures++;
        this.logger.error(
          `Recycle bin for ${tenantId} left ${done.leftBehind} items past their 30 days`,
        );
      }
    } catch (error) {
      total.failures++;
      this.logger.error(`Recycle bin purge failed for ${tenantId}: ${(error as Error).name}`);
    }
  }

  /**
   * The recycle bin's items past their 30 days in one institute (P2-7a.5), BIN_PURGE_BATCH a
   * transaction in its own signed context, again while a call takes a whole batch; then what is
   * still past them (more than an hour). Only items whose last day is over for a run at `runAt`
   * (the sweep's start, by the database's clock; `recycleBinPurgeCutoff`), however late it runs.
   * A read-only institute is skipped (null): nothing is deleted in read-only (X2.2), and its bin
   * is in its export; the job runner refuses it (not `allowClosed`) before anything runs.
   */
  async purgeRecycleBin(
    tenantId: string,
    batch = BIN_PURGE_BATCH,
    runAt?: Date,
  ): Promise<InstituteBinPurge | null> {
    try {
      const cutoff = recycleBinPurgeCutoff(runAt ?? (await this.databaseNow()));
      let items = 0;
      let files = 0;
      let done: BinPurged;
      do {
        done = await this.jobs.run(tenantId, () => this.bin.purgeDue(cutoff, batch));
        items += done.items;
        files += done.files;
      } while (done.items >= batch);
      const leftBehind = await this.jobs.run(tenantId, () => this.bin.pastDue(cutoff));
      return { items, files, leftBehind };
    } catch (error) {
      if (isInstituteClosed(error)) return null;
      throw error;
    }
  }

  /** One institute: rows deleted before texts replaced (no text is replaced in a row going). */
  async runInstitute(tenantId: string, batch = RETENTION_BATCH): Promise<InstituteRetention> {
    const smsDeleted = await this.inBatches(tenantId, 'retention_sms_delete', batch);
    const textsRemoved = await this.inBatches(tenantId, 'retention_sms_redact', batch);
    const auditDeleted = await this.inBatches(tenantId, 'retention_audit_delete', batch);
    const left = await this.jobs.run(tenantId, () => this.pastLimits(), { allowClosed: true });
    if (smsDeleted + textsRemoved + auditDeleted > 0) {
      this.logger.log(
        `Log retention for ${tenantId}: ${textsRemoved} SMS texts removed, ${smsDeleted} SMS deleted, ${auditDeleted} audit entries deleted`,
      );
    }
    if (left.unsent > 0) {
      this.logger.warn(
        `Log retention for ${tenantId}: ${left.unsent} SMS older than ${SMS_TEXT_DAYS} days not sent yet, their text kept`,
      );
    }
    return {
      smsDeleted,
      textsRemoved,
      auditDeleted,
      textsKeptUnsent: left.unsent,
      leftBehind: left.sms_rows + left.texts + left.audit_long + left.audit_short,
    };
  }

  /** One step, again while a call removes a whole batch; the total. */
  private async inBatches(tenantId: string, step: RetentionStep, batch: number): Promise<number> {
    let total = 0;
    let done: number;
    do {
      done = await this.batch(tenantId, step, batch);
      total += done;
    } while (done >= batch);
    return total;
  }

  /** One call of a step, in its own transaction of the institute's signed context. */
  async batch(tenantId: string, step: RetentionStep, max: number): Promise<number> {
    return this.jobs.run(
      tenantId,
      async () => {
        const tx = this.db.tx;
        const [row] =
          step === 'retention_sms_delete'
            ? await tx.$queryRaw<
                { n: number }[]
              >`SELECT public.retention_sms_delete(${max}::int) AS n`
            : step === 'retention_sms_redact'
              ? await tx.$queryRaw<
                  { n: number }[]
                >`SELECT public.retention_sms_redact(${max}::int) AS n`
              : await tx.$queryRaw<
                  { n: number }[]
                >`SELECT public.retention_audit_delete(${max}::int) AS n`;
        return Number(row!.n);
      },
      { allowClosed: true },
    );
  }

  /**
   * What is still past a limit in the institute, read with the app's own SELECT and the database
   * functions' own cut-offs (`retention_cut`: never early on the Asia/Dhaka or the UTC calendar):
   * SMS rows, texts not waiting to be sent, texts waiting to be sent (kept on purpose), audit
   * entries past 7 years, and the two-year entities' past 2. Past by more than CHECK_MARGIN_HOURS:
   * this runs in a later transaction than the steps, so a row that crossed its limit meanwhile is
   * not reported (the next day's run takes it).
   */
  private async pastLimits() {
    const margin = Prisma.sql`make_interval(hours => ${CHECK_MARGIN_HOURS}::int)`;
    const [row] = await this.db.tx.$queryRaw<
      { sms_rows: number; texts: number; unsent: number; audit_long: number; audit_short: number }[]
    >`
      WITH c AS (
        SELECT (SELECT public.app_current_tenant_id()) AS tenant,
               public.retention_cut(now(), make_interval(months => ${SMS_ROW_MONTHS}::int))
                 - ${margin} AS row_cut,
               public.retention_cut(now(), make_interval(days => ${SMS_TEXT_DAYS}::int))
                 - ${margin} AS text_cut,
               public.retention_cut(now(), make_interval(years => ${AUDIT_RETENTION_YEARS.MONEY_MARKS}::int))
                 - ${margin} AS long_cut,
               public.retention_cut(now(), make_interval(years => ${AUDIT_RETENTION_YEARS.OTHER}::int))
                 - ${margin} AS short_cut)
      SELECT
        (SELECT count(*) FROM public.sms_logs s, c
         WHERE s.tenant_id = c.tenant AND s.created_at <= c.row_cut)::int AS sms_rows,
        (SELECT count(*) FROM public.sms_logs s, c
         WHERE s.tenant_id = c.tenant AND s.created_at <= c.text_cut
           AND s.body <> ${TEXT_REMOVED}
           AND s.status NOT IN ('QUEUED', 'HELD_OVER_LIMIT'))::int AS texts,
        (SELECT count(*) FROM public.sms_logs s, c
         WHERE s.tenant_id = c.tenant AND s.created_at <= c.text_cut
           AND s.body <> ${TEXT_REMOVED}
           AND s.status IN ('QUEUED', 'HELD_OVER_LIMIT'))::int AS unsent,
        (SELECT count(*) FROM public.audit_logs a, c
         WHERE a.tenant_id = c.tenant AND a.created_at <= c.long_cut)::int AS audit_long,
        (SELECT count(*) FROM public.audit_logs a, c
         WHERE a.tenant_id = c.tenant AND a.entity = ANY (${[...AUDIT_TWO_YEAR_ENTITIES]}::text[])
           AND a.created_at <= c.short_cut AND a.created_at > c.long_cut)::int AS audit_short`;
    return row!;
  }
}
