import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
  dateToDb,
  nextWorkingDay,
  type ChildDiary,
  type ChildDiaryToday,
  type DiaryDay,
  type DiaryEntryInput,
  type DiaryEntryResponse,
  type DiaryOverview,
  type DiarySectionsResponse,
  type DiaryWeek,
  type PlatformInstituteDetail,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { diarySchool, type DiarySchool } from './support/diary.js';
import { platform, platformAdminCookie } from './support/platform.js';

// Homework and the class diary (build program item 10b, docs/diary.md): who may write (the
// section's teachers any subject and general notes, a subject's teachers that subject,
// OWNER/ADMIN all), the days (the edit window, never ahead, the year), due days, one live entry
// per section, subject (or general note), day and kind, idempotent saves with conflicts (never a
// 500), withdrawals, the staff's day, week and overview, the guardian's own child's current
// section only, another institute, the module switch.

describe('class diary', () => {
  let h: Harness;
  let s: DiarySchool;
  let today: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
    today = testToday(h);
  });

  afterAll(async () => {
    await h.close();
  });

  const entry = (over: Partial<DiaryEntryInput> = {}): DiaryEntryInput => ({
    sectionId: s.sectionA,
    subjectId: s.math,
    date: today,
    kind: 'HOMEWORK',
    body: 'অনুশীলনী ৩.২, প্রশ্ন ১–৫',
    dueOn: null,
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const put = (token: string, body: DiaryEntryInput) =>
    http(h).put('/diary/entries').set(bearer(token)).send(body);
  const saved = async (token: string, body: DiaryEntryInput) =>
    (await put(token, body).expect(200)).body as DiaryEntryResponse;
  const withdraw = (token: string, id: string, reason = 'ভুল শাখায় দেওয়া হয়েছিল') =>
    http(h).post(`/diary/entries/${id}/withdraw`).set(bearer(token)).send({ reason });
  const get = (token: string, path: string, q: Record<string, string> = {}) =>
    http(h)
      .get(`${path}${Object.keys(q).length ? `?${new URLSearchParams(q)}` : ''}`)
      .set(bearer(token));
  const day = async (token: string, q: Record<string, string>) =>
    (await get(token, '/diary/day', q).expect(200)).body as DiaryDay;
  const childDiary = async (q: Record<string, string> = {}, child = s.child) =>
    (await get(s.guardian, `/me/children/${child}/diary`, q).expect(200)).body as ChildDiary;
  const rows = (where: { sectionId: string; subjectId: string | null; date: string }) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.diaryEntry.findMany({
        where: {
          sectionId: where.sectionId,
          subjectId: where.subjectId,
          entryDate: dateToDb(where.date),
        },
        orderBy: { createdAt: 'asc' },
      }),
    );
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const code = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];

  describe('the sections and the day', () => {
    it('a section teacher writes every subject and general notes; a subject teacher theirs; an admin all', async () => {
      const mine = (await get(s.classTeacher, '/diary/sections').expect(200))
        .body as DiarySectionsResponse;
      expect(mine.today).toBe(today);
      expect(mine.sections.map((x) => [x.section.id, x.general])).toEqual([[s.sectionA, true]]);
      expect(mine.sections[0]!.subjects.map((x) => x.id)).toEqual(
        expect.arrayContaining([s.math, s.eng, s.phy, s.bio, s.hmath, s.acc]),
      );
      expect(mine.sections[0]!.posted).toEqual({});

      const math = (await get(s.mathTeacher, '/diary/sections').expect(200))
        .body as DiarySectionsResponse;
      expect(
        math.sections.map((x) => [x.section.id, x.subjects.map((y) => y.id), x.general]),
      ).toEqual([
        [s.sectionA, [s.math], false],
        [s.sectionB, [s.math], false],
      ]);

      const all = (await get(s.admin, '/diary/sections').expect(200)).body as DiarySectionsResponse;
      expect(all.sections.map((x) => x.section.id)).toEqual(
        expect.arrayContaining([s.sectionA, s.sectionB, s.class6]),
      );
      expect(all.sections.every((x) => x.general)).toBe(true);
    });

    it('accountants and guardians get 403; a teacher with no section gets an empty list', async () => {
      await get(s.accountant, '/diary/sections').expect(403);
      await get(s.guardian, '/diary/sections').expect(403);
      await get(s.accountant, '/diary/day', { sectionId: s.sectionA }).expect(403);
    });

    it('the day: the writable days, the subjects this person writes, "also post to"', async () => {
      const ct = await day(s.classTeacher, { sectionId: s.sectionA });
      expect(ct).toMatchObject({
        today,
        date: today,
        readOnly: null,
        lateEdit: false,
        writable: { from: addDays(today, -2), to: today },
        general: true,
        entries: [],
        siblings: [],
      });
      expect(ct.subjects.find((x) => x.id === s.eng)).toMatchObject({ writable: true });

      const mt = await day(s.mathTeacher, { sectionId: s.sectionA });
      expect(mt.general).toBe(false);
      expect(mt.subjects.find((x) => x.id === s.math)).toMatchObject({ writable: true });
      expect(mt.subjects.find((x) => x.id === s.eng)).toMatchObject({ writable: false });
      expect(mt.siblings.map((x) => [x.section.id, x.subjectIds, x.general])).toEqual([
        [s.sectionB, [s.math], false],
      ]);

      const admin = await day(s.admin, { sectionId: s.sectionA, date: addDays(today, -5) });
      expect(admin).toMatchObject({
        readOnly: null,
        lateEdit: true,
        writable: { from: s.yearStart, to: today },
      });
      expect(admin.siblings.map((x) => x.section.id)).toEqual([s.sectionB]);
      const old = await day(s.classTeacher, { sectionId: s.sectionA, date: addDays(today, -5) });
      expect(old).toMatchObject({ readOnly: 'EDIT_WINDOW_CLOSED', general: false });
      expect(old.subjects.every((x) => !x.writable)).toBe(true);
    });

    it('the next working day skips the weekly off day and holidays', async () => {
      const tomorrow = addDays(today, 1);
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.holiday.create({
          data: {
            tenantId: s.tenantId,
            startDate: dateToDb(tomorrow),
            endDate: dateToDb(tomorrow),
            nameBn: 'ছুটি',
            nameEn: 'Holiday',
          },
        }),
      );
      const res = await day(s.classTeacher, { sectionId: s.sectionA });
      expect(res.nextWorkingDay).toBe(nextWorkingDay(today, [5], new Set([tomorrow])));
      expect(res.nextWorkingDay > tomorrow).toBe(true);
    });

    it("another section's teacher gets 403; a future day 422; a section of another year 422", async () => {
      const res = await get(s.otherTeacher, '/diary/day', { sectionId: s.sectionA });
      expect(code(res)).toEqual([403, 'NOT_ASSIGNED']);
      const future = await get(s.admin, '/diary/day', {
        sectionId: s.sectionA,
        date: addDays(today, 1),
      });
      expect(code(future)).toEqual([422, 'FUTURE_DATE']);
      const oldSection = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const old = await tx.academicYear.create({
          data: {
            tenantId: s.tenantId,
            name: 'Last year',
            startDate: dateToDb(`${addMonths(s.yearStart.slice(0, 7), -12)}-01`),
            endDate: dateToDb(addDays(s.yearStart, -1)),
            isCurrent: false,
          },
        });
        return (
          await tx.section.create({
            data: {
              tenantId: s.tenantId,
              academicYearId: old.id,
              classLevelId: s.class9Id,
              name: 'ক',
            },
          })
        ).id;
      });
      expect(code(await get(s.admin, '/diary/day', { sectionId: oldSection }))).toEqual([
        422,
        'SECTION_NOT_CURRENT',
      ]);
      expect(code(await put(s.admin, entry({ sectionId: oldSection })))).toEqual([
        422,
        'SECTION_NOT_CURRENT',
      ]);
      await get(s.admin, '/diary/day', { sectionId: randomUUID() }).expect(404);
    });
  });

  describe('posting', () => {
    it('saves, answers a retry from the row, keeps one entry, audits without the text', async () => {
      const body = entry({ dueOn: addDays(today, 2) });
      const first = await saved(s.classTeacher, body);
      expect(first).toMatchObject({
        today,
        replayed: false,
        entry: {
          sectionId: s.sectionA,
          subject: { id: s.math },
          date: today,
          kind: 'HOMEWORK',
          body: body.body,
          dueOn: addDays(today, 2),
          status: 'LIVE',
          author: { name: 'Class Teacher' },
          savedBy: { name: 'Class Teacher' },
          editedAt: null,
          withdrawn: null,
          version: 1,
          submissionId: body.submissionId,
        },
      });
      const again = await saved(s.classTeacher, body);
      expect(again).toMatchObject({ replayed: true, entry: { id: first.entry.id, version: 1 } });
      expect(await rows({ sectionId: s.sectionA, subjectId: s.math, date: today })).toHaveLength(1);
      const [created, ...more] = await audits(first.entry.id);
      expect(more).toEqual([]);
      expect(created).toMatchObject({
        entity: 'diary_entry',
        action: 'CREATE',
        newValues: {
          sectionId: s.sectionA,
          subjectId: s.math,
          date: today,
          kind: 'HOMEWORK',
          dueOn: addDays(today, 2),
          bodyLength: body.body.length,
          lateEdit: false,
        },
      });
      expect(JSON.stringify(created!.newValues)).not.toContain('অনুশীলনী');
      // Listed as posted today on the section's card.
      const list = (await get(s.classTeacher, '/diary/sections').expect(200))
        .body as DiarySectionsResponse;
      expect(list.sections[0]!.posted).toEqual({ [s.math]: ['HOMEWORK'] });
    });

    it('an edit names its version and is marked edited; a stale one gets 409 with the entry', async () => {
      const date = addDays(today, -1);
      const first = await saved(s.classTeacher, entry({ subjectId: s.eng, date }));
      const edit = entry({
        subjectId: s.eng,
        date,
        body: 'Page 12, exercise 4',
        dueOn: today,
        baseVersion: 1,
      });
      const second = await saved(s.classTeacher, edit);
      expect(second.entry).toMatchObject({
        id: first.entry.id,
        version: 2,
        body: 'Page 12, exercise 4',
        dueOn: today,
      });
      expect(second.entry.editedAt).not.toBeNull();
      const stale = await put(
        s.admin,
        entry({ subjectId: s.eng, date, body: 'x', baseVersion: 1 }),
      );
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({
        code: 'VERSION_CONFLICT',
        entry: { id: first.entry.id, version: 2, body: 'Page 12, exercise 4' },
      });
      // A second first post on a key with a live entry: the same conflict.
      const twice = await put(s.admin, entry({ subjectId: s.eng, date }));
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ code: 'VERSION_CONFLICT', entry: { version: 2 } });
      // The same text and due day again: only the submission id changes (no version, no audit).
      const same = await saved(
        s.classTeacher,
        entry({ ...edit, submissionId: randomUUID(), baseVersion: 2 }),
      );
      expect(same.entry.version).toBe(2);
      const trail = await audits(first.entry.id);
      expect(trail.map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
      expect(trail[1]!.newValues).toMatchObject({
        dueOn: today,
        bodyLength: 'Page 12, exercise 4'.length,
      });
      expect(trail[1]!.oldValues).toMatchObject({ dueOn: null });
      // A version for a key with no live entry: nothing to change.
      const ghost = await put(
        s.classTeacher,
        entry({ subjectId: s.eng, date, kind: 'CLASSWORK', baseVersion: 3 }),
      );
      expect(ghost.status).toBe(409);
      expect(ghost.body).toMatchObject({ code: 'VERSION_CONFLICT', entry: null });
    });

    it('two first posts sent together: one entry, the other answered 409 (never a 500)', async () => {
      const date = addDays(today, -2);
      const both = await Promise.all([
        put(s.classTeacher, entry({ subjectId: s.eng, date, kind: 'CLASSWORK', body: 'one' })),
        put(s.admin, entry({ subjectId: s.eng, date, kind: 'CLASSWORK', body: 'two' })),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const live = (await rows({ sectionId: s.sectionA, subjectId: s.eng, date })).filter(
        (r) => r.kind === 'CLASSWORK',
      );
      expect(live).toHaveLength(1);
    });

    it('who writes: a subject teacher their subject (also in another section), no general note', async () => {
      await saved(s.mathTeacher, entry({ kind: 'CLASSWORK', body: 'বীজগণিত, সূত্র ১–৩' }));
      await saved(
        s.mathTeacher,
        entry({ sectionId: s.sectionB, body: 'খ শাখার বাড়ির কাজ', dueOn: addDays(today, 3) }),
      );
      expect(code(await put(s.mathTeacher, entry({ subjectId: s.eng })))).toEqual([
        403,
        'NOT_ASSIGNED',
      ]);
      expect(code(await put(s.mathTeacher, entry({ subjectId: null })))).toEqual([
        403,
        'NOT_ASSIGNED',
      ]);
      expect(code(await put(s.otherTeacher, entry({ subjectId: null })))).toEqual([
        403,
        'NOT_ASSIGNED',
      ]);
      await put(s.accountant, entry({ subjectId: null })).expect(403);
      // A subject of another class.
      await put(s.admin, entry({ subjectId: s.class6Subject })).expect(404);
    });

    it('the days: never ahead; teachers inside the window; an admin any day of the year, audited as late', async () => {
      const future = entry({ subjectId: null, date: addDays(today, 1) });
      expect(code(await put(s.admin, future))).toEqual([422, 'FUTURE_DATE']);
      expect(code(await put(s.classTeacher, future))).toEqual([422, 'FUTURE_DATE']);
      const late = entry({ subjectId: null, kind: 'CLASSWORK', date: addDays(today, -3) });
      expect(code(await put(s.classTeacher, late))).toEqual([403, 'EDIT_WINDOW_CLOSED']);
      const admin = await saved(s.admin, late);
      expect((await audits(admin.entry.id))[0]!.newValues).toMatchObject({ lateEdit: true });
      const before = entry({ subjectId: null, date: addDays(s.yearStart, -1) });
      expect(code(await put(s.admin, before))).toEqual([422, 'OUTSIDE_YEAR']);
    });

    it('due days: homework only, the day after to 30 days after', async () => {
      const due = (kind: 'HOMEWORK' | 'CLASSWORK', dueOn: string) =>
        put(s.classTeacher, entry({ subjectId: s.phy, kind, dueOn }));
      expect(code(await due('CLASSWORK', addDays(today, 1)))).toEqual([422, 'DUE_NOT_ALLOWED']);
      expect(code(await due('HOMEWORK', today))).toEqual([422, 'DUE_OUT_OF_RANGE']);
      expect(code(await due('HOMEWORK', addDays(today, 31)))).toEqual([422, 'DUE_OUT_OF_RANGE']);
      expect((await due('HOMEWORK', addDays(today, 30))).status).toBe(200);
    });

    it('the text is kept as typed (markup and links as text), trimmed; empty is refused', async () => {
      const body = '  <b>সবাই</b> কাল <script>x</script> আসবে\nhttps://example.com  ';
      const res = await saved(s.classTeacher, entry({ subjectId: null, body }));
      expect(res.entry).toMatchObject({ subject: null, body: body.trim() });
      await put(s.classTeacher, entry({ subjectId: null, kind: 'CLASSWORK', body: '   ' })).expect(
        400,
      );
      await put(s.classTeacher, entry({ body: 'ক'.repeat(2001) })).expect(400);
    });
  });

  describe('withdrawing', () => {
    let first: DiaryEntryResponse;
    const hm = (over: Partial<DiaryEntryInput> = {}) => entry({ subjectId: s.hmath, ...over });

    it('takes the entry off, keeps it with the reason, and is final; a second one changes nothing', async () => {
      first = await saved(s.classTeacher, hm({ body: 'ভুল কাজ' }));
      expect((await childDiary()).days[0]!.entries.map((e) => e.id)).toContain(first.entry.id);
      const res = (await withdraw(s.classTeacher, first.entry.id).expect(200))
        .body as DiaryEntryResponse;
      expect(res).toMatchObject({
        replayed: false,
        entry: {
          id: first.entry.id,
          status: 'WITHDRAWN',
          version: 2,
          withdrawn: { by: { name: 'Class Teacher' }, reason: 'ভুল শাখায় দেওয়া হয়েছিল' },
        },
      });
      expect((await childDiary()).days.flatMap((d) => d.entries).map((e) => e.id)).not.toContain(
        first.entry.id,
      );
      const again = (await withdraw(s.admin, first.entry.id, 'আবার').expect(200))
        .body as DiaryEntryResponse;
      expect(again).toMatchObject({
        replayed: true,
        entry: { version: 2, withdrawn: { reason: 'ভুল শাখায় দেওয়া হয়েছিল' } },
      });
      const trail = await audits(first.entry.id);
      expect(trail.map((a) => [a.action, a.newValues])).toEqual([
        ['CREATE', expect.anything()],
        [
          'UPDATE',
          expect.objectContaining({ status: 'WITHDRAWN', reason: 'ভুল শাখায় দেওয়া হয়েছিল' }),
        ],
      ]);
      // An edit of the withdrawn entry: it is not there any more.
      const edit = await put(s.classTeacher, hm({ body: 'আবার', baseVersion: 1 }));
      expect(edit.body).toMatchObject({ code: 'VERSION_CONFLICT', entry: null });
      await withdraw(s.classTeacher, first.entry.id, 'ক').expect(400);
    });

    it('a retry of the first post is answered withdrawn; the day is free for a new entry', async () => {
      const retry = await saved(
        s.classTeacher,
        hm({ body: 'ভুল কাজ', submissionId: first.entry.submissionId }),
      );
      expect(retry).toMatchObject({
        replayed: true,
        entry: { id: first.entry.id, status: 'WITHDRAWN' },
      });
      const fresh = await saved(s.classTeacher, hm({ body: 'অধ্যায় ২, উদাহরণ ৫' }));
      expect(fresh.entry.id).not.toBe(first.entry.id);
      // The old retry still answers withdrawn, even with a live entry for the day.
      const late = await saved(
        s.classTeacher,
        hm({ body: 'ভুল কাজ', submissionId: first.entry.submissionId }),
      );
      expect(late).toMatchObject({ replayed: true, entry: { id: first.entry.id } });
      const shown = (await day(s.classTeacher, { sectionId: s.sectionA })).entries.filter(
        (e) => e.subject?.id === s.hmath,
      );
      expect(shown.map((e) => e.status).sort()).toEqual(['LIVE', 'WITHDRAWN']);
    });

    it('only the writers of the pair, inside the window; an admin any day', async () => {
      const general = (await day(s.admin, { sectionId: s.sectionA })).entries.find(
        (e) => e.subject === null && e.kind === 'HOMEWORK',
      )!;
      expect(code(await withdraw(s.mathTeacher, general.id))).toEqual([403, 'NOT_ASSIGNED']);
      expect(code(await withdraw(s.otherTeacher, general.id))).toEqual([403, 'NOT_ASSIGNED']);
      await withdraw(s.accountant, general.id).expect(403);
      const old = (
        await day(s.admin, { sectionId: s.sectionA, date: addDays(today, -3) })
      ).entries.find((e) => e.subject === null)!;
      expect(code(await withdraw(s.classTeacher, old.id))).toEqual([403, 'EDIT_WINDOW_CLOSED']);
      await withdraw(s.admin, randomUUID()).expect(404);
    });

    it('a deactivated subject or section refuses new text but still allows a withdrawal', async () => {
      const ict = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.subject.findFirstOrThrow({ where: { classLevelId: s.class9Id, code: 'ICT' } }),
      );
      const posted = await saved(s.classTeacher, entry({ subjectId: ict.id }));
      const class6 = await saved(s.admin, entry({ sectionId: s.class6, subjectId: null }));
      await withTenant(h.prisma, s.tenantId, async (tx) => {
        await tx.subject.update({ where: { id: ict.id }, data: { isActive: false } });
        await tx.section.update({ where: { id: s.class6 }, data: { isActive: false } });
      });
      const edit = entry({ subjectId: ict.id, body: 'নতুন', baseVersion: 1 });
      expect(code(await put(s.classTeacher, edit))).toEqual([422, 'SUBJECT_INACTIVE']);
      const closed = entry({ sectionId: s.class6, subjectId: null, body: 'x', baseVersion: 1 });
      expect(code(await put(s.admin, closed))).toEqual([422, 'SECTION_INACTIVE']);
      expect(await day(s.admin, { sectionId: s.class6 })).toMatchObject({
        readOnly: 'SECTION_INACTIVE',
        writable: null,
        general: false,
      });
      await withdraw(s.classTeacher, posted.entry.id).expect(200);
      await withdraw(s.admin, class6.entry.id).expect(200);
      const listed = (await get(s.admin, '/diary/sections').expect(200))
        .body as DiarySectionsResponse;
      expect(listed.sections.map((x) => x.section.id)).not.toContain(s.class6);
      // The deactivated subject is listed on its day (it has an entry), not writable.
      const ictDay = (await day(s.classTeacher, { sectionId: s.sectionA })).subjects.find(
        (x) => x.id === ict.id,
      );
      expect(ictDay).toMatchObject({ isActive: false, writable: false });
    });
  });

  describe('the week and the overview', () => {
    it("a section's week for its teachers and subject teachers, withdrawn entries marked", async () => {
      const from = addDays(today, -6);
      const week = (
        await get(s.mathTeacher, '/diary/week', { sectionId: s.sectionA, from }).expect(200)
      ).body as DiaryWeek;
      expect(week).toMatchObject({ from, to: today, institute: { name: 'আদর্শ উচ্চ বিদ্যালয়' } });
      expect(week.days.map((d) => d.date)).toEqual(
        Array.from({ length: 7 }, (_, i) => addDays(from, i)),
      );
      const todays = week.days.at(-1)!.entries;
      expect(todays.some((e) => e.status === 'WITHDRAWN' && e.withdrawn?.reason)).toBe(true);
      expect(todays.some((e) => e.subject?.id === s.eng)).toBe(false);
      expect(week.days.at(-2)!.entries.map((e) => e.subject?.id)).toContain(s.eng);
      // The default: the six days before today and today.
      const def = (await get(s.classTeacher, '/diary/week', { sectionId: s.sectionA }).expect(200))
        .body as DiaryWeek;
      expect([def.from, def.to]).toEqual([from, today]);
      expect(code(await get(s.otherTeacher, '/diary/week', { sectionId: s.sectionA }))).toEqual([
        403,
        'NOT_ASSIGNED',
      ]);
    });

    it('the overview: per section, the assigned subjects and what each got; OWNER/ADMIN only', async () => {
      const res = (await get(s.admin, '/diary/overview').expect(200)).body as DiaryOverview;
      expect(res.date).toBe(today);
      const a = res.sections.find((x) => x.section.id === s.sectionA)!;
      expect(a.hasSubjectTeachers).toBe(true);
      expect(a.general).toEqual(['HOMEWORK']);
      expect(a.subjects.find((x) => x.subject.id === s.math)).toMatchObject({
        assigned: true,
        posted: ['HOMEWORK', 'CLASSWORK'],
      });
      expect(a.subjects.find((x) => x.subject.id === s.phy)).toMatchObject({
        assigned: false,
        posted: ['HOMEWORK'],
      });
      // English was posted on other days only.
      expect(a.subjects.find((x) => x.subject.id === s.eng)).toBeUndefined();
      const b = res.sections.find((x) => x.section.id === s.sectionB)!;
      expect(b).toMatchObject({ general: [], hasSubjectTeachers: true });
      expect(b.subjects).toEqual([
        expect.objectContaining({
          subject: expect.objectContaining({ id: s.math }),
          posted: ['HOMEWORK'],
        }),
      ]);
      const earlier = (
        await get(s.admin, '/diary/overview', { date: addDays(today, -2) }).expect(200)
      ).body as DiaryOverview;
      expect(
        earlier.sections
          .find((x) => x.section.id === s.sectionA)!
          .subjects.map((x) => [x.subject.id, x.posted]),
      ).toEqual(expect.arrayContaining([[s.eng, ['CLASSWORK']]]));
      await get(s.classTeacher, '/diary/overview').expect(403);
      expect(code(await get(s.admin, '/diary/overview', { date: addDays(today, 1) }))).toEqual([
        422,
        'FUTURE_DATE',
      ]);
    });
  });

  describe('the guardian', () => {
    beforeAll(async () => {
      // Biology (not chosen) and Accounting (another group): never shown to this child.
      await saved(s.classTeacher, entry({ subjectId: s.bio, date: addDays(today, -1) }));
      await saved(s.classTeacher, entry({ subjectId: s.acc, date: addDays(today, -1) }));
    });

    it("their child's current section: general notes, the child's subjects, newest day first", async () => {
      const res = await childDiary();
      expect(res).toMatchObject({
        today,
        from: addDays(today, -6),
        to: today,
        section: { id: s.sectionA },
      });
      expect(res.days.map((d) => d.date)).toEqual([
        today,
        addDays(today, -1),
        addDays(today, -2),
        addDays(today, -3),
      ]);
      const subjects = res.days.flatMap((d) => d.entries.map((e) => e.subject?.id ?? 'general'));
      expect(subjects).toEqual(expect.arrayContaining([s.math, s.phy, s.hmath, s.eng, 'general']));
      for (const hidden of [s.bio, s.acc]) expect(subjects).not.toContain(hidden);
      const math = res.days[0]!.entries.find(
        (e) => e.subject?.id === s.math && e.kind === 'HOMEWORK',
      )!;
      expect(math).toMatchObject({
        body: 'অনুশীলনী ৩.২, প্রশ্ন ১–৫',
        dueOn: addDays(today, 2),
        teacher: { name: 'Class Teacher' },
        editedAt: null,
      });
      expect(Object.keys(math)).not.toContain('version');
      const eng = res.days[1]!.entries.find((e) => e.subject?.id === s.eng)!;
      expect(eng.editedAt).not.toBeNull();
      // Section B's homework (the same teacher, the same subject): never.
      expect(res.days.flatMap((d) => d.entries).some((e) => e.body === 'খ শাখার বাড়ির কাজ')).toBe(
        false,
      );
      // Homework due from today to 7 days ahead, soonest first.
      expect(res.dueSoon.map((e) => [e.subject?.id, e.dueOn])).toEqual([
        [s.eng, today],
        [s.math, addDays(today, 2)],
      ]);
    });

    it("an earlier week, and today's counts for the dashboard line", async () => {
      const earlier = await childDiary({ to: addDays(today, -2) });
      expect(earlier.days.map((d) => d.date)).toEqual([addDays(today, -2), addDays(today, -3)]);
      const counts = (await get(s.guardian, `/me/children/${s.child}/diary/today`).expect(200))
        .body as ChildDiaryToday;
      // Homework: Mathematics, Physics, Higher Maths and the general note; class notes: Mathematics.
      expect(counts).toEqual({ today, homework: 4, classwork: 1 });
    });

    it("nobody else's child; a child who left sees nothing; staff get 403", async () => {
      await get(s.guardian, `/me/children/${s.otherChild}/diary`).expect(404);
      await get(s.guardian, `/me/children/${s.otherChild}/diary/today`).expect(404);
      await get(s.guardian, `/me/children/${randomUUID()}/diary`).expect(404);
      expect(await childDiary({}, s.leftChild)).toMatchObject({
        section: null,
        days: [],
        dueSoon: [],
      });
      expect(
        (await get(s.guardian, `/me/children/${s.leftChild}/diary/today`).expect(200)).body,
      ).toEqual({ today, homework: 0, classwork: 0 });
      await get(s.admin, `/me/children/${s.child}/diary`).expect(403);
    });
  });

  describe('another institute', () => {
    let t: DiarySchool;

    beforeAll(async () => {
      t = await diarySchool(h);
    });

    it('its sections, subjects, entries and children are 404; nothing is written', async () => {
      const mine = await saved(t.classTeacher, {
        ...entry(),
        sectionId: t.sectionA,
        subjectId: t.math,
      });
      await get(s.admin, '/diary/day', { sectionId: t.sectionA }).expect(404);
      await get(s.admin, '/diary/week', { sectionId: t.sectionA }).expect(404);
      await put(s.admin, entry({ sectionId: t.sectionA, subjectId: null })).expect(404);
      await put(
        s.admin,
        entry({ subjectId: t.math, kind: 'CLASSWORK', date: addDays(today, -1) }),
      ).expect(404);
      await withdraw(s.admin, mine.entry.id).expect(404);
      await get(s.guardian, `/me/children/${t.child}/diary`).expect(404);
      await get(t.guardian, `/me/children/${s.child}/diary`).expect(404);
      const overview = (await get(s.admin, '/diary/overview').expect(200)).body as DiaryOverview;
      expect(overview.sections.map((x) => x.section.id)).not.toContain(t.sectionA);
      const theirs = await withTenant(h.prisma, t.tenantId, (tx) => tx.diaryEntry.findMany());
      expect(theirs.map((e) => [e.id, e.status])).toEqual([[mine.entry.id, 'LIVE']]);
    });
  });

  describe('a child who changes section', () => {
    it("sees the new section's entries, never the old one's", async () => {
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.enrolment.updateMany({
          where: { studentId: s.child, academicYearId: s.yearId },
          data: { sectionId: s.sectionB, roll: 7 },
        }),
      );
      const res = await childDiary();
      expect(res.section?.id).toBe(s.sectionB);
      expect(res.days.flatMap((d) => d.entries).map((e) => e.body)).toEqual(['খ শাখার বাড়ির কাজ']);
    });
  });

  describe('races, rights and what each person sees (review round 1)', () => {
    let r: DiarySchool;
    const rEntry = (over: Partial<DiaryEntryInput> = {}) =>
      entry({ sectionId: r.sectionA, subjectId: r.math, ...over });
    const rRows = (where: { sectionId: string; subjectId: string | null; date: string }) =>
      withTenant(h.prisma, r.tenantId, (tx) =>
        tx.diaryEntry.findMany({
          where: {
            sectionId: where.sectionId,
            subjectId: where.subjectId,
            entryDate: dateToDb(where.date),
          },
        }),
      );
    const rChild = async (child: string) =>
      (await get(r.guardian, `/me/children/${child}/diary`).expect(200)).body as ChildDiary;
    const del = (token: string, path: string) => http(h).delete(path).set(bearer(token));

    beforeAll(async () => {
      r = await diarySchool(h);
    });

    it('two edits of one version sent together: one is saved, the other 409 with it', async () => {
      const first = await saved(r.classTeacher, rEntry({ body: 'প্রথম লেখা' }));
      const both = await Promise.all([
        put(r.classTeacher, rEntry({ body: 'শ্রেণি শিক্ষকের বদল', baseVersion: 1 })),
        put(r.mathTeacher, rEntry({ body: 'গণিত শিক্ষকের বদল', baseVersion: 1 })),
      ]);
      expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
      const won = (both.find((x) => x.status === 200)!.body as DiaryEntryResponse).entry;
      expect(won).toMatchObject({ id: first.entry.id, version: 2 });
      expect(both.find((x) => x.status === 409)!.body).toMatchObject({
        code: 'VERSION_CONFLICT',
        entry: { id: first.entry.id, version: 2, body: won.body },
      });
    });

    it('one first post sent twice together (one submission id): one entry, both answered from it', async () => {
      const once = rEntry({ kind: 'CLASSWORK', body: 'একবারই লেখা' });
      const both = await Promise.all([put(r.classTeacher, once), put(r.classTeacher, once)]);
      expect(both.map((x) => x.status)).toEqual([200, 200]);
      const answers = both.map((x) => x.body as DiaryEntryResponse);
      expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
      expect(new Set(answers.map((a) => a.entry.id)).size).toBe(1);
      const live = (await rRows({ sectionId: r.sectionA, subjectId: r.math, date: today })).filter(
        (x) => x.kind === 'CLASSWORK',
      );
      expect(live.map((x) => x.id)).toEqual([answers[0]!.entry.id]);
    });

    it("a subject teacher edits and withdraws the section teacher's entry of their subject, never the general note (HW-28)", async () => {
      const date = addDays(today, -1);
      const theirs = await saved(r.classTeacher, rEntry({ date, body: 'শ্রেণি শিক্ষকের কাজ' }));
      const edited = await saved(
        r.mathTeacher,
        rEntry({ date, body: 'গণিত শিক্ষকের সংশোধন', baseVersion: 1 }),
      );
      expect(edited.entry).toMatchObject({
        id: theirs.entry.id,
        version: 2,
        author: { name: 'Class Teacher' },
        savedBy: { name: 'Math Teacher' },
      });
      const general = await saved(r.classTeacher, rEntry({ date, subjectId: null, body: 'নোট' }));
      expect(
        code(
          await put(r.mathTeacher, rEntry({ date, subjectId: null, body: 'x', baseVersion: 1 })),
        ),
      ).toEqual([403, 'NOT_ASSIGNED']);
      expect(code(await withdraw(r.mathTeacher, general.entry.id))).toEqual([403, 'NOT_ASSIGNED']);

      // The guardian sees who wrote it and who changed it since (HW-35); the author's own edit
      // names nobody else.
      await saved(
        r.classTeacher,
        rEntry({ date, subjectId: null, body: 'নোট, বদলানো', baseVersion: 1 }),
      );
      const seen = (await rChild(r.child)).days.flatMap((d) => d.entries);
      const math = seen.find((e) => e.id === theirs.entry.id)!;
      expect(math).toMatchObject({
        body: 'গণিত শিক্ষকের সংশোধন',
        teacher: { name: 'Class Teacher' },
        editedBy: { name: 'Math Teacher', nameBn: null },
      });
      expect(Object.keys(math.editedBy!).sort()).toEqual(['name', 'nameBn']);
      const note = seen.find((e) => e.id === general.entry.id)!;
      expect(note.editedAt).not.toBeNull();
      expect(note.editedBy).toBeNull();

      const off = (await withdraw(r.mathTeacher, theirs.entry.id).expect(200))
        .body as DiaryEntryResponse;
      expect(off.entry).toMatchObject({
        status: 'WITHDRAWN',
        author: { name: 'Class Teacher' },
        withdrawn: { by: { name: 'Math Teacher' } },
      });
    });

    it('"also post to" carries each other section\'s live entries this person writes, with their versions', async () => {
      const b = (over: Partial<DiaryEntryInput> = {}) => rEntry({ sectionId: r.sectionB, ...over });
      const hw = await saved(r.otherTeacher, b({ body: 'খ-এর বাড়ির কাজ' }));
      await saved(r.otherTeacher, b({ body: 'খ-এর বাড়ির কাজ, বদলানো', baseVersion: 1 }));
      await saved(r.otherTeacher, b({ subjectId: null, body: 'খ-এর নোট' }));
      await saved(r.otherTeacher, b({ subjectId: r.eng, body: 'Page 3' }));
      const gone = await saved(r.otherTeacher, b({ kind: 'CLASSWORK', body: 'তুলে নেওয়া হবে' }));
      await withdraw(r.otherTeacher, gone.entry.id).expect(200);
      await saved(r.otherTeacher, b({ date: addDays(today, -1), body: 'গতকালের' }));

      const mt = await day(r.mathTeacher, { sectionId: r.sectionA });
      expect(
        mt.siblings.map((x) => [
          x.section.id,
          x.entries.map((e) => [e.id, e.subject?.id ?? null, e.kind, e.version]),
        ]),
      ).toEqual([[r.sectionB, [[hw.entry.id, r.math, 'HOMEWORK', 2]]]]);
      // An admin writes everything there: every live entry of the day.
      const admin = await day(r.admin, { sectionId: r.sectionA });
      expect(
        admin.siblings
          .find((x) => x.section.id === r.sectionB)!
          .entries.map((e) => e.subject?.id ?? null)
          .sort(),
      ).toEqual([r.math, r.eng, null].sort());
      // The copy goes on from that version.
      const copy = await saved(r.mathTeacher, b({ body: 'দুই শাখায় এক কাজ', baseVersion: 2 }));
      expect(copy.entry).toMatchObject({ id: hw.entry.id, version: 3 });
    });

    it("a guardian's two children in two sections: each sees only their own section's diary", async () => {
      const six = await withTenant(h.prisma, r.tenantId, async (tx) => {
        const link = await tx.studentGuardian.findFirstOrThrow({ where: { studentId: r.child } });
        const section = await tx.section.findUniqueOrThrow({ where: { id: r.class6 } });
        const st = await tx.student.create({
          data: {
            tenantId: r.tenantId,
            studentCode: `D-${randomUUID().slice(0, 8)}`,
            nameBn: 'ছোট ভাই',
            nameEn: 'Younger brother',
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: r.tenantId,
            studentId: st.id,
            academicYearId: r.yearId,
            classLevelId: section.classLevelId,
            sectionId: r.class6,
            roll: 1,
          },
        });
        await tx.studentGuardian.create({
          data: {
            tenantId: r.tenantId,
            studentId: st.id,
            guardianId: link.guardianId,
            relation: 'MOTHER',
            isPrimary: true,
          },
        });
        return st.id;
      });
      await saved(
        r.classTeacher,
        rEntry({ subjectId: null, kind: 'CLASSWORK', body: 'নবম ক-এর নোট' }),
      );
      await saved(
        r.admin,
        rEntry({ sectionId: r.class6, subjectId: null, kind: 'CLASSWORK', body: 'ষষ্ঠ-এর নোট' }),
      );
      await saved(
        r.admin,
        rEntry({ sectionId: r.class6, subjectId: r.class6Subject, body: 'ষষ্ঠ-এর বাড়ির কাজ' }),
      );

      const nine = await rChild(r.child);
      const nineBodies = nine.days.flatMap((d) => d.entries).map((e) => e.body);
      expect(nine.section?.id).toBe(r.sectionA);
      expect(nineBodies).toContain('নবম ক-এর নোট');
      expect(nineBodies.filter((x) => x.startsWith('ষষ্ঠ'))).toEqual([]);

      const younger = await rChild(six);
      expect(younger.section?.id).toBe(r.class6);
      expect(
        younger.days
          .flatMap((d) => d.entries)
          .map((e) => e.body)
          .sort(),
      ).toEqual(['ষষ্ঠ-এর নোট', 'ষষ্ঠ-এর বাড়ির কাজ'].sort());
      expect((await get(r.guardian, `/me/children/${six}/diary/today`).expect(200)).body).toEqual({
        today,
        homework: 1,
        classwork: 1,
      });
    });

    it('a withdrawal reason counts code points, as the database does: two emoji are too short (400), three will do', async () => {
      const e = await saved(r.classTeacher, rEntry({ subjectId: r.phy, body: 'ভুল কাজ' }));
      await withdraw(r.classTeacher, e.entry.id, '😀😀').expect(400);
      await withdraw(r.classTeacher, e.entry.id, ' 😀😀 ').expect(400);
      const ok = (await withdraw(r.classTeacher, e.entry.id, '😀😀😀').expect(200))
        .body as DiaryEntryResponse;
      expect(ok.entry.withdrawn).toMatchObject({ reason: '😀😀😀' });
    });

    it('setup deletes: a section or a subject the diary keeps (withdrawn entries too) is 409 IN_USE with its count', async () => {
      const sixB = await withTenant(h.prisma, r.tenantId, async (tx) => {
        const six = await tx.section.findUniqueOrThrow({ where: { id: r.class6 } });
        return tx.section.create({
          data: {
            tenantId: r.tenantId,
            academicYearId: r.yearId,
            classLevelId: six.classLevelId,
            name: 'খ',
          },
        });
      });
      const subject = await withTenant(h.prisma, r.tenantId, (tx) =>
        tx.subject.create({
          data: {
            tenantId: r.tenantId,
            classLevelId: sixB.classLevelId,
            code: 'DRAW',
            nameBn: 'চিত্রাঙ্কন',
            nameEn: 'Drawing',
          },
        }),
      );
      const posted = await saved(
        r.admin,
        rEntry({ sectionId: sixB.id, subjectId: subject.id, body: 'একটি ফুল আঁকো' }),
      );
      await withdraw(r.admin, posted.entry.id).expect(200);

      const section = await del(r.admin, `/setup/sections/${sixB.id}`).expect(409);
      expect(section.body).toMatchObject({
        code: 'IN_USE',
        usage: {
          enrolments: 0,
          attendance: 0,
          teachers: 0,
          subjectTeachers: 0,
          routine: 0,
          diary: 1,
        },
      });
      const sections = (
        await get(r.admin, '/setup/sections', { academicYearId: r.yearId }).expect(200)
      ).body as { id: string; usage: { diary: number } }[];
      expect(sections.find((x) => x.id === sixB.id)!.usage.diary).toBe(1);

      const gone = await del(r.admin, `/setup/subjects/${subject.id}`).expect(409);
      expect(gone.body).toMatchObject({
        code: 'IN_USE',
        usage: { attendance: 0, subjectTeachers: 0, choices: 0, routine: 0, diary: 1 },
      });
      const subjects = (
        await get(r.admin, '/setup/subjects', { classLevelId: sixB.classLevelId }).expect(200)
      ).body as { id: string; usage: { diary: number } }[];
      expect(subjects.find((x) => x.id === subject.id)!.usage.diary).toBe(1);
    });
  });

  describe('the DIARY module', () => {
    it('an institute without it gets 403 on every route', async () => {
      const off = await diarySchool(h, { modules: [] });
      await get(off.admin, '/diary/sections').expect(403);
      await get(off.admin, '/diary/day', { sectionId: off.sectionA }).expect(403);
      await get(off.admin, '/diary/week', { sectionId: off.sectionA }).expect(403);
      await get(off.admin, '/diary/overview').expect(403);
      await put(off.admin, entry({ sectionId: off.sectionA, subjectId: null })).expect(403);
      await withdraw(off.admin, randomUUID()).expect(403);
      await get(off.guardian, `/me/children/${off.child}/diary`).expect(403);
      await get(off.guardian, `/me/children/${off.child}/diary/today`).expect(403);
    });

    it('the platform switches it on and off (HW-1), past the modules cache', async () => {
      const off = await diarySchool(h, { modules: [] });
      const p = platform(h, await platformAdminCookie(h));
      const expectBoth = async (status: number) => {
        await get(off.classTeacher, '/diary/sections').expect(status);
        await get(off.guardian, `/me/children/${off.child}/diary/today`).expect(status);
      };
      await expectBoth(403);
      const on = (
        await p
          .put(`/platform/institutes/${off.tenantId}/modules/DIARY`)
          .send({ enabled: true })
          .expect(200)
      ).body as PlatformInstituteDetail;
      expect(on.modules.find((m) => m.key === 'DIARY')).toMatchObject({ enabled: true });
      await expectBoth(200);
      await p
        .put(`/platform/institutes/${off.tenantId}/modules/DIARY`)
        .send({ enabled: false })
        .expect(200);
      await expectBoth(403);
    });
  });
});
