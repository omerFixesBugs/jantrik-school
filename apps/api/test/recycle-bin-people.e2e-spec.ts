import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  ExamDetail,
  QuestionChapters,
  QuestionPaperView,
  QuestionView,
  RecycleBinItemView,
  RecycleBinList,
  RecycleBinPreview,
  StudentProfile,
} from '@jantrik/shared';
import { LogRetentionService } from '../src/retention/log-retention.service.js';
import { FakeClock } from './support/clock.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// The owner's decisions of 20 Dec 2026 on the recycle bin (docs/plans/phase2.md → "The owner's
// decisions of 20 Dec 2026" → 7a; docs/recycle-bin.md): a teacher sees and restores only what they
// deleted themselves, within the 30 days, and only while they may still do that work (the module's
// own rule); another person's item is 404 to them, never 403. OWNER/ADMIN keep everyone's.
// Students join the bin: "Deactivate" keeps an item holding what it changed (never the student's
// rows: the row stays); OWNER/ADMIN restore it to the status before, with the roll back where no
// one took it since; its purge removes only the item.

// Wednesday 17 June 2026, 10:00 in Dhaka: the annual exam is ahead.
const T0 = '2026-06-17T04:00:00.000Z';

describe('the recycle bin: teachers restore what they deleted (the owner, 20 Dec 2026)', () => {
  const clock = new FakeClock(T0);
  let h: Harness;
  let s: ExamsSchool;
  let math: string;
  let chapter: string;
  let exam: ExamDetail;

  const code = async (res: Promise<{ body: unknown }>, expected: string) =>
    expect(((await res).body as { code?: string }).code).toBe(expected);
  const list = async (query = '', token = s.tokens.admin) =>
    (await http(h).get(`/recycle-bin${query}`).set(bearer(token)).expect(200))
      .body as RecycleBinList;
  const open = (id: string, token = s.tokens.admin) =>
    http(h).get(`/recycle-bin/${id}`).set(bearer(token));
  const restore = (id: string, token = s.tokens.admin) =>
    http(h).post(`/recycle-bin/${id}/restore`).set(bearer(token));
  /** The live item of one deleted row, as an admin sees the bin. */
  const itemOf = async (entityId: string) =>
    (await list()).items.find((i) => i.entityId === entityId && i.restoredAt === null)!;
  const audits = (entity: string, entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const exists = (table: string, id: string) =>
    withTenant(h.prisma, s.tenantId, async (tx) => {
      const rows = await tx.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM ${table} WHERE id = $1::uuid`,
        id,
      );
      return rows.length === 1;
    });
  /** As the owner role: the bin's times moved back by `days` (the CHECKs kept). */
  const age = async (itemId: string, days: number) => {
    const owner = ownerClient();
    try {
      await withTenant(owner, s.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE recycle_bin_items
           SET deleted_at = deleted_at - make_interval(days => $2),
               purge_after = (deleted_at - make_interval(days => $2)) + interval '30 days'
           WHERE id = $1::uuid`,
          itemId,
          days,
        ),
      );
    } finally {
      await owner.$disconnect();
    }
  };
  const question = async (stem: string, token = s.tokens.teacher) =>
    (
      await http(h)
        .post('/question-bank/questions')
        .set(bearer(token))
        .send({
          subjectId: math,
          chapterId: chapter,
          kind: 'MCQ',
          language: 'bn',
          stem,
          options: ['এক', 'দুই', 'তিন', 'চার'],
          answer: 1,
        })
        .expect(201)
    ).body as QuestionView;
  const deleteQuestion = (id: string, token = s.tokens.teacher) =>
    http(h).delete(`/question-bank/questions/${id}`).set(bearer(token)).expect(204);
  /** The section's subject teachers: `teachers` teach Maths there (none: nobody). */
  const mathTeachers = (section: string, teachers: string[]) =>
    http(h)
      .put(`/exams/setup/sections/${section}/subject-teachers`)
      .set(bearer(s.tokens.admin))
      .send({ assignments: teachers.length ? [{ subjectId: math, userIds: teachers }] : [] })
      .expect(200);

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await examsSchool(h);
    math = s.subjects.six['MATH']!;
    // Teacher A teaches Maths in 6 ক, teacher B in 6 খ.
    await mathTeachers(s.sections.six, [s.userIds.teacher]);
    await mathTeachers(s.sections.sixB, [s.userIds.otherTeacher]);
    const chapters = (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionChapters;
    chapter = (
      (
        await http(h)
          .put('/question-bank/chapters')
          .set(bearer(s.tokens.teacher))
          .send({ subjectId: math, version: chapters.version, chapters: [{ name: 'সংখ্যা' }] })
          .expect(200)
      ).body as QuestionChapters
    ).chapters[0]!.id;
    const created = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'ANNUAL',
          nameBn: 'বার্ষিক পরীক্ষা',
          nameEn: 'Annual exam',
          startsOn: '2026-11-01',
          endsOn: '2026-11-20',
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    exam = (
      await http(h)
        .put(`/exams/${created.id}/classes`)
        .set(bearer(s.tokens.admin))
        .send({ classLevelIds: [s.class6] })
        .expect(200)
    ).body as ExamDetail;
  });
  afterAll(() => h.close());
  afterEach(() => clock.set(T0));

  it('a teacher lists, opens and restores only their own; another’s is 404, never 403', async () => {
    const mine = await question('শিক্ষক ক-এর প্রশ্ন');
    const theirs = await question('শিক্ষক খ-এর প্রশ্ন', s.tokens.otherTeacher);
    const admins = await question('প্রধান শিক্ষকের প্রশ্ন', s.tokens.admin);
    await deleteQuestion(mine.id);
    await deleteQuestion(theirs.id, s.tokens.otherTeacher);
    await deleteQuestion(admins.id, s.tokens.admin);
    const [a, b, c] = [await itemOf(mine.id), await itemOf(theirs.id), await itemOf(admins.id)];

    // The list, in SQL: their own only, every page and kind.
    const own = await list('', s.tokens.teacher);
    expect(own.items.map((i) => i.id)).toEqual([a.id]);
    expect(own.next).toBeNull();
    expect((await list('?kind=QUESTION', s.tokens.teacher)).items.map((i) => i.id)).toEqual([a.id]);
    expect((await list('', s.tokens.otherTeacher)).items.map((i) => i.id)).toEqual([b.id]);
    // Another's item: as if it were not there.
    for (const other of [b, c]) {
      await code(open(other.id, s.tokens.teacher).expect(404), 'NOT_FOUND');
      await code(restore(other.id, s.tokens.teacher).expect(404), 'NOT_FOUND');
    }
    expect(await exists('questions', theirs.id)).toBe(false);

    const shown = (await open(a.id, s.tokens.teacher).expect(200)).body as RecycleBinPreview;
    expect(shown.body).toMatchObject({ kind: 'QUESTION', stem: 'শিক্ষক ক-এর প্রশ্ন' });
    const back = (await restore(a.id, s.tokens.teacher).expect(200)).body as RecycleBinItemView;
    expect(back).toMatchObject({ id: a.id, restoredBy: { id: s.userIds.teacher } });
    expect(await exists('questions', mine.id)).toBe(true);
    const created = (await audits('question', mine.id)).filter((x) => x.action === 'CREATE');
    expect(created.at(-1)).toMatchObject({
      actorUserId: s.userIds.teacher,
      newValues: expect.objectContaining({ restoredFrom: a.id }),
    });
    // Restored, it stays in their list, marked.
    expect((await list('', s.tokens.teacher)).items[0]).toMatchObject({
      id: a.id,
      restoredBy: { id: s.userIds.teacher },
    });

    // OWNER/ADMIN: everyone's, as before.
    const all = (await list('', s.tokens.owner)).items.map((i) => i.id);
    expect(all).toEqual(expect.arrayContaining([a.id, b.id, c.id]));
    await restore(b.id).expect(200);
    await restore(c.id, s.tokens.owner).expect(200);

    // Accountants and guardians: no bin at all.
    for (const token of [s.tokens.accountant, s.tokens.guardian]) {
      await http(h).get('/recycle-bin').set(bearer(token)).expect(403);
      await open(a.id, token).expect(403);
      await restore(a.id, token).expect(403);
    }
    await open(randomUUID(), s.tokens.teacher).expect(404);
  });

  it('a teacher’s own question or paper comes back only while they teach its subject: 403 NOT_ASSIGNED', async () => {
    const q = await question('বিষয় ছেড়ে দেওয়া শিক্ষকের প্রশ্ন');
    await deleteQuestion(q.id);
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.id === math)!.id;
    const paper = (
      await http(h)
        .post(`/exams/${exam.id}/subjects/${examSubjectId}/papers`)
        .set(bearer(s.tokens.teacher))
        .send({ title: 'গণিত — খসড়া', mcqMinutes: 30, cqMinutes: 150 })
        .expect(201)
    ).body as QuestionPaperView;
    await http(h)
      .delete(`/exams/${exam.id}/subjects/${examSubjectId}/papers/${paper.id}`)
      .set(bearer(s.tokens.teacher))
      .expect(204);
    const [qi, pi] = [await itemOf(q.id), await itemOf(paper.id)];

    // No longer Maths in any section: their own items, listed and opened, are not theirs to restore.
    await mathTeachers(s.sections.six, []);
    try {
      expect((await list('', s.tokens.teacher)).items.map((i) => i.id)).toEqual(
        expect.arrayContaining([qi.id, pi.id]),
      );
      await open(qi.id, s.tokens.teacher).expect(200);
      for (const id of [qi.id, pi.id]) {
        const refused = await restore(id, s.tokens.teacher).expect(403);
        expect(refused.body).toMatchObject({ code: 'NOT_ASSIGNED' });
      }
      expect(await exists('questions', q.id)).toBe(false);
      expect(await exists('question_papers', paper.id)).toBe(false);
    } finally {
      await mathTeachers(s.sections.six, [s.userIds.teacher]);
    }
    // Teaching it again: both come back.
    await restore(qi.id, s.tokens.teacher).expect(200);
    await restore(pi.id, s.tokens.teacher).expect(200);
    expect(await exists('question_papers', paper.id)).toBe(true);
  });

  it('after the 30 days: 409 RESTORE_TOO_LATE for a teacher and an admin alike; on day 29 it comes back', async () => {
    const late = await question('অনেক দেরিতে');
    const inTime = await question('ঠিক সময়ে');
    await deleteQuestion(late.id);
    await deleteQuestion(inTime.id);
    const [li, ti] = [await itemOf(late.id), await itemOf(inTime.id)];
    await age(li.id, 31);
    await age(ti.id, 29);

    const refused = await restore(li.id, s.tokens.teacher).expect(409);
    expect(refused.body).toMatchObject({ code: 'RESTORE_TOO_LATE' });
    expect((refused.body as { lastDay?: unknown }).lastDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await code(restore(li.id).expect(409), 'RESTORE_TOO_LATE');
    expect(await exists('questions', late.id)).toBe(false);
    // Still listed (the nightly purge takes it), its last day shown as past.
    expect((await list('', s.tokens.teacher)).items.map((i) => i.id)).toContain(li.id);

    await restore(ti.id, s.tokens.teacher).expect(200);
    expect(await exists('questions', inTime.id)).toBe(true);
  });

  // ───────────────────── Students (the owner, 20 Dec 2026, replacing P2-7a.8) ─────────────────────

  type Restored = RecycleBinItemView & { rollsLeftOut: unknown[] };
  const deactivate = (id: string, token = s.tokens.admin) =>
    http(h).post(`/students/${id}/deactivate`).set(bearer(token));
  const profile = async (id: string) =>
    (await http(h).get(`/students/${id}`).set(bearer(s.tokens.admin)).expect(200))
      .body as StudentProfile;
  const studentRow = (id: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.findUniqueOrThrow({
        where: { id },
        select: { status: true, deletedAt: true, leftOn: true },
      }),
    );
  /** A class 6 খ student with this roll, made for one test. */
  const pupil = (roll: number) =>
    withTenant(h.prisma, s.tenantId, async (tx) => {
      const st = await tx.student.create({
        data: {
          tenantId: s.tenantId,
          studentCode: `B-${randomUUID().slice(0, 8)}`,
          nameBn: `শিক্ষার্থী ${roll}`,
          nameEn: `Pupil ${roll}`,
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: st.id,
          academicYearId: s.yearId,
          classLevelId: s.class6,
          sectionId: s.sections.sixB,
          roll,
        },
      });
      return st.id;
    });

  it('a deactivated student: kept as an item, then back to the status before with the roll, audited', async () => {
    const child = s.students.six[2]!; // 6 ক, roll 3
    const before = await profile(child.id);
    await deactivate(child.id).expect(200);
    const item = await itemOf(child.id);
    expect(item).toMatchObject({
      kind: 'STUDENT',
      entityId: child.id,
      label: 'ছাত্র 3',
      summary: {
        kind: 'STUDENT',
        studentCode: child.code,
        name: { nameBn: 'ছাত্র 3', nameEn: 'Student 3' },
        statusBefore: 'ACTIVE',
        section: 'ক',
        roll: 3,
      },
      deletedBy: { id: s.userIds.admin },
      restoredAt: null,
    });
    const [deleted] = (await audits('student', child.id)).filter((a) => a.action === 'DELETE');
    expect(deleted!.newValues).toMatchObject({
      status: 'INACTIVE',
      softDeleted: true,
      binItemId: item.id,
    });
    // The item holds what the delete changed, never the student's rows: the row stays.
    expect(await studentRow(child.id)).toMatchObject({ status: 'INACTIVE' });
    const shown = (await open(item.id).expect(200)).body as RecycleBinPreview;
    expect(shown.body).toEqual({
      kind: 'STUDENT',
      statusBefore: 'ACTIVE',
      changed: false,
      rolls: [{ year: expect.any(String), section: 'ক', roll: 3, free: true }],
    });

    const back = (await restore(item.id).expect(200)).body as Restored;
    expect(back).toMatchObject({ id: item.id, restoredBy: { id: s.userIds.admin } });
    expect(back.rollsLeftOut).toEqual([]);
    const after = await profile(child.id);
    expect(after).toMatchObject({ status: 'ACTIVE', deletedAt: null });
    expect(after.enrolments).toEqual(before.enrolments);
    const [entry] = (await audits('student', child.id)).slice(-1);
    expect(entry).toMatchObject({
      action: 'UPDATE',
      actorUserId: s.userIds.admin,
      oldValues: { status: 'INACTIVE' },
      newValues: {
        status: 'ACTIVE',
        restoredFrom: item.id,
        rolls: [{ sectionId: s.sections.six, roll: 3 }],
        rollsLeftOut: [],
      },
    });
    expect((await audits('recycle_bin_item', item.id)).map((a) => [a.action, a.newValues])).toEqual(
      [['UPDATE', { kind: 'STUDENT', entityId: child.id, restored: true }]],
    );
    await code(restore(item.id).expect(409), 'ALREADY_RESTORED');
  });

  it('a leaver deactivated comes back a leaver; leaving itself keeps nothing in the bin', async () => {
    const child = s.students.nine[0]!;
    await http(h)
      .post(`/students/${child.id}/leave`)
      .set(bearer(s.tokens.admin))
      .send({ status: 'TRANSFERRED', leftOn: '2026-06-10', reason: 'অন্য স্কুলে' })
      .expect(200);
    expect((await list('?kind=STUDENT')).items.map((i) => i.entityId)).not.toContain(child.id);
    await deactivate(child.id).expect(200);
    const item = await itemOf(child.id);
    expect(item.summary).toMatchObject({ kind: 'STUDENT', statusBefore: 'TRANSFERRED' });
    await restore(item.id).expect(200);
    expect(await profile(child.id)).toMatchObject({
      status: 'TRANSFERRED',
      leftOn: '2026-06-10',
      deletedAt: null,
    });
  });

  it('a roll given to someone else meanwhile: back without it, and the answer says so', async () => {
    const child = s.students.six[1]!; // 6 ক, roll 2
    await deactivate(child.id).expect(200);
    const item = await itemOf(child.id);
    // 6 খ's roll 1 moves to 6 ক, into roll 2, the place the deactivation freed.
    const other = s.students.sixB[0]!;
    await http(h)
      .post(`/students/${other.id}/transfer`)
      .set(bearer(s.tokens.admin))
      .send({ sectionId: s.sections.six, roll: 2 })
      .expect(200);
    const shown = (await open(item.id).expect(200)).body as RecycleBinPreview;
    expect(shown.body).toMatchObject({
      kind: 'STUDENT',
      rolls: [{ section: 'ক', roll: 2, free: false }],
    });

    const back = (await restore(item.id).expect(200)).body as Restored;
    expect(back.rollsLeftOut).toEqual([{ year: expect.any(String), section: 'ক', roll: 2 }]);
    const after = await profile(child.id);
    expect(after.status).toBe('ACTIVE');
    expect(after.enrolments.find((e) => e.academicYear.isCurrent)).toMatchObject({
      section: { id: s.sections.six },
      roll: null,
    });
    expect((await profile(other.id)).enrolments[0]).toMatchObject({ roll: 2 });
    const [entry] = (await audits('student', child.id)).slice(-1);
    expect(entry!.newValues).toMatchObject({
      rolls: [],
      rollsLeftOut: [{ sectionId: s.sections.six, roll: 2 }],
    });
  });

  it('a student changed since the delete: 409 STUDENT_CHANGED, nothing written', async () => {
    const child = s.students.nine[1]!;
    await deactivate(child.id).expect(200);
    const item = await itemOf(child.id);
    // A change the app itself never makes to a deactivated student, as the owner role.
    const owner = ownerClient();
    try {
      await withTenant(owner, s.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE students SET status = 'DROPPED_OUT', left_on = '2026-06-01' WHERE id = $1::uuid`,
          child.id,
        ),
      );
    } finally {
      await owner.$disconnect();
    }
    expect(((await open(item.id).expect(200)).body as RecycleBinPreview).body).toMatchObject({
      kind: 'STUDENT',
      changed: true,
    });
    await code(restore(item.id).expect(409), 'STUDENT_CHANGED');
    const row = await studentRow(child.id);
    expect(row.status).toBe('DROPPED_OUT');
    expect(row.deletedAt).not.toBeNull();
    expect((await itemOf(child.id)).restoredAt).toBeNull();
  });

  it('two deactivations at once: one item; the other is told the student is deactivated', async () => {
    const id = await pupil(11);
    const [a, b] = await Promise.all([deactivate(id), deactivate(id, s.tokens.owner)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body).toMatchObject({ code: 'DEACTIVATED' });
    expect((await list('?kind=STUDENT')).items.filter((i) => i.entityId === id)).toHaveLength(1);
  });

  it('back to ACTIVE counts against the plan’s student limit: 422 STUDENT_LIMIT, nothing written', async () => {
    const id = await pupil(14);
    await deactivate(id).expect(200);
    const item = await itemOf(id);
    const active = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.count({ where: { status: 'ACTIVE', deletedAt: null } }),
    );
    const p = platform(h, await platformAdminCookie(h));
    const limit = (studentLimit: number | null) =>
      p
        .put(`/platform/institutes/${s.tenantId}/limits`)
        .send({ studentLimit, smsDailyCap: null })
        .expect(200);
    await limit(active);
    try {
      await code(restore(item.id).expect(422), 'STUDENT_LIMIT');
      expect((await studentRow(id)).status).toBe('INACTIVE');
    } finally {
      await limit(null);
    }
    await restore(item.id).expect(200);
  });

  it('a teacher never restores a student, even one they deactivated: 403 RESTORE_ADMIN_ONLY', async () => {
    const id = await pupil(13);
    const m = await addMember(h, s.tenantId, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, m.phone)).accessToken;
    await deactivate(id, token).expect(200);
    const item = await itemOf(id);
    // A teacher since: the item is theirs, but students are for owners and admins.
    await http(h)
      .put(`/staff/${m.userId}/roles`)
      .set(bearer(s.tokens.owner))
      .send({ roles: ['TEACHER'] })
      .expect(200);
    expect((await list('', token)).items.map((i) => i.id)).toEqual([item.id]);
    await open(item.id, token).expect(200);
    await code(restore(item.id, token).expect(403), 'RESTORE_ADMIN_ONLY');
    // Another teacher: not theirs, so not there.
    await code(restore(item.id, s.tokens.teacher).expect(404), 'NOT_FOUND');
    expect((await studentRow(id)).status).toBe('INACTIVE');
    await restore(item.id).expect(200);
  });

  it('the purge takes a student’s item only: the student row and its history stay', async () => {
    const id = await pupil(12);
    await deactivate(id).expect(200);
    const item = await itemOf(id);
    const history = (await audits('student', id)).length;
    await age(item.id, 31);
    const retention = h.app.get(LogRetentionService);
    expect(await retention.purgeRecycleBin(s.tenantId)).toMatchObject({ files: 0, leftBehind: 0 });
    await open(item.id).expect(404);
    const row = await studentRow(id);
    expect(row.status).toBe('INACTIVE');
    expect(row.deletedAt).not.toBeNull();
    expect(
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.enrolment.count({ where: { studentId: id } }),
      ),
    ).toBe(1);
    expect(await audits('student', id)).toHaveLength(history);
    const [entry] = (await audits('recycle_bin_item', item.id)).filter(
      (a) => a.action === 'DELETE',
    );
    expect(entry).toMatchObject({
      actorUserId: null,
      oldValues: {
        kind: 'STUDENT',
        entityId: id,
        label: 'শিক্ষার্থী 12',
        restored: false,
        files: 0,
      },
      newValues: { purged: true },
    });
  });

  it('read-only: a student item is listed, its restore refused; the purge skips the institute', async () => {
    const t = await createTenant(h, { status: 'ARCHIVED' });
    const owner = await addMember(h, t.id, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    const itemId = randomUUID();
    const client = ownerClient();
    try {
      await withTenant(client, t.id, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                          deleted_by_id, deleted_at, purge_after, updated_at)
           SELECT $1::uuid, $2::uuid, 'STUDENT', gen_random_uuid(), 'পুরনো শিক্ষার্থী', '{}',
                  '{"tables": []}', $3::uuid, x.at, x.at + interval '30 days', now()
           FROM (SELECT now() - interval '40 days' AS at) x`,
          itemId,
          t.id,
          owner.userId,
        ),
      );
    } finally {
      await client.$disconnect();
    }
    expect((await list('', token)).items.map((i) => i.id)).toEqual([itemId]);
    await code(restore(itemId, token).expect(403), 'INSTITUTE_READ_ONLY');
    const retention = h.app.get(LogRetentionService);
    expect(await retention.purgeRecycleBin(t.id)).toBeNull();
    expect((await list('', token)).items.map((i) => i.id)).toEqual([itemId]);
  });
});
