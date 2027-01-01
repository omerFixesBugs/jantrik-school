import { Injectable, Logger } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import type {
  BillingOffer,
  InvoiceReminderKind,
  IsoDate,
  ModuleKey,
  PlatformGenerateResult,
  SignupMode,
  SignupQueueReason,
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
/** A sign-up's step (self-serve step 6a): one request's row, and at most its institute, locked. */
const SIGNUP_TX_TIMEOUT_MS = 15_000;
/** The nightly sweep: deletes and abandons old requests in one statement each, then lists. */
const SIGNUP_SWEEP_TX_TIMEOUT_MS = 60_000;

/**
 * A sign-up request as the steps read it (self-serve step 6a, SS-6a.6): its stored values, never
 * the submit's form. `phone` is the E.164 phone while it is unfinished; `instituteId` the id its
 * institute gets (chosen when it was written).
 */
export interface SignupRequestView {
  id: string;
  state: 'RECEIVED' | 'USER_READY' | 'INSTITUTE_READY' | 'COMPLETED';
  phone: string;
  locale: 'bn' | 'en';
  ownerName: string;
  instituteNameBn: string;
  instituteNameEn: string;
  instituteTypeKey: string;
  slug: string;
  /** CORE included, in module_key's order. */
  modules: ModuleKey[];
  studentCount: number | null;
  userId: string | null;
  /**
   * Whether step 2 made the person (review round 1, A3): null before step 2. Only a person the
   * sign-up made is signed in by it.
   */
  userCreated: boolean | null;
  instituteId: string;
  attempts: number;
  createdAt: string;
  /**
   * When a platform admin approved it (self-serve step 6c, SS-6c.4); null for a request that went
   * ahead at once. The run that registers an approved request sends its SMS (SS-6c.5).
   */
  decidedAt: string | null;
}

/** What the sign-up's form is written as (platform_system_signup_open's parameters). */
export interface SignupOpenInput {
  phone: string;
  phoneHash: string;
  ip: string;
  locale: 'bn' | 'en';
  ownerName: string;
  instituteNameBn: string;
  instituteNameEn: string;
  instituteTypeKey: string;
  slug: string;
  /** Picked: lockable keys only (CORE is added by the database). */
  modules: string[];
  studentCount: number | null;
  termsVersion: string;
}

/** platform_system_signup_open's answer (SS-6a.7 step 1). */
export type SignupOpened =
  | { outcome: 'CREATE' | 'RESUME'; request: SignupRequestView }
  | { outcome: 'PENDING'; reason?: SignupQueueReason }
  | { outcome: 'CLOSED' | 'SIGN_IN_INSTEAD' | 'UNKNOWN_INSTITUTE_TYPE' | 'SLUG_TAKEN' };

/** What one nightly sweep did and left for the job (SS-6a.11). */
export interface SignupSweep {
  /** Rejected and abandoned requests deleted (90 days after). */
  deleted: number;
  /** Requests that waited 90 days for approval, now abandoned. */
  expired: number;
  /** Completed requests whose person was forgotten, 90 days on (review round 1, B-S4). */
  forgotten: number;
  /** Unfinished requests untouched for 15 minutes, least recently tried first (at most 200). */
  unfinished: SignupRequestView[];
}

/**
 * What the database found for an admission code (review round 1 of 6a, A1; round 2, A): a
 * platform-made institute has no ceiling here (its codes keep their own budget, its job logs each);
 * a self-serve one has its plan's, and the code's row (QUEUED) when the day's SMS of every kind
 * had room for it, or null.
 */
export type AdmissionCodeRoom = { ceiling: null } | { ceiling: number; smsLogId: string | null };

/** The code's other budgets refused it: its row is rolled back. */
class AdmissionCodeRefused extends Error {}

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
 * self-serve sign-up (step 6a, src/signup) runs its steps here: the mode, the request, how far it
 * got, the trial's registration, a failed try and the nightly sweep. Online payments come with
 * step 7 (SS-3.7).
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

  // ── Sign-up (self-serve step 6a) ──

  /** signup_mode (SS-6a.4): CLOSED when unset. */
  async signupMode(): Promise<SignupMode> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ m: SignupMode }[]>`
        SELECT public.platform_system_signup_mode() AS m`;
      return row?.m ?? 'CLOSED';
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /**
   * Step 1 (SS-6a.7): the proven request written, or why not (CLOSED, the phone's trial had,
   * its request waiting or unfinished, the type unknown, the link name taken or held, a cap).
   */
  async openSignup(input: SignupOpenInput): Promise<SignupOpened> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: SignupOpened }[]>`
        SELECT public.platform_system_signup_open(${input.phone}, ${input.phoneHash},
          ${input.ip}, ${input.locale}, ${input.ownerName}, ${input.instituteNameBn},
          ${input.instituteNameEn}, ${input.instituteTypeKey}, ${input.slug},
          ${input.modules}::text[], ${input.studentCount}::int, ${input.termsVersion}) AS v`;
      return row!.v;
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /**
   * Step 2 recorded: the person found or made, and whether this sign-up made them. Answers what
   * the request holds (the first try's, on a retry).
   */
  async signupUserReady(requestId: string, userId: string, userCreated: boolean): Promise<boolean> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ created: boolean }[]>`
        SELECT public.platform_system_signup_user(${requestId}::uuid, ${userId}::uuid,
                                                  ${userCreated}) AS created`;
      return row!.created;
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /**
   * The institute of the phone's unfinished request, or null (review round 1, A4): the owner
   * check passes over it, so a retry goes on with the request.
   */
  async signupResumable(phoneHash: string): Promise<string | null> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string | null }[]>`
        SELECT public.platform_system_signup_resumable(${phoneHash})::text AS id`;
      return row?.id ?? null;
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /**
   * The institutes of the phone's completed requests a platform admin released (self-serve step
   * 6c, SS-6c.7): "this phone owns an institute, sign in instead" passes over them, so another
   * trial granted to a phone that still owns its first institute can be used.
   */
  async signupReleased(phoneHash: string): Promise<string[]> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ ids: string[] | null }[]>`
        SELECT public.platform_system_signup_released(${phoneHash})::text[] AS ids`;
      return row?.ids ?? [];
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /**
   * An admission code from the public admission path (no institute context; review round 2 of
   * 6a, A): a self-serve institute's is logged now, under the lock its own SMS take, if the day's
   * SMS of every kind have room under its plan's ceiling (platform_system_admission_code). Then,
   * in the same transaction, `budgets` spends the code's other budgets (Redis) with what was
   * found: when it answers false, or throws (a 429), or the day had no room, the row is rolled
   * back and nothing is sent. `day`: the institute's local date; `body`: the text with the code
   * masked; `segments`: the real text's.
   */
  async admissionCode(
    input: { tenantId: string; day: IsoDate; phone: string; body: string; segments: number },
    budgets: (room: AdmissionCodeRoom) => Promise<boolean>,
  ): Promise<{ sent: false } | { sent: true; smsLogId: string | null }> {
    try {
      return await this.run(async (tx) => {
        const [row] = await tx.$queryRaw<{ v: AdmissionCodeRoom }[]>`
          SELECT public.platform_system_admission_code(${input.tenantId}::uuid, ${input.day}::date,
            ${input.phone}, ${input.body}, ${input.segments}::int) AS v`;
        const room = row!.v;
        const allowed = await budgets(room);
        if (!allowed || (room.ceiling !== null && room.smsLogId === null)) {
          throw new AdmissionCodeRefused();
        }
        return { sent: true, smsLogId: room.ceiling === null ? null : room.smsLogId } as const;
      }, SIGNUP_TX_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof AdmissionCodeRefused) return { sent: false };
      throw error;
    }
  }

  /** Step 3 recorded: the institute made. */
  async signupInstituteReady(requestId: string): Promise<void> {
    await this.run(
      (tx) => tx.$executeRaw`SELECT public.platform_system_signup_institute(${requestId}::uuid)`,
      SIGNUP_TX_TIMEOUT_MS,
    );
  }

  /**
   * Step 4 (SS-6a.8): the request's institute gets its self-serve trial from the settings, its
   * modules read from the institute. Only the request's id goes in. Again: registered false. A
   * plan chosen meanwhile is kept: registered, `trialEndsOn` null.
   */
  async registerInstitute(
    requestId: string,
  ): Promise<{ registered: boolean; tenantId: string; trialEndsOn?: IsoDate | null }> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<
        { v: { registered: boolean; tenantId: string; trialEndsOn?: IsoDate | null } }[]
      >`SELECT public.platform_system_register_institute(${requestId}::uuid) AS v`;
      return row!.v;
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /** A failed try counted with its code; answers the request's state (ABANDONED: never). */
  async signupFailed(requestId: string, code: string): Promise<string> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ s: string }[]>`
        SELECT public.platform_system_signup_failed(${requestId}::uuid, ${code}) AS s`;
      return row!.s;
    }, SIGNUP_TX_TIMEOUT_MS);
  }

  /** The nightly sweep (SS-6a.11): old requests deleted or abandoned, the stopped ones listed. */
  async signupSweep(): Promise<SignupSweep> {
    return this.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: SignupSweep }[]>`
        SELECT public.platform_system_signup_sweep() AS v`;
      return row!.v;
    }, SIGNUP_SWEEP_TX_TIMEOUT_MS);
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
