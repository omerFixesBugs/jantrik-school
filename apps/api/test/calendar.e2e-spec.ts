import { provisionTenant, withTenant } from '@jantrik/db';
import type { CalendarSettings, MeContext } from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';

// Madrasa pack 1c (docs/calendar.md): the Hijri date is the institute type's default (QAWMI on)
// until an owner or admin saves the calendar settings; the save is audited; every member, guardians
// too, reads them in /me/context so every screen formats alike; nobody else may change them.
/** The Hijri date's part of the settings (the academic year's calendar is item 1's). */
type Display = Omit<CalendarSettings, 'academicYearCalendar'>;

describe('calendar settings (Hijri dates)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(() => h.close());

  const typed = (instituteTypeKey: string) =>
    provisionTenant(h.prisma, {
      slug: `c-${Math.random().toString(36).slice(2, 10)}`,
      name: 'Calendar',
      instituteTypeKey,
      status: 'ACTIVE',
    });
  const context = async (token: string) =>
    (await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext;
  const member = async (tenantId: string, role: 'OWNER' | 'ADMIN' | 'TEACHER' | 'GUARDIAN') => {
    const { phone, userId } = await addMember(h, tenantId, { roles: [role] });
    return { token: (await otpLogin(h, phone)).accessToken, userId };
  };
  const login = async (tenantId: string, role: 'OWNER' | 'ADMIN' | 'TEACHER' | 'GUARDIAN') =>
    (await member(tenantId, role)).token;

  it.each([
    ['QAWMI', true, 'HIJRI'],
    ['NCTB_SCHOOL_BN', false, 'GREGORIAN'],
    ['NCTB_SCHOOL_EN', false, 'GREGORIAN'],
    ['COACHING', false, 'GREGORIAN'],
  ] as const)(
    'a %s institute: Hijri shown %s until someone saves',
    async (type, showHijri, year) => {
      const t = await typed(type);
      const expected: CalendarSettings = {
        showHijri,
        hijriAdjustDays: 0,
        academicYearCalendar: year,
      };
      expect((await context(await login(t.id, 'GUARDIAN'))).calendar).toEqual(expected);
      const owner = await login(t.id, 'OWNER');
      const res = await http(h).get('/setup/calendar').set(bearer(owner)).expect(200);
      expect(res.body).toEqual(expected);
      expect(await withTenant(h.prisma, t.id, (tx) => tx.calendarSettings.findMany())).toEqual([]);
    },
  );

  const audits = (tenantId: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'calendar_settings' },
        orderBy: { createdAt: 'asc' },
      }),
    );

  it('a first save equal to the default still writes the choice; the same save again does not', async () => {
    const t = await typed('QAWMI');
    const owner = await member(t.id, 'OWNER');
    const same: Display = { showHijri: true, hijriAdjustDays: 0 };
    await http(h).put('/setup/calendar').set(bearer(owner.token)).send(same).expect(200);
    // The institute's own choice now (MH-4), not the type's default any more.
    const row = await withTenant(h.prisma, t.id, (tx) => tx.calendarSettings.findFirstOrThrow());
    expect(row).toMatchObject({ ...same, updatedById: owner.userId });
    expect(
      (await audits(t.id)).map((r) => [r.action, r.entityId, r.oldValues, r.newValues]),
    ).toEqual([['CREATE', row.id, same, same]]);
    await http(h).put('/setup/calendar').set(bearer(owner.token)).send(same).expect(200);
    expect(await audits(t.id)).toHaveLength(1);
  });

  it('two first saves at once: one creates, the other updates from what the first saved', async () => {
    const t = await typed('NCTB_SCHOOL_BN');
    const [x, y] = await Promise.all([member(t.id, 'OWNER'), member(t.id, 'ADMIN')]);
    const one: Display = { showHijri: true, hijriAdjustDays: 1 };
    const two: Display = { showHijri: true, hijriAdjustDays: -1 };
    await Promise.all([
      http(h).put('/setup/calendar').set(bearer(x.token)).send(one).expect(200),
      http(h).put('/setup/calendar').set(bearer(y.token)).send(two).expect(200),
    ]);
    const rows = await audits(t.id);
    expect(rows.map((r) => r.action)).toEqual(['CREATE', 'UPDATE']);
    // The second save saw the first one's row: its old values are what the first one saved.
    expect(rows[1]!.oldValues).toEqual(rows[0]!.newValues);
    const row = await withTenant(h.prisma, t.id, (tx) => tx.calendarSettings.findFirstOrThrow());
    expect({ showHijri: row.showHijri, hijriAdjustDays: row.hijriAdjustDays }).toEqual(
      rows[1]!.newValues,
    );
  });

  it('an admin saves; every member sees it; another institute does not; audited', async () => {
    const a = await typed('QAWMI');
    const b = await typed('QAWMI');
    const admin = await member(a.id, 'ADMIN');
    const teacher = await login(a.id, 'TEACHER');
    const guardian = await login(a.id, 'GUARDIAN');

    const saved: Display = { showHijri: true, hijriAdjustDays: 1 };
    // A madrasa's years are proposed as Hijri years (its type's default, item 1): left as it is.
    const hijri = { academicYearCalendar: 'HIJRI' } as const;
    const res = await http(h)
      .put('/setup/calendar')
      .set(bearer(admin.token))
      .send(saved)
      .expect(200);
    expect(res.body).toEqual({ ...saved, ...hijri });
    expect((await context(teacher)).calendar).toEqual({ ...saved, ...hijri });
    expect((await context(guardian)).calendar).toEqual({ ...saved, ...hijri });
    expect((await context(await login(b.id, 'TEACHER'))).calendar).toEqual({
      showHijri: true,
      hijriAdjustDays: 0,
      ...hijri,
    });

    // The owner turns it off and moves the day back.
    const owner = await member(a.id, 'OWNER');
    const off: Display = { showHijri: false, hijriAdjustDays: -1 };
    await http(h).put('/setup/calendar').set(bearer(owner.token)).send(off).expect(200);
    expect((await context(teacher)).calendar).toEqual({ ...off, ...hijri });
    // Saving what is already there changes nothing and is not audited.
    await http(h).put('/setup/calendar').set(bearer(owner.token)).send(off).expect(200);

    const row = await withTenant(h.prisma, a.id, (tx) => tx.calendarSettings.findFirstOrThrow());
    const audit = await withTenant(h.prisma, a.id, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'calendar_settings' },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audit.map((r) => [r.action, r.entityId, r.oldValues, r.newValues])).toEqual([
      ['CREATE', row.id, { showHijri: true, hijriAdjustDays: 0 }, saved],
      ['UPDATE', row.id, saved, off],
    ]);
    expect(audit.map((r) => r.actorUserId)).toEqual([admin.userId, owner.userId]);
    expect(row.updatedById).toBe(owner.userId);
  });

  it('only owners and admins read or change it; bad values are refused', async () => {
    const t = await typed('NCTB_SCHOOL_BN');
    for (const role of ['TEACHER', 'GUARDIAN'] as const) {
      const token = await login(t.id, role);
      await http(h).get('/setup/calendar').set(bearer(token)).expect(403);
      await http(h)
        .put('/setup/calendar')
        .set(bearer(token))
        .send({ showHijri: true, hijriAdjustDays: 0 })
        .expect(403);
    }
    const owner = await login(t.id, 'OWNER');
    for (const body of [
      { showHijri: true, hijriAdjustDays: 2 },
      { showHijri: true, hijriAdjustDays: -2 },
      { showHijri: true, hijriAdjustDays: '1' },
      { showHijri: true, hijriAdjustDays: 0.5 },
      { showHijri: 'yes', hijriAdjustDays: 0 },
      { hijriAdjustDays: 0 },
      { showHijri: true },
    ]) {
      await http(h).put('/setup/calendar').set(bearer(owner)).send(body).expect(400);
    }
    expect(await withTenant(h.prisma, t.id, (tx) => tx.calendarSettings.findMany())).toEqual([]);
    // An NCTB school may turn it on.
    await http(h)
      .put('/setup/calendar')
      .set(bearer(owner))
      .send({ showHijri: true, hijriAdjustDays: 0 })
      .expect(200);
    expect((await context(owner)).calendar).toEqual({
      showHijri: true,
      hijriAdjustDays: 0,
      academicYearCalendar: 'GREGORIAN',
    });
  });
});
