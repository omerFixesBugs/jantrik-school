import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import { todayIn } from '@jantrik/shared';
import type { Queue } from 'bullmq';
import { AttendanceSettingsService } from '../src/attendance/attendance-settings.service.js';
import { ADMISSION_SMS_QUEUE } from '../src/admission/public/admission-otp.service.js';
import { TURNSTILE_DUMMY_TOKEN } from '../src/admission/public/turnstile.js';
import { SMS_QUEUE } from '../src/sms/sms.service.js';
import { TenantSmsService } from '../src/sms/tenant-sms.service.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import {
  admissionCycle,
  admissionSchool,
  staffApplication,
  type AdmissionSchool,
} from './support/admission.js';
import { FakeClock } from './support/clock.js';
import { createHarness, http, randomIp, randomPhone, type Harness } from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

/**
 * Review round 1 of self-serve step 6a, A1: a self-serve institute's admission codes count
 * against its plan's SMS ceiling (a trial's is small), the way the institute's own SMS do; past
 * it a code is refused as the institute's daily ceiling of codes refuses one (429). The ceiling
 * is shared as ADMISSION_OTP_PER_TENANT_PER_DAY is (admissionOtpCeilings): the status page keeps
 * a fifth, the form the rest, so neither reads the other's counter. A platform-made institute
 * keeps its own budget of codes (300 a day by default here), whatever its ceiling. The clock is
 * inside the fixture cycle's window.
 *
 * Review round 2 (A, should-fix 1): on any day a self-serve institute's SMS of every kind (its own,
 * the form's codes and the status page's) never pass its ceiling, in any order and at once: a
 * code is logged as it is issued, under the lock the institute's own SMS take, so each side
 * counts the other's at once. "Sent" below is every queued or sent row of the institute.
 */
