import { withTenant } from '@jantrik/db';
import {
  dateToDb,
  monthDates,
  type DiaryEveningEstimate,
  type DiarySettingsView,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { diarySchool, type DiarySchool } from './support/diary.js';

/**
 * The diary's evening SMS settings (diary item 11, DI-3a, docs/diary.md): off by default at 17:00,
 * OWNER/ADMIN only, never inside quiet hours, saved from the version read, audited; the cost
 * estimate counts primary-guardian phones of ACTIVE students (the fixture's two, the transferred
 * child's guardian being the first's) × the month's working days, at 1 and 2 segments, and the
 * evening's share of the daily cap (90 %).
 */
describe('diary: the evening SMS settings and their cost (DI-3a)', () => {
  let h: Harness;
  let s: DiarySchool;

  const as = (token: string) => bearer(token);
  const put = (body: object, token = s.admin) =>
    http(h).put('/diary/settings').set(as(token)).send(body);
  const estimate = async () =>
    (await http(h).get('/diary/settings/estimate').set(as(s.admin)).expect(200))
      .body as DiaryEveningEstimate;
  const cap = (dailySmsCap: number) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.attendanceSettings.update({ where: { tenantId: s.tenantId }, data: { dailySmsCap } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
  });
  afterAll(() => h.close());

  it('OWNER/ADMIN only; the defaults before any save', async () => {
    for (const token of [s.classTeacher, s.mathTeacher, s.accountant, s.guardian]) {
      await http(h).get('/diary/settings').set(as(token)).expect(403);
      await put({ eveningSms: true, eveningTime: '17:00', baseVersion: 0 }, token).expect(403);
      await http(h).get('/diary/settings/estimate').set(as(token)).expect(403);
    }
    expect((await http(h).get('/diary/settings').set(as(s.admin)).expect(200)).body).toEqual({
      eveningSms: false,
      eveningTime: '17:00',
      version: 0,
    });
  });

  it('refuses quiet hours (422) and a malformed time (400)', async () => {
    for (const eveningTime of ['20:01', '20:59', '21:00', '23:30', '07:59', '00:00']) {
      const res = await put({ eveningSms: true, eveningTime, baseVersion: 0 }).expect(422);
      expect(res.body.code).toBe('QUIET_HOURS');
    }
    for (const eveningTime of ['5pm', '17:60', '7:00', '24:00', '']) {
      await put({ eveningSms: true, eveningTime, baseVersion: 0 }).expect(400);
    }
    await put({ eveningSms: true, eveningTime: '17:00', baseVersion: 0, extra: 1 }).expect(400);
  });

  it('saves from the version read; a stale save gets 409 with the settings now; audited', async () => {
    const on = (await put({ eveningSms: true, eveningTime: '18:30', baseVersion: 0 }).expect(200))
      .body as DiarySettingsView;
    expect(on).toEqual({ eveningSms: true, eveningTime: '18:30', version: 1 });
    const stale = await put({ eveningSms: false, eveningTime: '17:00', baseVersion: 0 }).expect(
      409,
    );
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.body.current).toEqual(on);
    // The same values again: nothing changes, not even the version.
    expect(
      (await put({ eveningSms: true, eveningTime: '18:30', baseVersion: 1 }).expect(200)).body,
    ).toEqual(on);
    const off = (await put({ eveningSms: false, eveningTime: '08:00', baseVersion: 1 }).expect(200))
      .body as DiarySettingsView;
    expect(off).toEqual({ eveningSms: false, eveningTime: '08:00', version: 2 });
    expect((await http(h).get('/diary/settings').set(as(s.admin)).expect(200)).body).toEqual(off);
    const audit = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'diary_settings' }, orderBy: { createdAt: 'asc' } }),
    );
    expect(audit.map((a) => [a.action, a.newValues])).toEqual([
      ['CREATE', { eveningSms: true, eveningTime: '18:30' }],
      ['UPDATE', { eveningSms: false, eveningTime: '08:00' }],
    ]);
  });

  it('the estimate: phones × working days × the segment price, and the evening’s share of the cap', async () => {
    const [rate] = await h.prisma.$queryRaw<{ rate: number }[]>`
      SELECT sms_cost_per_segment_paisa AS rate FROM public.platform_settings`;
    const segmentPaisa = Number(rate?.rate ?? 0);
    const month = testToday(h).slice(0, 7);
    await cap(10);
    const e = await estimate();
    expect(e.month).toBe(month);
    // child's and otherChild's guardians; leftChild (transferred) shares child's phone anyway.
    expect([e.phones, e.withoutPhone]).toEqual([2, 0]);
    // Fridays are off (the fixture), and so is a holiday on a weekday.
    const fridays = monthDates(month).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 5);
    expect(e.workingDays).toBe(monthDates(month).length - fridays.length);
    const holiday = monthDates(month).find((d) => !fridays.includes(d))!;
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.holiday.create({
        data: {
          tenantId: s.tenantId,
          startDate: dateToDb(holiday),
          endDate: dateToDb(holiday),
          nameBn: 'ছুটি',
          nameEn: 'Holiday',
        },
      }),
    );
    expect((await estimate()).workingDays).toBe(e.workingDays - 1);
    expect(e.segmentPaisa).toBe(segmentPaisa);
    expect(e.sms).toEqual({ one: 2 * e.workingDays, two: 4 * e.workingDays });
    expect(e.costPaisa).toEqual({
      one: 2 * e.workingDays * segmentPaisa,
      two: 4 * e.workingDays * segmentPaisa,
    });
    expect([e.dailyCap, e.eveningCap, e.fits]).toEqual([10, 9, true]);
    // A cap of 2 leaves the evening 1 (10 % kept back): two phones do not fit.
    await cap(2);
    const tight = await estimate();
    expect([tight.dailyCap, tight.eveningCap, tight.fits]).toEqual([2, 1, false]);
  });

  it('the module off: 403', async () => {
    const none = await diarySchool(h, { modules: [] });
    await http(h).get('/diary/settings').set(as(none.admin)).expect(403);
  });
});
