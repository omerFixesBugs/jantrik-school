import { z } from 'zod';
import type { IsoDate } from './dates.js';
import type { ExitKind } from './exits.js';
import type { SignupMode } from './signup.js';
import { isoDateSchema } from './dates-schema.js';
import { displayNameSchema, optionalDisplayNameSchema } from './names.js';
import { bdPhoneSchema } from './phone-schema.js';
import { monthSchema } from './reports.js';
import { RESERVED_SLUGS, SLUG_MAX_LENGTH, SLUG_MIN_LENGTH, SLUG_PATTERN } from './slug.js';

/** A month (YYYY-MM) the platform deals with: 2020 to 2100 (a year 0000 is not a date). */
const platformMonthSchema = monthSchema.refine((m) => m >= '2020-01' && m <= '2100-12', {
  message: 'Out of range',
});

// Platform area (/platform): Jantrik's own staff. Separate login (password + TOTP), separate
// session (an httpOnly cookie), never an institute user. See docs/platform.md.

/** Every platform request sends this as X-Jantrik-Client (CSRF defence with SameSite=Strict). */
export const PLATFORM_CLIENT = 'platform';

/** POST /platform/auth/login: step 1. */
export const platformLoginSchema = z.object({
  /** Phone (any common BD format) or email. */
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(256),
});

/** POST /platform/auth/verify: step 2, a 6-digit authenticator code or a backup code. */
export const platformVerifySchema = z.object({
  challengeId: z.string().min(20).max(100),
  code: z.string().trim().min(6).max(12),
});

export interface PlatformLoginResponse {
  challengeId: string;
  /** Only on the first login: set up the authenticator app (QR code of `uri`, or the key). */
  enrol?: { secret: string; uri: string };
}

export interface PlatformAdminInfo {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  totpEnabledAt: string | null;
  backupCodesLeft: number;
  /** The session's hard end (8 h after login). */
  sessionExpiresAt: string | null;
  /** Today in Asia/Dhaka, from the server: the platform pages never use the device's date. */
  today: IsoDate;
}

export interface PlatformVerifyResponse {
  admin: PlatformAdminInfo;
  /** Only right after enrolment: the 10 one-time backup codes, shown once. */
  backupCodes?: string[];
}

