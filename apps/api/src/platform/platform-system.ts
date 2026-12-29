import { Injectable, Logger } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import type { IsoDate, PlatformGenerateResult } from '@jantrik/shared';
import { PlatformPrismaService } from './platform-prisma.service.js';

/** As the admin's button (`POST /platform/invoices/generate`): every institute in one transaction. */
const GENERATE_TX_TIMEOUT_MS = 60_000;
/** The trial lapse: every lapsing institute locked and recorded in one transaction, as the invoices. */
const LAPSE_TX_TIMEOUT_MS = 60_000;
/** The trial reminders' claim: one insert of the day's claims, no institute locked. */
const REMINDERS_TX_TIMEOUT_MS = 30_000;

/** A self-serve institute with an open TRIAL_LAPSED exit, and the day its access ends. */
export interface LapsedTrial {
  tenantId: string;
  accessEndsOn: IsoDate;
}

/** What one lapse did, and what the job moves to read-only after it (SS-4a.4). */
export interface TrialLapse {
  /** The institutes lapsed by this run. */
  lapsed: LapsedTrial[];
  /**
   * Every open TRIAL_LAPSED exit not yet read-only, those lapsed by this run among them: an
   * earlier run's move that failed or never ran is made again (the review of #213, SF1).
   */
  pending: LapsedTrial[];
}

/**
 * A self-serve trial's reminder claimed by this run (self-serve step 4b, SS-4b.3): its name and
 * language for the text, and its ACTIVE owners' phones (Bangladeshi mobiles, as their staff
 * profiles hold them).
 */
export interface TrialReminder {
  tenantId: string;
  name: string;
  locale: 'bn' | 'en';
  trialEndsOn: IsoDate;
  /** 7, 3, 1 or 0 (the last day), by the institute's own today. */
  daysLeft: number;
  phones: string[];
}

/**
 * The platform's system functions (self-serve step 3, SS-3.5; docs/platform.md → Database
 * access): platform actions no admin takes, recorded in the platform audit log as
 * `actor = SYSTEM` with their cause. Each runs one `platform_system_*` function in its own
 * transaction on the platform login, with no platform session set: those functions need none,
 * take nothing from the caller, and do one fixed thing. The transaction runs READ COMMITTED and
 * checks it (MD-31), as withPlatformSession's do.
 *
 * The trial lapse (step 4a, SS-4a.4) and the trial reminders' claim (step 4b, SS-4b.3) are run by
 * the daily trial job (platform-trials.ts). No route
 * and no job for the invoices here: step 5 adds the monthly invoice job (plans/self-serve-saas.md
 * → 4c), which calls `generateInvoices()`. The other system functions (the lift, the self-serve
 * sign-up, online payments) come with steps 5, 6 and 7 (SS-3.7).
 */
@Injectable()
export class PlatformSystemService {
  private readonly logger = new Logger(PlatformSystemService.name);

  constructor(private readonly prisma: PlatformPrismaService) {}

  /**
   * This month's invoices (Asia/Dhaka), issued today, for every institute that is due: the same
   * billing as the admin's button, and as idempotent (a second run creates none). Logs the
   * counts only, never an institute's name or id.
   */
  async generateInvoices(): Promise<PlatformGenerateResult> {
    const result = await this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: PlatformGenerateResult }[]>`
        SELECT public.platform_system_generate_invoices() AS v`;
      return row!.v;
    }, GENERATE_TX_TIMEOUT_MS);
    const skipped = Object.entries(result.skipped)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(', ');
    this.logger.log(
      `Monthly invoices: ${result.created} created; skipped: ${skipped === '' ? 'none' : skipped}`,
    );
    return result;
  }

  /**
   * The trial lapse (self-serve step 4a, SS-4a.4): every self-serve institute in TRIAL whose trial
   * ended before its own today and that has no open exit gets a TRIAL_LAPSED exit, audited as
   * SYSTEM. Idempotent: a second run lapses nothing new. Returns the institutes it lapsed and
   * every lapsed one not yet read-only, for the caller's move to read-only (the exit's existing
   * path); logs nothing of them.
   */
  async lapseTrials(): Promise<TrialLapse> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: TrialLapse }[]>`
        SELECT public.platform_system_lapse() AS v`;
      return row!.v;
    }, LAPSE_TX_TIMEOUT_MS);
  }

  /**
   * The day's trial reminders (self-serve step 4b, SS-4b.1, SS-4b.3): claims a reminder for each
   * self-serve trial 7, 3, 1 or 0 days from its end with no open exit, and returns only those
   * claimed now, so a second run, a retry or another instance gets none. The caller sends them
   * after this commit; logs nothing of them.
   */
  async trialReminders(): Promise<TrialReminder[]> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: { reminders: TrialReminder[] } }[]>`
        SELECT public.platform_system_trial_reminders() AS v`;
      return row!.v.reminders;
    }, REMINDERS_TX_TIMEOUT_MS);
  }

  /** A system function's own transaction on the platform login: READ COMMITTED, checked first. */
  private run<T>(fn: (tx: TenantTx) => Promise<T>, timeout: number): Promise<T> {
    return this.prisma.client.$transaction(
      async (tx) => {
        // The system functions lock each institute, then read it: right only at READ COMMITTED.
        // The client states that level for every transaction (MD-31); read it back and refuse any
        // other before the function runs, as withPlatformSession does, so a driver or Prisma
        // change that stopped sending it fails closed (the review of #212).
        const [here] = await tx.$queryRaw<{ level: string }[]>`
          SELECT pg_catalog.current_setting('transaction_isolation') AS level`;
        if (here?.level !== 'read committed') {
          throw new Error(
            `Refusing to run: this transaction is not READ COMMITTED (${here?.level ?? 'unknown'}; ` +
              'MD-31, docs/database.md → Querying).',
          );
        }
        return fn(tx as unknown as TenantTx);
      },
      { timeout, maxWait: 5_000 },
    );
  }
}