describe("admission codes and a self-serve institute's SMS ceiling (6a, A1)", () => {
  const clock = new FakeClock('2026-11-20T06:00:00.000Z');
  let h: Harness;

  const askCode = (slug: string, phone = randomPhone()) =>
    http(h)
      .post(`/public/admission/${slug}/otp`)
      .set('X-Forwarded-For', randomIp())
      .send({ phone, turnstileToken: TURNSTILE_DUMMY_TOKEN });
  /** An NCTB school with an open cycle, its plan's SMS ceiling set by the platform. */
  const school = async (
    ceiling: number,
    selfServe: boolean,
  ): Promise<AdmissionSchool & { cycleClassId: string }> => {
    const s = await admissionSchool(h);
    const cycle = await admissionCycle(h, s);
    const cycleClassId = cycle.classes.find((c) => c.classLevel.id === s.class6)!.id;
    await platform(h, await platformAdminCookie(h))
      .put(`/platform/institutes/${s.tenantId}/limits`)
      .send({ studentLimit: null, smsDailyCap: ceiling })
      .expect(200);
    if (selfServe) {
      const owner = ownerClient();
      try {
        await withTenant(
          owner,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${s.tenantId}::uuid`,
        );
      } finally {
        await owner.$disconnect();
      }
    }
    // Its own cap high (the automatic one is 2 a student, and it has none): the plan's binds.
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.attendanceSettings.update({
        where: { tenantId: s.tenantId },
        data: { dailySmsCap: 1000 },
      }),
    );
    return { ...s, cycleClassId };
  };
  const day = () => todayIn('Asia/Dhaka', clock.now());
  const queueOf = (name: string) => h.app.get<Queue>(getQueueToken(name));
  /** One of the institute's own SMS, as its modules queue them (sent at once): true if queued. */
  const ownSms = async (s: AdmissionSchool) =>
    (await h.app.get(TenantJobRunner).run(s.tenantId, async () =>
      h.app.get(TenantSmsService).queue({
        purpose: 'ATTENDANCE_ENTRY',
        phone: randomPhone(),
        body: 'Own SMS',
        localDate: day(),
        dedupeKey: `own:${randomUUID()}`,
        delayMs: 0,
        dailyCap: await h.app.get(AttendanceSettingsService).smsDailyCap(),
        overCap: 'SKIP',
      }),
    )) === 'QUEUED';
  /** `n` own SMS one after another; how many were queued. */
  const ownSmsSent = async (s: AdmissionSchool, n: number) => {
    let queued = 0;
    for (let i = 0; i < n; i++) if (await ownSms(s)) queued++;
    return queued;
  };
  /** The admission and SMS queues have nothing left to do now (delayed jobs aside). */
  const settled = () =>
    vi.waitFor(
      async () => {
        for (const name of [ADMISSION_SMS_QUEUE, SMS_QUEUE]) {
          const counts = await queueOf(name).getJobCounts('waiting', 'active', 'prioritized');
          if (Object.values(counts).some((n) => n > 0)) throw new Error(`${name} is busy`);
        }
      },
      { timeout: 20_000, interval: 100 },
    );
  /** Every SMS of the institute queued or sent (all its days: it is new). */
  const sent = async (s: AdmissionSchool) => {
    await settled();
    return withTenant(h.prisma, s.tenantId, (tx) =>
      tx.smsLog.count({ where: { status: { in: ['QUEUED', 'SENT'] } } }),
    );
  };
  const CODE = /(?:কোড|code): (\d{6})/;
  const codesTo = (phone: string) => h.sms.sentTo(phone).filter((m) => CODE.test(m));
  /** `n` applications typed by the admin (no SMS), each its own phone, for status codes. */
  const applications = async (s: AdmissionSchool & { cycleClassId: string }, n: number) => {
    const made = [];
    for (let i = 0; i < n; i++) made.push(await staffApplication(h, s, s.cycleClassId));
    return made.map((a) => ({ phone: a.phone, applicationNo: a.applicationNo }));
  };
  const askStatusCode = (slug: string, phone: string, applicationNo: string) =>
    http(h).post(`/public/admission/${slug}/otp`).set('X-Forwarded-For', randomIp()).send({
      phone,
      turnstileToken: TURNSTILE_DUMMY_TOKEN,
      purpose: 'status',
      applicationNo,
    });
  /** A status code for each application, one after another; the phones that got one. */
  const statusCodes = async (
    s: AdmissionSchool,
    apps: { phone: string; applicationNo: string }[],
    expectSent: number,
  ) => {
    for (const a of apps) await askStatusCode(s.slug, a.phone, a.applicationNo).expect(202);
    // The status code is sent after the answer: wait for the ones expected, then a little more.
    await vi.waitFor(
      () => {
        const got = apps.filter((a) => codesTo(a.phone).length > 0).length;
        if (got < expectSent) throw new Error(`${got} status codes so far`);
      },
      { timeout: 15_000, interval: 100 },
    );
    await new Promise((r) => setTimeout(r, 1_000));
    return apps.filter((a) => codesTo(a.phone).length > 0).length;
  };

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(() => h.close());

  it("a trial with a ceiling of 30 sends the form's 24 codes (the status page keeps 6); the 25th is refused, and nothing is sent", async () => {
    const s = await school(30, true);
    const statuses: number[] = [];
    for (let i = 0; i < 24; i++) statuses.push((await askCode(s.slug)).status);
    expect(statuses.filter((x) => x === 202)).toHaveLength(24);
    const phone = randomPhone();
    const refused = await askCode(s.slug, phone);
    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toBeDefined();
    await new Promise((r) => setTimeout(r, 500));
    expect(h.sms.sentTo(phone)).toEqual([]);
  });

  it('a platform-made institute is unchanged: its ceiling does not limit its codes', async () => {
    const s = await school(3, false);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await askCode(s.slug)).status);
    expect(statuses).toEqual([202, 202, 202, 202, 202]);
  });

  it('the status page sends its fifth of the ceiling (6 of 30); the next status code is not sent (review round 2, M5)', async () => {
    const s = await school(30, true);
    const apps = await applications(s, 7);
    expect(await statusCodes(s, apps.slice(0, 6), 6)).toBe(6);
    expect(await statusCodes(s, apps.slice(6), 0)).toBe(0);
    expect(await sent(s)).toBe(6);
  });

  it('6 status codes, 24 own SMS, then the form: no form code is sent; 30 in all (review round 2, A)', async () => {
    const s = await school(30, true);
    expect(await statusCodes(s, await applications(s, 6), 6)).toBe(6);
    expect(await ownSmsSent(s, 24)).toBe(24);
    const form: number[] = [];
    for (let i = 0; i < 5; i++) form.push((await askCode(s.slug)).status);
    expect(form).toEqual([429, 429, 429, 429, 429]);
    expect(await sent(s)).toBe(30);
  });

  it('24 form codes, 6 own SMS, then the status page: no status code is sent; 30 in all (review round 2, A)', async () => {
    const s = await school(30, true);
    for (let i = 0; i < 24; i++) await askCode(s.slug).expect(202);
    expect(await ownSmsSent(s, 6)).toBe(6);
    expect(await statusCodes(s, await applications(s, 4), 0)).toBe(0);
    expect(await sent(s)).toBe(30);
  });

  it('24 form codes still waiting to be sent count at once: of 30 own SMS, 6 are queued; 30 in all (review round 2, A)', async () => {
    const s = await school(30, true);
    const codes = queueOf(ADMISSION_SMS_QUEUE);
    await codes.pause();
    try {
      for (let i = 0; i < 24; i++) await askCode(s.slug).expect(202);
      expect(await ownSmsSent(s, 30)).toBe(6);
    } finally {
      await codes.resume();
    }
    expect(await sent(s)).toBe(30);
  });

  it('own SMS and codes at once never pass the ceiling together (review round 2, A)', async () => {
    const s = await school(30, true);
    const [codes, own] = await Promise.all([
      Promise.all(Array.from({ length: 20 }, () => askCode(s.slug).then((r) => r.status))),
      Promise.all(Array.from({ length: 20 }, () => ownSms(s))),
    ]);
    const codesSent = codes.filter((x) => x === 202).length;
    const ownSent = own.filter(Boolean).length;
    expect(codes.filter((x) => x !== 202 && x !== 429)).toEqual([]);
    expect(codesSent + ownSent).toBe(30);
    expect(await sent(s)).toBe(30);
  });
});
