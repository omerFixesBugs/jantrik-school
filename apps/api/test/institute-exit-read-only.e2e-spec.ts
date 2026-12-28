import { createHash, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { findOrCreateUser, withContext, withTenant, type TenantTx } from '@jantrik/db';
import {
  addDays,
  type AuthResponse,
  type ExitNotice,
  type IsoDate,
  type MeContext,
  type PlatformInstituteDetail,
  type PlatformInstituteExit,
} from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import { AdmissionSmsProcessor } from '../src/admission/admission-sms.processor.js';
import { AdmissionApprovalProcessor } from '../src/admission/approval.processor.js';
import { BULK_APPROVE_JOB } from '../src/admission/approval.service.js';
import { ADMISSION_OTP_JOB } from '../src/admission/public/admission-otp.service.js';
import { AdmissionResultSmsProcessor } from '../src/admission/result-sms.processor.js';
import { SEND_ADMISSION_RESULT_SMS_JOB } from '../src/admission/result-sms.service.js';
import { PROCESS_PUNCHES_JOB } from '../src/devices/devices.constants.js';
import { DevicesProcessor } from '../src/devices/devices.processor.js';
import { ResultSmsProcessor } from '../src/exams/results/result-sms.processor.js';
import { SEND_RESULT_SMS_JOB } from '../src/exams/results/result-sms.service.js';
import { EXIT_DROP_JOB, EXITS_OPEN_KEY, EXITS_QUEUE } from '../src/exits/exit-queues.js';
import { ExitsProcessor } from '../src/exits/exits.module.js';
import { InstituteExitService } from '../src/exits/institute-exit.service.js';
import { EXPORTS_QUEUE } from '../src/exports/export-files.js';
import { InstituteExportProcessor } from '../src/exports/institute-export.processor.js';
import { FEES_QUEUE, GENERATE_TENANT_JOB } from '../src/fees/dues/fee-dues.service.js';
import { FeeDuesProcessor } from '../src/fees/dues/fee-dues.processor.js';
import { StudentImportProcessor } from '../src/imports/imports.module.js';
import { BROADCAST_SEND_JOB } from '../src/notices/broadcasts.service.js';
import { NoticesProcessor } from '../src/notices/notices.processor.js';
import { PaymentCredentialsService } from '../src/payments/payment-credentials.service.js';
import { CONFIRM_JOB } from '../src/payments/payments.constants.js';
import { PaymentsProcessor } from '../src/payments/payments.module.js';
import { PROMOTION_APPLY_JOB } from '../src/promotion/promotion-queue.js';
import { PromotionProcessor } from '../src/promotion/promotion.processor.js';
import { SMS_QUEUE, SmsProcessor } from '../src/sms/sms.service.js';
import { InstituteClosedError, TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  createStudent,
  randomPhone,
  waitForOtp,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  testToday,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Institute exit X2.2 (docs/exit.md → Read-only; decisions X-B, X-N, X-O, X-P): from its exit's
// access_ends_on (the institute's own day, by the test clock) an institute is ARCHIVED: staff and
// guardians are signed out and refused, its owners read and export only, no job runs for it and
// its queued jobs are dropped, its devices are unlinked and its payment gateway switched off. The
// move comes from the daily sweep, a sign-in or refresh, or the platform recording an exit that
// ends today. Nothing is deleted.

const PASSWORD = 'Exit-Owner-Pass-2027!';
const DAY = 86_400_000;

describe('institute exit: read-only from access_ends_on (X2.2)', () => {
  // 10:00 in Dhaka on 1 March 2027.
  const clock = new FakeClock('2027-03-01T04:00:00.000Z');
  let h: Harness;
  let cookie: string;
  let exits: InstituteExitService;

  const p = () => platform(h, cookie);
  const today = (): IsoDate => testToday(h);
  const login = async (phone: string) => {
    // A phone signs in again within a minute here: simulate the code's cooldown passing (as
    // password-set.e2e-spec.ts does; the daily cap is left alone).
    await h.redis.del(`rl:otp-phone-cooldown:${phone}`, `rl:otp-phone-15m:${phone}`);
    const res = await otpLogin(h, phone);
    return { access: res.accessToken, refresh: res.refreshToken!, tenant: res.tenant };
  };
  /** An institute with an owner (with a password), a teacher, a guardian, a device and SMS. */
  const school = async () => {
    const t = await createTenant(h, { modules: ['ATTENDANCE', 'FEES'] });
    const owner = await addMember(h, t.id, { roles: ['OWNER'], password: PASSWORD });
    const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
    const guardian = await addMember(h, t.id, { roles: ['GUARDIAN'] });
    const device = await withTenant(h.prisma, t.id, (tx) =>
      tx.attendanceDevice.create({
        data: {
          tenantId: t.id,
          serialNo: `X2${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
          name: 'Gate',
          direction: 'BOTH',
        },
      }),
    );
    return {
      id: t.id,
      slug: t.slug,
      owner,
      teacher,
      guardian,
      deviceId: device.id,
      ownerLogin: await login(owner.phone),
      teacherLogin: await login(teacher.phone),
      guardianLogin: await login(guardian.phone),
    };
  };
  const recordExit = (t: { id: string; slug: string }, accessEndsOn: IsoDate) =>
    p()
      .post(`/platform/institutes/${t.id}/exits`)
      .send({ confirmSlug: t.slug, reason: 'The contract ended', accessEndsOn })
      .expect(201);
  const statusOf = async (id: string) =>
    ((await p().get(`/platform/institutes/${id}`).expect(200)).body as PlatformInstituteDetail)
      .status;
  const exitsOf = async (id: string) =>
    (await p().get(`/platform/institutes/${id}/exits`).expect(200)).body as PlatformInstituteExit[];
  /** Rows of every tenant table of the institute (the owner role, in its context). */
  const counts = async (tenantId: string) => {
    const owner = ownerClient();
    try {
      const tables = await owner.$queryRaw<{ t: string }[]>`
        SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
          AND a.attname = 'tenant_id' AND NOT a.attisdropped ORDER BY 1`;
      return await withTenant(owner, tenantId, async (tx) => {
        const out: Record<string, number> = {};
        for (const { t } of tables) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM public."${t}"`,
          );
          out[t] = row!.n;
        }
        return out;
      });
    } finally {
      await owner.$disconnect();
    }
  };
  const refresh = (token: string) =>
    http(h).post('/auth/refresh').set('X-Forwarded-For', randomIp()).send({ refreshToken: token });

  beforeAll(async () => {
    h = await createHarness({ clock });
    cookie = await platformAdminCookie(h);
    exits = h.app.get(InstituteExitService);
  });

  afterAll(async () => {
    await h.close();
  });

  describe('the daily sweep at access_ends_on', () => {
    let a: Awaited<ReturnType<typeof school>>;
    let smsLogId: string;
    let accountId: string;
    let before: Record<string, number>;
    let jobs: { sms: Job; fees: Job; exports: Job; otherSms: Job };
    /** Pending invitations to the institute, sent before access ended (review round 1, MF1). */
    let invited: {
      owner: { userId: string; phone: string };
      teacher: { userId: string; phone: string };
    };
    const invite = (role: 'OWNER' | 'TEACHER') =>
      withTenant(h.prisma, a.id, async (tx) => {
        const phone = randomPhone();
        const userId = await findOrCreateUser(tx, phone, `Invited ${role}`);
        await tx.membership.create({
          data: { tenantId: a.id, userId, role, status: 'INVITED', invitedAt: new Date() },
        });
        await tx.staffProfile.create({
          data: { tenantId: a.id, userId, name: `Invited ${role}`, phone },
        });
        return { userId, phone };
      });
    const membershipStatus = (userId: string) =>
      withTenant(h.prisma, a.id, async (tx) =>
        (await tx.membership.findMany({ where: { userId }, select: { status: true } })).map(
          (m) => m.status,
        ),
      );

    beforeAll(async () => {
      clock.set('2027-03-01T04:00:00.000Z');
      a = await school();
      // An SMS waiting to go and its job, another queued job, and an export job (kept).
      const sms = await withTenant(h.prisma, a.id, (tx) =>
        tx.smsLog.create({
          data: {
            tenantId: a.id,
            phone: a.guardian.phone,
            purpose: 'BROADCAST',
            status: 'QUEUED',
            segments: 1,
            body: 'A notice',
            localDate: new Date(`${today()}T00:00:00Z`),
          },
        }),
      );
      smsLogId = sms.id;
      const queue = (name: string) => h.app.get<Queue>(getQueueToken(name));
      const other = await createTenant(h);
      jobs = {
        sms: await queue(SMS_QUEUE).add(
          'tenant',
          { tenantId: a.id, smsLogId },
          { delay: 3600_000, jobId: `x2a-sms-${a.id}` },
        ),
        fees: await queue(FEES_QUEUE).add(
          GENERATE_TENANT_JOB,
          { tenantId: a.id },
          { delay: 3600_000, jobId: `x2a-fees-${a.id}` },
        ),
        exports: await queue(EXPORTS_QUEUE).add(
          'run',
          { tenantId: a.id, exportId: randomUUID() },
          { delay: 3600_000, jobId: `x2a-export-${a.id}` },
        ),
        // Another institute's job, in the first queue the drop reads (review round 2, nit 4).
        otherSms: await queue(SMS_QUEUE).add(
          'tenant',
          { tenantId: other.id, smsLogId: randomUUID() },
          { delay: 3600_000, jobId: `x2a-other-sms-${other.id}` },
        ),
      };
      // The SSLCommerz account, saved, tested and switched on.
      const account = await withTenant(h.prisma, a.id, (tx) =>
        tx.paymentGatewayAccount.create({ data: { tenantId: a.id, provider: 'SSLCOMMERZ' } }),
      );
      accountId = account.id;
      await h.app
        .get(TenantJobRunner)
        .run(a.id, () =>
          h.app
            .get(PaymentCredentialsService)
            .save(
              accountId,
              { storeId: 'exitstore01', storePassword: 'Exit-Store-Pw-1' },
              { actorUserId: a.owner.userId, now: new Date() },
            ),
        );
      await withTenant(h.prisma, a.id, (tx) =>
        tx.paymentGatewayAccount.update({
          where: { id: accountId },
          data: {
            lastTestAt: new Date(),
            lastTestResult: 'OK',
            lastTestedById: a.owner.userId,
            enabled: true,
          },
        }),
      );
      invited = { owner: await invite('OWNER'), teacher: await invite('TEACHER') };
      await recordExit(a, addDays(today(), 1));
      before = await counts(a.id);
    });

    afterAll(async () => {
      await jobs.exports.remove().catch(() => undefined);
      await jobs.otherSms.remove().catch(() => undefined);
    });

    it('does nothing before the day', async () => {
      await exits.sweep();
      expect(await statusOf(a.id)).toBe('ACTIVE');
      await http(h).get('/me/context').set(bearer(a.teacherLogin.access)).expect(200);
      expect((await exitsOf(a.id))[0]!.archivedAt).toBeNull();
    });

    it('makes the institute read-only on the day', async () => {
      clock.set('2027-03-02T04:00:00.000Z');
      await exits.sweep();
      expect(await statusOf(a.id)).toBe('ARCHIVED');
      const [exit] = await exitsOf(a.id);
      expect(exit!.archivedAt).not.toBeNull();
      expect(exit!.previousStatus).toBe('ACTIVE');
    });

    it('deleted no row of institute data', async () => {
      const after = await counts(a.id);
      // Only rows added: the move's three audit entries (device, gateway, the institute).
      const changed = Object.keys(before).filter((t) => after[t] !== before[t]);
      expect(changed).toEqual(['audit_logs']);
      expect(after['audit_logs']! - before['audit_logs']!).toBe(3);
    });

    it('signed staff and guardians out: their tokens and refresh tokens stop', async () => {
      for (const who of [a.teacherLogin, a.guardianLogin]) {
        await http(h).get('/me/context').set(bearer(who.access)).expect(401);
        await refresh(who.refresh).expect(401);
      }
    });

    it('refuses staff and guardians at sign-in', async () => {
      for (const who of [a.teacher, a.guardian]) {
        const again = await login(who.phone);
        expect(again.tenant).toBeUndefined();
        await http(h)
          .post('/auth/switch-tenant')
          .set(bearer(again.access))
          .send({ tenantId: a.id })
          .expect(403);
        const memberships = (
          await http(h).get('/auth/memberships').set(bearer(again.access)).expect(200)
        ).body as { tenant: { id: string }; selectable: boolean }[];
        expect(memberships.find((m) => m.tenant.id === a.id)?.selectable).toBe(false);
      }
    });

    it('keeps the owner in, read-only: reads pass, writes are refused, the export is allowed', async () => {
      const token = a.ownerLogin.access;
      const context = (await http(h).get('/me/context').set(bearer(token)).expect(200))
        .body as MeContext;
      expect(context.readOnly).toBe(true);
      // An admin's exit (self-serve step 4a, SS-4a.3: a lapsed trial says TRIAL_LAPSED).
      expect(context.readOnlyKind).toBe('ADMIN');
      expect(
        ((await http(h).get('/me/exit-notice').set(bearer(token)).expect(200)).body as ExitNotice)
          .exit,
      ).toMatchObject({ kind: 'ADMIN', readOnly: true, accessEndsOn: '2027-03-02' });
      await http(h).get('/students').set(bearer(token)).expect(200);
      const write = await http(h)
        .post('/students')
        .set(bearer(token))
        .send({ nameEn: 'New Student' })
        .expect(403);
      expect(write.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      await http(h)
        .put('/settings/appearance')
        .set(bearer(token))
        .send({ preset: null, accent: null })
        .expect(403);
      await http(h)
        .post('/institute/exports')
        .set(bearer(token))
        .send({ password: PASSWORD })
        .expect(202);
      // A password sign-in still works for the owner (and only for the owner).
      const pw = await http(h)
        .post('/auth/login')
        .set('X-Forwarded-For', randomIp())
        .send({ identifier: a.owner.phone, password: PASSWORD, client: 'mobile' })
        .expect(200);
      expect((pw.body as AuthResponse).tenant?.id).toBe(a.id);
      await refresh(a.ownerLogin.refresh).expect(200);
    });

    it('unlinked the devices and switched the payment gateway off, audited', async () => {
      const [device, account, sms, audit] = await withTenant(h.prisma, a.id, (tx) =>
        Promise.all([
          tx.attendanceDevice.findUniqueOrThrow({ where: { id: a.deviceId } }),
          tx.paymentGatewayAccount.findUniqueOrThrow({ where: { id: accountId } }),
          tx.smsLog.findUniqueOrThrow({ where: { id: smsLogId } }),
          tx.auditLog.findMany({
            where: { entity: { in: ['attendance_device', 'payment_gateway_account', 'tenant'] } },
          }),
        ]),
      );
      expect(device.isActive).toBe(false);
      expect(account.enabled).toBe(false);
      expect(sms.status).toBe('CANCELLED');
      // The move's own entries (each names the exit; the account's earlier saves are not counted).
      const moved = audit.filter((r) => (r.newValues as { exit?: boolean } | null)?.exit === true);
      expect(moved.map((r) => `${r.entity}:${r.entityId}`).sort()).toEqual(
        [
          `attendance_device:${a.deviceId}`,
          `payment_gateway_account:${accountId}`,
          `tenant:${a.id}`,
        ].sort(),
      );
      expect(moved.every((r) => r.actorUserId === null)).toBe(true);
      const tenantRow = moved.find((r) => r.entity === 'tenant')!;
      expect(tenantRow.newValues).toMatchObject({
        status: 'ARCHIVED',
        sessionsRevoked: 2,
        devicesUnlinked: 1,
        gatewayAccountsOff: 1,
        smsCancelled: 1,
      });
    });

    it('dropped its queued jobs, but not its export nor another institute’s', async () => {
      const queue = (name: string) => h.app.get<Queue>(getQueueToken(name));
      // Dropped by a job of its own after the move (review round 1, nit 1): not in the request.
      await vi.waitFor(
        async () => {
          expect(await queue(SMS_QUEUE).getJob(jobs.sms.id!)).toBeUndefined();
          expect(await queue(FEES_QUEUE).getJob(jobs.fees.id!)).toBeUndefined();
        },
        { timeout: 10_000, interval: 100 },
      );
      expect(await queue(EXPORTS_QUEUE).getJob(jobs.exports.id!)).toBeDefined();
      // The SMS queue is read first, so its pass is over once the fees job is gone (nit 4).
      expect(await queue(SMS_QUEUE).getJob(jobs.otherSms.id!)).toBeDefined();
    });

    it('runs no job for it: the job runner refuses, and every worker skips it', async () => {
      const runner = h.app.get(TenantJobRunner);
      let ran = false;
      await expect(runner.run(a.id, async () => void (ran = true))).rejects.toBeInstanceOf(
        InstituteClosedError,
      );
      expect(ran).toBe(false);
      await runner.run(a.id, async () => void (ran = true), { allowClosed: true });
      expect(ran).toBe(true);

      const attempted = new Set<string>();
      const executed = new Set<string>();
      const original = runner.run.bind(runner);
      const spy = vi.spyOn(runner, 'run').mockImplementation((tenantId, fn, opts) => {
        attempted.add(tenantId);
        return original(
          tenantId,
          async () => {
            executed.add(tenantId);
            return fn();
          },
          opts,
        );
      });
      const job = (name: string, data: Record<string, unknown>) =>
        ({
          id: randomUUID(),
          name,
          data: { tenantId: a.id, ...data },
          opts: { attempts: 1 },
          attemptsMade: 0,
          updateData: async () => undefined,
        }) as unknown as Job;
      const actor = { actorUserId: a.owner.userId };
      const workers: [string, () => Promise<unknown>][] = [
        ['sms', () => h.app.get(SmsProcessor).process(job('tenant', { smsLogId }))],
        [
          'imports',
          () => h.app.get(StudentImportProcessor).process(job('run', { importId: randomUUID() })),
        ],
        ['fees', () => h.app.get(FeeDuesProcessor).process(job(GENERATE_TENANT_JOB, actor))],
        ['devices', () => h.app.get(DevicesProcessor).process(job(PROCESS_PUNCHES_JOB, {}))],
        [
          'exams',
          () =>
            h.app.get(ResultSmsProcessor).process(
              job(SEND_RESULT_SMS_JOB, {
                ...actor,
                runId: randomUUID(),
                examClassId: randomUUID(),
                version: 1,
              }),
            ),
        ],
        [
          'notices',
          () =>
            h.app
              .get(NoticesProcessor)
              .process(job(BROADCAST_SEND_JOB, { broadcastId: randomUUID() })),
        ],
        [
          'payments',
          () => h.app.get(PaymentsProcessor).process(job(CONFIRM_JOB, { intentId: randomUUID() })),
        ],
        [
          'promotions',
          () =>
            h.app
              .get(PromotionProcessor)
              .process(job(PROMOTION_APPLY_JOB, { ...actor, runId: randomUUID() })),
        ],
        [
          'admission-sms',
          () =>
            h.app
              .get(AdmissionSmsProcessor)
              .process(
                job(ADMISSION_OTP_JOB, { phone: a.guardian.phone, code: '123456', locale: 'bn' }),
              ),
        ],
        [
          'admission',
          () =>
            h.app.get(AdmissionApprovalProcessor).process(
              job(BULK_APPROVE_JOB, {
                ...actor,
                cycleClassId: randomUUID(),
                sectionId: null,
              }),
            ),
        ],
        [
          'admission-results',
          () =>
            h.app.get(AdmissionResultSmsProcessor).process(
              job(SEND_ADMISSION_RESULT_SMS_JOB, {
                ...actor,
                runId: randomUUID(),
                cycleClassId: randomUUID(),
                version: 1,
              }),
            ),
        ],
      ];
      try {
        for (const [queue, work] of workers) {
          attempted.clear();
          executed.clear();
          const error = await work().then(
            () => null,
            (e: unknown) => e,
          );
          // Refused (unrecoverable), or caught by the worker itself: never run, never retried.
          if (error) expect(error, queue).toBeInstanceOf(InstituteClosedError);
          expect(attempted.has(a.id), `${queue}: the worker tried the institute`).toBe(true);
          expect(executed.has(a.id), `${queue}: nothing ran for it`).toBe(false);
        }
        // The export is what is left: its job runs (here: an export that does not exist).
        attempted.clear();
        executed.clear();
        await h.app.get(InstituteExportProcessor).run({ tenantId: a.id, exportId: randomUUID() });
        expect(executed.has(a.id)).toBe(true);
      } finally {
        spy.mockRestore();
      }
      // Nothing was sent to its phones meanwhile.
      expect(h.sms.sentTo(a.guardian.phone).filter((m) => m.includes('notice'))).toEqual([]);
    });

    it('refuses answering an invitation once access has ended (MF1): no new owner or staff', async () => {
      for (const [who, roles] of [
        [invited.owner, ['OWNER']],
        [invited.teacher, ['TEACHER']],
      ] as const) {
        const login = await otpLogin(h, who.phone);
        const memberships = (
          await http(h).get('/auth/memberships').set(bearer(login.accessToken)).expect(200)
        ).body as { tenant: { id: string }; selectable: boolean; invitation: unknown }[];
        const here = memberships.find((m) => m.tenant.id === a.id);
        expect(here?.invitation ?? null).toBeNull();
        expect(here?.selectable ?? false).toBe(false);
        const accept = await http(h)
          .post(`/me/invitations/${a.id}/accept`)
          .set(bearer(login.accessToken))
          .send({ roles })
          .expect(409);
        expect(accept.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
        const decline = await http(h)
          .post(`/me/invitations/${a.id}/decline`)
          .set(bearer(login.accessToken))
          .expect(409);
        expect(decline.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
        expect(await membershipStatus(who.userId)).toEqual(['INVITED']);
        await http(h)
          .post('/auth/switch-tenant')
          .set(bearer(login.accessToken))
          .send({ tenantId: a.id })
          .expect(403);
      }
    });

    it('refuses the owner an upload (an @OwnTransaction route), with the read-only code (SF1)', async () => {
      const student = await createStudent(h, a.id, 'S-EXIT-1');
      const res = await http(h)
        .put(`/students/${student.id}/photo`)
        .set(bearer(a.ownerLogin.access))
        .attach('file', Buffer.from('not really an image'), {
          filename: 'p.jpg',
          contentType: 'image/jpeg',
        })
        .expect(403);
      expect(res.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
    });

    it('refuses a staff token that missed the revocation list, in the request check (SF1)', async () => {
      const sid = (
        JSON.parse(Buffer.from(a.teacherLogin.access.split('.')[1]!, 'base64url').toString()) as {
          sid: string;
        }
      ).sid;
      await h.redis.del(`revoked:sid:${sid}`);
      await http(h).get('/me/context').set(bearer(a.teacherLogin.access)).expect(403);
    });

    it('lets the owner make the export, link it and download it while read-only (SF1)', async () => {
      const token = a.ownerLogin.access;
      const list = async () =>
        (await http(h).get('/institute/exports').set(bearer(token)).expect(200)).body as {
          exports: { id: string; status: string }[];
        };
      const ready = await vi.waitFor(
        async () => {
          const found = (await list()).exports.find((e) => e.status === 'READY');
          if (!found) throw new Error('not ready yet');
          return found;
        },
        { timeout: 25_000, interval: 200 },
      );
      const link = (
        await http(h)
          .post(`/institute/exports/${ready.id}/link`)
          .set(bearer(token))
          .send({ password: PASSWORD })
          .expect(200)
      ).body as { path: string };
      const file = await http(h).get(link.path).buffer(true).expect(200);
      expect(file.headers['content-disposition']).toMatch(/attachment/);
    });

    it('lets the owner get a password code and set a password while read-only (SF1)', async () => {
      const token = a.ownerLogin.access;
      const before = h.sms.sentTo(a.owner.phone).length;
      await http(h)
        .post('/me/password/code')
        .set('X-Forwarded-For', randomIp())
        .set(bearer(token))
        .send({})
        .expect(202);
      const code = await waitForOtp(h, a.owner.phone, before);
      await http(h)
        .put('/me/password')
        .set('X-Forwarded-For', randomIp())
        .set(bearer(token))
        .send({ code, password: 'Kodom-Phul-Shapla-2027!' })
        .expect(204);
    });

    it('a cancel returns it to ACTIVE; staff sign in again; devices and gateway stay off', async () => {
      await p()
        .post(`/platform/institutes/${a.id}/exits/cancel`)
        .send({ reason: 'The school stays after all' })
        .expect(200);
      expect(await statusOf(a.id)).toBe('ACTIVE');
      const again = await login(a.teacher.phone);
      expect(again.tenant?.id).toBe(a.id);
      await http(h).get('/me/context').set(bearer(again.access)).expect(200);
      const [device, account] = await withTenant(h.prisma, a.id, (tx) =>
        Promise.all([
          tx.attendanceDevice.findUniqueOrThrow({ where: { id: a.deviceId } }),
          tx.paymentGatewayAccount.findUniqueOrThrow({ where: { id: accountId } }),
        ]),
      );
      expect(device.isActive).toBe(false);
      expect(account.enabled).toBe(false);
    });
  });

  it('is never late: a sign-in on the day makes the institute read-only first', async () => {
    clock.set('2027-03-05T04:00:00.000Z');
    const b = await school();
    await recordExit(b, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    // No sweep has run: the teacher's sign-in moves it, and is refused.
    const teacher = await login(b.teacher.phone);
    expect(teacher.tenant).toBeUndefined();
    expect(await statusOf(b.id)).toBe('ARCHIVED');
    await http(h).get('/me/context').set(bearer(b.teacherLogin.access)).expect(401);
    // The owner's refresh keeps the institute (read-only).
    const owner = (await refresh(b.ownerLogin.refresh).expect(200)).body as AuthResponse;
    expect(owner.tenant?.id).toBe(b.id);
  });

  it('a refresh on the day makes it read-only too, and signs the refreshing teacher out', async () => {
    clock.set('2027-03-08T04:00:00.000Z');
    const c = await school();
    await recordExit(c, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    await refresh(c.teacherLogin.refresh).expect(401);
    expect(await statusOf(c.id)).toBe('ARCHIVED');
  });

  it('drops queued jobs in a job of its own, for the lower-case id (nits 1, 7)', async () => {
    clock.set('2027-03-15T04:00:00.000Z');
    const e = await school();
    await recordExit(e, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    const exitsQueue = h.app.get<Queue>(getQueueToken(EXITS_QUEUE));
    const add = vi.spyOn(exitsQueue, 'add').mockResolvedValue(undefined as unknown as Job);
    const drop = vi.spyOn(exits, 'dropQueuedJobs');
    try {
      // An upper-case id, as ParseUUIDPipe accepts it.
      expect(await exits.archiveIfDue(e.id.toUpperCase())).toBe('ARCHIVED');
      // Named by this move (when read-only started), so a later move has a job of its own
      // (review round 2, SF1).
      expect(add).toHaveBeenCalledWith(
        'drop-queued',
        { tenantId: e.id, archivedAt: expect.any(String) },
        expect.objectContaining({
          jobId: expect.stringMatching(new RegExp(`^drop-${e.id}-\\d+$`)),
        }),
      );
      expect(drop).not.toHaveBeenCalled();
    } finally {
      add.mockRestore();
      drop.mockRestore();
    }
    expect(await statusOf(e.id)).toBe('ARCHIVED');
  });

  it('a drop job held past a cancel drops nothing; a later move has its own (review round 2, SF1)', async () => {
    clock.set('2027-03-18T04:00:00.000Z');
    const f = await school();
    await recordExit(f, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    const exitsQueue = h.app.get<Queue>(getQueueToken(EXITS_QUEUE));
    const fees = h.app.get<Queue>(getQueueToken(FEES_QUEUE));
    const processor = h.app.get(ExitsProcessor);
    // The drop jobs are held (a busy or stopped worker): recorded here, run by hand below.
    const add = vi.spyOn(exitsQueue, 'add').mockResolvedValue(undefined as unknown as Job);
    const drops = () => add.mock.calls.filter(([name]) => name === EXIT_DROP_JOB);
    const runDrop = (call: Parameters<Queue['add']>) =>
      processor.process({ name: call[0], data: call[1] } as unknown as Job);
    const jobId = `x2a-r2-fees-${f.id}`;
    try {
      expect(await exits.archiveIfDue(f.id)).toBe('ARCHIVED');
      const [first] = drops();
      expect(first).toBeDefined();
      // Cancelled before its drop ran: the institute is live again, and its work is queued.
      await p()
        .post(`/platform/institutes/${f.id}/exits/cancel`)
        .send({ reason: 'The school stays after all' })
        .expect(200);
      expect(await statusOf(f.id)).toBe('ACTIVE');
      await fees.add(GENERATE_TENANT_JOB, { tenantId: f.id }, { delay: 3600_000, jobId });
      await runDrop(first!);
      expect(await fees.getJob(jobId)).toBeDefined();

      // Recorded again, ending today: read-only at once, with a drop job of its own that the
      // first one (still held) does not stand in for.
      await recordExit(f, today());
      expect(await statusOf(f.id)).toBe('ARCHIVED');
      const second = drops()[1];
      expect(second?.[2]?.jobId).toBeDefined();
      expect(second![2]!.jobId).not.toBe(first![2]!.jobId);
      // The cancelled move's job still drops nothing; this move's drops the institute's job.
      await runDrop(first!);
      expect(await fees.getJob(jobId)).toBeDefined();
      await runDrop(second!);
      expect(await fees.getJob(jobId)).toBeUndefined();
    } finally {
      add.mockRestore();
      await fees.remove(jobId).catch(() => undefined);
    }
  });

  it('a switch into an institute whose access has ended makes it read-only first (review round 2, nit 1)', async () => {
    clock.set('2027-03-22T04:00:00.000Z');
    const g = await school();
    // The teacher works at another institute too, so their sign-in selects neither.
    const other = await createTenant(h);
    await addMember(h, other.id, { phone: g.teacher.phone, roles: ['TEACHER'] });
    const signedIn = await login(g.teacher.phone);
    expect(signedIn.tenant).toBeUndefined();
    await recordExit(g, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    // No sweep and no sign-in since: the switch makes the move, and is refused.
    await http(h)
      .post('/auth/switch-tenant')
      .set(bearer(signedIn.access))
      .send({ tenantId: g.id })
      .expect(403);
    expect(await statusOf(g.id)).toBe('ARCHIVED');
    // The move is the exit's, not the switching person's: no actor in its audit entry.
    const moved = await withTenant(h.prisma, g.id, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'tenant', entityId: g.id } }),
    );
    const entry = moved.find((r) => (r.newValues as { exit?: boolean } | null)?.exit === true);
    expect(entry).toBeDefined();
    expect(entry!.actorUserId).toBeNull();
    // Their other institute is untouched.
    await http(h)
      .post('/auth/switch-tenant')
      .set(bearer(signedIn.access))
      .send({ tenantId: other.id })
      .expect(200);
  });

  it('a move that fails closes only its own institute: the person still signs in to the others (review round 2)', async () => {
    clock.set('2027-03-25T04:00:00.000Z');
    const k = await school();
    const other = await createTenant(h);
    await addMember(h, other.id, { phone: k.teacher.phone, roles: ['TEACHER'] });
    await recordExit(k, addDays(today(), 1));
    clock.set(new Date(clock.now().getTime() + DAY));
    const original = exits.archiveIfDue.bind(exits);
    const move = vi.spyOn(exits, 'archiveIfDue').mockImplementation(async (id) => {
      if (id.toLowerCase() === k.id) throw new Error('The database went away');
      return original(id);
    });
    try {
      // The sign-in answers: the institute whose move failed is left out (its access has ended),
      // so the other one, the only one left, is selected.
      const signedIn = await login(k.teacher.phone);
      expect(signedIn.tenant?.id).toBe(other.id);
      expect(await statusOf(k.id)).toBe('ACTIVE');
      // Closed to them while its move fails: a switch tries the move again and is refused.
      await http(h)
        .post('/auth/switch-tenant')
        .set(bearer(signedIn.access))
        .send({ tenantId: k.id })
        .expect(403);
      // A refresh keeps the other institute.
      const refreshed = (await refresh(signedIn.refresh).expect(200)).body as AuthResponse;
      expect(refreshed.tenant?.id).toBe(other.id);
    } finally {
      move.mockRestore();
    }
    // Once the move works, the next sign-in makes it: read-only, and closed to the teacher.
    const again = await login(k.teacher.phone);
    expect(again.tenant?.id).toBe(other.id);
    expect(await statusOf(k.id)).toBe('ARCHIVED');
  });

  it('the sweep drops a listed member that is not an institute id, without a query', async () => {
    await h.redis.zadd(EXITS_OPEN_KEY, Date.now(), 'not-an-institute');
    await exits.sweep();
    expect(await h.redis.zscore(EXITS_OPEN_KEY, 'not-an-institute')).toBeNull();
  });

  it('an exit whose access ends today makes the institute read-only at once', async () => {
    clock.set('2027-03-12T04:00:00.000Z');
    const d = await school();
    await recordExit(d, today());
    expect(await statusOf(d.id)).toBe('ARCHIVED');
    await http(h).get('/me/context').set(bearer(d.teacherLogin.access)).expect(401);
    await http(h).get('/me/context').set(bearer(d.ownerLogin.access)).expect(200);
  });

  it('archiving revokes every kiosk login of the institute, naming no one, audited; switched on again, its kiosk takes none back; another institute’s stay (#185 part 2)', async () => {
    clock.set('2027-03-13T04:00:00.000Z');
    /** An institute with an owner, a card kiosk and two tablet logins, one revoked already. */
    const withKiosk = async () => {
      const t = await createTenant(h, { modules: ['ATTENDANCE'] });
      const owner = await addMember(h, t.id, { roles: ['OWNER'] });
      const kiosk = await withTenant(h.prisma, t.id, (tx) =>
        tx.attendanceDevice.create({
          data: { tenantId: t.id, kind: 'KIOSK', name: 'Gate kiosk', direction: 'BOTH' },
        }),
      );
      // Paired by the owner in their own request (kiosk_credentials_guard).
      const asOwner = <T>(fn: (tx: TenantTx) => Promise<T>) =>
        withContext(h.prisma, { tenantId: t.id, userId: owner.userId }, fn);
      const pair = (name: string) =>
        asOwner((tx) =>
          tx.kioskCredential.create({
            data: {
              tenantId: t.id,
              deviceId: kiosk.id,
              tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
              name,
              createdById: owner.userId,
            },
          }),
        );
      const active = await pair('Gate tablet');
      const old = await pair('Old tablet');
      const revoked = await asOwner((tx) =>
        tx.kioskCredential.update({
          where: { id: old.id },
          data: { revokedAt: new Date(), revokedById: owner.userId },
        }),
      );
      return { id: t.id, slug: t.slug, owner, kioskId: kiosk.id, active, revoked };
    };
    const loginsOf = (tenantId: string) =>
      withTenant(h.prisma, tenantId, (tx) =>
        tx.kioskCredential.findMany({ orderBy: { name: 'asc' } }),
      );
    const k = await withKiosk();
    const other = await withKiosk();
    await recordExit(k, today());
    expect(await statusOf(k.id)).toBe('ARCHIVED');

    const [active, revoked] = await loginsOf(k.id);
    expect(active).toMatchObject({ id: k.active.id, revokedById: null });
    expect(active!.revokedAt).not.toBeNull();
    // The one revoked before stays as it was.
    expect(revoked).toMatchObject({
      id: k.revoked.id,
      revokedAt: k.revoked.revokedAt,
      revokedById: k.owner.userId,
    });
    // Audited as the step audits the kiosk it switches off: no actor, the exit named.
    const audit = await withTenant(h.prisma, k.id, (tx) =>
      tx.auditLog.findMany({
        where: { entity: { in: ['kiosk_credential', 'attendance_device', 'tenant'] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    const moved = audit.filter((r) => (r.newValues as { exit?: boolean } | null)?.exit === true);
    expect(moved.map((r) => `${r.entity}:${r.entityId}`).sort()).toEqual(
      [
        `attendance_device:${k.kioskId}`,
        `kiosk_credential:${k.active.id}`,
        `tenant:${k.id}`,
      ].sort(),
    );
    expect(moved.every((r) => r.actorUserId === null)).toBe(true);
    const login = moved.find((r) => r.entity === 'kiosk_credential')!;
    expect(login).toMatchObject({ action: 'UPDATE', oldValues: { revokedAt: null } });
    expect(login.newValues).toMatchObject({
      revokedAt: active!.revokedAt!.toISOString(),
      exit: true,
      reason: 'INSTITUTE_ARCHIVED',
    });
    expect(moved.find((r) => r.entity === 'tenant')!.newValues).toMatchObject({
      devicesUnlinked: 1,
      kioskLoginsRevoked: 1,
    });

    // The exit cancelled and the kiosk switched on again: no login comes back.
    await p()
      .post(`/platform/institutes/${k.id}/exits/cancel`)
      .send({ reason: 'The school stays after all' })
      .expect(200);
    expect(await statusOf(k.id)).toBe('ACTIVE');
    await withTenant(h.prisma, k.id, (tx) =>
      tx.attendanceDevice.update({ where: { id: k.kioskId }, data: { isActive: true } }),
    );
    expect((await loginsOf(k.id)).every((l) => l.revokedAt !== null)).toBe(true);
    // The database refuses the login on the kiosk, on again (kiosk_seen in its own context).
    await expect(
      withContext(
        h.prisma,
        { tenantId: k.id, kioskCredentialId: k.active.id },
        (tx) => tx.$executeRaw`SELECT kiosk_seen(${k.kioskId}::uuid, now())`,
      ),
    ).rejects.toThrow(/KIOSK_LOGIN_REFUSED/);

    // Another institute's logins: untouched.
    const [otherActive, otherRevoked] = await loginsOf(other.id);
    expect(otherActive).toMatchObject({ id: other.active.id, revokedAt: null, revokedById: null });
    expect(otherRevoked).toMatchObject({ revokedAt: other.revoked.revokedAt });
  });
});