export const platformAuditQuerySchema = z.object({
  /** Keyset paging: the last row's createdAt and id. */
  before: z.iso.datetime().optional(),
  beforeId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * Who wrote a platform audit entry (`platform_actor`, in its order): a signed-in admin, the server
 * command (`pnpm platform:admin`), or a system function acting for no admin (self-serve step 3,
 * SS-3.1: no admin, no ip, and `details.cause` says why).
 */
export const PLATFORM_ACTORS = ['ADMIN', 'CLI', 'SYSTEM'] as const;
export type PlatformActor = (typeof PLATFORM_ACTORS)[number];

/**
 * Why a system function acted (a SYSTEM entry's `details.cause`). MONTHLY_INVOICES:
 * `platform_system_generate_invoices` (step 5's monthly job). TRIAL_LAPSED: `platform_system_lapse`
 * (the daily trial job, self-serve step 4a). TRIAL_MODULES: `trial_set_module` (through
 * `trial_module_platform_audit`), a self-serve owner's switch in the trial (step 4b, SS-4b.6;
 * `details.userId` names the owner). BILLING_SUBSCRIBE: `billing_apply_subscription`, an owner's
 * choice on /billing (step 5a, SS-5a.2; `details.userId` names the owner). FIRST_INVOICE:
 * `platform_system_first_invoices`, a subscriber's first invoice by days (SS-5a.7). Each later
 * system function adds its own (SS-3.7).
 */
export const PLATFORM_SYSTEM_CAUSES = [
  'MONTHLY_INVOICES',
  'TRIAL_LAPSED',
  'TRIAL_MODULES',
  'BILLING_SUBSCRIBE',
  'FIRST_INVOICE',
  // Self-serve step 5a-2 (SS-5a2.2): the daily sample of each institute's active students.
  'STUDENT_DAYS',
  // Self-serve step 5b (SS-5b.11): a lapsed trial's first invoice paid, its exit cancelled; from
  // step 5c (SS-5c.6) also an UNPAID exit's, once nothing is left past its grace.
  'INVOICE_PAID',
  // Self-serve step 5c (SS-5c.5): an invoice still unpaid 15 days after its due date (18 with a
  // claim waiting), an UNPAID exit recorded by `platform_system_unpaid_lapse`.
  'INVOICE_UNPAID',
  // Self-serve step 5c (SS-5c.6; the review of #220, round 1, M1): an UNPAID exit lifted by the
  // daily run once a void left no invoice unpaid past its grace.
  'INVOICE_VOIDED',
  // Self-serve step 6a (SS-6a.8): a sign-up's institute registered with its trial
  // (`platform_system_register_institute`); its page names it from step 6c (SS-6c.10).
  'SELF_SERVE_SIGNUP',
] as const;
export type PlatformSystemCause = (typeof PLATFORM_SYSTEM_CAUSES)[number];

export interface PlatformAuditEntry {
  id: string;
  createdAt: string;
  actor: PlatformActor;
  adminName: string | null;
  action: string;
  targetTenantId: string | null;
  targetTenantName: string | null;
  entity: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
}

// ─────────────────────────── Institutes (part 2) ───────────────────────────

/** Modules the platform switches on or off; CORE is always on. */
export const PLATFORM_MODULES = [
  'ATTENDANCE',
  'FEES',
  'EXAMS',
  'HIFZ',
  'DONATIONS',
  'BOARDING',
  'LESSON_EVAL',
  'ACCOUNTS',
  'PAYROLL',
  'DIARY',
  'ADMISSION_CRM',
  'LIBRARY',
  'TRANSPORT',
  'ASSETS',
  'ADMISSION',
  'NOTICES',
  'DOCUMENTS',
  'ONLINE_PAYMENTS',
] as const;
export type PlatformModule = (typeof PLATFORM_MODULES)[number];
/**
 * Every module with a price (self-serve step 2b, SS-2b): CORE first, then PLATFORM_MODULES. The
 * order of the database's `module_key`, which an invoice's MODULE lines follow (a db test pins
 * that the two agree). A price of 0 is free: no invoice line.
 */
export const PRICED_MODULES = ['CORE', ...PLATFORM_MODULES] as const;
export type PricedModule = (typeof PRICED_MODULES)[number];
/** Paisa per active student per month, for every module (0: free). */
export type ModulePrices = Record<PricedModule, number>;
/** Every module at 0: no price is written in code (the owner, 28 Dec 2026). */
export const zeroModulePrices = (): ModulePrices =>
  Object.fromEntries(PRICED_MODULES.map((m) => [m, 0])) as ModulePrices;
/**
 * The modules a new institute on the platform's form starts with ticked (SS-2a.3): ATTENDANCE as
 * before, and the three that were part of CORE until self-serve step 2a. ONLINE_PAYMENTS was part
 * of FEES, so it comes with FEES (`tickNewInstituteModule`) instead of being ticked alone.
 */
export const PLATFORM_NEW_INSTITUTE_MODULES: readonly PlatformModule[] = [
  'ATTENDANCE',
  'ADMISSION',
  'NOTICES',
  'DOCUMENTS',
];
/**
 * A tick on the new-institute form (SS-2a.3): ticking FEES ticks ONLINE_PAYMENTS too, as FEES
 * included online payments until step 2a. Unticking removes only the module itself.
 */
export function tickNewInstituteModule(
  modules: readonly PlatformModule[],
  module: PlatformModule,
  on: boolean,
): PlatformModule[] {
  if (!on) return modules.filter((m) => m !== module);
  const add: PlatformModule[] = module === 'FEES' ? ['FEES', 'ONLINE_PAYMENTS'] : [module];
  return [...new Set([...modules, ...add])];
}
export const INSTITUTE_STATUS_VALUES = [
  'TRIAL',
  'ACTIVE',
  'SUSPENDED',
  'ARCHIVED',
  'DELETED',
] as const;
export type InstituteStatus = (typeof INSTITUTE_STATUS_VALUES)[number];

/** An institute's short name in links (slug.ts: the rules without zod, for the browser). */
export const instituteSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(SLUG_MIN_LENGTH)
  .max(SLUG_MAX_LENGTH)
  .regex(SLUG_PATTERN, 'Lowercase letters, digits and single hyphens')
  .refine((s) => !RESERVED_SLUGS.includes(s), 'This name is reserved');

/** A price in whole paisa, ৳0 to ৳10,00,000 (the database's CHECKs say the same). */
const paisa = z.number().int().min(0).max(100_000_000);
/** A price for every module, CORE included (SS-2b.3): a missing or unknown key is refused. */
export const modulePricesSchema = z.record(z.enum(PRICED_MODULES), paisa);

export const PLAN_PRICING_VALUES = ['PER_STUDENT', 'FLAT', 'PACKAGE'] as const;
export type PlanPricing = (typeof PLAN_PRICING_VALUES)[number];

/** A list package's updatedAt as the list returned it (microseconds kept: never through a Date). */
const seenAtSchema = z.iso.datetime({ offset: true });

/** The plan's fields; the package rule is applied to each schema built from them. */
const planFields = z.strictObject({
  planName: z.string().trim().min(1).max(60),
  pricing: z.enum(PLAN_PRICING_VALUES),
  modulePrices: modulePricesSchema,
  minimumPaisa: paisa,
  flatPaisa: paisa.default(0),
  /**
   * The package (SS-2c.4): a list package's id. Null keeps the institute's package as it is (none
   * stays none). The database copies the package from the list, never from the request.
   */
  packageId: z.uuid().nullable().default(null),
  /**
   * The list package's updatedAt as the form showed it: needed for a package other than the
   * institute's current one, and for "Use the list package" (which copies the current one again).
   * Changed meanwhile: 409 STALE. Null with the current package: its copy is kept.
   */
  packageListUpdatedAt: seenAtSchema.nullable().default(null),
  cycle: z.enum(['MONTHLY', 'YEARLY']).default('MONTHLY'),
  yearlyDiscountPercent: z.number().int().min(0).max(100).default(0),
  dueDays: z.number().int().min(1).max(90).default(10),
});

/** PACKAGE pricing needs a package; a list time needs a package (the database says the same). */
const packageRule = (
  plan: { pricing: PlanPricing; packageId: string | null; packageListUpdatedAt: string | null },
  ctx: z.RefinementCtx,
) => {
  if (plan.pricing === 'PACKAGE' && plan.packageId === null) {
    ctx.addIssue({ code: 'custom', path: ['packageId'], message: 'Choose a package' });
  }
  if (plan.packageListUpdatedAt !== null && plan.packageId === null) {
    ctx.addIssue({ code: 'custom', path: ['packageListUpdatedAt'], message: 'No package' });
  }
};

/**
 * Pricing in paisa. PER_STUDENT: per active student per month, per enabled module (CORE always),
 * and the least a month comes to (`minimumPaisa`, SS-2b.6). PACKAGE (SS-2c.6): the package's band
 * price, plus the modules outside it per student, no minimum. Every module's price and the minimum
 * are required, for a FLAT or PACKAGE plan too (it keeps them for a switch back), and an unknown
 * field is refused: a platform tab on the build before step 2b sends `corePaisa`… and gets 400,
 * never a plan with every price at 0 (SS-2b.3).
 */
export const platformPlanSchema = planFields.superRefine(packageRule);
export type PlatformPlanInput = z.input<typeof platformPlanSchema>;

/** PUT /platform/institutes/:id/limits. Null: no limit. */
export const platformLimitsSchema = z.object({
  studentLimit: z.number().int().min(1).max(1_000_000).nullable(),
  smsDailyCap: z.number().int().min(0).max(1_000_000).nullable(),
});
export type PlatformLimits = z.infer<typeof platformLimitsSchema>;

/**
 * The owner the platform invites (the institute's name for them: a staff profile). Names as the
 * sign-up's (displayNameSchema: no hidden or control character, a letter; review round 1 of 6a).
 */
export const platformOwnerSchema = z.object({
  phone: bdPhoneSchema,
  name: displayNameSchema(1, 100),
  nameBn: optionalDisplayNameSchema(100),
});
export type PlatformOwnerInput = z.input<typeof platformOwnerSchema>;

/** POST /platform/institutes. */
export const platformCreateInstituteSchema = z.object({
  name: displayNameSchema(2, 120),
  slug: instituteSlugSchema,
  instituteTypeKey: z.string().trim().min(1).max(60),
  modules: z
    .array(z.enum(PLATFORM_MODULES))
    .max(PLATFORM_MODULES.length)
    .refine((m) => new Set(m).size === m.length, 'Duplicate module')
    .default([]),
  owner: platformOwnerSchema,
  plan: platformPlanSchema,
  /** Null: no end date yet. The institute stays in TRIAL until activated (decision 6). */
  trialEndsOn: isoDateSchema.nullable().default(null),
  /** The first academic year; the current calendar year when omitted. */
  academicYear: z
    .object({
      name: z.string().trim().min(1).max(40),
      startDate: isoDateSchema,
      endDate: isoDateSchema,
    })
    .refine((y) => y.endDate > y.startDate, { message: 'End before start', path: ['endDate'] })
    .optional(),
  limits: platformLimitsSchema.default({ studentLimit: null, smsDailyCap: null }),
});
export type PlatformCreateInstituteInput = z.input<typeof platformCreateInstituteSchema>;

/** POST /platform/institutes/:id/suspend and /reactivate. */
export const platformStatusChangeSchema = z.object({ reason: z.string().trim().min(3).max(500) });

/** PUT /platform/institutes/:id/modules/:module. */
export const platformModuleSchema = z.object({ enabled: z.boolean() });

/**
 * How an institute came to Jantrik (self-serve step 4a, SS-4a.1; `tenant_origin`): created by the
 * platform, or signed up from the website (step 6). The trial's lapse holds only for SELF_SERVE.
 */
export const TENANT_ORIGINS = ['PLATFORM', 'SELF_SERVE'] as const;
export type TenantOrigin = (typeof TENANT_ORIGINS)[number];

/**
 * The list's self-serve filter (SS-4a.8): every self-serve institute; those in trial; those whose
 * trial lapsed (an open TRIAL_LAPSED exit); those read-only for an unpaid invoice (an open UNPAID
 * exit, self-serve step 5c, SS-5c.11); those lapsed either way and past the exit's delete date
 * (the purge may run, by an admin's command only).
 */
export const SELF_SERVE_FILTERS = [
  'ALL',
  'TRIAL',
  'LAPSED',
  'UNPAID',
  'PAST_DELETE',
  // Self-serve step 6c (SS-6c.8): made today (in its own time zone), and "self-serve, no plan" (no
  // plan row, or one with no plan, no trial end and no owner's choice: what the nightly sign-up
  // job should finish).
  'TODAY',
  'NO_PLAN',
] as const;
export type SelfServeFilter = (typeof SELF_SERVE_FILTERS)[number];

/** GET /platform/institutes. */
export const platformInstituteListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  type: z.string().trim().max(60).optional(),
  status: z.enum(INSTITUTE_STATUS_VALUES).optional(),
  plan: z.string().trim().max(60).optional(),
  /** Still in TRIAL after the trial end date. */
  trialEnded: z.stringbool().optional(),
  /** Has an invoice past its due date. */
  overdue: z.stringbool().optional(),
  /**
   * Self-serve institutes (SS-4a.8): all, in trial, lapsed, or lapsed and past the delete date;
   * made today, or with no plan (SS-6c.8).
   */
  selfServe: z.enum(SELF_SERVE_FILTERS).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PlatformInstituteListQuery = z.input<typeof platformInstituteListQuerySchema>;

export interface PlatformInstituteType {
  key: string;
  nameBn: string;
  nameEn: string;
}

export interface PlatformInstituteOptions {
  types: PlatformInstituteType[];
  /** Plan names in use (for the list filter). */
  plans: string[];
}

/** The owner's invitation as the platform sees it (EXPIRED: 14 days without an answer). */
export type PlatformOwnerStatus = 'ACTIVE' | 'DISABLED' | 'INVITED' | 'EXPIRED' | 'DECLINED';

export interface PlatformInstituteOwner {
  userId: string;
  name: string | null;
  nameBn: string | null;
  phone: string | null;
  status: PlatformOwnerStatus;
  invitedAt: string | null;
  inviteExpiresAt: string | null;
}

export interface PlatformInstituteListItem {
  id: string;
  name: string;
  slug: string;
  type: PlatformInstituteType;
  status: InstituteStatus;
  planName: string | null;
  trialEndsOn: IsoDate | null;
  /** Still in TRIAL after trialEndsOn (a warning; it stays in trial, decision 6). */
  trialEnded: boolean;
  createdAt: string;
  owner: Omit<PlatformInstituteOwner, 'userId' | 'inviteExpiresAt'> | null;
  activeStudents: number;
  smsThisMonth: number;
  /** Invoices past their due date, and what is still owed on them. */
  overdueCount: number;
  overduePaisa: number;
  /** The self-serve marker (SS-4a.1). */
  origin: TenantOrigin;
  /** The open exit, if any: its kind and the day after which the purge may run (SS-4a.8). */
  openExit: { kind: ExitKind; deleteAfter: IsoDate } | null;
}

export interface PlatformInstitutePage {
  items: PlatformInstituteListItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** A package's band: up to `upToStudents` active students (null: the open top band). */
export interface PlatformPackageBand {
  upToStudents: number | null;
  pricePaisa: number;
}

/** The institute's copy of its package (SS-2c.4): as it was when the plan was saved. */
export interface PlatformSubscriptionPackage {
  /** The list package it was copied from (its later changes do not reach the copy). */
  id: string;
  nameBn: string;
  nameEn: string;
  modules: PlatformModule[];
  /** The open band last. */
  bands: PlatformPackageBand[];
}

export interface PlatformSubscription {
  planName: string | null;
  pricing: PlanPricing;
  /** The institute's own price of every module (SS-2b.3); a module without a row is 0. */
  modulePrices: ModulePrices;
  /** PER_STUDENT: the least a month comes to (a MINIMUM line adds the difference). */
  minimumPaisa: number;
  flatPaisa: number;
  /** The institute's package (kept when the pricing changes); null: none. */
  package: PlatformSubscriptionPackage | null;
  cycle: 'MONTHLY' | 'YEARLY';
  yearlyDiscountPercent: number;
  dueDays: number;
  trialEndsOn: IsoDate | null;
  studentLimit: number | null;
  smsDailyCap: number | null;
  /**
   * The first day invoiced; null until activation. The 1st of a month, but for a self-serve
   * subscriber, whose first invoice covers the rest of its month by days (SS-5a.6).
   */
  billingStartsOn: IsoDate | null;
}

export interface PlatformInstituteDetail {
  id: string;
  name: string;
  slug: string;
  status: InstituteStatus;
  /** While suspended: the status reactivation returns to. */
  suspendedFrom: 'TRIAL' | 'ACTIVE' | null;
  suspendedAt: string | null;
  timezone: string;
  defaultLocale: 'bn' | 'en';
  createdAt: string;
  /** The self-serve marker (SS-4a.1). */
  origin: TenantOrigin;
  type: PlatformInstituteType;
  modules: { key: 'CORE' | PlatformModule; enabled: boolean; enabledAt: string | null }[];
  /** Null: created before plans existed (no plan, no limits). */
  subscription: PlatformSubscription | null;
  trialEnded: boolean;
  /** Unpaid invoices (ISSUED), and those past their due date. */
  billing: { openCount: number; openPaisa: number; overdueCount: number; overduePaisa: number };
  owners: PlatformInstituteOwner[];
  counts: {
    activeStudents: number;
    activeStaff: number;
    smsThisMonth: number;
    smsSegmentsThisMonth: number;
    /** SMS sent this month × the rate when each was sent (part 4). */
    smsCostThisMonth: number;
    importsThisMonth: number;
    importsTotal: number;
    lastActivityAt: string | null;
  };
}

// ─────────────────────────── Billing (part 3) ───────────────────────────

/** PUT /platform/institutes/:id/plan: the plan, its trial end and the first month invoiced. */
export const platformSetPlanSchema = planFields
  .extend({
    trialEndsOn: isoDateSchema.nullable(),
    /**
     * The first day of a month, or null (not billed yet). A self-serve subscriber's own start may
     * be any day (SS-5a.6): the form keeps it as it is, and the database refuses any other day for
     * a platform-made institute (422 BAD_BILLING_START).
     */
    billingStartsOn: isoDateSchema.nullable(),
  })
  .superRefine(packageRule);
export type PlatformSetPlanInput = z.input<typeof platformSetPlanSchema>;

export const INVOICE_STATUS_VALUES = ['ISSUED', 'PAID', 'VOID'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUS_VALUES)[number];
export const PAYMENT_METHOD_VALUES = ['CASH', 'BKASH', 'BANK'] as const;
export type PaymentMethod = (typeof PAYMENT_METHOD_VALUES)[number];

/** POST /platform/invoices/generate: one month's invoices (idempotent). */
export const platformGenerateInvoicesSchema = z.object({
  month: platformMonthSchema,
  /** The issue date; today when omitted. Never in the future. */
  issuedOn: isoDateSchema.nullable().default(null),
});

export const GENERATE_SKIP_REASONS = [
  'trial',
  'suspended',
  'noPlan',
  'notStarted',
  'exists',
  'free',
  'tooLarge',
  'noPackage',
  'voided',
  'platformMade',
  'old',
  'toppedUp',
  'unpaid',
] as const;
export type GenerateSkipReason = (typeof GENERATE_SKIP_REASONS)[number];

export interface PlatformGenerateResult {
  created: number;
  /**
   * Why institutes got none: trial, suspended (or archived), noPlan, notStarted, exists (a live
   * invoice already covers those months), free (nothing to pay), tooLarge (check the prices),
   * noPackage (PACKAGE pricing without a band to bill by), voided (the system run only: a month
   * an admin voided, with no live invoice; only the admin's button bills it again, SS-3.3),
   * platformMade (the system's runs only: a platform-made institute is the button's, SS-5a.8), old
   * (the first invoices only: a billing start before last month, SS-5a.7), toppedUp (a self-serve
   * yearly plan's month over those days is topped up on a live invoice, its year voided since: void
   * that invoice first; SS-5a3.5), unpaid (a self-serve institute read-only for an unpaid invoice,
   * an open UNPAID exit: billed by days from the day it is lifted; SS-5c.7). A yearly plan starting after the 1st gets its part month by days
   * at the monthly rate (the owner, 29 Dec 2026).
   */
  skipped: Partial<Record<GenerateSkipReason, number>>;
}

/** GET /platform/invoices. */
export const platformInvoiceListQuerySchema = z.object({
  tenantId: z.uuid().optional(),
  status: z.enum(INVOICE_STATUS_VALUES).optional(),
  overdue: z.stringbool().optional(),
  month: platformMonthSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PlatformInvoiceListQuery = z.input<typeof platformInvoiceListQuerySchema>;

/** POST /platform/invoices/:id/payments. */
export const platformPaymentSchema = z.object({
  /** Up to what an invoice can hold; the API refuses more than is left to pay. */
  amountPaisa: z.number().int().min(1).max(2_147_483_647),
  method: z.enum(PAYMENT_METHOD_VALUES),
  reference: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((v) => v || null),
  paidOn: isoDateSchema,
});
export type PlatformPaymentInput = z.input<typeof platformPaymentSchema>;

/** POST /platform/invoices/:id/void. */
export const platformVoidSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export interface PlatformInvoiceListItem {
  id: string;
  tenant: { id: string; name: string; slug: string };
  periodStart: IsoDate;
  periodEnd: IsoDate;
  cycle: 'MONTHLY' | 'YEARLY';
  issuedOn: IsoDate;
  dueOn: IsoDate;
  status: InvoiceStatus;
  totalPaisa: number;
  paidPaisa: number;
  /** ISSUED and past its due date (computed). */
  overdue: boolean;
  /**
   * A top-up invoice (self-serve step 5a-3, SS-5a3.3): its lines a yearly plan's months' top-ups
   * alone, from the first month's 1st to the last one's end (cycle MONTHLY).
   */
  topUp: boolean;
  /**
   * The due day the owner's grace counts from, where it is not `dueOn` (a self-serve institute's
   * back-dated invoice: the day it was written + its days to pay; self-serve step 5c, the review of
   * #220, round 2, N-b; default, owner to confirm): the day the owner's /billing, notice and SMS
   * give. Null otherwise (a platform-made institute's owner sees the printed date).
   */
  graceDueOn: IsoDate | null;
}

export interface PlatformInvoicePage {
  items: PlatformInvoiceListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PlatformInvoiceLine {
  /**
   * MODULE: one module per active student (`module`); MINIMUM: up to the monthly minimum (since
   * self-serve step 2b, SS-2b.5); PACKAGE: the package's band price (SS-2c.6); CATCH_UP: a past
   * month's days on which a dearer setting was in force, by days (`catchUp`; SS-5a.14, the owner's
   * decisions of 29 Dec 2026); CATCH_UP_STUDENTS: a past month's own average daily count above the
   * count its invoice billed, at its paid setting, by its days (`catchUp`; self-serve step 5a-2,
   * SS-5a2.9); YEAR_TOP_UP: a self-serve yearly plan's ended month whose own average daily count
   * (`activeStudents`) was above the count its year billed (`yearStudents`), at the yearly
   * per-month rate after the yearly discount (`catchUp`: the month and the year's setting;
   * self-serve step 5a-3, SS-5a3.1). CORE, ATTENDANCE, FEES and EXAMS: the module lines of
   * invoices issued before.
   */
  kind:
    | 'MODULE'
    | 'MINIMUM'
    | 'PACKAGE'
    | 'CATCH_UP'
    | 'CATCH_UP_STUDENTS'
    | 'YEAR_TOP_UP'
    | 'CORE'
    | 'ATTENDANCE'
    | 'FEES'
    | 'EXAMS'
    | 'FLAT'
    | 'DISCOUNT';
  /** MODULE lines: which module; null otherwise. */
  module: PricedModule | null;
  /**
   * PACKAGE lines: the package's names and the band billed, from `fromStudents` (0 for the first
   * band) to `toStudents` (null: the open top band); null otherwise.
   */
  package: {
    nameBn: string;
    nameEn: string;
    fromStudents: number;
    toStudents: number | null;
  } | null;
  /**
   * CATCH_UP lines (SS-5a.14): the days (`from` to `to`, in one past month) and the dearer
   * setting's pricing and package names (null: not a package); null otherwise. `unitPaisa` is that
   * setting's month less the paid one's, `amountPaisa` its share for the days. CATCH_UP_STUDENTS
   * lines (SS-5a2.9): the month's days and its paid setting; `unitPaisa` is that setting's month at
   * the month's average (`activeStudents`) less at the count billed, `amountPaisa` its share.
   * YEAR_TOP_UP lines (SS-5a3.1): the whole month and its year's setting; `unitPaisa` (=
   * `amountPaisa`) is a month of that year at the average less at the year's count.
   */
  catchUp: {
    from: IsoDate;
    to: IsoDate;
    pricing: 'PER_STUDENT' | 'PACKAGE' | 'FLAT';
    packageNameBn: string | null;
    packageNameEn: string | null;
  } | null;
  /** Per-student lines: the active students counted when the invoice was made. */
  activeStudents: number | null;
  /** YEAR_TOP_UP lines: the count the month's year billed (SS-5a3.1); null otherwise. */
  yearStudents: number | null;
  unitPaisa: number;
  months: number;
  /** Negative for the yearly discount. */
  amountPaisa: number;
}

export interface PlatformPayment {
  id: string;
  amountPaisa: number;
  method: PaymentMethod;
  reference: string | null;
  paidOn: IsoDate;
  recordedBy: string | null;
  createdAt: string;
}

/** platform_invoices.students_rule (self-serve step 5a-2, N5). */
export type InvoiceStudentsRule = 'DAILY_AVERAGE' | 'INVOICE_DAY' | 'PERIOD_AVERAGE';

export interface PlatformInvoiceDetail extends PlatformInvoiceListItem {
  voidReason: string | null;
  voidedAt: string | null;
  /**
   * Which rule set the count the invoice's own per-student and package lines bill (self-serve step
   * 5a-2, SS-5a2.7; the review of #217, round 1, N5), kept with the invoice: INVOICE_DAY, a
   * self-serve institute's students active on the day it was issued (every invoice since 5a-4
   * whose period was not over); PERIOD_AVERAGE, an average over days already over (since 5a-4,
   * SS-5a4.1: a month billed after it was over, its own; a year billed with months over, the
   * lowest of theirs when below today's count);
   * DAILY_AVERAGE, the average over the month before it (invoices from 5a-2 to 5a-4); null,
   * a platform-made institute's or an invoice before 5a-2 (the students counted at the run). A
   * catch-up line's count is always the average of its own days.
   */
  studentsRule: InvoiceStudentsRule | null;
  lines: PlatformInvoiceLine[];
  payments: PlatformPayment[];
}

/**
 * GET /platform/invoices/void-held (SS-5a.9, SS-3.7): the latest monthly system run, and the
 * institutes a VOID invoice held off it (until an admin's button bills them again).
 */
export interface PlatformVoidHeld {
  runAt: string | null;
  month: IsoDate | null;
  institutes: { id: string; name: string; slug: string }[];
}

/**
 * GET /me/billing-notice (OWNER): Jantrik's invoices past their due date, if any: the due day
 * BillingInvoice.dueOn gives (a self-serve institute's, the one its grace counts from; the review
 * of #220, round 2, N-b).
 */
export interface BillingNotice {
  overdue: { count: number; duePaisa: number; oldestDueOn: IsoDate } | null;
}

// ─────────────────────────── Usage and cost (part 4) ───────────────────────────

/** PUT /platform/settings: what one SMS segment costs Jantrik from now on (paisa, at most ৳100). */
export const platformSettingsSchema = z.object({
  smsCostPerSegmentPaisa: z.number().int().min(0).max(10_000),
});
export type PlatformSettingsInput = z.input<typeof platformSettingsSchema>;

export interface PlatformSettings {
  smsCostPerSegmentPaisa: number;
  /** The list's monthly minimum (SS-2b.2). */
  monthlyMinimumPaisa: number;
  /** When the SMS rate or the minimum last changed, and by whom (null: never by an admin). */
  updatedAt: string;
  updatedBy: string | null;
  /** The list price of every module, CORE first (SS-2b.1). */
  modulePrices: PlatformModulePrice[];
  /** Which ways an owner may pay on /billing (SS-2c.7); nothing reads it before step 4b. */
  billingModels: BillingModels;
  /** A self-serve trial's length and SMS a day (SS-4a.2); nothing reads them before step 6. */
  trialDays: number;
  trialSmsDailyCap: number;
  /** Jantrik's bKash number (self-serve step 5b, SS-5b.1): null until set; no claim then. */
  bkashNumber: string | null;
  /** Sign-up (self-serve step 6c, SS-6c.1): the mode and the daily cap (SS-6a.4, SS-6a.12). */
  signupMode: SignupMode;
  signupDailyCap: number;
  /**
   * SIGNUP_TERMS_PUBLISHED as the API sees it (SS-6c.2): false, and only CLOSED may be saved.
   */
  signupTermsPublished: boolean;
}

/** PUT /platform/settings/bkash-number (SS-5b.1): a mobile number, or null (claims close). */
export const platformBkashNumberSchema = z.strictObject({
  bkashNumber: z.union([bdPhoneSchema, z.null()]),
});
export type PlatformBkashNumberInput = z.input<typeof platformBkashNumberSchema>;

export const PAYMENT_CLAIM_STATUS_VALUES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type PaymentClaimStatus = (typeof PAYMENT_CLAIM_STATUS_VALUES)[number];

/** GET /platform/payment-claims (SS-5b.7): waiting ones by default; ALL for every status. */
export const platformPaymentClaimQuerySchema = z.object({
  status: z.enum([...PAYMENT_CLAIM_STATUS_VALUES, 'ALL']).default('PENDING'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PlatformPaymentClaimQuery = z.input<typeof platformPaymentClaimQuerySchema>;

/** POST /platform/payment-claims/:id/approve (SS-5b.8): the amount the admin confirms. */
export const platformApproveClaimSchema = z.strictObject({
  amountPaisa: z.number().int().min(1).max(2_147_483_647),
});
export type PlatformApproveClaimInput = z.input<typeof platformApproveClaimSchema>;

/** POST /platform/payment-claims/:id/reject (SS-5b.10): a reason the owner sees. */
export const platformRejectClaimSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});
export type PlatformRejectClaimInput = z.input<typeof platformRejectClaimSchema>;

/** One row of "Payments to check" (SS-5b.7). */
export interface PlatformPaymentClaim {
  id: string;
  tenant: { id: string; name: string; slug: string };
  invoice: {
    id: string;
    /** invoiceReference(id): what the owner wrote in bKash's reference. */
    reference: string;
    periodStart: IsoDate;
    periodEnd: IsoDate;
    status: 'ISSUED' | 'PAID' | 'VOID';
    totalPaisa: number;
    paidPaisa: number;
  };
  amountPaisa: number;
  trxId: string;
  senderNumber: string;
  status: PaymentClaimStatus;
  rejectReason: string | null;
  createdAt: string;
  /** Who claimed: the owner's staff profile (null: none). */
  claimedBy: { name: string; nameBn: string | null; phone: string | null } | null;
  decidedAt: string | null;
  decidedBy: string | null;
  paymentId: string | null;
}

export interface PlatformPaymentClaimPage {
  items: PlatformPaymentClaim[];
  total: number;
  page: number;
  pageSize: number;
}

/** What approving or rejecting a claim answers (SS-5b.8, SS-5b.10): the list is read again. */
export interface PlatformPaymentClaimDecision {
  id: string;
  status: 'APPROVED' | 'REJECTED';
  /** The payment an approval recorded (null: rejected). */
  paymentId: string | null;
}

/** A self-serve trial's length (SS-7): 7 to 60 days. */
export const TRIAL_DAYS_MIN = 7;
export const TRIAL_DAYS_MAX = 60;
/** A self-serve trial's SMS a day (SS-8, SS-4a.2): 0 (none) to 100. */
export const TRIAL_SMS_DAILY_CAP_MAX = 100;

/** PUT /platform/settings/trial (self-serve step 4a, SS-4a.2): both at once. */
export const platformTrialSettingsSchema = z.strictObject({
  trialDays: z.number().int().min(TRIAL_DAYS_MIN).max(TRIAL_DAYS_MAX),
  trialSmsDailyCap: z.number().int().min(0).max(TRIAL_SMS_DAILY_CAP_MAX),
});
export type PlatformTrialSettingsInput = z.input<typeof platformTrialSettingsSchema>;

export const BILLING_MODELS_VALUES = ['MODULES', 'PACKAGES', 'BOTH'] as const;
export type BillingModels = (typeof BILLING_MODELS_VALUES)[number];

/** PUT /platform/settings/billing-models (SS-2c.7). */
export const platformBillingModelsSchema = z.strictObject({
  billingModels: z.enum(BILLING_MODELS_VALUES),
});
export type PlatformBillingModelsInput = z.input<typeof platformBillingModelsSchema>;

// ─────────────────────────── Packages (self-serve step 2c) ───────────────────────────

/** The most bands a package has (SS-2c.2). */
export const PACKAGE_MAX_BANDS = 20;
/** The largest upper count a band can have. */
export const PACKAGE_MAX_STUDENTS = 1_000_000;

const packageName = z.string().trim().min(1).max(60);

/**
 * A package's bands (SS-2c.2): 1 to 20, the upper counts strictly rising, exactly one open band
 * (null), the last; every price whole paisa from ৳0 to ৳10,00,000. The database refuses the same
 * with PLATFORM_BAD_PACKAGE.
 */
export const packageBandsSchema = z
  .array(
    z.strictObject({
      upToStudents: z.number().int().min(1).max(PACKAGE_MAX_STUDENTS).nullable(),
      pricePaisa: paisa,
    }),
  )
  .min(1)
  .max(PACKAGE_MAX_BANDS)
  .superRefine((bands, ctx) => {
    bands.forEach((band, i) => {
      const last = i === bands.length - 1;
      if (last !== (band.upToStudents === null)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'upToStudents'],
          message: last ? 'The last band is open' : 'Only the last band is open',
        });
        return;
      }
      const before = i > 0 ? bands[i - 1]!.upToStudents : null;
      if (band.upToStudents !== null && before !== null && band.upToStudents <= before) {
        ctx.addIssue({ code: 'custom', path: [i, 'upToStudents'], message: 'Rising counts' });
      }
    });
  });

const packageFields = z.strictObject({
  nameBn: packageName,
  nameEn: packageName,
  /** The modules it includes, CORE never (it is always on); empty is allowed. */
  modules: z
    .array(z.enum(PLATFORM_MODULES))
    .max(PLATFORM_MODULES.length)
    .refine((m) => new Set(m).size === m.length, 'Duplicate module'),
  bands: packageBandsSchema,
});

/** POST /platform/packages: a new package, last in the list, off sale unless asked. */
export const platformCreatePackageSchema = packageFields.extend({
  onSale: z.boolean().default(false),
});
export type PlatformCreatePackageInput = z.input<typeof platformCreatePackageSchema>;

/** PUT /platform/packages/:id: every field, and the updatedAt the form showed (else 409 STALE). */
export const platformUpdatePackageSchema = packageFields.extend({
  onSale: z.boolean(),
  updatedAt: seenAtSchema,
});
export type PlatformUpdatePackageInput = z.input<typeof platformUpdatePackageSchema>;

/** POST /platform/packages/:id/move: one place up or down the list. */
export const platformMovePackageSchema = z.strictObject({ direction: z.enum(['UP', 'DOWN']) });
export type PlatformMovePackageInput = z.input<typeof platformMovePackageSchema>;

/** GET /platform/packages: every package, on sale or not, in the list's order. */
export interface PlatformPackage {
  id: string;
  nameBn: string;
  nameEn: string;
  modules: PlatformModule[];
  onSale: boolean;
  sortOrder: number;
  /** The open band last. */
  bands: PlatformPackageBand[];
  /** Institutes whose package was copied from this one. */
  institutes: number;
  createdAt: string;
  /** Send it back on an edit (and with a plan that picks this package). */
  updatedAt: string;
  updatedBy: string | null;
}

/** The band a number of active students falls in (the open band when none is smaller). */
export function packageBandFor<T extends PlatformPackageBand>(
  bands: readonly T[],
  students: number,
): T | undefined {
  return bands.find((b) => b.upToStudents === null || students <= b.upToStudents);
}

/**
 * The package's modules that are off at the institute (SS-2c.5): setting a package switches no
 * module, so each is named in a warning until someone switches it on. In the package's order.
 */
export function packageModulesOff<M extends string>(
  included: readonly M[],
  enabled: readonly string[],
): M[] {
  return included.filter((m) => !enabled.includes(m));
}

/** A module's list price: paisa per active student per month (SS-2b.1). */
export interface PlatformModulePrice {
  module: PricedModule;
  unitPaisa: number;
  /** When an admin last changed it, and who (both null: never changed, 0 from the start). */
  updatedAt: string | null;
  updatedBy: string | null;
}

/** PUT /platform/settings/module-prices: any modules' list prices at once. */
export const platformModulePricesSchema = z.object({
  prices: z
    .partialRecord(z.enum(PRICED_MODULES), paisa)
    .refine((p) => Object.keys(p).length > 0, 'At least one price'),
});
export type PlatformModulePricesInput = z.input<typeof platformModulePricesSchema>;

/** PUT /platform/settings/monthly-minimum: the list's monthly minimum (SS-2b.2). */
export const platformMonthlyMinimumSchema = z.object({ monthlyMinimumPaisa: paisa });
export type PlatformMonthlyMinimumInput = z.input<typeof platformMonthlyMinimumSchema>;

/** GET /platform/usage. */
export const platformUsageQuerySchema = z.object({
  month: platformMonthSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PlatformUsageQuery = z.input<typeof platformUsageQuerySchema>;

export interface PlatformSmsTotals {
  count: number;
  segments: number;
  /** Segments × the rate when each SMS was sent. */
  costPaisa: number;
}

export interface PlatformUsageInstitute {
  id: string;
  name: string;
  slug: string;
  status: InstituteStatus;
  activeStudents: number;
  smsSent: number;
  smsSegments: number;
  smsCostPaisa: number;
  importsThisMonth: number;
  lastActivityAt: string | null;
}

export interface PlatformUsage {
  /** YYYY-MM */
  month: string;
  institutes: { total: number; active: number; trial: number; suspended: number };
  activeStudents: number;
  /** SMS institutes sent (absence alerts and the like). */
  institutesSms: PlatformSmsTotals;
  /** Login codes (OTP), paid by Jantrik. */
  loginSms: PlatformSmsTotals;
  totalCostPaisa: number;
  /** The rate now (past SMS keep the rate they were sent at). */
  smsCostPerSegmentPaisa: number;
  /** Per institute, the most expensive first. */
  items: PlatformUsageInstitute[];
  total: number;
  page: number;
  pageSize: number;
}
