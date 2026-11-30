import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type HifzDay,
  type HifzHalaqasResponse,
  type HifzLessonInput,
  type HifzLessonResponse,
  type HifzOverview,
  type HifzStudentReport,
  type PlatformInstituteDetail,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { hifzSchool, type HifzSchool } from './support/hifz.js';
import { platform, platformAdminCookie } from './support/platform.js';

// The Hifz tracker (madrasa pack 1b, docs/hifz.md). Review focus 4 of the plan: one live lesson
// per student, day and kind; a retry with the same submissionId is answered, not doubled; a stale
// baseVersion gets 409 with the current lesson; another halaqa's teacher gets 403; a guardian of
// another child 404. Plus the para map (a completing sabaq, its void), the date rules and the
// module switch.

describe('hifz', () => {
  let h: Harness;
  let s: HifzSchool;
  let today: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await hifzSchool(h);
    today = testToday(h);
  });

  afterAll(async () => {
    await h.close();
  });

  const lesson = (over: Partial<HifzLessonInput> = {}): HifzLessonInput => ({
    studentId: s.a[0]!,
    sectionId: s.halaqaA,
    date: today,
    kind: 'SABAQ',
    paraFrom: 7,
    pageFrom: 12,
    paraTo: 7,
    pageTo: 13,
    quality: 'GOOD',
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const put = (token: string, body: HifzLessonInput) =>
    http(h).put('/hifz/lessons').set(bearer(token)).send(body);
  const report = async (studentId: string, token = s.admin) =>
    (await http(h).get(`/hifz/students/${studentId}`).set(bearer(token)).expect(200))
      .body as HifzStudentReport;
  const rows = (studentId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.hifzLesson.findMany({ where: { studentId }, orderBy: { createdAt: 'asc' } }),
    );
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );

  describe('halaqas and the day', () => {
    it('a teacher sees their own halaqas only; an admin all; Mizan is no halaqa', async () => {
      const mine = (await http(h).get('/hifz/halaqas').set(bearer(s.teacher)).expect(200))
        .body as HifzHalaqasResponse;
      expect(mine.today).toBe(today);
      expect(mine.halaqas.map((x) => x.section.id)).toEqual([s.halaqaA]);
      expect(mine.halaqas[0]).toMatchObject({ studentCount: 3 });
      const all = (await http(h).get('/hifz/halaqas').set(bearer(s.admin)).expect(200))
        .body as HifzHalaqasResponse;
      expect(all.halaqas.map((x) => x.section.id).sort()).toEqual([s.halaqaA, s.halaqaB].sort());
    });

    it('the day lists the students by roll with nothing heard yet', async () => {
      const day = (
        await http(h).get(`/hifz/halaqas/${s.halaqaB}/day`).set(bearer(s.otherTeacher)).expect(200)
      ).body as HifzDay;
      expect(day).toMatchObject({ today, date: today, canWrite: true, blockedReason: null });
      expect(day.students.map((x) => [x.id, x.roll, x.lessons])).toEqual([[s.b[0], 1, {}]]);
    });

    it("another halaqa's teacher gets 403; the Mizan section is not a halaqa (422)", async () => {
      const res = await http(h)
        .get(`/hifz/halaqas/${s.halaqaB}/day`)
        .set(bearer(s.teacher))
        .expect(403);
      expect(res.body.code).toBe('NOT_ASSIGNED');
      expect((await put(s.otherTeacher, lesson()).expect(403)).body.code).toBe('NOT_ASSIGNED');
      const mizan = await put(s.teacher, lesson({ sectionId: s.mizan, studentId: s.m[0]! }));
      expect(mizan.status).toBe(422);
      expect(mizan.body.code).toBe('NOT_A_HALAQA');
    });

    it("a student of another halaqa can't be heard in this one (422 NOT_IN_HALAQA)", async () => {
      const res = await put(s.teacher, lesson({ studentId: s.b[0]! })).expect(422);
      expect(res.body.code).toBe('NOT_IN_HALAQA');
    });
  });

  describe('saving a lesson (review focus 4)', () => {
    it('saves, answers a retry from the row, and keeps one live lesson', async () => {
      const body = lesson({ studentId: s.a[1]!, note: '  ভালো পড়েছে ' });
      const first = (await put(s.teacher, body).expect(200)).body as HifzLessonResponse;
      expect(first).toMatchObject({ replayed: false, today });
      expect(first.lesson).toMatchObject({
        kind: 'SABAQ',
        paraFrom: 7,
        pageFrom: 12,
        pageTo: 13,
        note: 'ভালো পড়েছে',
        version: 1,
        status: 'ACTIVE',
      });
      expect(first.lesson.heardBy.name).toBe('Ustad TEACHER');
      // The answer was lost; the phone sends the same request again.
      const retry = (await put(s.teacher, body).expect(200)).body as HifzLessonResponse;
      expect(retry.replayed).toBe(true);
      expect(retry.lesson).toEqual(first.lesson);
      expect(await rows(s.a[1]!)).toHaveLength(1);
      expect(await audits(first.lesson.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_lesson', action: 'CREATE' }),
      ]);
    });

    it('a second writer of a new lesson gets 409 with the saved one', async () => {
      const mine = (await put(s.teacher, lesson({ studentId: s.a[2]! })).expect(200))
        .body as HifzLessonResponse;
      const theirs = await put(
        s.admin,
        lesson({ studentId: s.a[2]!, pageTo: 14, quality: 'FAIR' }),
      ).expect(409);
      expect(theirs.body.code).toBe('VERSION_CONFLICT');
      expect(theirs.body.lesson).toMatchObject({ id: mine.lesson.id, version: 1, pageTo: 13 });
    });

    it('two first saves at once: one is saved, the other is a conflict (never a 500)', async () => {
      const kind = 'SABQI' as const;
      const results = await Promise.all(
        [s.teacher, s.admin].map((token) =>
          put(token, lesson({ studentId: s.a[2]!, kind, pageFrom: 1, pageTo: 11 })),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const live = (await rows(s.a[2]!)).filter((r) => r.kind === kind && r.status === 'ACTIVE');
      expect(live).toHaveLength(1);
    });

    it('a change names its base version; a stale one gets 409 with the current lesson', async () => {
      const created = (
        await put(
          s.teacher,
          lesson({
            studentId: s.a[0]!,
            kind: 'AMUKHTA',
            pageFrom: null,
            pageTo: null,
            paraFrom: 1,
            paraTo: 3,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      const changed = (
        await put(
          s.teacher,
          lesson({
            studentId: s.a[0]!,
            kind: 'AMUKHTA',
            pageFrom: null,
            pageTo: null,
            paraFrom: 1,
            paraTo: 3,
            quality: 'WEAK',
            mistakes: 4,
            baseVersion: 1,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      expect(changed.lesson).toMatchObject({ id: created.lesson.id, version: 2, quality: 'WEAK' });
      const stale = await put(
        s.admin,
        lesson({
          studentId: s.a[0]!,
          kind: 'AMUKHTA',
          pageFrom: null,
          pageTo: null,
          paraFrom: 1,
          paraTo: 3,
          baseVersion: 1,
        }),
      ).expect(409);
      expect(stale.body).toMatchObject({
        code: 'VERSION_CONFLICT',
        lesson: { id: created.lesson.id, version: 2, quality: 'WEAK', mistakes: 4 },
      });
      const trail = await audits(created.lesson.id);
      expect(trail.map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
      expect(trail[1]!.oldValues).toMatchObject({ quality: 'GOOD', mistakes: 0 });
      expect(trail[1]!.newValues).toMatchObject({ quality: 'WEAK', mistakes: 4 });
    });

    it('the day shows the lessons and, the next day, prefills from them', async () => {
      const day = (
        await http(h).get(`/hifz/halaqas/${s.halaqaA}/day`).set(bearer(s.teacher)).expect(200)
      ).body as HifzDay;
      const first = day.students.find((x) => x.id === s.a[0])!;
      expect(first.lessons.AMUKHTA).toMatchObject({ version: 2, quality: 'WEAK' });
      // Yesterday's view prefills nothing from today (only lessons before the day count).
      const yesterday = (
        await http(h)
          .get(`/hifz/halaqas/${s.halaqaA}/day`)
          .query({ date: addDays(today, -1) })
          .set(bearer(s.teacher))
          .expect(200)
      ).body as HifzDay;
      expect(yesterday.students.find((x) => x.id === s.a[0])!.last).toEqual({});
    });

    it('dates: never the future; a teacher only inside the edit window; an admin any past day', async () => {
      const future = await put(s.teacher, lesson({ date: addDays(today, 1) })).expect(422);
      expect(future.body.code).toBe('FUTURE_DATE');
      const late = addDays(today, -3); // the window is two days
      const closed = await put(s.teacher, lesson({ date: late, studentId: s.a[1]! })).expect(403);
      expect(closed.body.code).toBe('EDIT_WINDOW_CLOSED');
      const byAdmin = (await put(s.admin, lesson({ date: late, studentId: s.a[1]! })).expect(200))
        .body as HifzLessonResponse;
      expect(byAdmin.lesson.date).toBe(late);
      const trail = await audits(byAdmin.lesson.id);
      expect(trail[0]!.newValues).toMatchObject({ lateEdit: true });
    });

    it('refuses a bad span (400) and a guardian or a section of another kind', async () => {
      await put(s.teacher, lesson({ paraTo: 9, pageTo: 1 })).expect(400);
      await put(s.teacher, lesson({ kind: 'SABQI', completesPara: true })).expect(400);
      await put(s.guardian, lesson()).expect(403);
    });
  });

  describe('the para map', () => {
    it('a sabaq that completes its para memorises it; a void puts it back', async () => {
      const student = s.a[1]!;
      const date = addDays(today, -1);
      const done = (
        await put(
          s.teacher,
          lesson({
            studentId: student,
            date,
            paraFrom: 12,
            pageFrom: 19,
            paraTo: 12,
            pageTo: 20,
            completesPara: true,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      let r = await report(student);
      expect(r.paras[11]).toMatchObject({ para: 12, state: 'MEMORIZED', memorizedOn: date });
      expect(r.summary.memorized).toBe(1);

      // Only an OWNER/ADMIN voids, with a reason.
      await http(h)
        .post(`/hifz/lessons/${done.lesson.id}/void`)
        .set(bearer(s.teacher))
        .send({ reason: 'heard the wrong student' })
        .expect(403);
      await http(h)
        .post(`/hifz/lessons/${done.lesson.id}/void`)
        .set(bearer(s.admin))
        .send({ reason: ' ' })
        .expect(400);
      const voided = (
        await http(h)
          .post(`/hifz/lessons/${done.lesson.id}/void`)
          .set(bearer(s.admin))
          .send({ reason: 'heard the wrong student' })
          .expect(200)
      ).body as HifzLessonResponse;
      expect(voided.lesson).toMatchObject({
        status: 'VOID',
        voidReason: 'heard the wrong student',
      });
      r = await report(student);
      // Recomputed from the lessons: no live sabaq covers para 12 any more.
      expect(r.paras[11]).toMatchObject({ state: 'NOT_STARTED', memorizedOn: null });
      expect(r.recent.map((l) => l.id)).not.toContain(done.lesson.id);
      // A second void changes nothing.
      const again = (
        await http(h)
          .post(`/hifz/lessons/${done.lesson.id}/void`)
          .set(bearer(s.admin))
          .send({ reason: 'again' })
          .expect(200)
      ).body as HifzLessonResponse;
      expect(again.lesson.voidReason).toBe('heard the wrong student');
      expect((await audits(done.lesson.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
      // The day can be heard again.
      await put(
        s.teacher,
        lesson({ studentId: student, date, paraFrom: 12, pageFrom: 19, paraTo: 12, pageTo: 20 }),
      ).expect(200);
      expect((await report(student)).paras[11]).toMatchObject({ state: 'IN_PROGRESS' });
    });

    it('a para set by hand stays when a completing sabaq of it is voided', async () => {
      const student = s.a[2]!;
      await http(h)
        .put(`/hifz/students/${student}/paras/30`)
        .set(bearer(s.teacher))
        .send({ state: 'MEMORIZED', weak: true, memorizedOn: addDays(today, -40) })
        .expect(200);
      const r = await report(student, s.teacher);
      expect(r.paras[29]).toMatchObject({
        state: 'MEMORIZED',
        weak: true,
        memorizedOn: addDays(today, -40),
      });
      expect(r.canEdit).toBe(true);
      // Another halaqa's teacher can neither read nor set it.
      await http(h).get(`/hifz/students/${student}`).set(bearer(s.otherTeacher)).expect(403);
      await http(h)
        .put(`/hifz/students/${student}/paras/30`)
        .set(bearer(s.otherTeacher))
        .send({ state: 'NOT_STARTED', weak: false })
        .expect(403);
      await http(h)
        .put(`/hifz/students/${student}/paras/31`)
        .set(bearer(s.teacher))
        .send({ state: 'NOT_STARTED', weak: false })
        .expect(400);
    });
  });

  describe('review round 1 of #53', () => {
    const para = async (studentId: string, n: number) => (await report(studentId)).paras[n - 1]!;
    const voidIt = (id: string) =>
      http(h)
        .post(`/hifz/lessons/${id}/void`)
        .set(bearer(s.admin))
        .send({ reason: 'heard by mistake' })
        .expect(200);

    it('item 2: a sabaq fixed to another para, then voided, takes back what it gave', async () => {
      const student = s.a[0]!;
      const date = addDays(today, -5);
      const at = { studentId: student, date, pageFrom: 3, pageTo: 4 };
      const typed = (await put(s.admin, lesson({ ...at, paraFrom: 25, paraTo: 25 })).expect(200))
        .body as HifzLessonResponse;
      expect(await para(student, 25)).toMatchObject({ state: 'IN_PROGRESS', handState: null });
      const fixed = (
        await put(s.admin, lesson({ ...at, paraFrom: 7, paraTo: 7, baseVersion: 1 })).expect(200)
      ).body as HifzLessonResponse;
      expect(fixed.lesson.id).toBe(typed.lesson.id);
      expect(await para(student, 25)).toMatchObject({ state: 'NOT_STARTED' });
      expect(await para(student, 7)).toMatchObject({ state: 'IN_PROGRESS' });
      await voidIt(fixed.lesson.id);
      expect(await para(student, 7)).toMatchObject({ state: 'NOT_STARTED' });
    });

    it('item 2: a para begun by hand, memorised by a sabaq, goes back to begun when it is voided', async () => {
      const student = s.a[0]!;
      await http(h)
        .put(`/hifz/students/${student}/paras/6`)
        .set(bearer(s.teacher))
        .send({ state: 'IN_PROGRESS', weak: false })
        .expect(200);
      const done = (
        await put(
          s.admin,
          lesson({
            studentId: student,
            date: addDays(today, -6),
            paraFrom: 6,
            pageFrom: 19,
            paraTo: 6,
            pageTo: 20,
            completesPara: true,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      expect(await para(student, 6)).toMatchObject({
        state: 'MEMORIZED',
        memorizedOn: addDays(today, -6),
        handState: 'IN_PROGRESS',
      });
      await voidIt(done.lesson.id);
      expect(await para(student, 6)).toMatchObject({
        state: 'IN_PROGRESS',
        memorizedOn: null,
        handState: 'IN_PROGRESS',
      });
    });

    it('item 11: a para memorised by hand stays so, on its own date, through a completing sabaq and its void', async () => {
      const student = s.a[2]!;
      const done = (
        await put(
          s.admin,
          lesson({
            studentId: student,
            date: addDays(today, -7),
            paraFrom: 30,
            pageFrom: 19,
            paraTo: 30,
            pageTo: 20,
            completesPara: true,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      const held = { state: 'MEMORIZED', memorizedOn: addDays(today, -40), handState: 'MEMORIZED' };
      expect(await para(student, 30)).toMatchObject(held);
      await voidIt(done.lesson.id);
      expect(await para(student, 30)).toMatchObject(held);
    });

    it('item 3: the report tells the hand weak mark from a weak last revision', async () => {
      // a[2]'s para 30 was marked weak by hand; a[0]'s paras 1–3 were heard WEAK in amukhta.
      expect(await para(s.a[2]!, 30)).toMatchObject({ weak: true, weakByHand: true });
      expect(await para(s.a[0]!, 1)).toMatchObject({ weak: true, weakByHand: false });
    });

    it('item 4: the day tells the prefill that the last sabaq completed its para', async () => {
      const student = s.a[1]!;
      await put(
        s.admin,
        lesson({
          studentId: student,
          date: addDays(today, -9),
          paraFrom: 13,
          pageFrom: 19,
          paraTo: 13,
          pageTo: 20,
          completesPara: true,
        }),
      ).expect(200);
      const day = (
        await http(h)
          .get(`/hifz/halaqas/${s.halaqaA}/day`)
          .query({ date: addDays(today, -8) })
          .set(bearer(s.admin))
          .expect(200)
      ).body as HifzDay;
      expect(day.students.find((x) => x.id === student)!.last.SABAQ).toMatchObject({
        paraTo: 13,
        pageTo: 20,
        completesPara: true,
      });
    });

    it('item 6: two copies of one first save racing are one save and one replay', async () => {
      const body = lesson({
        studentId: s.a[1]!,
        kind: 'AMUKHTA',
        date: addDays(today, -10),
        paraFrom: 1,
        pageFrom: null,
        paraTo: 2,
        pageTo: null,
      });
      const results = await Promise.all([put(s.admin, body), put(s.admin, body)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const answers = results.map((r) => r.body as HifzLessonResponse);
      expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
      expect(answers[0]!.lesson.id).toBe(answers[1]!.lesson.id);
      expect(answers[0]!.lesson.submissionId).toBe(body.submissionId);
    });

    it('item 7: a para state set by hand on a para with no row is audited, even to NOT_STARTED', async () => {
      const student = s.a[1]!;
      await http(h)
        .put(`/hifz/students/${student}/paras/29`)
        .set(bearer(s.teacher))
        .send({ state: 'NOT_STARTED', weak: false })
        .expect(200);
      const row = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.hifzParaStatus.findFirstOrThrow({ where: { studentId: student, para: 29 } }),
      );
      expect(await audits(row.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_para_status', action: 'CREATE' }),
      ]);
    });

    it('item 5: saving and voiding never wait for a key-share lock on the lesson (the FK check)', async () => {
      const first = (
        await put(
          s.admin,
          lesson({
            studentId: s.a[1]!,
            kind: 'SABQI',
            date: addDays(today, -11),
            pageFrom: 1,
            pageTo: 5,
          }),
        ).expect(200)
      ).body as HifzLessonResponse;
      const id = first.lesson.id;
      const blocked = Symbol('blocked');
      const within = <T>(p: Promise<T>) =>
        Promise.race([p, new Promise<typeof blocked>((r) => setTimeout(() => r(blocked), 3000))]);
      await withTenant(
        h.prisma,
        s.tenantId,
        async (tx) => {
          // What another transaction's foreign-key check holds while it writes a para row.
          await tx.$queryRaw`SELECT 1 FROM hifz_lessons WHERE id = ${id}::uuid FOR KEY SHARE`;
          const edit = await within(
            put(
              s.admin,
              lesson({
                studentId: s.a[1]!,
                kind: 'SABQI',
                date: addDays(today, -11),
                pageFrom: 1,
                pageTo: 6,
                baseVersion: 1,
              }),
            ),
          );
          expect(edit).not.toBe(blocked);
          const gone = await within(
            http(h)
              .post(`/hifz/lessons/${id}/void`)
              .set(bearer(s.admin))
              .send({ reason: 'twice heard' }),
          );
          expect(gone).not.toBe(blocked);
        },
        { timeout: 15_000 },
      );
    });
  });

  describe('guardians and the overview', () => {
    it("a guardian reads their own child's map, never another's (404)", async () => {
      const own = (
        await http(h).get(`/me/children/${s.a[0]}/hifz`).set(bearer(s.guardian)).expect(200)
      ).body as HifzStudentReport;
      expect(own.student.id).toBe(s.a[0]);
      expect(own.paras).toHaveLength(30);
      expect(own.canEdit).toBe(false);
      expect(own.recent.map((l) => l.kind)).toContain('AMUKHTA');
      await http(h).get(`/me/children/${s.a[1]}/hifz`).set(bearer(s.guardian)).expect(404);
      await http(h).get(`/me/children/${randomUUID()}/hifz`).set(bearer(s.guardian)).expect(404);
      // Guardians have no staff routes.
      await http(h).get('/hifz/halaqas').set(bearer(s.guardian)).expect(403);
      await http(h).get(`/hifz/students/${s.a[0]}`).set(bearer(s.guardian)).expect(403);
    });

    it('the overview (OWNER/ADMIN): sabaq heard and missing per halaqa', async () => {
      const o = (await http(h).get('/hifz/overview').set(bearer(s.admin)).expect(200))
        .body as HifzOverview;
      const a = o.halaqas.find((x) => x.section.id === s.halaqaA)!;
      expect(a.students).toBe(3);
      expect(a.sabaqHeard + a.missing).toBe(3);
      expect(o.halaqas.find((x) => x.section.id === s.halaqaB)).toMatchObject({
        sabaqHeard: 0,
        missing: 1,
      });
      expect(o.weakParas.find((w) => w.student.id === s.a[0])?.paras).toEqual([1, 2, 3]);
      await http(h).get('/hifz/overview').set(bearer(s.teacher)).expect(403);
    });
  });

  describe('which classes have halaqas', () => {
    it('an admin marks any class as Hifz in setup (audited); its sections become halaqas', async () => {
      const mizan = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.classLevel.findFirstOrThrow({ where: { code: 'MIZAN' } }),
      );
      const res = await http(h)
        .patch(`/setup/class-levels/${mizan.id}`)
        .set(bearer(s.admin))
        .send({ tracksHifz: true })
        .expect(200);
      expect(res.body).toMatchObject({ tracksHifz: true });
      const trail = await audits(mizan.id);
      expect(trail.at(-1)!.newValues).toMatchObject({ tracksHifz: true });
      const mine = (await http(h).get('/hifz/halaqas').set(bearer(s.teacher)).expect(200))
        .body as HifzHalaqasResponse;
      expect(mine.halaqas.map((x) => x.section.id).sort()).toEqual([s.halaqaA, s.mizan].sort());
      await put(s.teacher, lesson({ sectionId: s.mizan, studentId: s.m[0]! })).expect(200);
    });
  });

  describe('the HIFZ module', () => {
    it('is off unless the platform switches it on (403 while off)', async () => {
      const off = await hifzSchool(h, { modules: ['ATTENDANCE'] });
      await http(h).get('/hifz/halaqas').set(bearer(off.admin)).expect(403);
      await http(h).get(`/me/children/${off.a[0]}/hifz`).set(bearer(off.guardian)).expect(403);
      const p = platform(h, await platformAdminCookie(h));
      const on = (
        await p
          .put(`/platform/institutes/${off.tenantId}/modules/HIFZ`)
          .send({ enabled: true })
          .expect(200)
      ).body as PlatformInstituteDetail;
      expect(on.modules.find((m) => m.key === 'HIFZ')).toMatchObject({ enabled: true });
      await http(h).get('/hifz/halaqas').set(bearer(off.admin)).expect(200);
      await p
        .put(`/platform/institutes/${off.tenantId}/modules/HIFZ`)
        .send({ enabled: false })
        .expect(200);
      await http(h).get('/hifz/halaqas').set(bearer(off.admin)).expect(403);
    });
  });
});
