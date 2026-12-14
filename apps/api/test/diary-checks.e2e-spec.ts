import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  type ChildDiary,
  type DiaryCheckSaveResponse,
  type DiaryCheckSheetView,
  type DiaryChecksInput,
  type DiaryEntryInput,
  type DiaryEntryResponse,
  type DiaryEntryView,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { diarySchool, type DiarySchool } from './support/diary.js';

// Checking homework (diary item 11, DI-2, docs/diary.md → Checking homework): the sheet's roster
// (the register that day, the subject's group, an elective's choosers), saves (versions, retries,
// roster changes), who may check and until when, and what staff and guardians see after.

describe('homework checks', () => {
  let h: Harness;
  let s: DiarySchool;
  let today: string;
  /** A second student of Class 9 A, roll 3, in no group: on Mathematics, not on Physics. */
  let second: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
    today = testToday(h);
    second = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const st = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `D-${randomUUID().slice(0, 8)}`,
          nameBn: 'শিক্ষার্থী ৩',
          nameEn: 'Student 3',
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: st.id,
          academicYearId: s.yearId,
          classLevelId: s.class9Id,
          sectionId: s.sectionA,
          roll: 3,
        },
      });
      return st.id;
    });
  });

  afterAll(async () => {
    await h.close();
  });

  const entry = (over: Partial<DiaryEntryInput> = {}): DiaryEntryInput => ({
    sectionId: s.sectionA,
    subjectId: s.math,
    date: today,
    kind: 'HOMEWORK',
    body: 'অনুশীলনী ৩.১ করো',
    dueOn: null,
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const post = async (token: string, body: DiaryEntryInput) =>
    (
      (await http(h).put('/diary/entries').set(bearer(token)).send(body).expect(200))
        .body as DiaryEntryResponse
    ).entry;
  const sheet = (token: string, id: string) =>
    http(h).get(`/diary/entries/${id}/checks`).set(bearer(token));
  const save = (token: string, id: string, body: DiaryChecksInput) =>
    http(h).put(`/diary/entries/${id}/checks`).set(bearer(token)).send(body);
  const read = async (token: string, id: string) =>
    (await sheet(token, id).expect(200)).body as DiaryCheckSheetView;
  const code = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];
  const allDone = (view: DiaryCheckSheetView, baseVersion: number | null): DiaryChecksInput => ({
    submissionId: randomUUID(),
    baseVersion,
    rows: view.rows.map((r) => ({ studentId: r.student.id, status: 'DONE', note: null })),
  });

  it('the roster: the register that day by roll, everyone done until saved; the group and the choosers', async () => {
    const math = await post(s.mathTeacher, entry());
    const view = await read(s.mathTeacher, math.id);
    // The child who left (roll 2) is not on the register.
    expect(view.rows.map((r) => [r.student.id, r.student.roll, r.status, r.note])).toEqual([
      [s.child, 1, 'DONE', null],
      [second, 3, 'DONE', null],
    ]);
    expect(view.saved).toBeNull();
    expect(view.canCheck).toBe(true);
    expect(view.entry.id).toBe(math.id);

    // Physics is the Science group's; Higher Maths only for those who chose it (yesterday's: today's
    // Physics is the next tests').
    const yesterday = addDays(today, -1);
    const phy = await post(s.classTeacher, entry({ subjectId: s.phy, date: yesterday }));
    expect((await read(s.classTeacher, phy.id)).rows.map((r) => r.student.id)).toEqual([s.child]);
    const hmath = await post(s.classTeacher, entry({ subjectId: s.hmath, date: yesterday }));
    expect((await read(s.classTeacher, hmath.id)).rows.map((r) => r.student.id)).toEqual([s.child]);
  });

  it('saves: a version per save, a retry changes nothing, a stale version or another roster is 409 with the sheet now', async () => {
    const e = await post(s.classTeacher, entry({ subjectId: s.eng, body: 'Write a paragraph' }));
    const view = await read(s.classTeacher, e.id);
    const first: DiaryChecksInput = {
      submissionId: randomUUID(),
      baseVersion: null,
      rows: [
        { studentId: s.child, status: 'NOT_DONE', note: '  খাতা আনেনি  ' },
        { studentId: second, status: 'PARTLY', note: '' },
      ],
    };
    const saved = (await save(s.classTeacher, e.id, first).expect(200))
      .body as DiaryCheckSaveResponse;
    expect(saved.replayed).toBe(false);
    expect(saved.sheet.saved).toMatchObject({ version: 1, submissionId: first.submissionId });
    expect(saved.sheet.rows.map((r) => [r.status, r.note])).toEqual([
      ['NOT_DONE', 'খাতা আনেনি'],
      ['PARTLY', null],
    ]);
    const again = (await save(s.classTeacher, e.id, first).expect(200))
      .body as DiaryCheckSaveResponse;
    expect(again.replayed).toBe(true);
    expect(again.sheet.saved?.version).toBe(1);

    // Another device still on "never saved".
    const stale = await save(s.mathTeacher, e.id, allDone(view, null));
    expect(code(stale)).toEqual([403, 'NOT_ASSIGNED']); // English is not theirs
    const conflict = await save(s.admin, e.id, allDone(view, null));
    expect(code(conflict)).toEqual([409, 'VERSION_CONFLICT']);
    expect((conflict.body as { sheet: DiaryCheckSheetView }).sheet.saved?.version).toBe(1);

    // A student missing, one too many, or one twice.
    const missing = { ...allDone(view, 1), rows: allDone(view, 1).rows.slice(0, 1) };
    expect(code(await save(s.admin, e.id, missing))).toEqual([409, 'ROSTER_CHANGED']);
    const extra = allDone(view, 1);
    extra.rows.push({ studentId: s.leftChild, status: 'DONE', note: null });
    expect(code(await save(s.admin, e.id, extra))).toEqual([409, 'ROSTER_CHANGED']);
    const twice = allDone(view, 1);
    twice.rows[1] = { ...twice.rows[0]! };
    await save(s.admin, e.id, twice).expect(400);
    const hidden = allDone(view, 1);
    hidden.rows[0]!.note = 'বাম‮ডান';
    await save(s.admin, e.id, hidden).expect(400);

    const second2 = (await save(s.admin, e.id, allDone(view, 1)).expect(200))
      .body as DiaryCheckSaveResponse;
    expect(second2.sheet.saved?.version).toBe(2);
    expect(second2.sheet.rows.every((r) => r.status === 'DONE' && r.note === null)).toBe(true);

    // Counts only in the audit: the notes are about children.
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'diary_check' }, orderBy: { createdAt: 'asc' } }),
    );
    const mine = audits.filter((a) => (a.newValues as { entryId?: string }).entryId === e.id);
    expect(mine.map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
    expect(mine[0]!.newValues).toEqual({
      entryId: e.id,
      counts: { DONE: 0, PARTLY: 1, NOT_DONE: 1, EXCUSED: 0 },
      changed: 2,
      removed: 0,
    });
    expect(JSON.stringify(mine)).not.toContain('খাতা');
  });

  it('who and until when: the entry’s writers inside the window, an admin any time; homework only; not a withdrawn one', async () => {
    // Yesterday's, due tomorrow: still open (today's Mathematics is the roster test's).
    const e = await post(
      s.mathTeacher,
      entry({ date: addDays(today, -1), body: 'জ্যামিতি', dueOn: addDays(today, 1) }),
    );
    const view = await read(s.mathTeacher, e.id);
    // Class 9 B's teacher reads nothing of A; accountants and guardians are not diary staff.
    await sheet(s.otherTeacher, e.id).expect(403);
    await sheet(s.accountant, e.id).expect(403);
    await sheet(s.guardian, e.id).expect(403);
    await sheet(s.mathTeacher, randomUUID()).expect(404);
    expect(code(await save(s.otherTeacher, e.id, allDone(view, null)))).toEqual([
      403,
      'NOT_ASSIGNED',
    ]);
    // The section teacher reads and writes every subject of the section.
    expect((await read(s.classTeacher, e.id)).canCheck).toBe(true);

    const classwork = await post(s.mathTeacher, entry({ kind: 'CLASSWORK', body: 'ক্লাসে' }));
    expect(code(await sheet(s.mathTeacher, classwork.id))).toEqual([422, 'NOT_HOMEWORK']);

    // Six days back without a due day (its next working day + the 2-day window is past): closed
    // for teachers (read-only), open for an admin.
    const old = (
      (
        await http(h)
          .put('/diary/entries')
          .set(bearer(s.admin))
          .send(entry({ date: addDays(today, -6), body: 'পুরোনো কাজ' }))
          .expect(200)
      ).body as DiaryEntryResponse
    ).entry;
    const closed = await read(s.mathTeacher, old.id);
    expect(closed.canCheck).toBe(false);
    expect(code(await save(s.mathTeacher, old.id, allDone(closed, null)))).toEqual([
      403,
      'CHECK_CLOSED',
    ]);
    await save(s.admin, old.id, allDone(closed, null)).expect(200);

    await http(h)
      .post(`/diary/entries/${e.id}/withdraw`)
      .set(bearer(s.mathTeacher))
      .send({ reason: 'ভুল দিনে দেওয়া' })
      .expect(200);
    expect(code(await save(s.mathTeacher, e.id, allDone(view, null)))).toEqual([
      409,
      'ENTRY_WITHDRAWN',
    ]);
  });

  it('after a save: counts on the staff day, the status on the child’s page and this month’s not-done line', async () => {
    const e = await post(s.classTeacher, entry({ subjectId: s.phy, body: 'পদার্থ: প্রশ্ন ১-৫' }));
    await save(s.classTeacher, e.id, {
      submissionId: randomUUID(),
      baseVersion: null,
      rows: [{ studentId: s.child, status: 'NOT_DONE', note: 'বাড়িতে ভুলে গেছে' }],
    }).expect(200);
    // Two students marked differently: the guardian sees only their own child's mark and note.
    const both = await post(
      s.classTeacher,
      entry({ subjectId: s.eng, date: addDays(today, -1), body: 'Read page 9' }),
    );
    await save(s.classTeacher, both.id, {
      submissionId: randomUUID(),
      baseVersion: null,
      rows: [
        { studentId: s.child, status: 'DONE', note: 'ভালো হয়েছে' },
        { studentId: second, status: 'NOT_DONE', note: 'অন্যজনের মন্তব্য' },
      ],
    }).expect(200);

    const day = (
      await http(h)
        .get('/diary/day')
        .query({ sectionId: s.sectionA })
        .set(bearer(s.classTeacher))
        .expect(200)
    ).body as { entries: DiaryEntryView[] };
    expect(day.entries.find((x) => x.id === e.id)?.checks).toEqual({
      DONE: 0,
      PARTLY: 0,
      NOT_DONE: 1,
      EXCUSED: 0,
    });
    // Not checked yet (today's Mathematics), or not homework: no counts.
    const unchecked = day.entries.find((x) => x.subject?.id === s.math && x.kind === 'HOMEWORK');
    expect(unchecked?.checks).toBeNull();

    const child = (
      await http(h).get(`/me/children/${s.child}/diary`).set(bearer(s.guardian)).expect(200)
    ).body as ChildDiary;
    const shown = child.days.flatMap((d) => d.entries).find((x) => x.id === e.id);
    expect(shown?.check).toEqual({ status: 'NOT_DONE', note: 'বাড়িতে ভুলে গেছে' });
    expect(child.notDone).toContainEqual({
      subject: expect.objectContaining({ id: s.phy }),
      count: 1,
    });
    const bothShown = child.days.flatMap((d) => d.entries).find((x) => x.id === both.id);
    expect(bothShown?.check).toEqual({ status: 'DONE', note: 'ভালো হয়েছে' });
    expect(JSON.stringify(child)).not.toContain('অন্যজনের মন্তব্য');
    expect(child.notDone.find((x) => x.subject?.id === s.eng)).toBeUndefined();
    // A guardian sees nothing of a sheet through the staff route.
    await sheet(s.guardian, e.id).expect(403);
  });

  it('a student who leaves drops off the sheet; the next save removes their row', async () => {
    const general = await post(s.classTeacher, entry({ subjectId: null, body: 'সবার জন্য' }));
    const before = await read(s.classTeacher, general.id);
    expect(before.rows.map((r) => r.student.id)).toEqual([s.child, second]);
    await save(s.classTeacher, general.id, allDone(before, null)).expect(200);

    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.update({
        where: { id: second },
        data: { status: 'TRANSFERRED', leftOn: dateToDb(addDays(today, -30)) },
      }),
    );
    const after = await read(s.classTeacher, general.id);
    expect(after.rows.map((r) => r.student.id)).toEqual([s.child]);
    // A save from the old list is refused; from the new one it removes the row.
    expect(code(await save(s.classTeacher, general.id, allDone(before, 1)))).toEqual([
      409,
      'ROSTER_CHANGED',
    ]);
    const res = (await save(s.classTeacher, general.id, allDone(after, 1)).expect(200))
      .body as DiaryCheckSaveResponse;
    expect(res.sheet.rows).toHaveLength(1);
    const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.diaryCheck.count({ where: { sheet: { entryId: general.id } } }),
    );
    expect(rows).toBe(1);
  });
});
