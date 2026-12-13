import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  isoWeekday,
  todayIn,
  type DiaryEntryInput,
  type DiaryEveningAlert,
  type IsoDate,
} from '@jantrik/shared';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DIARY_EVENING_TENANTS_KEY } from '../src/diary/diary-digest.service.js';
import { DiaryProcessor } from '../src/diary/diary.processor.js';
import { TenantSmsService } from '../src/sms/tenant-sms.service.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { FakeClock } from './support/clock.js';
import { diarySchool, type DiarySchool } from './support/diary.js';
import { bearer, createHarness, http, randomPhone, type Harness } from './support/harness.js';

/**
 * The evening SMS's run (diary item 11, DI-3b, docs/diary.md → The evening SMS): once a day at
 * the time set, one SMS per primary-guardian phone with the subjects its ACTIVE children see
 * (siblings in different sections in one SMS), withdrawn entries and class notes left out; a
 * retried job sends nothing twice; all or nothing within the cap less 10 %; more than 3 hours
 * late or in quiet hours: EXPIRED; days off and days without homework: nothing; a queued one is
 * dropped after its day, at night or once switched off; the set's upkeep.
 */

// The institute's day: today in Dhaka, or Thursday when today is a Friday (the fixture's day
// off). Never after today: the database refuses entries dated after the real today.
const realToday = todayIn('Asia/Dhaka');
const DAY: IsoDate = isoWeekday(realToday) === 5 ? addDays(realToday, -1) : realToday;
const at = (time: string) => new Date(`${DAY}T${time}:00+06:00`);

