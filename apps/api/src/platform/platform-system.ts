import { Injectable, Logger } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import type {
  BillingOffer,
  InvoiceReminderKind,
  IsoDate,
  PlatformGenerateResult,
} from '@jantrik/shared';
import { PlatformPrismaService } from './platform-prisma.service.js';

/** As the admin's button (`POST /platform/invoices/generate`): every institute in one transaction. */
const GENERATE_TX_TIMEOUT_MS = 60_000;
/** The trial lapse: every lapsing institute locked and recorded in one transaction, as the invoices. */
const LAPSE_TX_TIMEOUT_MS = 60_000;
/** The trial reminders' claim: one insert of the day's claims, no institute locked. */
const REMINDERS_TX_TIMEOUT_MS = 30_000;
/** The first invoices: every subscriber whose first invoice is due, locked one by one, as the month's. */
const FIRST_INVOICES_TX_TIMEOUT_MS = 60_000;
/** The offer: a read of the list. */
const OFFER_TX_TIMEOUT_MS = 10_000;
/** A sample of the day's student counts: one insert of every covered institute's, none locked. */
const STUDENT_DAYS_TX_TIMEOUT_MS = 60_000;
/** The lift's safety run: each institute it fits locked and lifted, as the lapse. */
const LIFT_TX_TIMEOUT_MS = 60_000;
/** The unpaid lapse: every lapsing institute locked and recorded in one transaction, as the trial's. */
const UNPAID_LAPSE_TX_TIMEOUT_MS = 60_000;
/** The invoice SMS' claim: one insert of the day's claims, no institute locked. */
const INVOICE_REMINDERS_TX_TIMEOUT_MS = 30_000;

/** What one lift's safety run did (self-serve step 5b, SS-5b.11): the institutes it lifted. */
export interface LiftRun {
  lifted: string[];
}

/** What one sample of the day's student counts did (self-serve step 5a-2, SS-5a2.2). */
export interface StudentDaysRecorded {
  /** The Asia/Dhaka day sampled. */
  day: IsoDate;
  /** The institutes covered. */
  institutes: number;
  /** The rows written: a day's first sample, or one raised by a later sample. */
  written: number;
}

/**
 * A self-serve institute with an open TRIAL_LAPSED exit (or, from step 5c, an UNPAID one), and the
 * day its access ends.
 */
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
 * An invoice SMS claimed by this run (self-serve step 5c, SS-5c.9): the open invoice, the kind,
 * what is left to pay, its due date and the day read-only starts if it stays unpaid; the
 * institute's name and language for the text, and its ACTIVE owners' phones (Bangladeshi
 * mobiles, as their staff profiles hold them).
 */
