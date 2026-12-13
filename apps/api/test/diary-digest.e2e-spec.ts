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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIARY_EVENING_TENANTS_KEY } from '../src/diary/diary-digest.service.js';
import { DiaryProcessor } from '../src/diary/diary.processor.js';
import { FakeClock } from './support/clock.js';
import { diarySchool, type DiarySchool } from './support/diary.js';
import { bearer, createHarness, http, randomPhone, type Harness } from './support/harness.js';

/**
 * The evening SMS's run (diary item 11, DI-3b, docs/diary.md → The evening SMS): once a day at
 * the time set, one SMS per primary-guardian phone with the subjects its ACTIVE children see
 * (siblings in different sections in one SMS), withdrawn entries and class notes left out; a
 * retried job sends nothing twice; all or nothing within the cap less 10 %; more than 3 hours
 * late: EXPIRED; the switch or the module off: the institute leaves the job's set.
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
    expect(sent.some((x) => x.phone === leftPhone)).toBe(false);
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

  it('all or nothing within the cap less 10 %; the dashboard warning for 3 days', async () => {
    clock.set(at('17:05'));
    const s = await diarySchool(h);
    await post(s, { subjectId: s.math });
    await post(s, { sectionId: s.sectionB, subjectId: s.math });
    await switchOn(s, '17:00');
    // A cap of 2 leaves the evening 1: two phones do not fit, so none is sent.
    await cap(s, 2);
    expect((await evening()).get(s.tenantId)).toBe('FAILED_OVER_CAP');
    expect(await digests(s)).toEqual([]);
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
    const alerts = (await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200))
      .body as DiaryEveningAlert[];
    expect(alerts).toEqual([{ date: DAY, needed: 2, capLeft: 1 }]);
    // OWNER/ADMIN only.
    await http(h).get('/diary/settings/alerts').set(bearer(s.classTeacher)).expect(403);
    // The next day's run is a new one; the warning stays for 3 days.
    clock.set(new Date(`${addDays(DAY, 3)}T17:05:00+06:00`));
    expect(
      (await http(h).get('/diary/settings/alerts').set(bearer(s.admin)).expect(200)).body,
    ).toEqual([]);
  });

  it('more than 3 hours late: EXPIRED, nothing sent; no homework: NOTHING_TO_SEND', async () => {
    clock.set(at('17:05'));
    const late = await diarySchool(h);
    await post(late, { subjectId: late.math });
    await switchOn(late, '14:00');
    const quiet = await diarySchool(h);
    await post(quiet, { subjectId: quiet.phy, kind: 'CLASSWORK' });
    await switchOn(quiet, '17:00');
    const done = await evening();
    expect([done.get(late.tenantId), done.get(quiet.tenantId)]).toEqual([
      'EXPIRED',
      'NOTHING_TO_SEND',
    ]);
    expect([await digests(late), await digests(quiet)]).toEqual([[], []]);
  });

  it('the module off: the institute leaves the set without a run', async () => {
    clock.set(at('17:05'));
    const none = await diarySchool(h, { modules: [] });
    await h.redis.sadd(DIARY_EVENING_TENANTS_KEY, none.tenantId);
    expect((await evening()).get(none.tenantId)).toBe('OFF');
    expect(await listed(none.tenantId)).toBe(false);
    expect(await runs(none)).toEqual([]);
  });
});
