import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type ChildLessonEval,
  type LessonEvalBooksResponse,
  type LessonEvalEntryInput,
  type LessonEvalEntryResponse,
  type LessonEvalSectionsResponse,
  type LessonEvalSheet,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { lessonEvalSchool, type LessonEvalSchool } from './support/lesson-eval.js';

// Daily lesson evaluation (build program item 2, docs/lesson-evaluation.md): who may mark (the
// section's teachers, the subject's teachers of that section, OWNER/ADMIN), never a future date,
// the teachers' 7-day window, one row per student, subject (or book) and day, idempotent saves
// with conflicts (never a 500), clears, books, the guardian's own child only, the module switch.

describe('lesson evaluation', () => {
  let h: Harness;
  let s: LessonEvalSchool;
  let today: string;
  let month: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await lessonEvalSchool(h);
    today = testToday(h);
    month = today.slice(0, 7);
  });

  afterAll(async () => {
    await h.close();
  });

  const entry = (over: Partial<LessonEvalEntryInput> = {}): LessonEvalEntryInput => ({
    sectionId: s.sectionA,
    subjectId: s.sarf,
    bookId: null,
    studentId: s.a[0]!,
    date: today,
    mark: 'GOOD',
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const put = (token: string, body: LessonEvalEntryInput) =>
    http(h).put('/lesson-eval/entries').set(bearer(token)).send(body);
  const sheet = (token: string, q: Record<string, string>) =>
    http(h)
      .get(`/lesson-eval/sheet?${new URLSearchParams({ month, ...q })}`)
      .set(bearer(token));
  const rows = (studentId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.lessonEvaluation.findMany({ where: { studentId }, orderBy: { createdAt: 'asc' } }),
    );
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );

  describe('sections and sheets', () => {
    it('a section teacher gets every subject; a subject teacher theirs; an admin all', async () => {
      const mine = (
        await http(h).get('/lesson-eval/sections').set(bearer(s.classTeacher)).expect(200)
      ).body as LessonEvalSectionsResponse;
      expect(mine.today).toBe(today);
      expect(mine.sections.map((x) => x.section.id)).toEqual([s.sectionA]);
      const subjects = mine.sections[0]!.subjects;
      expect(subjects.map((x) => x.id)).toEqual(expect.arrayContaining([s.sarf, s.urdu, s.farsi]));
      expect(subjects.find((x) => x.id === s.urdu)!.books.map((b) => b.id)).toEqual(s.urduBooks);

      const urdu = (
        await http(h).get('/lesson-eval/sections').set(bearer(s.urduTeacher)).expect(200)
      ).body as LessonEvalSectionsResponse;
      expect(urdu.sections.map((x) => [x.section.id, x.subjects.map((y) => y.id)])).toEqual([
        [s.sectionA, [s.urdu]],
      ]);

      const all = (await http(h).get('/lesson-eval/sections').set(bearer(s.admin)).expect(200))
        .body as LessonEvalSectionsResponse;
      expect(all.sections.map((x) => x.section.id)).toEqual(
        expect.arrayContaining([s.sectionA, s.sectionB, s.class1]),
      );
    });

    it('the sheet: students by roll, the writable days, nothing marked yet', async () => {
      const res = (
        await sheet(s.classTeacher, { sectionId: s.sectionA, subjectId: s.sarf }).expect(200)
      ).body as LessonEvalSheet;
      expect(res).toMatchObject({ today, month, book: null, entries: [] });
      expect(res.students.map((x) => [x.id, x.roll])).toEqual([
        [s.a[0], 1],
        [s.a[1], 2],
        [s.a[2], 3],
      ]);
      expect(res.writable).toEqual({ from: addDays(today, -7), to: today });
      expect(res.dates[0]).toBe(`${month}-01`);
      expect(res.classTeacher?.name).toBe('Ustad Sarf');
      expect(res.institute.name).toBe('নূর মাদ্রাসা');
      const admin = (await sheet(s.admin, { sectionId: s.sectionA, subjectId: s.sarf }).expect(200))
        .body as LessonEvalSheet;
      expect(admin.writable).toEqual({ from: s.yearStart, to: today });
    });

    it('a subject with books is marked per book; one without books takes none', async () => {
      const noBook = await sheet(s.classTeacher, { sectionId: s.sectionA, subjectId: s.urdu });
      expect(noBook.status).toBe(422);
      expect(noBook.body.code).toBe('BOOK_REQUIRED');
      const extra = await sheet(s.classTeacher, {
        sectionId: s.sectionA,
        subjectId: s.sarf,
        bookId: s.urduBooks[0]!,
      });
      expect(extra.status).toBe(404);
      const book = (
        await sheet(s.classTeacher, {
          sectionId: s.sectionA,
          subjectId: s.urdu,
          bookId: s.urduBooks[1]!,
        }).expect(200)
      ).body as LessonEvalSheet;
      expect(book.book?.id).toBe(s.urduBooks[1]);
    });

    it("another section's teacher and another subject's teacher get 403", async () => {
      const other = await sheet(s.otherTeacher, { sectionId: s.sectionA, subjectId: s.sarf });
      expect(other.status).toBe(403);
      expect(other.body.code).toBe('NOT_ASSIGNED');
      const subject = await sheet(s.urduTeacher, { sectionId: s.sectionA, subjectId: s.sarf });
      expect(subject.status).toBe(403);
      expect((await put(s.otherTeacher, entry()).expect(403)).body.code).toBe('NOT_ASSIGNED');
      expect((await put(s.urduTeacher, entry()).expect(403)).body.code).toBe('NOT_ASSIGNED');
    });

    it('a subject of another class is 404; a student of another section 422', async () => {
      expect((await put(s.admin, entry({ subjectId: s.class1Subject }))).status).toBe(404);
      const res = await put(s.classTeacher, entry({ studentId: s.b[0]! })).expect(422);
      expect(res.body.code).toBe('NOT_IN_SECTION');
    });
  });

  describe('saving a mark', () => {
    it('saves, answers a retry from the row, keeps one row, audits the create', async () => {
      const body = entry({ studentId: s.a[1]! });
      const first = (await put(s.classTeacher, body).expect(200)).body as LessonEvalEntryResponse;
      expect(first).toMatchObject({ replayed: false, today });
      expect(first.entry).toMatchObject({ mark: 'GOOD', version: 1, date: today });
      expect(first.entry!.savedBy.name).toBe('Ustad Sarf');
      const retry = (await put(s.classTeacher, body).expect(200)).body as LessonEvalEntryResponse;
      expect(retry.replayed).toBe(true);
      expect(retry.entry).toEqual(first.entry);
      expect(await rows(s.a[1]!)).toHaveLength(1);
      expect(await audits(first.entry!.id)).toEqual([
        expect.objectContaining({ entity: 'lesson_evaluation', action: 'CREATE' }),
      ]);
    });

    it('a change names its version; a stale one gets 409 with the saved mark', async () => {
      const date = addDays(today, -1);
      const first = (await put(s.classTeacher, entry({ date })).expect(200))
        .body as LessonEvalEntryResponse;
      const changed = (
        await put(s.admin, entry({ date, mark: 'WEAK', baseVersion: 1 })).expect(200)
      ).body as LessonEvalEntryResponse;
      expect(changed.entry).toMatchObject({ id: first.entry!.id, mark: 'WEAK', version: 2 });
      const stale = await put(s.classTeacher, entry({ date, mark: 'AVERAGE', baseVersion: 1 }));
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('VERSION_CONFLICT');
      expect(stale.body.entry).toMatchObject({ mark: 'WEAK', version: 2 });
      // A second "first" save of a day already marked: a conflict too.
      const again = await put(s.classTeacher, entry({ date, mark: 'AVERAGE' }));
      expect(again.status).toBe(409);
      const log = await audits(first.entry!.id);
      expect(log.map((l) => l.action)).toEqual(['CREATE', 'UPDATE']);
      expect(log[1]!.oldValues).toMatchObject({ mark: 'GOOD' });
      expect(log[1]!.newValues).toMatchObject({ mark: 'WEAK' });
    });

    it('a clear keeps the row (mark null) and its version; marking again goes on from it', async () => {
      const date = addDays(today, -2);
      await put(s.classTeacher, entry({ date })).expect(200);
      const cleared = (
        await put(s.classTeacher, entry({ date, mark: null, baseVersion: 1 })).expect(200)
      ).body as LessonEvalEntryResponse;
      expect(cleared.entry).toMatchObject({ mark: null, version: 2 });
      const log = await audits(cleared.entry!.id);
      expect(log.at(-1)).toMatchObject({ action: 'UPDATE', newValues: { mark: null } });
      const again = (
        await put(s.classTeacher, entry({ date, mark: 'ABSENT', baseVersion: 2 })).expect(200)
      ).body as LessonEvalEntryResponse;
      expect(again.entry).toMatchObject({ mark: 'ABSENT', version: 3 });
      // A clear of a day never marked is nothing to save, and saves nothing.
      const before = (await rows(s.a[2]!)).length;
      const nothing = await put(
        s.classTeacher,
        entry({ date: addDays(today, -3), mark: null, studentId: s.a[2]! }),
      ).expect(200);
      expect(nothing.body.entry).toBeNull();
      expect(await rows(s.a[2]!)).toHaveLength(before);
    });

    it('two first saves at once: one is saved, the other is a conflict (never a 500)', async () => {
      const date = addDays(today, -4);
      const results = await Promise.all([
        put(s.classTeacher, entry({ date, studentId: s.a[2]! })),
        put(s.admin, entry({ date, studentId: s.a[2]!, mark: 'WEAK' })),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const live = (await rows(s.a[2]!)).filter((r) => r.evalDate.toISOString().startsWith(date));
      expect(live).toHaveLength(1);
    });
  });

  describe('the days', () => {
    it('never a future date (422), for anyone', async () => {
      const future = entry({ date: addDays(today, 1) });
      expect((await put(s.classTeacher, future).expect(422)).body.code).toBe('FUTURE_DATE');
      expect((await put(s.admin, future).expect(422)).body.code).toBe('FUTURE_DATE');
    });

    it('teachers within 7 days; an admin any day of the year, audited as a late edit', async () => {
      await put(s.classTeacher, entry({ date: addDays(today, -7), studentId: s.a[2]! })).expect(
        200,
      );
      const late = await put(s.classTeacher, entry({ date: addDays(today, -8) })).expect(403);
      expect(late.body.code).toBe('EDIT_WINDOW_CLOSED');
      const admin = (await put(s.admin, entry({ date: addDays(today, -8) })).expect(200))
        .body as LessonEvalEntryResponse;
      expect((await audits(admin.entry!.id))[0]!.newValues).toMatchObject({ lateEdit: true });
      const before = await put(s.admin, entry({ date: addDays(s.yearStart, -1) })).expect(422);
      expect(before.body.code).toBe('OUTSIDE_YEAR');
    });
  });

  describe('books', () => {
    it('a subject teacher marks their book; an inactive book is read only', async () => {
      const ok = await put(
        s.urduTeacher,
        entry({ subjectId: s.urdu, bookId: s.urduBooks[0]! }),
      ).expect(200);
      expect(ok.body.entry.mark).toBe('GOOD');
      // No book for a subject with books; a book of another subject.
      expect((await put(s.urduTeacher, entry({ subjectId: s.urdu })).expect(422)).body.code).toBe(
        'BOOK_REQUIRED',
      );
      expect((await put(s.admin, entry({ bookId: s.urduBooks[0]! }))).status).toBe(404);

      await http(h)
        .patch(`/lesson-eval/books/${s.urduBooks[1]}`)
        .set(bearer(s.admin))
        .send({ isActive: false })
        .expect(200);
      const closed = await put(
        s.urduTeacher,
        entry({ subjectId: s.urdu, bookId: s.urduBooks[1]! }),
      ).expect(422);
      expect(closed.body.code).toBe('BOOK_INACTIVE');
      const view = (
        await sheet(s.urduTeacher, {
          sectionId: s.sectionA,
          subjectId: s.urdu,
          bookId: s.urduBooks[1]!,
        }).expect(200)
      ).body as LessonEvalSheet;
      expect(view.writable).toBeNull();
      // The pickers offer active books only.
      const sections = (
        await http(h).get('/lesson-eval/sections').set(bearer(s.urduTeacher)).expect(200)
      ).body as LessonEvalSectionsResponse;
      expect(sections.sections[0]!.subjects[0]!.books.map((b) => b.id)).toEqual([s.urduBooks[0]]);
    });

    it('OWNER/ADMIN add and edit books (unique per subject, audited); teachers may not', async () => {
      const created = await http(h)
        .post('/lesson-eval/books')
        .set(bearer(s.admin))
        .send({ subjectId: s.farsi, nameBn: ' তালীমুল ফার্সী ', nameAr: 'تعليم الفارسي' })
        .expect(201);
      expect(created.body).toMatchObject({
        subjectId: s.farsi,
        nameBn: 'তালীমুল ফার্সী',
        nameEn: null,
        nameAr: 'تعليم الفارسي',
        isActive: true,
      });
      const dup = await http(h)
        .post('/lesson-eval/books')
        .set(bearer(s.admin))
        .send({ subjectId: s.farsi, nameBn: 'তালীমুল ফার্সী' });
      expect(dup.status).toBe(409);
      await http(h)
        .patch(`/lesson-eval/books/${created.body.id}`)
        .set(bearer(s.admin))
        .send({ nameEn: 'Talimul Farsi', sortOrder: 3 })
        .expect(200);
      expect((await audits(created.body.id)).map((a) => [a.entity, a.action])).toEqual([
        ['subject_book', 'CREATE'],
        ['subject_book', 'UPDATE'],
      ]);
      await http(h)
        .post('/lesson-eval/books')
        .set(bearer(s.classTeacher))
        .send({ subjectId: s.farsi, nameBn: 'x' })
        .expect(403);
      const list = (
        await http(h)
          .get(`/lesson-eval/books?classLevelId=${s.mizanClassId}`)
          .set(bearer(s.admin))
          .expect(200)
      ).body as LessonEvalBooksResponse;
      const farsi = list.subjects.find((x) => x.id === s.farsi)!;
      expect(farsi.books).toEqual([
        expect.objectContaining({ nameEn: 'Talimul Farsi', sortOrder: 3 }),
      ]);
      // An inactive book is still listed in setup.
      expect(list.subjects.find((x) => x.id === s.urdu)!.books).toHaveLength(2);
    });
  });

  describe('totals and the guardian', () => {
    it("the sheet carries the month's marks and each student's year totals", async () => {
      await put(s.admin, entry({ mark: 'AVERAGE' })).expect(200);
      const res = (await sheet(s.admin, { sectionId: s.sectionA, subjectId: s.sarf }).expect(200))
        .body as LessonEvalSheet;
      const first = res.entries.filter((e) => e.studentId === s.a[0]);
      expect(first.length).toBeGreaterThan(0);
      expect(first.find((e) => e.date === today)?.mark).toBe('AVERAGE');
      // The year has the month's marks and any before it.
      expect(res.yearTotals[s.a[0]!]!.marked).toBeGreaterThanOrEqual(
        first.filter((e) => e.mark).length,
      );
      expect(res.yearTotals[s.a[0]!]!.AVERAGE).toBeGreaterThanOrEqual(1);
    });

    it("a guardian reads their own child's month and year, and nobody else's", async () => {
      const res = (
        await http(h)
          .get(`/me/children/${s.a[0]}/lesson-eval?month=${month}`)
          .set(bearer(s.guardian))
          .expect(200)
      ).body as ChildLessonEval;
      expect(res.section?.id).toBe(s.sectionA);
      const sarf = res.subjects.find((x) => x.subject.id === s.sarf && x.book === null)!;
      expect(sarf.marks.length).toBeGreaterThan(0);
      expect(sarf.month.marked).toBe(sarf.marks.length);
      expect(res.subjects.some((x) => x.book?.id === s.urduBooks[0])).toBe(true);
      await http(h).get(`/me/children/${s.a[1]}/lesson-eval`).set(bearer(s.guardian)).expect(404);
      await http(h)
        .get(`/me/children/${s.a[0]}/lesson-eval`)
        .set(bearer(s.classTeacher))
        .expect(403);
    });
  });

  describe('the LESSON_EVAL module', () => {
    it('an institute without it gets 403 on every route', async () => {
      const off = await lessonEvalSchool(h, { modules: [] });
      await http(h).get('/lesson-eval/sections').set(bearer(off.admin)).expect(403);
      await http(h)
        .put('/lesson-eval/entries')
        .set(bearer(off.admin))
        .send(entry({ sectionId: off.sectionA, subjectId: off.sarf, studentId: off.a[0]! }))
        .expect(403);
      await http(h)
        .get(`/me/children/${off.a[0]}/lesson-eval`)
        .set(bearer(off.guardian))
        .expect(403);
    });
  });
});
