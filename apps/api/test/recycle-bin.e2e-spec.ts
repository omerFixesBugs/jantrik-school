import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma, withTenant } from '@jantrik/db';
import {
  addDays,
  recycleBinLabel,
  todayIn,
  wallClockToUtc,
  type ExamDetail,
  type QuestionChapters,
  type QuestionPaperView,
  type QuestionView,
  type RecycleBinItemView,
  type RecycleBinList,
  type RecycleBinPreview,
  type RoutineBellResponse,
  type RoutineEditor,
  type RoutineVersionView,
} from '@jantrik/shared';
import sharp from 'sharp';
import { FILE_STORE, type FileStore, type PutFile } from '../src/files/file-store.js';
import { restoreTable, snapshotTable, type BinTable } from '../src/recycle-bin/bin-rows.js';
import { BIN_PURGE_BATCH } from '../src/recycle-bin/recycle-bin.service.js';
import { LogRetentionService } from '../src/retention/log-retention.service.js';
import { Db } from '../src/tenancy/db.service.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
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

// Phase 2 item 7a (docs/plans/phase2.md → Item 7a; docs/recycle-bin.md): a deleted question, draft
// paper or upcoming routine version is kept 30 days. OWNER/ADMIN list, preview and restore it
// (P2-7a.2–P2-7a.4): the rows come back as they were (but `updated_at`), or a 409 says why not
// (restored already, its place taken, what it belonged to gone, too late, the table changed),
// with nothing written. Its module off: 403 MODULE_OFF; read-only: 403. The nightly purge
// (P2-7a.5) removes items past their 30 days with their held files (P2-7a.6), never a restored
// item's file, and skips a read-only institute. Two restores at once: one wins (the row lock).

// Wednesday 17 June 2026, 10:00 in Dhaka: the annual exam and the routine version are ahead.
const T0 = '2026-06-17T04:00:00.000Z';

/** An item's snapshot as the database keeps it (bin-rows.ts). */
interface Snapshot {
  tables: { table: string; columns: string[]; types: string[]; rows: Record<string, unknown>[] }[];
}

/** The snapshot as if `from` were renamed `to` in `table` since the delete (rows and columns). */
function renamed(snapshot: Snapshot, table: string, from: string, to: string): Snapshot {
  const next = structuredClone(snapshot);
  const t = next.tables.find((x) => x.table === table)!;
  expect(t.columns).toContain(from);
  t.columns = t.columns.map((c) => (c === from ? to : c));
  t.rows = t.rows.map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k === from ? to : k, v])),
  );
  return next;
}

/** The snapshot as if `column` of `table` were added since the delete (the snapshot lacks it). */
function dropped(snapshot: Snapshot, table: string, column: string): Snapshot {
  const next = structuredClone(snapshot);
  const t = next.tables.find((x) => x.table === table)!;
  const i = t.columns.indexOf(column);
  expect(i).toBeGreaterThanOrEqual(0);
  t.columns.splice(i, 1);
  t.types.splice(i, 1);
  t.rows = t.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== column)));
  return next;
}

