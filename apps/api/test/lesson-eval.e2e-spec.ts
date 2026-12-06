import { randomUUID } from 'node:crypto';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  addDays,
  addMonths,
  dateToDb,
  type ChildLessonEval,
  type LessonEvalBooksResponse,
  type LessonEvalEntryInput,
  type LessonEvalEntryResponse,
  type LessonEvalSectionsResponse,
  type LessonEvalSheet,
  type PlatformInstituteDetail,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { lessonEvalSchool, type LessonEvalSchool } from './support/lesson-eval.js';
import { platform, platformAdminCookie } from './support/platform.js';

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
  const sections = async (token: string) =>
    (await http(h).get('/lesson-eval/sections').set(bearer(token)).expect(200))
      .body as LessonEvalSectionsResponse;
  /** The transaction's id as pg_locks shows it (32 bits). */
  const xidOf = async (tx: TenantTx) =>
    (await tx.$queryRaw<{ xid: string }[]>`SELECT (txid_current() % 4294967296)::text AS xid`)[0]!
      .xid;
  /** Waits until another transaction waits for this one (its insert of the same day). */
  const waitedOn = (tx: TenantTx, xid: string) =>
    vi.waitFor(
      async () => {
        const [w] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
           WHERE NOT granted AND locktype = 'transactionid' AND transactionid::text = ${xid}`;
        if (w!.n < 1) throw new Error('nobody waits yet');
      },
      { timeout: 15_000, interval: 25 },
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

    it('a subject with books is marked per book: its no-book sheet is read only', async () => {
      const noBook = (
        await sheet(s.classTeacher, { sectionId: s.sectionA, subjectId: s.urdu }).expect(200)
      ).body as LessonEvalSheet;
      expect(noBook).toMatchObject({ book: null, readOnly: 'BOOK_REQUIRED', writable: null });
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
      expect(book.readOnly).toBeNull();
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

    it('two first saves sent together: one row, the other answered 409 (never a 500)', async () => {
      // Whichever path the second takes (the row lock, or the insert): the outcome only.
      const date = addDays(today, -4);
      const results = await Promise.all([
        put(s.classTeacher, entry({ date, studentId: s.a[2]! })),
        put(s.admin, entry({ date, studentId: s.a[2]!, mark: 'WEAK' })),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const live = (await rows(s.a[2]!)).filter((r) => r.evalDate.toISOString().startsWith(date));
      expect(live).toHaveLength(1);
    });

    // A first save whose day another transaction is inserting (not committed, so the row lock
    // finds nothing): its insert waits for that transaction, then ON CONFLICT DO NOTHING keeps
    // the request's transaction usable and it answers from the row the other one saved.
    const insertMeanwhile = async (
      date: string,
      lastSubmissionId: string,
      body: LessonEvalEntryInput,
    ) => {
      let answer: Promise<{ status: number; body: Record<string, unknown> }> | undefined;
      await withTenant(
        h.prisma,
        s.tenantId,
        async (tx) => {
          const xid = await xidOf(tx);
          await tx.lessonEvaluation.create({
            data: {
              tenantId: s.tenantId,
              studentId: s.a[1]!,
              sectionId: s.sectionA,
              classLevelId: s.mizanClassId,
              subjectId: s.sarf,
              evalDate: dateToDb(date),
              mark: 'WEAK',
              lastSubmissionId,
              updatedById: s.adminUserId,
            },
          });
          answer = put(s.classTeacher, body).then((r) => r);
          await waitedOn(tx, xid);
        },
        { timeout: 30_000 },
      );
      return answer!;
    };

    it('a first save meeting an insert of the same day waits for it, then answers 409 with it', async () => {
      const date = addDays(today, -5);
      const res = await insertMeanwhile(
        date,
        randomUUID(),
        entry({ date, studentId: s.a[1]!, mark: 'GOOD' }),
      );
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'VERSION_CONFLICT', entry: { mark: 'WEAK' } });
      const live = (await rows(s.a[1]!)).filter((r) => r.evalDate.toISOString().startsWith(date));
      expect(live.map((r) => r.mark)).toEqual(['WEAK']);
    });

    it('a retry meeting its own first copy being inserted is answered from that row', async () => {
      const date = addDays(today, -6);
      const submissionId = randomUUID();
      const res = await insertMeanwhile(
        date,
        submissionId,
        entry({ date, studentId: s.a[1]!, mark: 'WEAK', submissionId }),
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ replayed: true, entry: { mark: 'WEAK', submissionId } });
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
      expect(view).toMatchObject({ writable: null, readOnly: 'BOOK_INACTIVE' });
      // The pickers get every book with its state (they offer the active ones).
      const mine = await sections(s.urduTeacher);
      expect(mine.sections[0]!.subjects[0]!.books.map((b) => [b.id, b.isActive])).toEqual([
        [s.urduBooks[0], true],
        [s.urduBooks[1], false],
      ]);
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

  describe('the roster and the sections', () => {
    let groupSubject: string;
    let optional: string;
    let leaver: string;
    const lastMonth = () => addMonths(month, -1);

    beforeAll(async () => {
      await withTenant(h.prisma, s.tenantId, async (tx) => {
        const group = await tx.studyGroup.create({
          data: { tenantId: s.tenantId, code: 'LE_GROUP', nameBn: 'বিভাগ', nameEn: 'Group' },
        });
        const subject = (code: string, extra: { studyGroupId?: string; isOptional?: boolean }) =>
          tx.subject.create({
            data: {
              tenantId: s.tenantId,
              classLevelId: s.mizanClassId,
              code,
              nameBn: code,
              nameEn: code,
              ...extra,
            },
          });
        groupSubject = (await subject('LE_GROUP_KITAB', { studyGroupId: group.id })).id;
        optional = (await subject('LE_OPTIONAL', { isOptional: true })).id;
        // A's roll 2 is in the group; roll 3 chose the optional subject.
        await tx.enrolment.updateMany({
          where: { studentId: s.a[1]!, academicYearId: s.yearId },
          data: { studyGroupId: group.id },
        });
        await tx.studentSubjectChoice.create({
          data: {
            tenantId: s.tenantId,
            academicYearId: s.yearId,
            studentId: s.a[2]!,
            subjectId: optional,
            kind: 'OPTIONAL',
          },
        });
        // Roll 4 left A on the 15th of last month.
        const st = await tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: `L-${randomUUID().slice(0, 8)}`,
            nameEn: 'Leaver',
            status: 'TRANSFERRED',
            leftOn: dateToDb(`${lastMonth()}-15`),
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: s.mizanClassId,
            sectionId: s.sectionA,
            roll: 4,
          },
        });
        leaver = st.id;
      });
    });

    const roster = async (q: Record<string, string>) =>
      (
        (await sheet(s.admin, { sectionId: s.sectionA, ...q }).expect(200)).body as LessonEvalSheet
      ).students.map((x) => x.id);

    it("a study group's subject has its group's students; an optional one those who chose it", async () => {
      expect(await roster({ subjectId: groupSubject })).toEqual([s.a[1]]);
      expect(await roster({ subjectId: optional })).toEqual([s.a[2]]);
      const into = (subjectId: string, studentId: string) =>
        put(s.admin, entry({ subjectId, studentId }));
      expect((await into(groupSubject, s.a[0]!)).body.code).toBe('NOT_IN_SECTION');
      expect((await into(groupSubject, s.a[1]!)).status).toBe(200);
      expect((await into(optional, s.a[1]!)).body.code).toBe('NOT_IN_SECTION');
      expect((await into(optional, s.a[2]!)).status).toBe(200);
    });

    it('a student who left is on the months they were on the register, marked until they left', async () => {
      expect(await roster({ subjectId: s.sarf })).not.toContain(leaver);
      expect(await roster({ subjectId: s.sarf, month: lastMonth() })).toEqual([
        s.a[0],
        s.a[1],
        s.a[2],
        leaver,
      ]);
      const mark = (date: string) => put(s.admin, entry({ studentId: leaver, date }));
      expect((await mark(today)).body.code).toBe('NOT_IN_SECTION');
      expect((await mark(`${lastMonth()}-16`)).body.code).toBe('NOT_IN_SECTION');
      // The day they left is their last day on the register.
      expect((await mark(`${lastMonth()}-15`)).status).toBe(200);
    });

    it("another year's section is refused (422); a deactivated one is read only", async () => {
      const ids = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const old = await tx.academicYear.create({
          data: {
            tenantId: s.tenantId,
            name: 'Last year',
            startDate: dateToDb(`${addMonths(s.yearStart.slice(0, 7), -12)}-01`),
            endDate: dateToDb(addDays(s.yearStart, -1)),
            isCurrent: false,
          },
        });
        const section = (academicYearId: string, name: string, isActive = true) =>
          tx.section.create({
            data: {
              tenantId: s.tenantId,
              academicYearId,
              classLevelId: s.mizanClassId,
              name,
              isActive,
            },
          });
        const oldSection = await section(old.id, 'ক');
        const closed = await section(s.yearId, 'গ', false);
        const st = await tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: `L-${randomUUID().slice(0, 8)}`,
            nameEn: 'Closed',
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: s.mizanClassId,
            sectionId: closed.id,
            roll: 1,
          },
        });
        return { oldSection: oldSection.id, closed: closed.id, student: st.id };
      });
      const old = await sheet(s.admin, { sectionId: ids.oldSection, subjectId: s.sarf });
      expect([old.status, old.body.code]).toEqual([422, 'SECTION_NOT_CURRENT']);
      const oldPut = await put(s.admin, entry({ sectionId: ids.oldSection }));
      expect([oldPut.status, oldPut.body.code]).toEqual([422, 'SECTION_NOT_CURRENT']);

      const closed = (
        await sheet(s.admin, { sectionId: ids.closed, subjectId: s.sarf }).expect(200)
      ).body as LessonEvalSheet;
      expect(closed).toMatchObject({ readOnly: 'SECTION_INACTIVE', writable: null });
      expect(closed.students.map((x) => x.id)).toEqual([ids.student]);
      const closedPut = await put(
        s.admin,
        entry({ sectionId: ids.closed, studentId: ids.student }),
      );
      expect([closedPut.status, closedPut.body.code]).toEqual([422, 'SECTION_INACTIVE']);
      const listed = (await sections(s.admin)).sections.map((x) => x.section.id);
      expect(listed).not.toContain(ids.closed);
      expect(listed).not.toContain(ids.oldSection);
    });
  });

  describe('marks given before a subject had books; another institute', () => {
    let t: LessonEvalSchool;
    beforeAll(async () => {
      t = await lessonEvalSchool(h);
    });
    const tEntry = (over: Partial<LessonEvalEntryInput> = {}) =>
      entry({ sectionId: t.sectionA, subjectId: t.sarf, studentId: t.a[0]!, ...over });
    const picked = async (token: string, sectionId: string, subjectId: string) =>
      (await sections(token)).sections
        .find((x) => x.section.id === sectionId)!
        .subjects.find((x) => x.id === subjectId)!;

    it('stay readable and printable (read only), offered as "no book (earlier)"', async () => {
      await put(t.classTeacher, tEntry()).expect(200);
      expect((await picked(t.admin, t.sectionA, t.sarf)).unbookedMarks).toBe(false);
      const book = (
        await http(h)
          .post('/lesson-eval/books')
          .set(bearer(t.admin))
          .send({ subjectId: t.sarf, nameBn: 'মীযানুস সরফ' })
          .expect(201)
      ).body as { id: string };

      const earlier = (
        await sheet(t.classTeacher, { sectionId: t.sectionA, subjectId: t.sarf }).expect(200)
      ).body as LessonEvalSheet;
      expect(earlier).toMatchObject({ book: null, readOnly: 'BOOK_REQUIRED', writable: null });
      expect(earlier.entries.map((e) => [e.studentId, e.mark])).toEqual([[t.a[0], 'GOOD']]);
      expect(earlier.yearTotals[t.a[0]!]).toMatchObject({ GOOD: 1, marked: 1 });
      // Saving without a book is refused now (only saving).
      const again = await put(t.classTeacher, tEntry({ mark: 'WEAK', baseVersion: 1 }));
      expect([again.status, again.body.code]).toEqual([422, 'BOOK_REQUIRED']);

      expect((await picked(t.classTeacher, t.sectionA, t.sarf)).unbookedMarks).toBe(true);
      expect((await picked(t.admin, t.sectionB, t.sarf)).unbookedMarks).toBe(false);
      expect((await picked(t.admin, t.sectionA, t.urdu)).unbookedMarks).toBe(false);
      const own = (
        await sheet(t.classTeacher, {
          sectionId: t.sectionA,
          subjectId: t.sarf,
          bookId: book.id,
        }).expect(200)
      ).body as LessonEvalSheet;
      expect(own).toMatchObject({ readOnly: null, entries: [] });

      // Its only book deactivated, the subject is marked as a whole again.
      await http(h)
        .patch(`/lesson-eval/books/${book.id}`)
        .set(bearer(t.admin))
        .send({ isActive: false })
        .expect(200);
      const whole = (
        await sheet(t.classTeacher, { sectionId: t.sectionA, subjectId: t.sarf }).expect(200)
      ).body as LessonEvalSheet;
      expect(whole.readOnly).toBeNull();
      expect(whole.writable).not.toBeNull();
      expect((await picked(t.classTeacher, t.sectionA, t.sarf)).unbookedMarks).toBe(false);
    });

    it("another institute's section, subject and book are 404; its student is not in the section", async () => {
      const before = (await rows(s.a[0]!)).length;
      expect((await sheet(t.admin, { sectionId: s.sectionA, subjectId: s.sarf })).status).toBe(404);
      expect((await put(t.admin, entry({ sectionId: s.sectionA }))).status).toBe(404);
      const student = await put(t.admin, tEntry({ studentId: s.a[0]! }));
      expect([student.status, student.body.code]).toEqual([422, 'NOT_IN_SECTION']);
      expect((await put(t.admin, tEntry({ subjectId: s.sarf }))).status).toBe(404);
      const book = await put(t.admin, tEntry({ subjectId: t.urdu, bookId: s.urduBooks[0]! }));
      expect(book.status).toBe(404);
      await http(h)
        .patch(`/lesson-eval/books/${s.urduBooks[0]}`)
        .set(bearer(t.admin))
        .send({ isActive: false })
        .expect(404);
      await http(h).get(`/me/children/${s.a[0]}/lesson-eval`).set(bearer(t.guardian)).expect(404);
      expect(await rows(s.a[0]!)).toHaveLength(before);
    });
  });

  describe('the mark words', () => {
    const labels = (body: { key: string; bn: string; en: string }[]) =>
      http(h).put('/setup/labels').set(bearer(s.admin)).send({ labels: body });

    it('each mark keeps its own word and short form (422); a short form has at most 4 letters', async () => {
      const same = await labels([{ key: 'lesson_mark_weak_short', bn: 'ভা', en: 'W' }]);
      expect(same.status).toBe(422);
      expect(same.body.code).toBe('LABELS_NOT_DISTINCT');
      expect([...same.body.keys].sort()).toEqual([
        'lesson_mark_good_short',
        'lesson_mark_weak_short',
      ]);
      const word = await labels([{ key: 'lesson_mark_absent', bn: 'অনুপস্থিত', en: 'weak' }]);
      expect(word.body.code).toBe('LABELS_NOT_DISTINCT');
      await labels([{ key: 'lesson_mark_good_short', bn: 'ভালো১', en: 'G' }]).expect(400);
      // Changed together, the words in force stay apart: saved.
      await labels([
        { key: 'lesson_mark_good_short', bn: 'ভ', en: 'G' },
        { key: 'lesson_mark_weak_short', bn: 'ভা', en: 'W' },
      ]).expect(200);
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

    it('the platform switches it on and off (DL-1), past the modules cache', async () => {
      const off = await lessonEvalSchool(h, { modules: [] });
      const p = platform(h, await platformAdminCookie(h));
      // Staff and a guardian both answered "off" first, so the institute's modules are cached.
      const expectBoth = async (status: number) => {
        await http(h).get('/lesson-eval/sections').set(bearer(off.admin)).expect(status);
        await http(h)
          .get(`/me/children/${off.a[0]}/lesson-eval`)
          .set(bearer(off.guardian))
          .expect(status);
      };
      await expectBoth(403);
      const on = (
        await p
          .put(`/platform/institutes/${off.tenantId}/modules/LESSON_EVAL`)
          .send({ enabled: true })
          .expect(200)
      ).body as PlatformInstituteDetail;
      expect(on.modules.find((m) => m.key === 'LESSON_EVAL')).toMatchObject({ enabled: true });
      await expectBoth(200);
      await p
        .put(`/platform/institutes/${off.tenantId}/modules/LESSON_EVAL`)
        .send({ enabled: false })
        .expect(200);
      await expectBoth(403);
    });
  });
});