export interface InvoiceReminder {
  tenantId: string;
  invoiceId: string;
  kind: InvoiceReminderKind;
  name: string;
  locale: 'bn' | 'en';
  duePaisa: number;
  dueOn: IsoDate;
  readOnlyOn: IsoDate;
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
 * The trial lapse (step 4a, SS-4a.4), the trial reminders' claim (step 4b, SS-4b.3) and the first
 * invoices (step 5a, SS-5a.7) are run by the daily trial job (platform-trials.ts), and so are the
 * unpaid lapse and the invoice SMS' claim (step 5c, SS-5c.1, SS-5c.9); the month's
 * invoices by the monthly job (platform-invoices-job.ts, SS-5a.8), and the day's student counts
 * (step 5a-2, SS-5a2.2) by the same queue's daily job (a trigger on students raises a day at
 * each change between its samples, SS-5a2.10). The owner's /billing (src/billing)
 * reads the offer here and, after a subscription whose billing has started, runs the first
 * invoices. The lift (step 5b, SS-5b.11) runs with the payment that pays a lapsed trial's first
 * invoice, in its own transaction; its safety run here, in the daily trial job after the lapse,
 * finds any the payment's could not (a payment recorded while the previous release ran). The
 * other system functions (the self-serve sign-up, online payments) come with steps 6 and 7
 * (SS-3.7).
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
   * The first invoices (self-serve step 5a, SS-5a.7): for every self-serve subscriber whose billing
   * has started (by its own today, at most since last month) and has no live invoice over its
   * part month, one invoice from its billing start to its month's end, by days. Idempotent (a
   * second run, or one at the same time, issues nothing more). Logs the counts only.
   */
  async firstInvoices(): Promise<PlatformGenerateResult> {
    const result = await this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: PlatformGenerateResult }[]>`
        SELECT public.platform_system_first_invoices() AS v`;
      return row!.v;
    }, FIRST_INVOICES_TX_TIMEOUT_MS);
    // Only skips worth reading: every institute not subscribed is skipped too.
    this.logger.log(
      `First invoices: ${result.created} created; ${result.skipped.voided ?? 0} held by a void, ` +
        `${result.skipped.free ?? 0} free, ${result.skipped.tooLarge ?? 0} too large`,
    );
    return result;
  }

  /**
   * What a self-serve owner may choose on /billing (SS-5a.5): the platform's list, with its
   * version (SS-5a.4). A read on the platform login (the institute's request cannot read the
   * list); it names no institute.
   */
  async billingOffer(): Promise<BillingOffer> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: BillingOffer }[]>`
        SELECT public.platform_system_billing_offer() AS v`;
      return row!.v;
    }, OFFER_TX_TIMEOUT_MS);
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

  /**
   * A sample of the day's student counts (self-serve step 5a-2, SS-5a2.2): each self-serve
   * institute's active students now, for today in Asia/Dhaka, one row a day keeping its highest
   * sample, as SYSTEM with cause STUDENT_DAYS. Idempotent: a later sample only raises a day. It
   * writes only its own table and locks no institute the month's run waits on. Logs the counts
   * only, never an institute.
   */
  async recordStudentDays(): Promise<StudentDaysRecorded> {
    const result = await this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: StudentDaysRecorded }[]>`
        SELECT public.platform_system_record_student_days() AS v`;
      return row!.v;
    }, STUDENT_DAYS_TX_TIMEOUT_MS);
    this.logger.log(
      `Student days: ${result.day}, ${result.written} written of ${result.institutes} institutes`,
    );
    return result;
  }

  /**
   * The lift's safety run (self-serve step 5b, SS-5b.11): every self-serve institute with an open
   * TRIAL_LAPSED exit whose owner chose after the lapse and whose invoice issued after it is paid,
   * or an open UNPAID exit with nothing left past its grace and a payment since (step 5c,
   * SS-5c.6), gets its exit cancelled and is ACTIVE again, as SYSTEM with the cause INVOICE_PAID:
   * the same `billing_lift` the payment runs. Idempotent: a second run finds no open exit. Returns the
   * institutes it lifted; logs nothing of them (the job logs its count).
   */
  async lift(): Promise<LiftRun> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: LiftRun }[]>`
        SELECT public.platform_system_lift() AS v`;
      return row!.v;
    }, LIFT_TX_TIMEOUT_MS);
  }

  /**
   * The unpaid lapse (self-serve step 5c, SS-5c.1 to SS-5c.5): every self-serve ACTIVE institute
   * with no open exit and an invoice still open on its lapse day (its due date + 15, + 18 with a
   * claim waiting) gets an UNPAID exit, read-only from the next day, audited as SYSTEM (cause
   * INVOICE_UNPAID). Idempotent: a second run lapses nothing new. Returns the institutes it
   * lapsed (listed for the sweep by the caller) and every UNPAID one whose access has ended and
   * that is not yet read-only (moved by the caller, as the trial's); logs nothing of them.
   */
  async lapseUnpaid(): Promise<TrialLapse> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: TrialLapse }[]>`
        SELECT public.platform_system_unpaid_lapse() AS v`;
      return row!.v;
    }, UNPAID_LAPSE_TX_TIMEOUT_MS);
  }

  /**
   * The day's invoice SMS (self-serve step 5c, SS-5c.9): claims, for each open invoice of a
   * self-serve ACTIVE institute with no open exit and no claim waiting on it, the kind whose days
   * hold today (its issue, due or overdue SMS), and returns only those claimed now, so a second
   * run, a retry or another instance gets none. The caller sends them after this commit; logs
   * nothing of them.
   */
  async invoiceReminders(): Promise<InvoiceReminder[]> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: { reminders: InvoiceReminder[] } }[]>`
        SELECT public.platform_system_invoice_reminders() AS v`;
      return row!.v.reminders;
    }, INVOICE_REMINDERS_TX_TIMEOUT_MS);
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
