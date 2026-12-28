import {
  addDays,
  type ExitNotice,
  type IsoDate,
  type MeContext,
  type PlatformInstituteExit,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';
import { FakeClock } from './support/clock.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Institute exit X2.1 (docs/exit.md → The exit lifecycle): a platform admin records an
// institute's exit with its link name typed to confirm and a reason; the dates follow X-L by the
// institute's own day (the test clock here, never the real date); one open exit per institute;
// it can be cancelled; the institute's owners see the dates. Nothing is blocked before access
// ends (read-only: institute-exit-read-only.e2e-spec.ts).

describe('institute exit: recording and cancelling (X2.1)', () => {
  // 10:00 in Dhaka on 1 March 2027.
  const clock = new FakeClock('2027-03-01T04:00:00.000Z');
  let h: Harness;
  let cookie: string;
  let today: IsoDate;

  const p = () => platform(h, cookie);
  const newInstitute = async () => {
    const t = await createTenant(h);
    const owner = await addMember(h, t.id, { roles: ['OWNER'] });
    const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
    return {
      id: t.id,
      slug: t.slug,
      ownerToken: (await otpLogin(h, owner.phone)).accessToken,
      teacherToken: (await otpLogin(h, teacher.phone)).accessToken,
    };
  };
  const record = (t: { id: string; slug: string }, over: Record<string, unknown> = {}) =>
    p()
      .post(`/platform/institutes/${t.id}/exits`)
      .send({
        confirmSlug: t.slug,
        reason: 'The contract ended on the owner’s notice',
        accessEndsOn: addDays(today, 5),
        ...over,
      });
  const notice = async (token: string) =>
    (await http(h).get('/me/exit-notice').set(bearer(token)).expect(200)).body as ExitNotice;

  beforeAll(async () => {
    h = await createHarness({ clock });
    cookie = await platformAdminCookie(h);
    today = testToday(h);
    expect(today).toBe('2027-03-01');
  });

  afterAll(async () => {
    await h.close();
  });

  it('is for a platform admin only: no session, or an institute token, is refused', async () => {
    const t = await newInstitute();
    await platform(h).get(`/platform/institutes/${t.id}/exits`).expect(401);
    await platform(h)
      .post(`/platform/institutes/${t.id}/exits`)
      .set(bearer(t.ownerToken))
      .send({ confirmSlug: t.slug, reason: 'my own idea', accessEndsOn: today })
      .expect(401);
    // From the institute app (not the platform's origin): refused before anything else.
    await http(h)
      .post(`/platform/institutes/${t.id}/exits/cancel`)
      .set(bearer(t.ownerToken))
      .send({ reason: 'never mind' })
      .expect(403);
    expect((await p().get(`/platform/institutes/${t.id}/exits`).expect(200)).body).toEqual([]);
  });

  it('needs the link name typed exactly, and a reason', async () => {
    const t = await newInstitute();
    const wrong = await record(t, { confirmSlug: `${t.slug}-x` }).expect(422);
    expect(wrong.body).toMatchObject({ code: 'SLUG_MISMATCH', field: 'confirmSlug' });
    await record(t, { confirmSlug: t.slug.toUpperCase() }).expect(422);
    await record(t, { confirmSlug: undefined }).expect(400);
    await record(t, { reason: 'no' }).expect(400);
    await record(t, { reason: undefined }).expect(400);
    expect((await p().get(`/platform/institutes/${t.id}/exits`).expect(200)).body).toEqual([]);
  });

  it("checks the dates by the institute's own day (X-L)", async () => {
    const t = await newInstitute();
    const past = await record(t, { accessEndsOn: addDays(today, -1) }).expect(422);
    expect(past.body).toMatchObject({ code: 'EXIT_ACCESS_DATE', field: 'accessEndsOn' });
    const short = await record(t, { exportUntil: addDays(today, 5 + 29) }).expect(422);
    expect(short.body).toMatchObject({ code: 'EXIT_EXPORT_DATE', field: 'exportUntil' });
    const early = await record(t, {
      exportUntil: addDays(today, 5 + 40),
      deleteAfter: addDays(today, 5 + 39),
    }).expect(422);
    expect(early.body).toMatchObject({ code: 'EXIT_DELETE_DATE', field: 'deleteAfter' });

    const list = (await record(t).expect(201)).body as PlatformInstituteExit[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      accessEndsOn: addDays(today, 5),
      exportUntil: addDays(today, 35),
      deleteAfter: addDays(today, 35),
      reason: 'The contract ended on the owner’s notice',
      archivedAt: null,
      cancelledAt: null,
    });
    // Nothing is blocked before access ends: the teacher still works.
    await http(h).get('/me/context').set(bearer(t.teacherToken)).expect(200);
  });

  it('allows one open exit per institute', async () => {
    const t = await newInstitute();
    await record(t).expect(201);
    const again = await record(t, { accessEndsOn: addDays(today, 9) }).expect(409);
    expect(again.body).toMatchObject({ code: 'EXIT_OPEN' });
  });

  it("shows the institute's owners the dates, and nobody else", async () => {
    const t = await newInstitute();
    const other = await newInstitute();
    expect(await notice(t.ownerToken)).toEqual({ exit: null });
    await record(t, { accessEndsOn: addDays(today, 7), exportUntil: addDays(today, 60) }).expect(
      201,
    );
    expect(await notice(t.ownerToken)).toEqual({
      exit: {
        kind: 'ADMIN',
        accessEndsOn: addDays(today, 7),
        exportUntil: addDays(today, 60),
        deleteAfter: addDays(today, 60),
        readOnly: false,
      },
    });
    await http(h).get('/me/exit-notice').set(bearer(t.teacherToken)).expect(403);
    expect(await notice(other.ownerToken)).toEqual({ exit: null });
    const context = (await http(h).get('/me/context').set(bearer(t.ownerToken)).expect(200))
      .body as MeContext;
    expect(context.readOnly).toBe(false);
    expect(context.readOnlyKind).toBeNull();
  });

  it('cancels the open exit, audited on both sides; then another may be recorded', async () => {
    const t = await newInstitute();
    await record(t).expect(201);
    const cancelled = (
      await p()
        .post(`/platform/institutes/${t.id}/exits/cancel`)
        .send({ reason: 'The school renewed its contract' })
        .expect(200)
    ).body as PlatformInstituteExit[];
    expect(cancelled[0]).toMatchObject({
      cancelReason: 'The school renewed its contract',
      cancelledBy: 'Test Platform Admin',
    });
    expect(cancelled[0]!.cancelledAt).not.toBeNull();
    expect(await notice(t.ownerToken)).toEqual({ exit: null });
    const none = await p()
      .post(`/platform/institutes/${t.id}/exits/cancel`)
      .send({ reason: 'once more' })
      .expect(409);
    expect(none.body).toMatchObject({ code: 'NO_OPEN_EXIT' });
    await p().post(`/platform/institutes/${t.id}/exits/cancel`).send({ reason: 'x' }).expect(400);
    await record(t).expect(201);

    const owner = ownerClient();
    try {
      const actions = await owner.platformAuditLog.findMany({
        where: { targetTenantId: t.id },
        orderBy: { createdAt: 'asc' },
        select: { action: true },
      });
      expect(actions.map((a) => a.action)).toEqual([
        'INSTITUTE_EXIT_RECORDED',
        'INSTITUTE_EXIT_CANCELLED',
        'INSTITUTE_EXIT_RECORDED',
      ]);
    } finally {
      await owner.$disconnect();
    }
  });
});
