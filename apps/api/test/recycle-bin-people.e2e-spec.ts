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
} from '@jantrik/shared';
import { FakeClock } from './support/clock.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';
import { ownerClient } from './support/platform.js';

// The owner's decisions of 20 Dec 2026 on the recycle bin (docs/plans/phase2.md → "The owner's
// decisions of 20 Dec 2026" → 7a; docs/recycle-bin.md): a teacher sees and restores only what they
// deleted themselves, within the 30 days, and only while they may still do that work (the module's
// own rule); another person's item is 404 to them, never 403. OWNER/ADMIN keep everyone's.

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
    expect((await list('?kind=QUESTION', s.tokens.teacher)).items.map((i) => i.id)).toEqual([
      a.id,
    ]);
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
});
