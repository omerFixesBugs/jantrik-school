import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
  dateToDb,
  hifzWeekStart,
  isoWeekday,
  type HifzDay,
  type HifzLessonInput,
  type HifzLessonResponse,
  type HifzMonthReport,
  type HifzSettings,
  type HifzShabinaInput,
  type HifzShabinaResponse,
  type HifzStudentReport,
  type HifzTilawatInput,
  type HifzTilawatResponse,
  type HifzWeek,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { hifzSchool, type HifzSchool } from './support/hifz.js';

// The full Hifz register (build program item 5, docs/plans/hifz-register.md): lokma per lesson,
// the daily tilawat and remark, the weekly shabina (Saturday to Friday), the monthly report, the
// guardian view switch. Roles: the halaqa's ustad, an admin, another halaqa's ustad, a guardian
// with the view on and off, another institute.

describe('the Hifz register', () => {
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
  const tilawat = (over: Partial<HifzTilawatInput> = {}): HifzTilawatInput => ({
    studentId: s.a[1]!,
    sectionId: s.halaqaA,
    date: today,
    paraFrom: 5,
    pageFrom: 3,
    paraTo: 5,
    pageTo: 9,
    remark: 'ভালো পড়েছে',
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const shabina = (over: Partial<HifzShabinaInput> = {}): HifzShabinaInput => ({
    studentId: s.a[1]!,
    sectionId: s.halaqaA,
    weekStart: hifzWeekStart(today),
    parasSet: 3,
    parasRecited: 2,
    lokma: 4,
    mistakes: 6,
    remark: 'মাশাআল্লাহ',
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const putLesson = (token: string, body: HifzLessonInput) =>
    http(h).put('/hifz/lessons').set(bearer(token)).send(body);
  const putTilawat = (token: string, body: HifzTilawatInput) =>
    http(h).put('/hifz/tilawat').set(bearer(token)).send(body);
  const putShabina = (token: string, body: HifzShabinaInput) =>
    http(h).put('/hifz/shabina').set(bearer(token)).send(body);
  const day = async (date = today, token = s.teacher) =>
    (
      await http(h)
        .get(`/hifz/halaqas/${s.halaqaA}/day`)
        .query({ date })
        .set(bearer(token))
        .expect(200)
    ).body as HifzDay;
  const week = async (weekOf?: string, token = s.teacher, sectionId = s.halaqaA) =>
    (
      await http(h)
        .get(`/hifz/halaqas/${sectionId}/week`)
        .query(weekOf ? { weekOf } : {})
        .set(bearer(token))
        .expect(200)
    ).body as HifzWeek;
  const month = (studentId: string, m: string | undefined, token: string) =>
    http(h)
      .get(`/hifz/students/${studentId}/month`)
      .query(m ? { month: m } : {})
      .set(bearer(token));
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );

  describe('lokma (HR-1 to HR-3)', () => {
    it('is saved with a lesson, shown on the day and audited', async () => {
      const saved = (await putLesson(s.teacher, lesson({ lokma: 3 })).expect(200))
        .body as HifzLessonResponse;
      expect(saved.lesson).toMatchObject({ lokma: 3, version: 1, stumbles: 0 });
      const trail = await audits(saved.lesson.id);
      expect(trail).toEqual([expect.objectContaining({ entity: 'hifz_lesson', action: 'CREATE' })]);
      expect(trail[0]!.newValues).toMatchObject({ lokma: 3 });
      const mine = (await day()).students.find((x) => x.id === s.a[0])!;
      expect(mine.lessons.SABAQ).toMatchObject({ id: saved.lesson.id, lokma: 3 });
    });

    it('a change of lokma alone is a new version, audited old and new', async () => {
      const before = (await day()).students.find((x) => x.id === s.a[0])!.lessons.SABAQ!;
      const changed = (
        await putLesson(s.teacher, lesson({ lokma: 5, baseVersion: before.version })).expect(200)
      ).body as HifzLessonResponse;
      expect(changed.lesson).toMatchObject({ lokma: 5, version: before.version + 1 });
      const last = (await audits(before.id)).at(-1)!;
      expect(last).toMatchObject({ action: 'UPDATE' });
      expect(last.oldValues).toEqual({ lokma: 3 });
      expect(last.newValues).toMatchObject({ lokma: 5 });
    });

    it('left out, it is unchanged (an old page or draft never clears it)', async () => {
      const before = (await day()).students.find((x) => x.id === s.a[0])!.lessons.SABAQ!;
      const body = lesson({ quality: 'FAIR', baseVersion: before.version });
      delete body.lokma;
      const saved = (await putLesson(s.teacher, body).expect(200)).body as HifzLessonResponse;
      expect(saved.lesson).toMatchObject({ quality: 'FAIR', lokma: 5 });
      expect((await audits(before.id)).at(-1)!.oldValues).toEqual({ quality: 'GOOD' });
    });

    it('a lesson saved without it reads "not recorded" (null), until 0 is saved', async () => {
      const old = (
        await putLesson(s.teacher, lesson({ kind: 'SABQI', paraFrom: 6, paraTo: 6 })).expect(200)
      ).body as HifzLessonResponse;
      expect(old.lesson.lokma).toBeNull();
      const none = (
        await putLesson(
          s.teacher,
          lesson({ kind: 'SABQI', paraFrom: 6, paraTo: 6, lokma: 0, baseVersion: 1 }),
        ).expect(200)
      ).body as HifzLessonResponse;
      expect(none.lesson).toMatchObject({ lokma: 0, version: 2 });
      const last = (await audits(old.lesson.id)).at(-1)!;
      expect(last.oldValues).toEqual({ lokma: null });
    });

    it('is 0–99 (400 otherwise); a replay keeps it', async () => {
      await putLesson(s.teacher, lesson({ kind: 'AMUKHTA', lokma: 100 })).expect(400);
      await putLesson(s.teacher, lesson({ kind: 'AMUKHTA', lokma: -1 })).expect(400);
      const body = lesson({
        kind: 'AMUKHTA',
        paraFrom: 1,
        pageFrom: null,
        paraTo: 2,
        pageTo: null,
        lokma: 7,
      });
      const first = (await putLesson(s.teacher, body).expect(200)).body as HifzLessonResponse;
      const again = (await putLesson(s.teacher, body).expect(200)).body as HifzLessonResponse;
      expect(again).toMatchObject({ replayed: true });
      expect(again.lesson).toEqual(first.lesson);
    });

    it("the student's report shows each recent lesson's lokma", async () => {
      const r = (await http(h).get(`/hifz/students/${s.a[0]}`).set(bearer(s.admin)).expect(200))
        .body as HifzStudentReport;
      expect(r.recent.find((l) => l.kind === 'SABAQ')).toMatchObject({ lokma: 5 });
      expect(r.recent.find((l) => l.kind === 'SABQI')).toMatchObject({ lokma: 0 });
    });
  });

  describe('the daily tilawat and remark (HR-4)', () => {
    it('saves, answers a retry from the row, and keeps one record a day', async () => {
      const body = tilawat({ remark: '  ভালো পড়েছে ' });
      const first = (await putTilawat(s.teacher, body).expect(200)).body as HifzTilawatResponse;
      expect(first).toMatchObject({ replayed: false, today });
      expect(first.tilawat).toMatchObject({
        studentId: s.a[1],
        sectionId: s.halaqaA,
        date: today,
        paraFrom: 5,
        pageFrom: 3,
        paraTo: 5,
        pageTo: 9,
        remark: 'ভালো পড়েছে',
        version: 1,
      });
      expect(first.tilawat.recordedBy.name).toBe('Ustad TEACHER');
      const retry = (await putTilawat(s.teacher, body).expect(200)).body as HifzTilawatResponse;
      expect(retry.replayed).toBe(true);
      expect(retry.tilawat).toEqual(first.tilawat);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.hifzTilawatRecord.findMany({ where: { studentId: s.a[1]! } }),
      );
      expect(rows).toHaveLength(1);
      expect(await audits(first.tilawat.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_tilawat', action: 'CREATE' }),
      ]);
    });

    it('the day shows it; the next day shows it as the last tilawat', async () => {
      const mine = (await day()).students.find((x) => x.id === s.a[1])!;
      expect(mine.tilawat).toMatchObject({ paraFrom: 5, pageTo: 9, remark: 'ভালো পড়েছে' });
      expect(mine.lastTilawat).toBeNull();
      const other = (await day()).students.find((x) => x.id === s.a[2])!;
      expect(other.tilawat).toBeNull();
      // Yesterday knows nothing of today.
      const before = (await day(addDays(today, -1))).students.find((x) => x.id === s.a[1])!;
      expect(before.tilawat).toBeNull();
    });

    it('a second writer of a new record and a stale version get 409 with the current one', async () => {
      const theirs = await putTilawat(s.admin, tilawat({ pageTo: 12 })).expect(409);
      expect(theirs.body.code).toBe('VERSION_CONFLICT');
      expect(theirs.body.tilawat).toMatchObject({ version: 1, pageTo: 9 });
      const fresh = (await putTilawat(s.admin, tilawat({ pageTo: 12, baseVersion: 1 })).expect(200))
        .body as HifzTilawatResponse;
      expect(fresh.tilawat).toMatchObject({ version: 2, pageTo: 12 });
      expect(fresh.tilawat.recordedBy.name).toBe('Ustad ADMIN');
      const stale = await putTilawat(s.teacher, tilawat({ pageTo: 10, baseVersion: 1 })).expect(
        409,
      );
      expect(stale.body.tilawat).toMatchObject({ version: 2, pageTo: 12 });
      const last = (await audits(fresh.tilawat.id)).at(-1)!;
      expect(last).toMatchObject({ entity: 'hifz_tilawat', action: 'UPDATE' });
      expect(last.oldValues).toEqual({ pageTo: 9 });
    });

    it('two first saves at once: one saved, the other 409; the same save twice: both answered (never a 500)', async () => {
      const results = await Promise.all(
        [s.teacher, s.admin].map((token, i) =>
          putTilawat(token, tilawat({ studentId: s.a[0]!, pageTo: 9 + i })),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const won = results.find((r) => r.status === 200)!.body as HifzTilawatResponse;
      const lost = results.find((r) => r.status === 409)!;
      expect(lost.body.code).toBe('VERSION_CONFLICT');
      expect(lost.body.tilawat).toMatchObject({ id: won.tilawat.id, version: 1 });
      // A retry racing its own first try (one submission sent twice): one record, one replayed.
      const body = tilawat({ studentId: s.a[0]!, date: addDays(today, -1) });
      const twice = await Promise.all([putTilawat(s.admin, body), putTilawat(s.admin, body)]);
      expect(twice.map((r) => r.status)).toEqual([200, 200]);
      const answers = twice.map((r) => r.body as HifzTilawatResponse);
      expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
      expect(answers[0]!.tilawat).toEqual(answers[1]!.tilawat);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.hifzTilawatRecord.findMany({ where: { studentId: s.a[0]! } }),
      );
      expect(rows).toHaveLength(2);
      expect(await audits(answers[0]!.tilawat.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_tilawat', action: 'CREATE' }),
      ]);
    });

    it('a remark alone, whole paras, and clearing it all (the row stays)', async () => {
      const remarkOnly = (
        await putTilawat(
          s.teacher,
          tilawat({
            studentId: s.a[2]!,
            paraFrom: null,
            pageFrom: null,
            paraTo: null,
            pageTo: null,
            remark: 'আজ অসুস্থ',
          }),
        ).expect(200)
      ).body as HifzTilawatResponse;
      expect(remarkOnly.tilawat).toMatchObject({ paraFrom: null, remark: 'আজ অসুস্থ' });
      const whole = (
        await putTilawat(
          s.teacher,
          tilawat({
            studentId: s.a[2]!,
            paraFrom: 1,
            pageFrom: null,
            paraTo: 3,
            pageTo: null,
            remark: '',
            baseVersion: 1,
          }),
        ).expect(200)
      ).body as HifzTilawatResponse;
      expect(whole.tilawat).toMatchObject({ paraFrom: 1, paraTo: 3, pageFrom: null, remark: null });
      const cleared = (
        await putTilawat(
          s.teacher,
          tilawat({
            studentId: s.a[2]!,
            paraFrom: null,
            pageFrom: null,
            paraTo: null,
            pageTo: null,
            remark: null,
            baseVersion: 2,
          }),
        ).expect(200)
      ).body as HifzTilawatResponse;
      expect(cleared.tilawat).toMatchObject({
        id: remarkOnly.tilawat.id,
        version: 3,
        paraFrom: null,
        remark: null,
      });
    });

    it('refuses a half span, a para or page out of range, order and a long remark (400)', async () => {
      await putTilawat(s.teacher, tilawat({ paraTo: null, pageTo: null })).expect(400);
      await putTilawat(s.teacher, tilawat({ paraFrom: null, pageFrom: null })).expect(400);
      await putTilawat(s.teacher, tilawat({ paraTo: 31 })).expect(400);
      await putTilawat(s.teacher, tilawat({ pageTo: 31 })).expect(400);
      await putTilawat(s.teacher, tilawat({ paraFrom: 6, paraTo: 5 })).expect(400);
      await putTilawat(s.teacher, tilawat({ remark: 'ক'.repeat(301) })).expect(400);
    });

    it('dates: never the future; a teacher inside the edit window; an admin any past day (audited)', async () => {
      const future = await putTilawat(s.teacher, tilawat({ date: addDays(today, 1) })).expect(422);
      expect(future.body.code).toBe('FUTURE_DATE');
      const late = addDays(today, -3);
      const closed = await putTilawat(s.teacher, tilawat({ date: late })).expect(403);
      expect(closed.body.code).toBe('EDIT_WINDOW_CLOSED');
      const byAdmin = (await putTilawat(s.admin, tilawat({ date: late })).expect(200))
        .body as HifzTilawatResponse;
      expect((await audits(byAdmin.tilawat.id))[0]!.newValues).toMatchObject({ lateEdit: true });
      // The next day's screen shows it as the last tilawat.
      const after = (await day(addDays(late, 1), s.admin)).students.find((x) => x.id === s.a[1])!;
      expect(after.lastTilawat).toEqual({
        date: late,
        paraFrom: 5,
        pageFrom: 3,
        paraTo: 5,
        pageTo: 9,
      });
    });

    it("the halaqa's rules: another ustad 403, another halaqa's student 422, Mizan 422, a guardian 403", async () => {
      expect((await putTilawat(s.otherTeacher, tilawat()).expect(403)).body.code).toBe(
        'NOT_ASSIGNED',
      );
      expect(
        (await putTilawat(s.teacher, tilawat({ studentId: s.b[0]! })).expect(422)).body.code,
      ).toBe('NOT_IN_HALAQA');
      const mizan = await putTilawat(
        s.teacher,
        tilawat({ sectionId: s.mizan, studentId: s.m[0]! }),
      );
      expect(mizan.status).toBe(422);
      expect(mizan.body.code).toBe('NOT_A_HALAQA');
      await putTilawat(s.guardian, tilawat()).expect(403);
    });
  });

  describe('the week and its shabina (HR-5, HR-6)', () => {
    it('runs Saturday to Friday, lists the students by roll and carries the print header', async () => {
      const w = await week();
      expect(isoWeekday(w.weekStart)).toBe(6);
      expect(w.weekStart <= today && today <= w.weekEnd).toBe(true);
      expect(w.dates).toHaveLength(7);
      expect(w.dates[0]).toBe(w.weekStart);
      expect(w.dates[6]).toBe(w.weekEnd);
      expect(w).toMatchObject({ canWrite: true, blockedReason: null, today });
      expect(isoWeekday(w.firstWeek)).toBe(6);
      expect(w.students.map((x) => [x.id, x.roll])).toEqual([
        [s.a[0], 1],
        [s.a[1], 2],
        [s.a[2], 3],
      ]);
      const first = w.students[0]!;
      expect(first.lessons.map((l) => l.kind).sort()).toEqual(['AMUKHTA', 'SABAQ', 'SABQI']);
      expect(first.lessons.find((l) => l.kind === 'SABAQ')).toMatchObject({ lokma: 5 });
      expect(w.students[1]!.tilawat.map((t) => t.date)).toContain(today);
      expect(w.students[1]!.shabina).toBeNull();
      expect(w.print.institute.name).toBe('নূর মাদ্রাসা');
      expect(w.print.ustad).toMatchObject({ name: 'Ustad TEACHER' });
      // Any day of the week gives the same week.
      expect((await week(w.weekEnd)).weekStart).toBe(w.weekStart);
    });

    it('a week to come can be read (a blank sheet) but not written', async () => {
      const next = await week(addDays(hifzWeekStart(today), 7));
      expect(next).toMatchObject({ canWrite: false, blockedReason: 'FUTURE_DATE' });
      const res = await putShabina(
        s.teacher,
        shabina({ weekStart: addDays(hifzWeekStart(today), 7) }),
      ).expect(422);
      expect(res.body.code).toBe('FUTURE_DATE');
    });

    it('saves a shabina, answers a retry, refuses a stale version, and shows it on the week', async () => {
      const body = shabina();
      const first = (await putShabina(s.teacher, body).expect(200)).body as HifzShabinaResponse;
      expect(first).toMatchObject({ replayed: false });
      expect(first.shabina).toMatchObject({
        weekStart: hifzWeekStart(today),
        parasSet: 3,
        parasRecited: 2,
        lokma: 4,
        mistakes: 6,
        remark: 'মাশাআল্লাহ',
        version: 1,
      });
      const retry = (await putShabina(s.teacher, body).expect(200)).body as HifzShabinaResponse;
      expect(retry).toMatchObject({ replayed: true, shabina: first.shabina });
      expect(await audits(first.shabina.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_shabina', action: 'CREATE' }),
      ]);
      const second = await putShabina(s.admin, shabina({ parasRecited: 3 })).expect(409);
      expect(second.body.code).toBe('VERSION_CONFLICT');
      expect(second.body.shabina).toMatchObject({ version: 1, parasRecited: 2 });
      const changed = (
        await putShabina(s.teacher, shabina({ parasRecited: 3, baseVersion: 1 })).expect(200)
      ).body as HifzShabinaResponse;
      expect(changed.shabina).toMatchObject({ version: 2, parasRecited: 3 });
      expect((await audits(first.shabina.id)).at(-1)!.oldValues).toEqual({ parasRecited: 2 });
      const w = await week();
      expect(w.students[1]!.shabina).toMatchObject({ id: first.shabina.id, parasRecited: 3 });
    });

    it('two first saves at once: one saved, the other 409; the same save twice: both answered (never a 500)', async () => {
      const results = await Promise.all(
        [s.teacher, s.admin].map((token, i) =>
          putShabina(token, shabina({ studentId: s.a[0]!, parasRecited: 1 + i })),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const won = results.find((r) => r.status === 200)!.body as HifzShabinaResponse;
      const lost = results.find((r) => r.status === 409)!;
      expect(lost.body.code).toBe('VERSION_CONFLICT');
      expect(lost.body.shabina).toMatchObject({ id: won.shabina.id, version: 1 });
      // A retry racing its own first try (one submission sent twice): one week, one replayed.
      const body = shabina({ studentId: s.a[0]!, weekStart: addDays(hifzWeekStart(today), -7) });
      const twice = await Promise.all([putShabina(s.admin, body), putShabina(s.admin, body)]);
      expect(twice.map((r) => r.status)).toEqual([200, 200]);
      const answers = twice.map((r) => r.body as HifzShabinaResponse);
      expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
      expect(answers[0]!.shabina).toEqual(answers[1]!.shabina);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.hifzShabinaWeek.findMany({ where: { studentId: s.a[0]! } }),
      );
      expect(rows).toHaveLength(2);
      expect(await audits(answers[0]!.shabina.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_shabina', action: 'CREATE' }),
      ]);
    });

    it('refuses a week that does not start on Saturday and recited more than set (400)', async () => {
      const notSaturday = addDays(hifzWeekStart(today), 1);
      await putShabina(s.teacher, shabina({ weekStart: notSaturday })).expect(400);
      await putShabina(s.teacher, shabina({ parasSet: 2, parasRecited: 3 })).expect(400);
      await putShabina(s.teacher, shabina({ parasSet: 31 })).expect(400);
      await putShabina(s.teacher, shabina({ lokma: 1000 })).expect(400);
    });

    it('an old week: the ustad 403, an admin a late edit (audited)', async () => {
      const old = addDays(hifzWeekStart(today), -21);
      expect(await week(old)).toMatchObject({
        canWrite: false,
        blockedReason: 'EDIT_WINDOW_CLOSED',
      });
      expect((await week(old, s.admin)).canWrite).toBe(true);
      const closed = await putShabina(s.teacher, shabina({ weekStart: old })).expect(403);
      expect(closed.body.code).toBe('EDIT_WINDOW_CLOSED');
      const late = (await putShabina(s.admin, shabina({ weekStart: old })).expect(200))
        .body as HifzShabinaResponse;
      expect((await audits(late.shabina.id))[0]!.newValues).toMatchObject({ lateEdit: true });
    });

    it("another ustad 403; another halaqa's student 422; a week outside the year 422", async () => {
      await http(h).get(`/hifz/halaqas/${s.halaqaA}/week`).set(bearer(s.otherTeacher)).expect(403);
      expect((await putShabina(s.otherTeacher, shabina()).expect(403)).body.code).toBe(
        'NOT_ASSIGNED',
      );
      expect(
        (await putShabina(s.teacher, shabina({ studentId: s.b[0]! })).expect(422)).body.code,
      ).toBe('NOT_IN_HALAQA');
      const before = await http(h)
        .get(`/hifz/halaqas/${s.halaqaA}/week`)
        .query({ weekOf: addDays(today, -200) })
        .set(bearer(s.teacher))
        .expect(422);
      expect(before.body.code).toBe('OUTSIDE_YEAR');
      // halaqa B's ustad reads B's week.
      const b = await week(undefined, s.otherTeacher, s.halaqaB);
      expect(b.students.map((x) => x.id)).toEqual([s.b[0]]);
    });

    it('a student who left in the week stays on it with the day he left (for the day sheet), not on the next', async () => {
      const ws = hifzWeekStart(today);
      const leftOn = addDays(ws, 1); // the Sunday
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({
          where: { id: s.b[0]! },
          data: { status: 'TRANSFERRED', leftOn: dateToDb(leftOn) },
        }),
      );
      const b = await week(ws, s.otherTeacher, s.halaqaB);
      expect(b.students.map((x) => [x.id, x.leftOn])).toEqual([[s.b[0], leftOn]]);
      expect((await week()).students.every((x) => x.leftOn === null)).toBe(true);
      const next = await week(addDays(ws, 7), s.otherTeacher, s.halaqaB);
      expect(next.students).toEqual([]);
    });
  });

  describe('the monthly report (HR-7, HR-8)', () => {
    // Last month, entered late by the admin: a[2]'s lessons, tilawat, shabina and attendance.
    const P = () => addMonths(today.slice(0, 7), -1);
    const d = (n: number) => `${P()}-${String(n).padStart(2, '0')}`;
    const firstFriday = () => {
      let x = d(1);
      while (isoWeekday(x) !== 5) x = addDays(x, 1);
      return x;
    };
    let weekA: string; // its Friday is in the month
    let weekB: string; // the week before: its Friday is in the month before
    let weekC: string; // the week after: in the month, no shabina held

    beforeAll(async () => {
      weekA = hifzWeekStart(firstFriday());
      weekB = addDays(weekA, -7);
      weekC = addDays(weekA, 7);
      const student = s.a[2]!;
      const at = (date: string, over: Partial<HifzLessonInput>) =>
        putLesson(s.admin, lesson({ studentId: student, date, ...over })).expect(200);
      await at(d(3), { paraFrom: 1, pageFrom: 1, paraTo: 1, pageTo: 2, mistakes: 1, lokma: 2 });
      await at(d(3), {
        kind: 'SABQI',
        paraFrom: 1,
        pageFrom: 1,
        paraTo: 1,
        pageTo: 2,
        quality: 'FAIR',
        mistakes: 2,
        stumbles: 1,
      });
      await at(d(4), {
        paraFrom: 1,
        pageFrom: 3,
        paraTo: 1,
        pageTo: 4,
        quality: 'WEAK',
        mistakes: 3,
        stumbles: 2,
        lokma: 4,
      });
      await at(d(4), {
        kind: 'AMUKHTA',
        paraFrom: 30,
        pageFrom: null,
        paraTo: 30,
        pageTo: null,
        lokma: 0,
      });
      await at(d(10), {
        paraFrom: 1,
        pageFrom: 19,
        paraTo: 1,
        pageTo: 20,
        completesPara: true,
        lokma: 1,
      });
      const voided = (
        await at(d(12), { paraFrom: 2, pageFrom: 1, paraTo: 2, pageTo: 1, mistakes: 5, lokma: 5 })
      ).body as HifzLessonResponse;
      await http(h)
        .post(`/hifz/lessons/${voided.lesson.id}/void`)
        .set(bearer(s.admin))
        .send({ reason: 'ভুল ছাত্রের নামে' })
        .expect(200);
      await putTilawat(
        s.admin,
        tilawat({
          studentId: student,
          date: d(3),
          paraFrom: 5,
          pageFrom: 1,
          paraTo: 5,
          pageTo: 10,
          remark: 'ভালো',
        }),
      ).expect(200);
      await putTilawat(
        s.admin,
        tilawat({
          studentId: student,
          date: d(5),
          paraFrom: null,
          pageFrom: null,
          paraTo: null,
          pageTo: null,
          remark: 'মনোযোগী',
        }),
      ).expect(200);
      const week = (weekStart: string, over: Partial<HifzShabinaInput>) =>
        putShabina(s.admin, shabina({ studentId: student, weekStart, ...over })).expect(200);
      await week(weekA, {});
      await week(weekB, { parasSet: 5, parasRecited: 5, lokma: 1, mistakes: 1, remark: null });
      await week(weekC, { parasSet: 0, parasRecited: 0, lokma: 0, mistakes: 0, remark: null });
      // The attendance register: present, late, absent.
      await withTenant(h.prisma, s.tenantId, async (tx) => {
        const ustad = await tx.sectionTeacher.findFirstOrThrow({
          where: { sectionId: s.halaqaA, isClassTeacher: true },
        });
        for (const [n, status] of [
          [3, 'PRESENT'],
          [4, 'LATE'],
          [5, 'ABSENT'],
        ] as const) {
          const session = await tx.attendanceSession.create({
            data: {
              tenantId: s.tenantId,
              sectionId: s.halaqaA,
              date: dateToDb(d(n)),
              takenById: ustad.userId,
              updatedById: ustad.userId,
              submittedAt: new Date(),
              lastSubmissionId: randomUUID(),
            },
          });
          await tx.attendanceRecord.create({
            data: { tenantId: s.tenantId, sessionId: session.id, studentId: student, status },
          });
        }
      });
    });

    it('adds up the month as counted by hand', async () => {
      const r = (await month(s.a[2]!, P(), s.teacher).expect(200)).body as HifzMonthReport;
      expect(r.month).toBe(P());
      expect(r.student).toMatchObject({ id: s.a[2], roll: 3 });
      expect(r.section?.id).toBe(s.halaqaA);
      expect(r.summary).toMatchObject({
        daysPresent: 2,
        attendance: { present: 1, late: 1, absent: 1, leave: 0 },
        sabaqDays: 3,
        lessonDays: 3,
        tilawatDays: 1,
        total: { lessons: 5, mistakes: 6, stumbles: 3, lokma: 7, lokmaNotRecorded: 1 },
        byKind: {
          SABAQ: { lessons: 3, mistakes: 4, stumbles: 2, lokma: 7, lokmaNotRecorded: 0 },
          SABQI: { lessons: 1, mistakes: 2, stumbles: 1, lokma: 0, lokmaNotRecorded: 1 },
          AMUKHTA: { lessons: 1, mistakes: 0, stumbles: 0, lokma: 0, lokmaNotRecorded: 0 },
        },
        sabaqPages: 6,
        qualities: { GOOD: 3, FAIR: 1, WEAK: 1, REPEAT: 0 },
        lastSabaq: { date: d(10), paraFrom: 1, pageFrom: 19, paraTo: 1, pageTo: 20 },
        shabina: { weeks: 1, parasSet: 3, parasRecited: 2, lokma: 4, mistakes: 6 },
      });
      expect(r.days.map((x) => x.date)).toEqual([d(3), d(4), d(5), d(10)]);
      expect(r.days[0]!.lessons.SABAQ).toMatchObject({ lokma: 2 });
      expect(r.days[0]!.lessons.SABQI).toMatchObject({ lokma: null });
      expect(r.days[2]!.tilawat).toMatchObject({ paraFrom: null, remark: 'মনোযোগী' });
      expect(r.shabina.map((w) => w.weekStart)).toEqual([weekA, weekC]);
      expect(r.memorized).toEqual({ now: 1, inMonth: 1 });
      expect(r.print.institute.name).toBe('নূর মাদ্রাসা');
      expect(r.print.ustad).toMatchObject({ name: 'Ustad TEACHER' });
      expect(r.firstMonth).toBe(addMonths(today.slice(0, 7), -3));
    });

    it('this month by default; a coming month reads empty; outside the year 422', async () => {
      const now = (await month(s.a[2]!, undefined, s.admin).expect(200)).body as HifzMonthReport;
      expect(now.month).toBe(today.slice(0, 7));
      expect(now.summary.total.lessons).toBe(0);
      expect(now.memorized).toEqual({ now: 1, inMonth: 0 });
      const next = (await month(s.a[2]!, addMonths(today.slice(0, 7), 1), s.admin).expect(200))
        .body as HifzMonthReport;
      expect(next.days).toEqual([]);
      const out = await month(s.a[2]!, addMonths(today.slice(0, 7), -4), s.admin).expect(422);
      expect(out.body.code).toBe('OUTSIDE_YEAR');
      await month(s.a[2]!, '2026-13', s.admin).expect(400);
    });

    it("another halaqa's ustad 403, a guardian 403 on the staff route, an unknown student 404", async () => {
      expect((await month(s.a[2]!, P(), s.otherTeacher).expect(403)).body.code).toBe(
        'NOT_ASSIGNED',
      );
      await month(s.a[2]!, P(), s.guardian).expect(403);
      await month(randomUUID(), P(), s.admin).expect(404);
    });

    it('days present is null while ATTENDANCE is off', async () => {
      const plain = await hifzSchool(h, { modules: ['HIFZ'] });
      const r = (await month(plain.a[0]!, undefined, plain.admin).expect(200))
        .body as HifzMonthReport;
      expect(r.summary).toMatchObject({ daysPresent: null, attendance: null });
    });
  });

  describe('the guardian view (HR-10, HR-12)', () => {
    const child = (id: string, path = '') =>
      http(h).get(`/me/children/${id}/hifz${path}`).set(bearer(s.guardian));

    it("is on by default: a guardian reads their own child's month, never another's", async () => {
      const settings = (await http(h).get('/hifz/settings').set(bearer(s.admin)).expect(200))
        .body as HifzSettings;
      expect(settings).toEqual({ guardianView: true });
      const r = (await child(s.a[0]!, '/month').expect(200)).body as HifzMonthReport;
      expect(r.student.id).toBe(s.a[0]);
      expect(r.summary.byKind.SABAQ.lokma).toBe(5);
      await child(s.a[1]!, '/month').expect(404);
      await child(randomUUID(), '/month').expect(404);
      await child(s.a[0]!).expect(200);
    });

    it('only OWNER/ADMIN read or switch it', async () => {
      await http(h).get('/hifz/settings').set(bearer(s.teacher)).expect(403);
      await http(h)
        .put('/hifz/settings')
        .set(bearer(s.teacher))
        .send({ guardianView: false })
        .expect(403);
      await http(h)
        .put('/hifz/settings')
        .set(bearer(s.guardian))
        .send({ guardianView: false })
        .expect(403);
      await http(h).put('/hifz/settings').set(bearer(s.admin)).send({}).expect(400);
    });

    it('off: every guardian Hifz route answers 403 whatever the child; staff are unaffected', async () => {
      const off = (
        await http(h)
          .put('/hifz/settings')
          .set(bearer(s.admin))
          .send({ guardianView: false })
          .expect(200)
      ).body as HifzSettings;
      expect(off).toEqual({ guardianView: false });
      const row = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.hifzSettings.findFirstOrThrow(),
      );
      expect(await audits(row.id)).toEqual([
        expect.objectContaining({ entity: 'hifz_settings', action: 'CREATE' }),
      ]);
      for (const res of [
        await child(s.a[0]!),
        await child(s.a[0]!, '/month'),
        await child(s.a[1]!),
        await child(randomUUID(), '/month'),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('HIFZ_GUARDIAN_VIEW_OFF');
      }
      await month(s.a[0]!, undefined, s.teacher).expect(200);
      await http(h).get(`/hifz/students/${s.a[0]}`).set(bearer(s.teacher)).expect(200);
      // Switched back on (audited), the guardian reads again.
      await http(h)
        .put('/hifz/settings')
        .set(bearer(s.admin))
        .send({ guardianView: true })
        .expect(200);
      const trail = await audits(row.id);
      expect(trail.at(-1)).toMatchObject({ action: 'UPDATE' });
      expect(trail.at(-1)!.oldValues).toEqual({ guardianView: false });
      // The same value again changes and audits nothing.
      await http(h)
        .put('/hifz/settings')
        .set(bearer(s.admin))
        .send({ guardianView: true })
        .expect(200);
      expect(await audits(row.id)).toHaveLength(2);
      await child(s.a[0]!).expect(200);
      await child(s.a[0]!, '/month').expect(200);
    });
  });

  describe('another institute', () => {
    it("sees none of this institute's halaqas, students or records (404)", async () => {
      const other = await hifzSchool(h);
      await http(h).get(`/hifz/halaqas/${s.halaqaA}/week`).set(bearer(other.admin)).expect(404);
      await month(s.a[2]!, undefined, other.admin).expect(404);
      await putTilawat(other.admin, tilawat()).expect(404);
      await putShabina(other.admin, shabina()).expect(404);
      await http(h)
        .get(`/me/children/${s.a[0]}/hifz/month`)
        .set(bearer(other.guardian))
        .expect(404);
      // Its own settings are its own: still on.
      const mine = (await http(h).get('/hifz/settings').set(bearer(other.admin)).expect(200))
        .body as HifzSettings;
      expect(mine.guardianView).toBe(true);
    });
  });
});
