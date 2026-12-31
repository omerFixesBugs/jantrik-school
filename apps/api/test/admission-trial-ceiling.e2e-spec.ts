import { withTenant } from '@jantrik/db';
import { TURNSTILE_DUMMY_TOKEN } from '../src/admission/public/turnstile.js';
import { admissionCycle, admissionSchool, type AdmissionSchool } from './support/admission.js';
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
  const school = async (ceiling: number, selfServe: boolean): Promise<AdmissionSchool> => {
    const s = await admissionSchool(h);
    await admissionCycle(h, s);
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
    return s;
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
});
