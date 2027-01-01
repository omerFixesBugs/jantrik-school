import './context-key.js';
import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createPrismaClient,
  findOrCreateUser,
  provisionTenant,
  withContext,
  withTenant,
  type PrismaClient,
  type Role,
  type TenantStatus,
} from '@jantrik/db';
import { todayIn, type AuthResponse, type IsoDate } from '@jantrik/shared';
import { hash } from '@node-rs/argon2';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import request from 'supertest';
import {
  ACCOUNTS_POSTING_QUEUE,
  POSTING_NIGHTLY_JOB,
} from '../../src/accounts/accounts-posting.processor.js';
import { AppModule } from '../../src/app.module.js';
import { AttendanceModule } from '../../src/attendance/attendance.module.js';
import { configureApp } from '../../src/app.setup.js';
import {
  DEVICES_QUEUE,
  DEVICES_TICK_JOB,
  EXPIRE_PUNCHES_JOB,
} from '../../src/devices/devices.constants.js';
import { DevicesModule } from '../../src/devices/devices.module.js';
import { DocumentCodes } from '../../src/documents/document-codes.js';
import { DonationsModule } from '../../src/donations/donations.module.js';
import { ExamsModule } from '../../src/exams/exams.module.js';
import { EXIT_SWEEP_JOB, EXITS_QUEUE } from '../../src/exits/exit-queues.js';
import { EXPORT_SWEEP_JOB, EXPORTS_QUEUE } from '../../src/exports/export-files.js';
import { FeesModule } from '../../src/fees/fees.module.js';
import { REDIS } from '../../src/redis/redis.constants.js';
import { RETENTION_JOB, RETENTION_QUEUE } from '../../src/retention/log-retention.constants.js';
import { SMS_PROVIDER, type MemorySmsProvider } from '../../src/sms/sms.providers.js';
import { TenantAccessService } from '../../src/tenancy/tenant-access.service.js';
import { Clock } from '../../src/common/clock.js';
import { DIARY_EVENING_JOB, DIARY_QUEUE } from '../../src/diary/diary-digest.service.js';
import { PAYMENTS_CONFIG, type PaymentsConfig } from '../../src/payments/payments.config.js';
import { PAYMENTS_QUEUE, PAYMENTS_SWEEP_JOB } from '../../src/payments/payments.constants.js';
import {
  MONTHLY_INVOICES_JOB,
  PLATFORM_BILLING_QUEUE,
  STUDENT_DAYS_JOB,
} from '../../src/platform/platform-invoices-job.js';
import { PLATFORM_TRIALS_QUEUE, TRIAL_DAILY_JOB } from '../../src/platform/platform-trials.js';
import { SIGNUP_NIGHTLY_JOB, SIGNUP_QUEUE } from '../../src/signup/signup-nightly.js';
import { TestController } from './test.controller.js';
import { phoneSource } from './test-phones.js';

export interface Harness {
  app: INestApplication;
  /** Fixture client (app role, RLS applies). */
  prisma: PrismaClient;
  redis: Redis;
  sms: MemorySmsProvider;
  access: TenantAccessService;
  /** The FakeClock the test installed (`createHarness({ clock })`), if any. */
  clock?: Clock;
  close(): Promise<void>;
}

/**
 * `payments`: the payments module's settings (the fake SSLCommerz's address, a public API
 * address). Without it SSLCommerz is an address nothing listens on (vitest.config.ts), so no test
 * can reach the real one. Tests may change the object's fields later (app.get(PAYMENTS_CONFIG)).
 */