describe('the recycle bin (phase 2 item 7a)', () => {
  const clock = new FakeClock(T0);
  let h: Harness;
  let s: ExamsSchool;
  let math: string;
  let exam: ExamDetail;
  /** The bank's chapter of the questions here. */
  let chapter: string;

  const code = async (res: Promise<{ body: unknown }>, expected: string) =>
    expect(((await res).body as { code?: string }).code).toBe(expected);
  const list = async (query = '', token = s.tokens.admin) =>
    (await http(h).get(`/recycle-bin${query}`).set(bearer(token)).expect(200))
      .body as RecycleBinList;
  const preview = async (id: string, token = s.tokens.admin) =>
    (await http(h).get(`/recycle-bin/${id}`).set(bearer(token)).expect(200))
      .body as RecycleBinPreview;
  const restore = (id: string, token = s.tokens.admin) =>
    http(h).post(`/recycle-bin/${id}/restore`).set(bearer(token));
  /** The live item of one deleted row (its newest). */
  const itemOf = async (entityId: string) =>
    (await list()).items.find((i) => i.entityId === entityId && i.restoredAt === null)!;
  const audits = (entity: string, entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );
  /** A table's rows as the database has them, every column but `updated_at`, in id order. */
  const rows = (table: string, column: string, id: string) =>
    withTenant(h.prisma, s.tenantId, async (tx) =>
      (
        await tx.$queryRawUnsafe<{ row: Record<string, unknown> }[]>(
          `SELECT to_jsonb(t) - 'updated_at' AS row FROM ${table} t WHERE ${column} = $1::uuid ORDER BY id`,
          id,
        )
      ).map((r) => r.row),
    );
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
  /** As the owner role: an item's snapshot, or (with `next`) the snapshot written instead. */
  const snapshotOf = async (itemId: string, next?: Snapshot): Promise<Snapshot> => {
    const owner = ownerClient();
    try {
      return await withTenant(owner, s.tenantId, async (tx) => {
        if (next) {
          await tx.$executeRawUnsafe(
            'UPDATE recycle_bin_items SET snapshot = $2::jsonb WHERE id = $1::uuid',
            itemId,
            JSON.stringify(next),
          );
        }
        const [row] = await tx.$queryRawUnsafe<{ snapshot: Snapshot }[]>(
          'SELECT snapshot FROM recycle_bin_items WHERE id = $1::uuid',
          itemId,
        );
        return row!.snapshot;
      });
    } finally {
      await owner.$disconnect();
    }
  };
  const pictureFiles = () =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.storedFile.count({ where: { kind: 'QUESTION_IMAGE' } }),
    );

  const question = async (stem: string, kind: 'MCQ' | 'CQ' = 'MCQ') =>
    (
      await http(h)
        .post('/question-bank/questions')
        .set(bearer(s.tokens.teacher))
        .send(
          kind === 'MCQ'
            ? {
                subjectId: math,
                chapterId: chapter,
                kind,
                language: 'bn',
                stem,
                options: ['এক', 'দুই', 'তিন', 'চার'],
                answer: 2,
              }
            : {
                subjectId: math,
                chapterId: chapter,
                kind,
                language: 'bn',
                stem,
                cqTemplate: 'FOUR_LEVELS',
                parts: [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${marks}`, marks })),
              },
        )
        .expect(201)
    ).body as QuestionView;
  const deleteQuestion = (id: string, token = s.tokens.teacher) =>
    http(h).delete(`/question-bank/questions/${id}`).set(bearer(token));
  const withPicture = async (id: string) => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    await http(h)
      .put(`/question-bank/questions/${id}/picture`)
      .set(bearer(s.tokens.teacher))
      .attach('file', png, { filename: 'figure.png', contentType: 'image/png' })
      .expect(200);
  };
  const paperUrl = (p: { examId: string; examSubjectId: string; id: string }) =>
    `/exams/${p.examId}/subjects/${p.examSubjectId}/papers/${p.id}`;

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await examsSchool(h);
    math = s.subjects.six['MATH']!;
    await http(h)
      .put(`/exams/setup/sections/${s.sections.six}/subject-teachers`)
      .set(bearer(s.tokens.admin))
      .send({ assignments: [{ subjectId: math, userIds: [s.userIds.teacher] }] })
      .expect(200);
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
          .send({ subjectId: math, version: chapters.version, chapters: [{ name: 'সেট' }] })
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
  afterEach(() => {
    vi.restoreAllMocks();
    clock.set(T0);
  });

  it('a question: kept with its picture, listed and previewed by OWNER/ADMIN only, restored as it was', async () => {
    const q = await question('একটি ত্রিভুজের\nতিন কোণের সমষ্টি কত?');
    await withPicture(q.id);
    const before = await rows('questions', 'id', q.id);
    expect(before).toHaveLength(1);
    await deleteQuestion(q.id).expect(204);
    const [deleted] = await audits('question', q.id).then((a) =>
      a.filter((x) => x.action === 'DELETE'),
    );
    // The picture's file stays with the item (P2-7a.6).
    expect(await pictureFiles()).toBe(1);

    const item = await itemOf(q.id);
    expect(deleted!.newValues).toEqual({ binItemId: item.id });
    expect(item).toMatchObject({
      kind: 'QUESTION',
      entityId: q.id,
      label: 'একটি ত্রিভুজের',
      summary: { kind: 'QUESTION', subjectId: math, questionKind: 'MCQ', marks: 1, picture: true },
      deletedBy: { id: s.userIds.teacher },
      restoredAt: null,
      restoredBy: null,
    });
    // The database's times: 30 days to the millisecond; the last day on the institute's calendar.
    expect(Date.parse(item.purgeAfter) - Date.parse(item.deletedAt)).toBe(30 * 86_400_000);
    expect(item.lastDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const shown = await preview(item.id, s.tokens.owner);
    expect(shown.item.id).toBe(item.id);
    expect(shown.body).toMatchObject({
      kind: 'QUESTION',
      stem: 'একটি ত্রিভুজের\nতিন কোণের সমষ্টি কত?',
      options: ['এক', 'দুই', 'তিন', 'চার'],
    });

    // Accountants and guardians: refused on every route. A teacher sees only what they deleted
    // (the owner, 20 Dec 2026; more in recycle-bin-people.e2e-spec.ts): the one who deleted it
    // lists and opens it; another teacher neither lists it nor finds it (404, never 403).
    for (const token of [s.tokens.accountant, s.tokens.guardian]) {
      await http(h).get('/recycle-bin').set(bearer(token)).expect(403);
      await http(h).get(`/recycle-bin/${item.id}`).set(bearer(token)).expect(403);
      await restore(item.id, token).expect(403);
    }
    expect((await list('', s.tokens.teacher)).items.map((i) => i.id)).toContain(item.id);
    await http(h).get(`/recycle-bin/${item.id}`).set(bearer(s.tokens.teacher)).expect(200);
    expect((await list('', s.tokens.otherTeacher)).items.map((i) => i.id)).not.toContain(item.id);
    await http(h).get(`/recycle-bin/${item.id}`).set(bearer(s.tokens.otherTeacher)).expect(404);
    await restore(item.id, s.tokens.otherTeacher).expect(404);
    // A malformed id: 400; one that is not there: 404.
    await http(h).get('/recycle-bin/not-a-uuid').set(bearer(s.tokens.admin)).expect(400);
    await http(h).get(`/recycle-bin/${randomUUID()}`).set(bearer(s.tokens.admin)).expect(404);
    await restore(randomUUID()).expect(404);

    const back = (await restore(item.id).expect(200)).body as RecycleBinItemView;
    expect(back).toMatchObject({ id: item.id, restoredBy: { id: s.userIds.admin } });
    expect(back.restoredAt).not.toBeNull();
    expect(await rows('questions', 'id', q.id)).toEqual(before);
    const again = (
      await http(h)
        .get(`/question-bank/questions/${q.id}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionView;
    expect(again.picture).toMatchObject({ width: 300, height: 200 });
    await http(h)
      .get(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
    await code(restore(item.id).expect(409), 'ALREADY_RESTORED');

    const created = (await audits('question', q.id)).filter((a) => a.action === 'CREATE');
    expect(created.at(-1)!.newValues).toMatchObject({ restoredFrom: item.id });
    // The question's text is never in the audit (docs/exams.md → The question bank).
    expect(JSON.stringify(created.at(-1)!.newValues)).not.toContain('ত্রিভুজ');
    expect((await audits('recycle_bin_item', item.id)).map((a) => [a.action, a.newValues])).toEqual(
      [['UPDATE', { kind: 'QUESTION', entityId: q.id, restored: true }]],
    );
    // Deleted again: a second item (the first stays, restored).
    await deleteQuestion(q.id).expect(204);
    const items = (await list('?kind=QUESTION')).items.filter((i) => i.entityId === q.id);
    expect(items.map((i) => i.restoredAt === null)).toEqual([true, false]);
    await restore(items[0]!.id).expect(200);
  });

  it('a question whose chapter is gone since: 409 RESTORE_PARENT_GONE, nothing written', async () => {
    const chapters = (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionChapters;
    const saved = (
      await http(h)
        .put('/question-bank/chapters')
        .set(bearer(s.tokens.teacher))
        .send({
          subjectId: math,
          version: chapters.version,
          chapters: [
            ...chapters.chapters.map((c) => ({ id: c.id, name: c.name })),
            { name: 'বীজগণিত' },
          ],
        })
        .expect(200)
    ).body as QuestionChapters;
    const algebra = saved.chapters.find((c) => c.name === 'বীজগণিত')!.id;
    const q = (
      await http(h)
        .post('/question-bank/questions')
        .set(bearer(s.tokens.teacher))
        .send({
          subjectId: math,
          chapterId: algebra,
          kind: 'MCQ',
          language: 'bn',
          stem: 'x + 1 = 3 হলে x কত?',
          options: ['১', '২', '৩', '৪'],
          answer: 1,
        })
        .expect(201)
    ).body as QuestionView;
    await deleteQuestion(q.id).expect(204);
    // The chapter has no question now, so it can go.
    await http(h)
      .put('/question-bank/chapters')
      .set(bearer(s.tokens.teacher))
      .send({
        subjectId: math,
        version: saved.version,
        chapters: saved.chapters
          .filter((c) => c.id !== algebra)
          .map((c) => ({ id: c.id, name: c.name })),
      })
      .expect(200);
    const item = await itemOf(q.id);
    const refused = await restore(item.id).expect(409);
    expect(refused.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'chapter' });
    expect(await rows('questions', 'id', q.id)).toEqual([]);
    expect((await itemOf(q.id)).restoredAt).toBeNull();
  });

  it('a draft paper: its question in the bin is named ("restore it first"); then back as it was', async () => {
    const mcqs = [await question('২ + ২ = কত?'), await question('৩ × ৩ = কত?')];
    const cq = await question('একটি আয়তক্ষেত্রের দৈর্ঘ্য ১২ মিটার।', 'CQ');
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.id === math)!.id;
    const created = (
      await http(h)
        .post(`/exams/${exam.id}/subjects/${examSubjectId}/papers`)
        .set(bearer(s.tokens.teacher))
        .send({ title: 'বার্ষিক পরীক্ষা — গণিত', mcqMinutes: 30, cqMinutes: 150 })
        .expect(201)
    ).body as QuestionPaperView;
    const paper = (
      await http(h)
        .put(`${paperUrl(created)}/items`)
        .set(bearer(s.tokens.teacher))
        .send({
          version: created.version,
          items: [
            { questionId: cq.id, marks: 10 },
            ...mcqs.map((q) => ({ questionId: q.id, marks: 1 })),
          ],
        })
        .expect(200)
    ).body as QuestionPaperView;
    const before = {
      paper: await rows('question_papers', 'id', paper.id),
      items: await rows('question_paper_items', 'paper_id', paper.id),
    };
    expect(before.items).toHaveLength(3);
    await http(h).delete(paperUrl(paper)).set(bearer(s.tokens.teacher)).expect(204);
    // Unused now, a question of it can be deleted too.
    await deleteQuestion(mcqs[1]!.id).expect(204);
    const item = await itemOf(paper.id);
    const questionItem = await itemOf(mcqs[1]!.id);
    expect(item).toMatchObject({
      kind: 'QUESTION_PAPER',
      label: 'বার্ষিক পরীক্ষা — গণিত',
      summary: { examId: exam.id, examSubjectId, mcq: 2, cq: 1 },
    });
    const shown = await preview(item.id);
    expect(shown.body).toMatchObject({
      kind: 'QUESTION_PAPER',
      title: 'বার্ষিক পরীক্ষা — গণিত',
      more: 0,
    });
    expect(
      (shown.body as Extract<RecycleBinPreview['body'], { kind: 'QUESTION_PAPER' }>).questions.map(
        (x) => [x.section, x.line, x.inBin],
      ),
    ).toEqual(
      expect.arrayContaining([
        ['MCQ', '২ + ২ = কত?', false],
        ['MCQ', '৩ × ৩ = কত?', true],
      ]),
    );

    const refused = await restore(item.id).expect(409);
    expect(refused.body).toMatchObject({
      code: 'RESTORE_PARENT_GONE',
      parent: 'question',
      missing: 1,
      inBin: [{ binItemId: questionItem.id, label: '৩ × ৩ = কত?' }],
    });
    expect(await rows('question_papers', 'id', paper.id)).toEqual([]);
    await restore(questionItem.id).expect(200);
    await restore(item.id).expect(200);
    expect(await rows('question_papers', 'id', paper.id)).toEqual(before.paper);
    expect(await rows('question_paper_items', 'paper_id', paper.id)).toEqual(before.items);
    await http(h).get(paperUrl(paper)).set(bearer(s.tokens.teacher)).expect(200);
    const trail = await audits('question_paper', paper.id);
    expect(trail.slice(-2).map((a) => [a.action, a.newValues])).toEqual([
      ['DELETE', { binItemId: item.id }],
      ['CREATE', expect.objectContaining({ restoredFrom: item.id, items: 3 })],
    ]);
  });

  it('an upcoming routine version: back with its bell and cells; its date taken or come: 409', async () => {
    const created = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-08-01', note: 'শীতের রুটিন' })
        .expect(201)
    ).body as RoutineVersionView;
    const bell = (
      await http(h)
        .put(`/routine/versions/${created.id}/bell`)
        .set(bearer(s.tokens.admin))
        .send({
          periods: [
            { kind: 'CLASS', label: null, shiftId: null, startTime: '08:00', endTime: '08:40' },
            { kind: 'BREAK', label: 'টিফিন', shiftId: null, startTime: '08:40', endTime: '09:00' },
          ],
        })
        .expect(200)
    ).body as RoutineBellResponse;
    const editor = (
      await http(h)
        .get(`/routine/versions/${created.id}/editor?sectionId=${s.sections.six}`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as RoutineEditor;
    await http(h)
      .put(`/routine/versions/${created.id}/sections/${s.sections.six}`)
      .set(bearer(s.tokens.admin))
      .send({
        revision: editor.revision,
        cells: [
          {
            weekday: 6,
            periodId: bell.periods[0]!.id,
            subjectId: math,
            teacherId: null,
            roomId: null,
            note: null,
          },
        ],
      })
      .expect(200);
    const before = {
      version: await rows('routine_versions', 'id', created.id),
      periods: await rows('routine_periods', 'version_id', created.id),
      entries: await rows('routine_entries', 'version_id', created.id),
    };
    expect(before.periods).toHaveLength(2);
    expect(before.entries).toHaveLength(1);
    await http(h).delete(`/routine/versions/${created.id}`).set(bearer(s.tokens.admin)).expect(204);
    const item = await itemOf(created.id);
    expect(item).toMatchObject({
      kind: 'ROUTINE_VERSION',
      label: '2026-08-01',
      summary: { validFrom: '2026-08-01', note: 'শীতের রুটিন', periods: 2, cells: 1 },
    });
    expect((await preview(item.id)).body).toEqual({
      kind: 'ROUTINE_VERSION',
      periods: [
        { kind: 'CLASS', label: null, startTime: '08:00', endTime: '08:40' },
        { kind: 'BREAK', label: 'টিফিন', startTime: '08:40', endTime: '09:00' },
      ],
      sections: 1,
    });

    // Another version from that day since: its date is taken.
    const other = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-08-01' })
        .expect(201)
    ).body as RoutineVersionView;
    const taken = await restore(item.id).expect(409);
    expect(taken.body).toMatchObject({ code: 'RESTORE_TAKEN', taken: 'validFrom' });
    await http(h).delete(`/routine/versions/${other.id}`).set(bearer(s.tokens.admin)).expect(204);

    // Its start day come: too late (it would rewrite days past).
    clock.set('2026-08-01T04:00:00.000Z');
    await code(restore(item.id).expect(409), 'RESTORE_TOO_LATE');
    clock.set(T0);
    await restore(item.id).expect(200);
    expect(await rows('routine_versions', 'id', created.id)).toEqual(before.version);
    expect(await rows('routine_periods', 'version_id', created.id)).toEqual(before.periods);
    expect(await rows('routine_entries', 'version_id', created.id)).toEqual(before.entries);
    const audit = (
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'routine_version', entityId: created.id },
          orderBy: { createdAt: 'asc' },
        }),
      )
    ).map((a) => a.action);
    expect(audit.at(-1)).toBe('CREATE');
  });

  it('a table changed since the delete: 409 RESTORE_SCHEMA_CHANGED', async () => {
    const q = await question('পরিবর্তিত টেবিল');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    // As if a migration changed a column's type since: the snapshot says another.
    const owner = ownerClient();
    try {
      await withTenant(owner, s.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE recycle_bin_items
           SET snapshot = jsonb_set(snapshot, '{tables,0,types,0}', '"text"')
           WHERE id = $1::uuid`,
          item.id,
        ),
      );
    } finally {
      await owner.$disconnect();
    }
    const refused = await restore(item.id).expect(409);
    expect(refused.body).toMatchObject({ code: 'RESTORE_SCHEMA_CHANGED', table: 'questions' });
    expect(await rows('questions', 'id', q.id)).toEqual([]);
  });

  it('a column renamed or added since, in any table of any kind: 409 before the kind’s own checks', async () => {
    const q = await question('নাম বদলানো কলাম');
    await deleteQuestion(q.id).expect(204);
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.id === math)!.id;
    const paper = (
      await http(h)
        .post(`/exams/${exam.id}/subjects/${examSubjectId}/papers`)
        .set(bearer(s.tokens.teacher))
        .send({ title: 'কলাম বদলের পত্র', mcqMinutes: 30, cqMinutes: 150 })
        .expect(201)
    ).body as QuestionPaperView;
    await http(h).delete(paperUrl(paper)).set(bearer(s.tokens.teacher)).expect(204);
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-09-01' })
        .expect(201)
    ).body as RoutineVersionView;
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);

    const cases: [entityId: string, change: (x: Snapshot) => Snapshot, table: string][] = [
      [q.id, (x) => renamed(x, 'questions', 'subject_id', 'subject_ref'), 'questions'],
      [q.id, (x) => dropped(x, 'questions', 'chapter_id'), 'questions'],
      [paper.id, (x) => renamed(x, 'question_papers', 'status', 'state'), 'question_papers'],
      [paper.id, (x) => dropped(x, 'question_papers', 'covered_parts'), 'question_papers'],
      [paper.id, (x) => dropped(x, 'question_paper_items', 'marks'), 'question_paper_items'],
      [
        version.id,
        (x) => renamed(x, 'routine_versions', 'valid_from', 'starts_on'),
        'routine_versions',
      ],
      [version.id, (x) => dropped(x, 'routine_versions', 'academic_year_id'), 'routine_versions'],
      [version.id, (x) => renamed(x, 'routine_entries', 'room_id', 'place_id'), 'routine_entries'],
    ];
    for (const [entityId, change, table] of cases) {
      const item = await itemOf(entityId);
      const kept = await snapshotOf(item.id);
      await snapshotOf(item.id, change(kept));
      const refused = await restore(item.id);
      expect([refused.status, refused.body]).toEqual([
        409,
        expect.objectContaining({ code: 'RESTORE_SCHEMA_CHANGED', table }),
      ]);
      await snapshotOf(item.id, kept);
    }
    // Nothing was written: each comes back whole.
    for (const entityId of [q.id, paper.id, version.id]) {
      await restore((await itemOf(entityId)).id).expect(200);
    }
  });

  it('a preview of an item whose table changed since: the same 409, not fields missing', async () => {
    const q = await question('বদলানো টেবিলের ঝলক');
    await deleteQuestion(q.id).expect(204);
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-12-01' })
        .expect(201)
    ).body as RoutineVersionView;
    await http(h)
      .put(`/routine/versions/${version.id}/bell`)
      .set(bearer(s.tokens.admin))
      .send({
        periods: [
          { kind: 'CLASS', label: null, shiftId: null, startTime: '08:00', endTime: '08:40' },
        ],
      })
      .expect(200);
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);
    for (const [entityId, change, table] of [
      [q.id, (x: Snapshot) => renamed(x, 'questions', 'stem', 'body'), 'questions'],
      [
        version.id,
        (x: Snapshot) => renamed(x, 'routine_periods', 'start_time', 'starts_at'),
        'routine_periods',
      ],
    ] as const) {
      const item = await itemOf(entityId);
      const kept = await snapshotOf(item.id);
      await snapshotOf(item.id, change(kept));
      const refused = await http(h).get(`/recycle-bin/${item.id}`).set(bearer(s.tokens.admin));
      expect([refused.status, refused.body]).toEqual([
        409,
        expect.objectContaining({ code: 'RESTORE_SCHEMA_CHANGED', table }),
      ]);
      await snapshotOf(item.id, kept);
      await preview(item.id);
    }
  });

  it('two restores at once: one wins, the other is told it is restored already', async () => {
    const q = await question('একসাথে দুইবার');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    const [a, b] = await Promise.all([restore(item.id), restore(item.id, s.tokens.owner)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body).toMatchObject({ code: 'ALREADY_RESTORED' });
    expect(await rows('questions', 'id', q.id)).toHaveLength(1);
  });

  it('the module off: 403 MODULE_OFF (the bin itself stays open)', async () => {
    const q = await question('মডিউল বন্ধ');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    const p = platform(h, await platformAdminCookie(h));
    await p
      .put(`/platform/institutes/${s.tenantId}/modules/EXAMS`)
      .send({ enabled: false })
      .expect(200);
    try {
      expect((await list('?kind=QUESTION')).items.map((i) => i.id)).toContain(item.id);
      const refused = await restore(item.id).expect(403);
      expect(refused.body).toMatchObject({ code: 'MODULE_OFF', module: 'EXAMS' });
    } finally {
      await p
        .put(`/platform/institutes/${s.tenantId}/modules/EXAMS`)
        .send({ enabled: true })
        .expect(200);
    }
    await restore(item.id).expect(200);
  });

  it('another institute: nothing listed, its items 404', async () => {
    const q = await question('অন্য প্রতিষ্ঠান');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    const other = await createTenant(h, { modules: ['EXAMS'] });
    const admin = await addMember(h, other.id, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, admin.phone)).accessToken;
    expect((await list('', token)).items).toEqual([]);
    await http(h).get(`/recycle-bin/${item.id}`).set(bearer(token)).expect(404);
    await restore(item.id, token).expect(404);
    await restore(item.id).expect(200);
  });

  it('read-only: the owner lists; a restore is refused; the purge skips the institute', async () => {
    const t = await createTenant(h, { status: 'ARCHIVED', modules: ['EXAMS'] });
    const owner = await addMember(h, t.id, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    const itemId = randomUUID();
    const client = ownerClient();
    try {
      await withTenant(client, t.id, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                          deleted_by_id, deleted_at, purge_after, updated_at)
           SELECT $1::uuid, $2::uuid, 'QUESTION', gen_random_uuid(), 'পুরনো প্রশ্ন', '{}',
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

  it('the purge: items past their 30 days go with their held files, a restored one’s file stays', async () => {
    const kept = await question('ফেরত আনা ছবির প্রশ্ন');
    await withPicture(kept.id);
    await deleteQuestion(kept.id).expect(204);
    const restored = await itemOf(kept.id);
    await restore(restored.id).expect(200);
    const gone = await question('মুছে যাওয়া ছবির প্রশ্ন');
    await withPicture(gone.id);
    await deleteQuestion(gone.id).expect(204);
    const purged = await itemOf(gone.id);
    const fresh = await question('নতুন মোছা প্রশ্ন');
    await deleteQuestion(fresh.id).expect(204);
    const young = await itemOf(fresh.id);
    const files = await pictureFiles();
    // 29 days: kept; 31 days: past.
    await age(young.id, 29);
    await age(restored.id, 31);
    await age(purged.id, 31);

    const retention = h.app.get(LogRetentionService);
    expect(await retention.purgeRecycleBin(s.tenantId)).toEqual({
      items: 2,
      files: 1,
      leftBehind: 0,
    });
    const left = (await list()).items.map((i) => i.id);
    expect(left).toContain(young.id);
    expect(left).not.toContain(restored.id);
    expect(left).not.toContain(purged.id);
    expect(await pictureFiles()).toBe(files - 1);
    // The restored question keeps its picture.
    await http(h)
      .get(`/question-bank/questions/${kept.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
    await http(h).get(`/recycle-bin/${purged.id}`).set(bearer(s.tokens.admin)).expect(404);
    const [entry] = await audits('recycle_bin_item', purged.id).then((a) =>
      a.filter((x) => x.action === 'DELETE'),
    );
    expect(entry).toMatchObject({
      actorUserId: null,
      oldValues: {
        kind: 'QUESTION',
        entityId: gone.id,
        labelLength: [...recycleBinLabel('মুছে যাওয়া ছবির প্রশ্ন')].length,
        restored: false,
        files: 1,
      },
      newValues: { purged: true },
    });
    expect(JSON.stringify(entry!.oldValues)).not.toContain('ছবির');
    // Nothing more the second time.
    expect(await retention.purgeRecycleBin(s.tenantId)).toEqual({
      items: 0,
      files: 0,
      leftBehind: 0,
    });
  });

  it('300 items with pictures due one night: one delete for each batch’s files, no query per file', async () => {
    const retention = h.app.get(LogRetentionService);
    await retention.purgeRecycleBin(s.tenantId);
    const jobs = h.app.get(TenantJobRunner);
    const store = h.app.get<FileStore>(FILE_STORE);
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    /** The institute's total and count (none yet when this test runs alone). */
    const usage = async () => {
      const row = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.storedFileUsage.findFirst({ select: { bytesUsed: true, fileCount: true } }),
      );
      return { bytes: Number(row?.bytesUsed ?? 0), files: row?.fileCount ?? 0 };
    };
    const before = await usage();
    const fileIds: string[] = [];
    for (let chunk = 0; chunk < 6; chunk++) {
      await jobs.run(s.tenantId, async () => {
        for (let i = 0; i < 50; i++) {
          const file: PutFile = {
            kind: 'QUESTION_IMAGE',
            mime: 'image/png',
            bytes: png,
            width: 4,
            height: 4,
          };
          fileIds.push((await store.put(file)).id);
        }
      });
    }
    const client = ownerClient();
    try {
      await withTenant(client, s.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                          held_file_ids, deleted_by_id, deleted_at, purge_after,
                                          updated_at)
           SELECT gen_random_uuid(), $1::uuid, 'QUESTION', gen_random_uuid(), 'ছবির প্রশ্ন ' || f.n,
                  '{}', '{"tables": []}', ARRAY[f.id], $2::uuid, x.at, x.at + interval '30 days',
                  now()
           FROM unnest($3::uuid[]) WITH ORDINALITY AS f(id, n),
                (SELECT now() - interval '31 days' AS at) x`,
          s.tenantId,
          s.userIds.admin,
          fileIds,
        ),
      );
    } finally {
      await client.$disconnect();
    }
    const each = [vi.spyOn(store, 'meta'), vi.spyOn(store, 'delete')];
    const batched = vi.spyOn(store, 'deleteMany');

    expect(await retention.purgeRecycleBin(s.tenantId)).toEqual({
      items: 300,
      files: 300,
      leftBehind: 0,
    });

    // No query per file (a night of many could otherwise pass the job's 15 s and never purge):
    // one delete for each batch's files.
    for (const spy of each) expect(spy).not.toHaveBeenCalled();
    expect(batched.mock.calls.length).toBe(Math.ceil(300 / BIN_PURGE_BATCH));
    expect(batched.mock.calls.flatMap(([ids]) => ids).sort()).toEqual([...fileIds].sort());
    expect(await usage()).toEqual(before);
    expect(
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.storedFile.count({ where: { id: { in: fileIds } } }),
      ),
    ).toBe(0);
  });

  it('a late or long run never purges an item on the last day the list shows; the next night’s does', async () => {
    // A day three days back (the database's times are real; the run's time is given).
    const day = todayIn('Asia/Dhaka', new Date(Date.now() - 3 * 86_400_000));
    const dhaka = (d: string, time: string) => wallClockToUtc(`${d} ${time}`, 'Asia/Dhaka');
    /** A deleted question's item, as if its 30 days ended at `due`. */
    const dueAt = async (stem: string, due: Date) => {
      const q = await question(stem);
      await deleteQuestion(q.id).expect(204);
      const item = await itemOf(q.id);
      const owner = ownerClient();
      try {
        await withTenant(owner, s.tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE recycle_bin_items
             SET deleted_at = $2::timestamptz - interval '30 days', purge_after = $2::timestamptz
             WHERE id = $1::uuid`,
            item.id,
            due.toISOString(),
          ),
        );
      } finally {
        await owner.$disconnect();
      }
      return item.id;
    };
    // Deleted at 04:00 thirty days before: its last day is `day`.
    const lastDayToday = await dueAt('শেষ দিনে দেরির কাজ', dhaka(day, '04:00:00'));
    // Due at 01:30 that day: its last day was the day before.
    const lastDayGone = await dueAt('আগের দিন শেষ', dhaka(day, '01:30:00'));
    const shown = (await list()).items;
    expect(shown.find((i) => i.id === lastDayToday)!.lastDay).toBe(day);
    expect(shown.find((i) => i.id === lastDayGone)!.lastDay).toBe(addDays(day, -1));

    const retention = h.app.get(LogRetentionService);
    const left = async () => (await list()).items.map((i) => i.id);
    // The worker down from 01:00 to 09:00, or a sweep reaching the institute at 03:30: too late
    // for an item on its last day, never too late for one whose last day is over.
    for (const late of ['03:30:00', '09:00:00']) {
      await retention.purgeRecycleBin(s.tenantId, undefined, dhaka(day, late));
      expect(await left(), late).toContain(lastDayToday);
      expect(await left(), late).not.toContain(lastDayGone);
    }
    // The next night's run, on time.
    await retention.purgeRecycleBin(s.tenantId, undefined, dhaka(addDays(day, 1), '01:05:00'));
    expect(await left()).not.toContain(lastDayToday);
  });

  it('the nightly sweep runs it for each institute, with a line of its own', async () => {
    const q = await question('রাতের পরিষ্কার');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    await age(item.id, 31);
    const closed = await createTenant(h, { status: 'ARCHIVED' });
    const retention = h.app.get(LogRetentionService);
    vi.spyOn(retention, 'institutes').mockResolvedValue([s.tenantId, closed.id]);
    const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await retention.sweep();

    expect(errors).not.toHaveBeenCalled();
    const lines = info.mock.calls.map((c) => c[0]);
    expect(lines).toContain(`Recycle bin for ${s.tenantId}: 1 items purged, 0 files deleted`);
    expect(lines).toContain(
      'Recycle bin purge: 2 institutes, 1 items purged, 0 files deleted, 1 read-only skipped, 0 failures',
    );
    await http(h).get(`/recycle-bin/${item.id}`).set(bearer(s.tokens.admin)).expect(404);
  });

  it('a question whose subject or picture is gone since: 409 RESTORE_PARENT_GONE naming it', async () => {
    const subject = (
      await http(h)
        .post('/setup/subjects')
        .set(bearer(s.tokens.admin))
        .send({
          classLevelId: s.class6,
          code: 'BIN_GONE',
          nameBn: 'বিন বিষয়',
          nameEn: 'Bin subject',
        })
        .expect(201)
    ).body as { id: string };
    const lone = (
      await http(h)
        .post('/question-bank/questions')
        .set(bearer(s.tokens.admin))
        .send({
          subjectId: subject.id,
          kind: 'MCQ',
          language: 'bn',
          stem: 'যে বিষয় নেই',
          options: ['এক', 'দুই', 'তিন', 'চার'],
          answer: 1,
        })
        .expect(201)
    ).body as QuestionView;
    await deleteQuestion(lone.id, s.tokens.admin).expect(204);
    await http(h).delete(`/setup/subjects/${subject.id}`).set(bearer(s.tokens.admin)).expect(204);
    const orphan = await itemOf(lone.id);
    const refused = await restore(orphan.id).expect(409);
    expect(refused.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'subject' });
    expect(await rows('questions', 'id', lone.id)).toEqual([]);

    // The picture it held, gone another way (never by the bin while it holds it).
    const pictured = await question('যে ছবি নেই');
    await withPicture(pictured.id);
    await deleteQuestion(pictured.id).expect(204);
    const item = await itemOf(pictured.id);
    const fileId = (await snapshotOf(item.id)).tables[0]!.rows[0]!['picture_file_id'] as string;
    await h.app
      .get(TenantJobRunner)
      .run(s.tenantId, () => h.app.get<FileStore>(FILE_STORE).delete(fileId));
    const noPicture = await restore(item.id).expect(409);
    expect(noPicture.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'picture' });
    expect(await rows('questions', 'id', pictured.id)).toEqual([]);
  });

  it('a draft paper whose exam subject or part is gone, or whose exam is archived: 409', async () => {
    const created = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধ-বার্ষিক পরীক্ষা',
          nameEn: 'Half-yearly exam',
          startsOn: '2026-09-01',
          endsOn: '2026-09-15',
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    const setClass = async () =>
      (
        await http(h)
          .put(`/exams/${created.id}/classes`)
          .set(bearer(s.tokens.admin))
          .send({ classLevelIds: [s.class6] })
          .expect(200)
      ).body as ExamDetail;
    let half = await setClass();
    const examClass = half.classes[0]!;
    const subjectIds = examClass.subjects.map((x) => x.subject.id);
    const mathOf = (e: ExamDetail) => e.classes[0]!.subjects.find((x) => x.subject.id === math)!.id;
    /** A draft paper of the exam's maths, deleted at once; its bin item. */
    const binnedPaper = async (title: string) => {
      const paper = (
        await http(h)
          .post(`/exams/${half.id}/subjects/${mathOf(half)}/papers`)
          .set(bearer(s.tokens.teacher))
          .send({ title, mcqMinutes: 30, cqMinutes: 150 })
          .expect(201)
      ).body as QuestionPaperView;
      await http(h).delete(paperUrl(paper)).set(bearer(s.tokens.teacher)).expect(204);
      return { paper, item: await itemOf(paper.id) };
    };
    const setSubjects = async (ids: string[]) =>
      (
        await http(h)
          .put(`/exams/${half.id}/classes/${examClass.id}/subjects`)
          .set(bearer(s.tokens.admin))
          .send({ subjectIds: ids })
          .expect(200)
      ).body as ExamDetail;

    // Its exam subject: maths dropped from the exam (and added again: another exam subject).
    const dropped = await binnedPaper('বাদ পড়া বিষয়ের পত্র');
    await setSubjects(subjectIds.filter((id) => id !== math));
    half = await setSubjects(subjectIds);
    const gone = await restore(dropped.item.id).expect(409);
    expect(gone.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'examSubject' });
    expect(await rows('question_papers', 'id', dropped.paper.id)).toEqual([]);

    // A part it covers: the MCQ part made again (another way than the setup, as in
    // question-papers.e2e-spec.ts) is there; gone, the restore names it.
    const parted = await binnedPaper('যে অংশ নেই');
    const mcq = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const row = await tx.examSubjectComponent.findFirstOrThrow({
        where: { examSubjectId: mathOf(half), key: 'MCQ' },
      });
      await tx.examSubjectComponent.delete({ where: { id: row.id } });
      return row;
    });
    const noPart = await restore(parted.item.id).expect(409);
    expect(noPart.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'part', key: 'MCQ' });
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.examSubjectComponent.create({
        data: {
          tenantId: mcq.tenantId,
          examSubjectId: mcq.examSubjectId,
          key: mcq.key,
          kind: mcq.kind,
          nameBn: mcq.nameBn,
          nameEn: mcq.nameEn,
          fullMarks: mcq.fullMarks,
          passMarks: mcq.passMarks,
          sortOrder: mcq.sortOrder,
        },
      }),
    );

    // Its exam archived: nothing comes back into it.
    const archived = await binnedPaper('আর্কাইভ করা পরীক্ষার পত্র');
    await http(h).post(`/exams/${half.id}/open`).set(bearer(s.tokens.admin)).expect(200);
    await http(h).post(`/exams/${half.id}/archive`).set(bearer(s.tokens.admin)).expect(200);
    await code(restore(archived.item.id).expect(409), 'ARCHIVED');
    expect(await rows('question_papers', 'id', archived.paper.id)).toEqual([]);
    await http(h).post(`/exams/${half.id}/reopen`).set(bearer(s.tokens.admin)).expect(200);
    // Each refusal wrote nothing: both come back now.
    await restore(parted.item.id).expect(200);
    await restore(archived.item.id).expect(200);
  });

  it('a routine version whose year, shift, section or room is gone since: 409 naming it', async () => {
    // Its academic year: a year of its own, deleted once the version is.
    const year = (
      await http(h)
        .post('/setup/academic-years')
        .set(bearer(s.tokens.admin))
        .send({ name: 'বিন ২০২৭', startDate: '2027-01-01', endDate: '2027-12-31' })
        .expect(201)
    ).body as { id: string };
    const yearVersion = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: year.id, validFrom: '2027-01-05' })
        .expect(201)
    ).body as RoutineVersionView;
    await http(h)
      .delete(`/routine/versions/${yearVersion.id}`)
      .set(bearer(s.tokens.admin))
      .expect(204);
    await http(h)
      .delete(`/setup/academic-years/${year.id}`)
      .set(bearer(s.tokens.admin))
      .expect(204);
    const noYear = await restore((await itemOf(yearVersion.id)).id).expect(409);
    expect(noYear.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent: 'academicYear' });

    // Its shift, section and room: made for it, then deleted one by one (the checks' order is
    // shift, section, subject, room, so each refusal names the one just gone).
    const shift = (
      await http(h)
        .post('/setup/shifts')
        .set(bearer(s.tokens.admin))
        .send({ nameBn: 'বিন দিবা', nameEn: 'Bin day', startTime: '12:00', endTime: '17:00' })
        .expect(201)
    ).body as { id: string };
    const section = (
      await http(h)
        .post('/setup/sections')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, classLevelId: s.class6, name: 'বিন', shiftId: shift.id })
        .expect(201)
    ).body as { id: string };
    const room = (
      await http(h)
        .post('/routine/rooms')
        .set(bearer(s.tokens.admin))
        .send({ name: 'বিন কক্ষ' })
        .expect(201)
    ).body as { id: string };
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-10-01' })
        .expect(201)
    ).body as RoutineVersionView;
    const bell = (
      await http(h)
        .put(`/routine/versions/${version.id}/bell`)
        .set(bearer(s.tokens.admin))
        .send({
          periods: [
            { kind: 'CLASS', label: null, shiftId: shift.id, startTime: '12:00', endTime: '12:40' },
          ],
        })
        .expect(200)
    ).body as RoutineBellResponse;
    const editor = (
      await http(h)
        .get(`/routine/versions/${version.id}/editor?sectionId=${section.id}`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as RoutineEditor;
    await http(h)
      .put(`/routine/versions/${version.id}/sections/${section.id}`)
      .set(bearer(s.tokens.admin))
      .send({
        revision: editor.revision,
        cells: [
          {
            weekday: 6,
            periodId: bell.periods[0]!.id,
            subjectId: math,
            teacherId: null,
            roomId: room.id,
            note: null,
          },
        ],
      })
      .expect(200);
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);
    const item = await itemOf(version.id);
    for (const [url, parent] of [
      [`/routine/rooms/${room.id}`, 'room'],
      [`/setup/sections/${section.id}`, 'section'],
      [`/setup/shifts/${shift.id}`, 'shift'],
    ] as const) {
      await http(h).delete(url).set(bearer(s.tokens.admin)).expect(204);
      const refused = await restore(item.id).expect(409);
      expect(refused.body).toMatchObject({ code: 'RESTORE_PARENT_GONE', parent, missing: 1 });
      expect(await rows('routine_versions', 'id', version.id)).toEqual([]);
    }
  });

  it('its id used again since, for each kind: 409 RESTORE_TAKEN (taken: id), nothing written', async () => {
    const q = await question('যার আইডি আবার নেওয়া');
    await deleteQuestion(q.id).expect(204);
    const examSubjectId = exam.classes[0]!.subjects.find((x) => x.subject.id === math)!.id;
    const paper = (
      await http(h)
        .post(`/exams/${exam.id}/subjects/${examSubjectId}/papers`)
        .set(bearer(s.tokens.teacher))
        .send({ title: 'আইডি নেওয়া পত্র', mcqMinutes: 30, cqMinutes: 150 })
        .expect(201)
    ).body as QuestionPaperView;
    await http(h).delete(paperUrl(paper)).set(bearer(s.tokens.teacher)).expect(204);
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-12-15' })
        .expect(201)
    ).body as RoutineVersionView;
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);
    const jobs = h.app.get(TenantJobRunner);
    const db = h.app.get(Db);
    for (const [entityId, table] of [
      [q.id, 'questions'],
      [paper.id, 'question_papers'],
      [version.id, 'routine_versions'],
    ] as const) {
      const item = await itemOf(entityId);
      // Its row made again under its id (as only a bug or a restore elsewhere could).
      const root = (await snapshotOf(item.id)).tables[0]! as BinTable;
      expect(root.table).toBe(table);
      await jobs.run(s.tenantId, () => restoreTable(db.tx, root));
      const refused = await restore(item.id).expect(409);
      expect(refused.body, table).toMatchObject({ code: 'RESTORE_TAKEN', taken: 'id' });
      // The item stays to restore once the id is free again.
      expect((await itemOf(entityId)).id).toBe(item.id);
    }
  });

  it('a routine version whose subject is gone since: 409 RESTORE_PARENT_GONE naming it', async () => {
    const subject = (
      await http(h)
        .post('/setup/subjects')
        .set(bearer(s.tokens.admin))
        .send({
          classLevelId: s.class6,
          code: 'BIN_ROUTINE',
          nameBn: 'রুটিনের বিষয়',
          nameEn: 'Routine subject',
        })
        .expect(201)
    ).body as { id: string };
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: s.yearId, validFrom: '2026-12-20' })
        .expect(201)
    ).body as RoutineVersionView;
    const bell = (
      await http(h)
        .put(`/routine/versions/${version.id}/bell`)
        .set(bearer(s.tokens.admin))
        .send({
          periods: [
            { kind: 'CLASS', label: null, shiftId: null, startTime: '08:00', endTime: '08:40' },
          ],
        })
        .expect(200)
    ).body as RoutineBellResponse;
    const editor = (
      await http(h)
        .get(`/routine/versions/${version.id}/editor?sectionId=${s.sections.six}`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as RoutineEditor;
    await http(h)
      .put(`/routine/versions/${version.id}/sections/${s.sections.six}`)
      .set(bearer(s.tokens.admin))
      .send({
        revision: editor.revision,
        cells: [
          {
            weekday: 6,
            periodId: bell.periods[0]!.id,
            subjectId: subject.id,
            teacherId: null,
            roomId: null,
            note: null,
          },
        ],
      })
      .expect(200);
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);
    await http(h).delete(`/setup/subjects/${subject.id}`).set(bearer(s.tokens.admin)).expect(204);
    const refused = await restore((await itemOf(version.id)).id).expect(409);
    expect(refused.body).toMatchObject({
      code: 'RESTORE_PARENT_GONE',
      parent: 'subject',
      missing: 1,
    });
    expect(await rows('routine_versions', 'id', version.id)).toEqual([]);
  });

  it('a routine version whose day is no longer in its year (the dates edited since): 409 OUTSIDE_YEAR', async () => {
    const year = (
      await http(h)
        .post('/setup/academic-years')
        .set(bearer(s.tokens.admin))
        .send({ name: 'বিন ২০২৮', startDate: '2028-01-01', endDate: '2028-12-31' })
        .expect(201)
    ).body as { id: string };
    const version = (
      await http(h)
        .post('/routine/versions')
        .set(bearer(s.tokens.admin))
        .send({ academicYearId: year.id, validFrom: '2028-01-10' })
        .expect(201)
    ).body as RoutineVersionView;
    await http(h).delete(`/routine/versions/${version.id}`).set(bearer(s.tokens.admin)).expect(204);
    const item = await itemOf(version.id);
    const setDates = (startDate: string, endDate: string) =>
      http(h)
        .put(`/setup/academic-years/${year.id}`)
        .set(bearer(s.tokens.admin))
        .send({ name: 'বিন ২০২৮', startDate, endDate })
        .expect(200);

    for (const [start, end] of [
      ['2028-02-01', '2028-12-31'],
      ['2027-07-01', '2028-01-09'],
    ]) {
      await setDates(start!, end!);
      const refused = await restore(item.id).expect(409);
      expect(refused.body).toMatchObject({ code: 'OUTSIDE_YEAR', validFrom: '2028-01-10' });
      expect(await rows('routine_versions', 'id', version.id)).toEqual([]);
    }
    await setDates('2028-01-01', '2028-12-31');
    await restore(item.id).expect(200);
  });

  it('the database’s backstops: a key taken is RESTORE_TAKEN, a row it points at gone RESTORE_PARENT_GONE', async () => {
    const q = await question('ডেটাবেসের পাহারা');
    const jobs = h.app.get(TenantJobRunner);
    const db = h.app.get(Db);
    const table = await jobs.run(s.tenantId, () =>
      snapshotTable(db.tx, 'questions', Prisma.sql`id = ${q.id}::uuid`),
    );
    // The row is still there: its id is taken.
    await expect(jobs.run(s.tenantId, () => restoreTable(db.tx, table))).rejects.toMatchObject({
      response: { code: 'RESTORE_TAKEN', table: 'questions' },
    });
    // Under a new id, with a subject that is not there.
    const stray: BinTable = {
      ...table,
      rows: table.rows.map((r) => ({ ...r, id: randomUUID(), subject_id: randomUUID() })),
    };
    await expect(jobs.run(s.tenantId, () => restoreTable(db.tx, stray))).rejects.toMatchObject({
      response: { code: 'RESTORE_PARENT_GONE', table: 'questions', parent: null },
    });
  });

  it('the last day shown is the last whole day before the nightly run that purges it', async () => {
    const q = await question('শেষ দিন');
    await deleteQuestion(q.id).expect(204);
    const item = await itemOf(q.id);
    /** As the owner role: the item as if deleted at `deletedAt`. */
    const deletedAt = async (iso: string) => {
      const owner = ownerClient();
      try {
        await withTenant(owner, s.tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE recycle_bin_items
             SET deleted_at = $2::timestamptz, purge_after = $2::timestamptz + interval '30 days'
             WHERE id = $1::uuid`,
            item.id,
            iso,
          ),
        );
      } finally {
        await owner.$disconnect();
      }
      return (await list()).items.find((i) => i.id === item.id)!.lastDay;
    };
    // 10:00 in Dhaka on 17 June: all of 17 July (the 01:00 run on the 18th purges it).
    expect(await deletedAt('2026-06-17T04:00:00.000Z')).toBe('2026-07-17');
    // 00:30 in Dhaka on 17 June: the 01:00 run on 17 July purges it, so 16 July.
    expect(await deletedAt('2026-06-16T18:30:00.000Z')).toBe('2026-07-16');
  });

  it('the list: newest first, by kind, 50 a page with the next page’s key', async () => {
    const all = await list();
    expect(all.items.length).toBeGreaterThan(0);
    const ids = all.items.map((i) => i.id);
    expect([...ids].sort().reverse()).toEqual(ids);
    expect(
      (await list('?kind=ROUTINE_VERSION')).items.every((i) => i.kind === 'ROUTINE_VERSION'),
    ).toBe(true);
    // STUDENT is a kind since the owner's decision of 20 Dec 2026 (recycle-bin-people); STAFF not.
    await http(h).get('/recycle-bin?kind=STAFF').set(bearer(s.tokens.admin)).expect(400);
    // Past the page: the next key, then the rest (made by the owner role, beyond 50).
    const client = ownerClient();
    try {
      await withTenant(client, s.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO recycle_bin_items (id, tenant_id, kind, entity_id, label, summary, snapshot,
                                          deleted_by_id, updated_at)
           SELECT gen_random_uuid(), $1::uuid, 'QUESTION', gen_random_uuid(), 'প্রশ্ন ' || n, '{}',
                  '{"tables": []}', $2::uuid, now()
           FROM generate_series(1, 50) n`,
          s.tenantId,
          s.userIds.admin,
        ),
      );
    } finally {
      await client.$disconnect();
    }
    const first = await list();
    expect(first.items).toHaveLength(50);
    expect(first.next).toBe(first.items.at(-1)!.id);
    const second = await list(`?before=${first.next}`);
    expect(second.items.length).toBe(all.items.length);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(
      50 + all.items.length,
    );
  });
});