describe('diary: the evening SMS run (DI-3b)', () => {
  const clock = new FakeClock(at('16:00'));
  let h: Harness;

  const evening = () => h.app.get(DiaryProcessor).eveningAll();
  const listed = async (tenantId: string) =>
    (await h.redis.sismember(DIARY_EVENING_TENANTS_KEY, tenantId)) === 1;
  const switchOn = async (s: DiarySchool, eveningTime = '17:00', baseVersion = 0) =>
    http(h)
      .put('/diary/settings')
      .set(bearer(s.admin))
      .send({ eveningSms: true, eveningTime, baseVersion })
      .expect(200);
  const post = async (s: DiarySchool, over: Partial<DiaryEntryInput>) =>
    (
      await http(h)
        .put('/diary/entries')
        .set(bearer(s.admin))
        .send({
          sectionId: s.sectionA,
          subjectId: s.math,
          date: DAY,
          kind: 'HOMEWORK',
          body: 'অনুশীলনী ৩.২',
          dueOn: null,
          submissionId: randomUUID(),
          baseVersion: null,
          ...over,
        })
        .expect(200)
    ).body as { entry: { id: string } };
  const digests = (s: DiarySchool) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.smsLog.findMany({
        where: { purpose: 'DIARY_DIGEST' },
        select: { phone: true, body: true, dedupeKey: true, status: true },
        orderBy: { phone: 'asc' },
      }),
    );
  const runs = (s: DiarySchool) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.diaryDigestRun.findMany({
        select: {
          runDate: true,
          outcome: true,
          phones: true,
          queued: true,
          needed: true,
          capLeft: true,
        },
      }),
    );
  const cap = (s: DiarySchool, dailySmsCap: number) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.attendanceSettings.update({ where: { tenantId: s.tenantId }, data: { dailySmsCap } }),
    );
  const phoneOf = (s: DiarySchool, studentId: string) =>
    withTenant(h.prisma, s.tenantId, async (tx) => {
      const link = await tx.studentGuardian.findFirstOrThrow({
        where: { studentId, isPrimary: true },
        select: { guardian: { select: { phone: true } } },
      });
      return link.guardian.phone!;
    });
  const subjectName = (s: DiarySchool, id: string) =>
    withTenant(
      h.prisma,
      s.tenantId,
      async (tx) =>
        (await tx.subject.findUniqueOrThrow({ where: { id }, select: { nameBn: true } })).nameBn,
    );
  /** A Class 9 student of `sectionId` with this primary guardian phone (made if new). */
  const enrol = (
    s: DiarySchool,
    sectionId: string,
    roll: number,
    phone: string,
    status: 'ACTIVE' | 'TRANSFERRED' = 'ACTIVE',
  ) =>
    withTenant(h.prisma, s.tenantId, async (tx) => {
      const student = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `E-${randomUUID().slice(0, 8)}`,
          nameBn: `শিক্ষার্থী ${roll}`,
          ...(status === 'ACTIVE' ? {} : { status, leftOn: dateToDb(s.yearStart) }),
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: student.id,
          academicYearId: s.yearId,
          classLevelId: s.class9Id,
          sectionId,
          roll,
        },
      });
      const guardian =
        (await tx.guardian.findFirst({ where: { phone } })) ??
        (await tx.guardian.create({ data: { tenantId: s.tenantId, nameEn: 'Parent', phone } }));
      await tx.studentGuardian.create({
        data: {
          tenantId: s.tenantId,
          studentId: student.id,
          guardianId: guardian.id,
          relation: 'FATHER',
          isPrimary: true,
        },
      });
      return student.id;
    });

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(() => h.close());

  it('at the time set, once: siblings across sections in one SMS, only the homework each sees', async () => {
    clock.set(at('16:00'));
    const s = await diarySchool(h);
    // The guardian's second child, in B; a child who left (own phone) in A.
    await enrol(s, s.sectionB, 7, s.guardianPhone);
    // A second, non-primary guardian of `child`: never sent to.
    const secondPhone = randomPhone();
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const g = await tx.guardian.create({
        data: { tenantId: s.tenantId, nameEn: 'Uncle', phone: secondPhone },
      });
      await tx.studentGuardian.create({
        data: {
          tenantId: s.tenantId,
          studentId: s.child,
          guardianId: g.id,
          relation: 'UNCLE',
          isPrimary: false,
        },
      });
    });
    const leftPhone = randomPhone();
    await enrol(s, s.sectionA, 9, leftPhone, 'TRANSFERRED');
    await post(s, { subjectId: s.math });
    await post(s, { subjectId: s.hmath }); // optional, chosen by `child`
    await post(s, { subjectId: s.bio }); // optional, chosen by nobody
    const eng = await post(s, { subjectId: s.eng });
    await post(s, { subjectId: s.phy, kind: 'CLASSWORK' });
    await post(s, { sectionId: s.sectionB, subjectId: null });
    // Withdrawn before the run: not in the SMS.
    await http(h)
      .post(`/diary/entries/${eng.entry.id}/withdraw`)
      .set(bearer(s.admin))
      .send({ reason: 'ভুল শাখায় দেওয়া হয়েছিল' })
      .expect(200);
    await switchOn(s, '17:00');
    expect(await listed(s.tenantId)).toBe(true);

    expect((await evening()).get(s.tenantId)).toBe('NOT_YET');
    clock.set(at('17:05'));
    expect((await evening()).get(s.tenantId)).toBe('SENT');
    // A retried or doubled job: the day's run stands, nothing more is sent.
    expect((await evening()).get(s.tenantId)).toBe('DONE');

    const [math, hmath] = [await subjectName(s, s.math), await subjectName(s, s.hmath)];
    const otherPhone = await phoneOf(s, s.otherChild);
    const sent = await digests(s);
    expect(sent.map((x) => x.phone).sort()).toEqual([s.guardianPhone, otherPhone].sort());
    const mine = sent.find((x) => x.phone === s.guardianPhone)!;
    expect(mine.body).toBe(
      `আজকের বাড়ির কাজ — শিক্ষার্থী 1: ${math}, ${hmath}। শিক্ষার্থী 7: সাধারণ। বিস্তারিত অ্যাপে। আদর্শ উচ্চ বিদ্যালয়`,
    );
    expect(mine.dedupeKey).toBe(`diary:${s.guardianPhone}:${DAY}`);
    expect(sent.find((x) => x.phone === otherPhone)!.body).toBe(
      'আজকের বাড়ির কাজ — শিক্ষার্থী 1: সাধারণ। বিস্তারিত অ্যাপে। আদর্শ উচ্চ বিদ্যালয়',
    );
    expect(sent.some((x) => x.phone === leftPhone || x.phone === secondPhone)).toBe(false);
    // `leftChild` (transferred, on the same phone as `child`) is not in the text above.
    expect(await runs(s)).toEqual([
      {
        runDate: dateToDb(DAY),
        outcome: 'SENT',
        phones: 2,
        queued: 2,
        needed: null,
        capLeft: null,
      },
    ]);

    // Switched off: the institute leaves the set after commit; on again: back.
    await http(h)
      .put('/diary/settings')
      .set(bearer(s.admin))
      .send({ eveningSms: false, eveningTime: '17:00', baseVersion: 1 })
      .expect(200);
    expect(await listed(s.tenantId)).toBe(false);
    await switchOn(s, '17:00', 2);
    expect(await listed(s.tenantId)).toBe(true);
  });

  it('all or nothing within the cap less 10 %; the dashboard warning for 3 days; no phone logged', async () => {
    clock.set(at('17:05'));
    const logged = [
      vi.spyOn(Logger.prototype, 'log'),
      vi.spyOn(Logger.prototype, 'warn'),
      vi.spyOn(Logger.prototype, 'error'),
    ];
    const s = await diarySchool(h);
    await post(s, { subjectId: s.math });
    await post(s, { sectionId: s.sectionB, subjectId: s.math });
    await switchOn(s, '17:00');
    // A cap of 2 leaves the evening 1: two phones do not fit, so none is sent.
    await cap(s, 2);
    // A cap of 3 leaves 2: exactly enough.
    const exact = await diarySchool(h);
    await post(exact, { subjectId: exact.math });
    await post(exact, { sectionId: exact.sectionB, subjectId: exact.math });
    await switchOn(exact, '17:00');
    await cap(exact, 3);
    const done = await evening();
    expect([done.get(s.tenantId), done.get(exact.tenantId)]).toEqual(['FAILED_OVER_CAP', 'SENT']);
    expect(await digests(s)).toEqual([]);
    expect((await digests(exact)).length).toBe(2);
    expect(await runs(s)).toEqual([
      {
        runDate: dateToDb(DAY),
        outcome: 'FAILED_OVER_CAP',
        phones: 2,
        queued: 0,
        needed: 2,
        capLeft: 1,
      },
    ]);
    // The job's log lines name institutes and outcomes, never a phone.
    const phones = [s.guardianPhone, await phoneOf(s, s.otherChild)];
    const lines = logged.flatMap((spy) => spy.mock.calls.map((c) => c.map(String).join(' ')));
    expect(lines.some((l) => l.includes('FAILED_OVER_CAP'))).toBe(true);
    expect(lines.filter((l) => phones.some((p) => l.includes(p)))).toEqual([]);
    for (const spy of logged) spy.mockRestore();

    const alerts = (await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200))
      .body as DiaryEveningAlert[];
    expect(alerts).toEqual([{ date: DAY, outcome: 'FAILED_OVER_CAP', needed: 2, capLeft: 1 }]);
    // OWNER/ADMIN only.
    await http(h).get('/diary/settings/alerts').set(bearer(s.classTeacher)).expect(403);
    // The warning stays 3 days (today and the 2 before).
    clock.set(new Date(`${addDays(DAY, 2)}T17:05:00+06:00`));
    expect(
      (await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200)).body,
    ).toHaveLength(1);
    clock.set(new Date(`${addDays(DAY, 3)}T17:05:00+06:00`));
    expect(
      (await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200)).body,
    ).toEqual([]);
  });

  it('too late: EXPIRED (over 3 hours, or in quiet hours), with the warning; no homework or a day off: NOTHING_TO_SEND', async () => {
    clock.set(at('17:05'));
    const late = await diarySchool(h);
    await post(late, { subjectId: late.math });
    await switchOn(late, '14:00');
    const none = await diarySchool(h);
    await post(none, { subjectId: none.phy, kind: 'CLASSWORK' });
    await switchOn(none, '17:00');
    let done = await evening();
    expect([done.get(late.tenantId), done.get(none.tenantId)]).toEqual([
      'EXPIRED',
      'NOTHING_TO_SEND',
    ]);
    expect([await digests(late), await digests(none)]).toEqual([[], []]);
    expect(
      (await http(h).get('/diary/settings/alerts').set(bearer(late.admin)).expect(200)).body,
    ).toEqual([{ date: DAY, outcome: 'EXPIRED', needed: null, capLeft: null }]);

    // Only an hour late, but in quiet hours (21:05): EXPIRED too.
    const quiet = await diarySchool(h);
    await post(quiet, { subjectId: quiet.math });
    await switchOn(quiet, '20:00');
    clock.set(at('21:05'));
    done = await evening();
    expect(done.get(quiet.tenantId)).toBe('EXPIRED');
    expect(await digests(quiet)).toEqual([]);

    // The last Friday (the fixture's day off), with homework on it: nothing to send.
    let friday = addDays(DAY, -1);
    while (isoWeekday(friday) !== 5) friday = addDays(friday, -1);
    clock.set(at('16:00'));
    const off = await diarySchool(h);
    await withTenant(h.prisma, off.tenantId, (tx) =>
      tx.diaryEntry.create({
        data: {
          tenantId: off.tenantId,
          sectionId: off.sectionA,
          classLevelId: off.class9Id,
          subjectId: off.math,
          entryDate: dateToDb(friday),
          kind: 'HOMEWORK',
          body: 'অনুশীলনী ৩.২',
          createdById: off.adminUserId,
          updatedById: off.adminUserId,
          lastSubmissionId: randomUUID(),
        },
      }),
    );
    await switchOn(off, '17:00');
    clock.set(new Date(`${friday}T17:05:00+06:00`));
    expect((await evening()).get(off.tenantId)).toBe('NOTHING_TO_SEND');
    expect(await digests(off)).toEqual([]);
  });

  it('a queued evening SMS is dropped once its day is over, in quiet hours, or when switched off', async () => {
    clock.set(at('17:05'));
    const s = await diarySchool(h);
    await switchOn(s, '17:00');
    const queued = (localDate: IsoDate) =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.smsLog.create({
          data: {
            tenantId: s.tenantId,
            phone: randomPhone(),
            purpose: 'DIARY_DIGEST',
            status: 'QUEUED',
            segments: 1,
            body: 'আজকের বাড়ির কাজ',
            localDate: dateToDb(localDate),
            sendAfter: new Date(),
          },
          select: { id: true },
        }),
      );
    const prepare = (id: string) =>
      h.app.get(TenantJobRunner).run(s.tenantId, () => h.app.get(TenantSmsService).prepare(id));
    const status = (id: string) =>
      withTenant(
        h.prisma,
        s.tenantId,
        async (tx) =>
          (await tx.smsLog.findUniqueOrThrow({ where: { id }, select: { status: true } })).status,
      );
    // Today, before quiet hours: sent.
    const ok = await queued(DAY);
    expect(await prepare(ok.id)).toMatchObject({ body: 'আজকের বাড়ির কাজ' });
    // Yesterday's: cancelled.
    const stale = await queued(addDays(DAY, -1));
    expect(await prepare(stale.id)).toBeNull();
    expect(await status(stale.id)).toBe('CANCELLED');
    // Today's, but at 21:05: cancelled, never sent at night.
    const night = await queued(DAY);
    clock.set(at('21:05'));
    expect(await prepare(night.id)).toBeNull();
    expect(await status(night.id)).toBe('CANCELLED');
    // Switched off: cancelled.
    clock.set(at('17:10'));
    const off = await queued(DAY);
    await http(h)
      .put('/diary/settings')
      .set(bearer(s.admin))
      .send({ eveningSms: false, eveningTime: '17:00', baseVersion: 1 })
      .expect(200);
    expect(await prepare(off.id)).toBeNull();
    expect(await status(off.id)).toBe('CANCELLED');
  });

  it('the module off: skipped and kept listed; reading the warning while on lists it again', async () => {
    clock.set(at('17:05'));
    const none = await diarySchool(h, { modules: [] });
    await h.redis.sadd(DIARY_EVENING_TENANTS_KEY, none.tenantId);
    expect((await evening()).get(none.tenantId)).toBe('MODULE_OFF');
    expect(await listed(none.tenantId)).toBe(true);
    expect(await runs(none)).toEqual([]);
    await h.redis.srem(DIARY_EVENING_TENANTS_KEY, none.tenantId);

    const s = await diarySchool(h);
    await switchOn(s, '17:00');
    await h.redis.srem(DIARY_EVENING_TENANTS_KEY, s.tenantId);
    await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200);
    expect(await listed(s.tenantId)).toBe(true);
  });
});