export async function createHarness(
  opts: {
    clock?: Clock;
    payments?: Partial<PaymentsConfig>;
    /** Another DOCUMENT_CODE_KEY (a second instance after the key changed, P9a). */
    documentCodeKey?: string;
  } = {},
): Promise<Harness> {
  const builder = Test.createTestingModule({
    // AttendanceModule, DevicesModule, FeesModule and ExamsModule again so TestController can
    // inject their exported services (same instances).
    imports: [AppModule, AttendanceModule, DevicesModule, FeesModule, ExamsModule, DonationsModule],
    controllers: [TestController],
  });
  // Tests that need to control time pass a FakeClock (test/support/clock.ts).
  if (opts.clock) builder.overrideProvider(Clock).useValue(opts.clock);
  if (opts.documentCodeKey) {
    builder
      .overrideProvider(DocumentCodes)
      .useValue(new DocumentCodes(opts.documentCodeKey, 'http://localhost:3000'));
  }
  if (opts.payments) {
    const payments: PaymentsConfig = {
      apiPublicUrl: null,
      webPublicUrl: null,
      sslcommerzBaseUrl: process.env['SSLCOMMERZ_BASE_URL'] ?? 'http://127.0.0.1:9',
      timeoutMs: 30_000,
      ...opts.payments,
    };
    builder.overrideProvider(PAYMENTS_CONFIG).useValue(payments);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  // No real-time devices tick or retention in tests: they would visit each institute listed for
  // devices while other tests run. Tests run them themselves (DevicesProcessor.tickAll, expire).
  const devicesQueue = app.get<Queue>(getQueueToken(DEVICES_QUEUE));
  await devicesQueue.removeJobScheduler(DEVICES_TICK_JOB);
  await devicesQueue.removeJobScheduler(EXPIRE_PUNCHES_JOB);
  // Reconciliation steps are delayed by minutes to days: none of one test file may run in a later
  // one (against another fake SSLCommerz), so they are dropped when the file closes its app; and
  // no sweep runs on its own (tests call ReconcileService.sweep).
  const paymentsQueue = app.get<Queue>(getQueueToken(PAYMENTS_QUEUE));
  await paymentsQueue.removeJobScheduler(PAYMENTS_SWEEP_JOB);
  // Nor the exports' daily sweep (tests call InstituteExportProcessor.sweep).
  await app.get<Queue>(getQueueToken(EXPORTS_QUEUE)).removeJobScheduler(EXPORT_SWEEP_JOB);
  // Nor the exits' (tests call InstituteExitService.sweep).
  await app.get<Queue>(getQueueToken(EXITS_QUEUE)).removeJobScheduler(EXIT_SWEEP_JOB);
  // Nor the log retention (tests call LogRetentionService.sweep).
  await app.get<Queue>(getQueueToken(RETENTION_QUEUE)).removeJobScheduler(RETENTION_JOB);
  await app
    .get<Queue>(getQueueToken(ACCOUNTS_POSTING_QUEUE))
    .removeJobScheduler(POSTING_NIGHTLY_JOB);
  // Nor the diary's evening SMS (tests call DiaryProcessor.eveningAll).
  await app.get<Queue>(getQueueToken(DIARY_QUEUE)).removeJobScheduler(DIARY_EVENING_JOB);
  // Nor the platform's daily trial job (self-serve step 4a: tests call PlatformTrialsService.run).
  await app.get<Queue>(getQueueToken(PLATFORM_TRIALS_QUEUE)).removeJobScheduler(TRIAL_DAILY_JOB);
  // Nor the billing queue's jobs (self-serve 5a, 5a-2: tests call PlatformSystemService): the
  // day's student counts would write every self-serve institute's day while billing tests run.
  const billingQueue = app.get<Queue>(getQueueToken(PLATFORM_BILLING_QUEUE));
  await billingQueue.removeJobScheduler(MONTHLY_INVOICES_JOB);
  await billingQueue.removeJobScheduler(STUDENT_DAYS_JOB);
  // Nor the sign-up's nightly job (self-serve 6a: tests call SignupNightlyService.run): it would
  // finish another test's stopped sign-up while that test looks at it.
  await app.get<Queue>(getQueueToken(SIGNUP_QUEUE)).removeJobScheduler(SIGNUP_NIGHTLY_JOB);
  const prisma = createPrismaClient(process.env['DATABASE_URL']!);
  return {
    app,
    prisma,
    redis: app.get<Redis>(REDIS),
    sms: app.get<MemorySmsProvider>(SMS_PROVIDER),
    access: app.get(TenantAccessService),
    ...(opts.clock ? { clock: opts.clock } : {}),
    async close() {
      await paymentsQueue.drain(true);
      await app.close();
      await prisma.$disconnect();
    },
  };
}

let phones: (() => string) | undefined;
/**
 * A valid Bangladeshi mobile number (E.164) that no other test user of this database has, in this
 * run or an earlier one (`test-phones.ts`; the db package's tests draw from +88014, these from
 * +88013).
 */
export const randomPhone = (): string =>
  (phones ??= phoneSource('+88013', process.env['DATABASE_URL']!))();
/**
 * A distinct client IP per call (sent as X-Forwarded-For) so per-IP limits don't collide. Fully
 * random: test files run in parallel workers and share Redis, so a per-worker counter repeats.
 */
export const randomIp = (): string => {
  const [a, b, c] = randomBytes(3);
  return `10.${a}.${b}.${(c! % 250) + 1}`;
};

export const http = (h: Harness) => request(h.app.getHttpServer());

/**
 * Today in Asia/Dhaka by the test clock: the FakeClock's date when the test installed one,
 * otherwise the real date (`todayIn`). The test institutes' year is this date's calendar year, so
 * tests take their dates from it (or from today) and never hard-code a year that will pass.
 */
export function testToday(h: Partial<Pick<Harness, 'clock'>> = {}): IsoDate {
  return h.clock ? todayIn('Asia/Dhaka', h.clock.now()) : todayIn('Asia/Dhaka');
}

/** The calendar year of `testToday`: every test institute's current academic year. */
export const testYear = (h: Partial<Pick<Harness, 'clock'>> = {}): number =>
  Number(testToday(h).slice(0, 4));

/** A calendar year as an academic year: named after it, 1 January to 31 December. */
export const yearRange = (year: number) => ({
  name: String(year),
  startDate: new Date(`${year}-01-01`),
  endDate: new Date(`${year}-12-31`),
});

/**
 * Admission, notices, documents and online payments: part of CORE and FEES until self-serve step
 * 2a gave them their own keys (SS-2a.1). Tests written before then expect them, so createTenant
 * switches them on unless `bare`.
 */
export const MODULES_BEFORE_2A = ['ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS'] as const;

export async function createTenant(
  h: Pick<Harness, 'prisma'> & Partial<Pick<Harness, 'clock'>>,
  opts: {
    status?: TenantStatus;
    modules?: (
      | 'ATTENDANCE'
      | 'FEES'
      | 'EXAMS'
      | 'HIFZ'
      | 'DONATIONS'
      | 'BOARDING'
      | 'ACCOUNTS'
      | 'PAYROLL'
      | 'LESSON_EVAL'
      | 'ADMISSION_CRM'
      | 'LIBRARY'
      | 'TRANSPORT'
      | 'ASSETS'
      | (typeof MODULES_BEFORE_2A)[number]
    )[];
    /** Exactly `modules` (and CORE), without MODULES_BEFORE_2A. */
    bare?: boolean;
    /** An `institute_types.key` (template data); NCTB_SCHOOL_BN by default. */
    instituteTypeKey?: string;
  } = {},
) {
  const modules = [...(opts.modules ?? []), ...(opts.bare ? [] : MODULES_BEFORE_2A)];
  return provisionTenant(h.prisma, {
    slug: `t-${Math.random().toString(36).slice(2, 10)}`,
    name: 'Test Institute',
    instituteTypeKey: opts.instituteTypeKey ?? 'NCTB_SCHOOL_BN',
    status: opts.status ?? 'ACTIVE',
    modules: [...new Set(modules)],
    academicYear: yearRange(testYear(h)),
  });
}

export async function addMember(
  h: Harness,
  tenantId: string,
  opts: { phone?: string; roles?: Role[]; password?: string; name?: string } = {},
): Promise<{ userId: string; phone: string }> {
  const phone = opts.phone ?? randomPhone();
  const userId = await withTenant(h.prisma, tenantId, async (tx) => {
    const name = opts.name ?? 'Test User';
    const id = await findOrCreateUser(tx, phone, name);
    const roles = opts.roles ?? ['TEACHER'];
    for (const role of roles) {
      await tx.membership.create({ data: { tenantId, userId: id, role } });
    }
    // Staff are known to the institute by their staff profile (as POST /staff creates one).
    if (roles.some((r) => r !== 'GUARDIAN' && r !== 'STUDENT')) {
      await tx.staffProfile.upsert({
        where: { tenantId_userId: { tenantId, userId: id } },
        create: { tenantId, userId: id, name, phone },
        update: {},
      });
    }
    return id;
  });
  if (opts.password) {
    const passwordHash = await hash(opts.password);
    await withContext(h.prisma, { userId }, (tx) =>
      tx.user.update({ where: { id: userId }, data: { passwordHash } }),
    );
  }
  return { userId, phone };
}

export async function createStudent(h: Harness, tenantId: string, code: string) {
  return withTenant(h.prisma, tenantId, (tx) =>
    tx.student.create({ data: { tenantId, studentCode: code, nameEn: code } }),
  );
}

/** Wait for the queued SMS to a phone and return the 6-digit code in the latest one. */
export async function waitForOtp(h: Harness, phone: string, previousCount = 0): Promise<string> {
  return vi.waitFor(
    () => {
      const messages = h.sms.sentTo(phone);
      if (messages.length <= previousCount) throw new Error('no SMS yet');
      const code = /\b(\d{6})\b/.exec(messages.at(-1)!)?.[1];
      if (!code) throw new Error('no code in SMS');
      return code;
    },
    { timeout: 5_000, interval: 25 },
  );
}

/** Full OTP login; returns the response body (mobile client: includes refreshToken). */
export async function otpLogin(h: Harness, phone: string): Promise<AuthResponse> {
  const ip = randomIp();
  const before = h.sms.sentTo(phone).length;
  await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone }).expect(202);
  const code = await waitForOtp(h, phone, before);
  const res = await http(h)
    .post('/auth/otp/verify')
    .set('X-Forwarded-For', ip)
    .send({ phone, code, client: 'mobile' })
    .expect(200);
  return res.body as AuthResponse;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
