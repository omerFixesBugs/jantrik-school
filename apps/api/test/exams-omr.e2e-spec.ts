import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  omrStamps,
  scoreOmr,
  type ExamDetail,
  type MarkSheetView,
  type OmrConfirmResult,
  type OmrCsvPreview,
  type OmrPrintView,
  type OmrRescoreResult,
  type OmrResultsView,
  type OmrSubjectView,
  type QuestionChapters,
  type QuestionPaperView,
  type QuestionView,
} from '@jantrik/shared';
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

// Exam tools part 3a (docs/exams.md → OMR sheets): an exam subject's answer keys per MCQ part and
// set (typed, with 409 STALE; or copied from its locked paper), results typed or from a CSV
// (preview: nothing saved), and a confirm that scores them and writes only the MCQ part through the
// marks sheet's save (its submissionId replay and audit; refused when the sheet is submitted or
// locked). Who (ET-3a.5): OWNER/ADMIN and the subject's teachers; the keys only for a teacher of
// an active section (the question papers' rule); another subject's teacher 403, a guardian 403,
// another institute 404.

describe('OMR sheets (exam tools 3a)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let exam: ExamDetail;
  /** Exam subjects of class 6: Mathematics (CQ 70 + MCQ 30), Bangla, English (written only). */
  let math: string;
  let ban: string;
  let eng: string;
  let paper: QuestionPaperView;
  let draft: QuestionPaperView;

  const omr = (examSubjectId = math) => `/exams/${exam.id}/subjects/${examSubjectId}/omr`;
  const overview = async (token = s.tokens.teacher, examSubjectId = math) =>
    (await http(h).get(omr(examSubjectId)).set(bearer(token)).expect(200)).body as OmrSubjectView;
  const keysOf = async (token = s.tokens.teacher) => (await overview(token)).parts[0]!.keys;
  const stampsOf = async () => omrStamps(await keysOf());
  const putKey = (body: Record<string, unknown>, token = s.tokens.teacher, es = math) =>
    http(h)
      .put(`${omr(es)}/keys`)
      .set(bearer(token))
      .send({ partKey: 'MCQ', setCode: 'A', updatedAt: null, ...body });
  const fromPaper = (body: Record<string, unknown>, token = s.tokens.teacher) =>
    http(h)
      .post(`${omr()}/keys/from-paper`)
      .set(bearer(token))
      .send({ partKey: 'MCQ', paperId: paper.id, ...body });
  const resultsOf = (sectionId: string, token = s.tokens.teacher) =>
    http(h).get(`${omr()}/results`).query({ sectionId, part: 'MCQ' }).set(bearer(token));
  const results = async (token = s.tokens.teacher) =>
    (await resultsOf(s.sections.six, token).expect(200)).body as OmrResultsView;
  const confirm = (body: Record<string, unknown>, token = s.tokens.teacher) =>
    http(h)
      .post(`${omr()}/results/confirm`)
      .set(bearer(token))
      .send({
        sectionId: s.sections.six,
        partKey: 'MCQ',
        submissionId: randomUUID(),
        source: 'TYPED',
        ...body,
      });
  const preview = (csv: string, token = s.tokens.teacher, sectionId = s.sections.six) =>
    http(h)
      .post(`${omr()}/results/preview`)
      .set(bearer(token))
      .send({ sectionId, partKey: 'MCQ', csv });
  const sheet = async (sectionId = s.sections.six, token = s.tokens.teacher) =>
    (
      await http(h)
        .get('/exams/sheets')
        .query({ examSubjectId: math, sectionId })
        .set(bearer(token))
        .expect(200)
    ).body as MarkSheetView;
  /** The marks sheet saved as it is, but for the MCQ marks given ("a": absent). */
  const saveSheet = async (
    mcq: Record<string, string>,
    sectionId = s.sections.six,
    token = s.tokens.teacher,
  ) => {
    const current = await sheet(sectionId, token);
    const text = (m: { scoreH: number | null; absent: boolean } | undefined) =>
      m?.absent ? 'a' : m?.scoreH != null ? String(m.scoreH / 100) : '';
    await http(h)
      .put('/exams/sheets')
      .set(bearer(token))
      .send({
        examSubjectId: math,
        sectionId,
        action: 'SAVE',
        submissionId: randomUUID(),
        baseVersion: current.sheet.version,
        entries: current.students.flatMap((st) =>
          (['CQ', 'MCQ'] as const).map((key) => ({
            studentId: st.studentId,
            key,
            value:
              key === 'MCQ' && mcq[st.studentId] !== undefined
                ? mcq[st.studentId]
                : text(st.marks[key]),
          })),
        ),
      })
      .expect(200);
  };
  /** The marks sheet submitted as it is (a CQ mark not entered yet: 40). */
  const submitSheet = async (sectionId: string, token: string) => {
    const current = await sheet(sectionId, token);
    await http(h)
      .put('/exams/sheets')
      .set(bearer(token))
      .send({
        examSubjectId: math,
        sectionId,
        action: 'SUBMIT',
        submissionId: randomUUID(),
        baseVersion: current.sheet.version,
        entries: current.students.flatMap((st) =>
          (['CQ', 'MCQ'] as const).map((key) => {
            const m = st.marks[key];
            const value = m?.absent ? 'a' : m?.scoreH != null ? String(m.scoreH / 100) : '40';
            return { studentId: st.studentId, key, value };
          }),
        ),
      })
      .expect(200);
    return current.sheet.id!;
  };
  const returnSheet = (id: string) =>
    http(h)
      .post(`/exams/sheets/${id}/return`)
      .set(bearer(s.tokens.admin))
      .send({ note: 'কী বদলাবে' })
      .expect(200);
  const rescore = (body: Record<string, unknown>, token = s.tokens.teacher) =>
    http(h)
      .post(`${omr()}/keys/rescore`)
      .set(bearer(token))
      .send({ partKey: 'MCQ', setCode: 'B', submissionId: randomUUID(), ...body });
  const audits = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );
  const scans = () =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.omrScan.findMany({ where: { examSubjectId: math }, orderBy: { createdAt: 'asc' } }),
    );
  const code = async (res: Promise<{ body: unknown }>, expected: string) =>
    expect(((await res).body as { code?: string }).code).toBe(expected);
  /** 30 answers: the n-th question's option is (n + shift) mod 4. */
  const cycle = (shift = 0, count = 30) => Array.from({ length: count }, (_, i) => (i + shift) % 4);

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    const assign = (section: string, assignments: { subjectId: string; userIds: string[] }[]) =>
      http(h)
        .put(`/exams/setup/sections/${section}/subject-teachers`)
        .set(bearer(s.tokens.admin))
        .send({ assignments })
        .expect(200);
    // Mathematics: `teacher` in 6 ক, `otherTeacher` in 6 খ; Bangla in 6 ক: `otherTeacher`.
    await assign(s.sections.six, [
      { subjectId: s.subjects.six['MATH']!, userIds: [s.userIds.teacher] },
      { subjectId: s.subjects.six['BAN']!, userIds: [s.userIds.otherTeacher] },
    ]);
    await assign(s.sections.sixB, [
      { subjectId: s.subjects.six['MATH']!, userIds: [s.userIds.otherTeacher] },
    ]);
    exam = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক',
          nameEn: 'Half-yearly',
          startsOn: `${s.year}-06-01`,
          endsOn: `${s.year}-06-15`,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${exam.id}/classes`)
      .set(bearer(s.tokens.admin))
      .send({ classLevelIds: [s.class6] })
      .expect(200);
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    const subjects = exam.classes[0]!.subjects;
    math = subjects.find((x) => x.subject.code === 'MATH')!.id;
    ban = subjects.find((x) => x.subject.code === 'BAN')!.id;
    eng = subjects.find((x) => x.subject.code === 'ENG')!.id;

    // A locked Mathematics paper with two sets: 30 one-mark MCQs and "any 7" of 8 CQs.
    const chapters = (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${s.subjects.six['MATH']}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionChapters;
    const chapterId = (
      (
        await http(h)
          .put('/question-bank/chapters')
          .set(bearer(s.tokens.teacher))
          .send({
            subjectId: s.subjects.six['MATH'],
            version: chapters.version,
            chapters: [{ name: 'বাস্তব সংখ্যা' }],
          })
          .expect(200)
      ).body as QuestionChapters
    ).chapters[0]!.id;
    const items: { questionId: string; marks: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const q = (
        await http(h)
          .post('/question-bank/questions')
          .set(bearer(s.tokens.teacher))
          .send({
            subjectId: s.subjects.six['MATH'],
            chapterId,
            kind: 'CQ',
            language: 'bn',
            stem: `উদ্দীপক ${i + 1}`,
            cqTemplate: 'FOUR_LEVELS',
            parts: [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${i}-${marks}`, marks })),
          })
          .expect(201)
      ).body as QuestionView;
      items.push({ questionId: q.id, marks: 10 });
    }
    for (let i = 0; i < 30; i++) {
      const q = (
        await http(h)
          .post('/question-bank/questions')
          .set(bearer(s.tokens.teacher))
          .send({
            subjectId: s.subjects.six['MATH'],
            chapterId,
            kind: 'MCQ',
            language: 'bn',
            stem: `${i + 1} + ${i + 2} = কত?`,
            options: [0, 1, 2, 3].map((k) => `উত্তর ${i}-${k}`),
            answer: (i * 3) % 4,
          })
          .expect(201)
      ).body as QuestionView;
      items.push({ questionId: q.id, marks: 1 });
    }
    const papers = `/exams/${exam.id}/subjects/${math}/papers`;
    const created = (
      await http(h)
        .post(papers)
        .set(bearer(s.tokens.teacher))
        .send({
          title: 'অর্ধবার্ষিক — গণিত',
          mcqMinutes: 30,
          cqMinutes: 150,
          cqAnswerCount: 7,
          setCount: 2,
        })
        .expect(201)
    ).body as QuestionPaperView;
    const filled = (
      await http(h)
        .put(`${papers}/${created.id}/items`)
        .set(bearer(s.tokens.teacher))
        .send({ version: created.version, items })
        .expect(200)
    ).body as QuestionPaperView;
    paper = (
      await http(h)
        .post(`${papers}/${created.id}/lock`)
        .set(bearer(s.tokens.admin))
        .send({ version: filled.version, questionsVersion: filled.questionsVersion })
        .expect(200)
    ).body as QuestionPaperView;
    draft = (
      await http(h)
        .post(papers)
        .set(bearer(s.tokens.teacher))
        .send({ title: 'খসড়া', mcqMinutes: 30, cqMinutes: 150 })
        .expect(201)
    ).body as QuestionPaperView;
  }, 180_000);
  afterAll(() => h.close());

  it('who: the subject’s teachers see their sections; another subject’s teacher 403', async () => {
    const mine = await overview();
    expect(mine.parts.map((p) => [p.key, p.fullMarks, p.keys.length])).toEqual([['MCQ', 30, 0]]);
    expect(mine.sections.map((x) => [x.id, x.students, x.sheetStatus])).toEqual([
      [s.sections.six, 3, 'DRAFT'],
    ]);
    expect(mine.papers).toEqual([
      expect.objectContaining({ id: paper.id, mcqParts: ['MCQ'], sets: ['A', 'B'], mcqCount: 30 }),
    ]);
    expect(mine.can).toEqual({ seeKeys: true, editKeys: true, results: true, print: true });
    // The office sees every section; the other Mathematics teacher only 6 খ.
    expect((await overview(s.tokens.admin)).sections.map((x) => x.id)).toEqual([
      s.sections.six,
      s.sections.sixB,
    ]);
    expect((await overview(s.tokens.otherTeacher)).sections.map((x) => x.id)).toEqual([
      s.sections.sixB,
    ]);
    // Bangla is not `teacher`'s; 6 ক's Mathematics results are not `otherTeacher`'s.
    await code(http(h).get(omr(ban)).set(bearer(s.tokens.teacher)).expect(403), 'NOT_ASSIGNED');
    await code(putKey({ answers: cycle() }, s.tokens.teacher, ban).expect(403), 'NOT_ASSIGNED');
    await code(resultsOf(s.sections.six, s.tokens.otherTeacher).expect(403), 'NOT_ASSIGNED');
    await code(
      confirm(
        {
          entries: [
            { studentId: s.students.six[0]!.id, setCode: 'A', answers: cycle(), mark: null },
          ],
          keys: [],
        },
        s.tokens.otherTeacher,
      ).expect(403),
      'NOT_ASSIGNED',
    );
    await code(preview('roll,set,q1\n1,A,ক', s.tokens.otherTeacher).expect(403), 'NOT_ASSIGNED');
    await code(
      http(h)
        .get(`${omr()}/print`)
        .query({ sectionId: s.sections.six })
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
    // A guardian and the accountant: no route at all.
    for (const token of [s.tokens.guardian, s.tokens.accountant]) {
      await http(h).get(omr()).set(bearer(token)).expect(403);
      await putKey({ answers: cycle() }, token).expect(403);
      await fromPaper({ keys: [] }, token).expect(403);
      await resultsOf(s.sections.six, token).expect(403);
      await preview('roll,set,q1\n1,A,ক', token).expect(403);
      await confirm({ entries: [], keys: [] }, token).expect(403);
      await http(h)
        .get(`${omr()}/print`)
        .query({ sectionId: s.sections.six })
        .set(bearer(token))
        .expect(403);
    }
    // Another institute: not found.
    const other = await createTenant(h, { modules: ['EXAMS'] });
    const owner = await addMember(h, other.id, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    await http(h).get(omr()).set(bearer(token)).expect(404);
    await putKey({ answers: cycle() }, token).expect(404);
    await resultsOf(s.sections.six, token).expect(404);
  });

  it('a subject without an MCQ part says so; only MCQ parts take a key', async () => {
    await code(putKey({ answers: cycle() }, s.tokens.admin, eng).expect(422), 'NO_MCQ_PART');
    expect((await overview(s.tokens.admin, eng)).parts).toEqual([]);
    await code(putKey({ partKey: 'CQ', answers: cycle() }).expect(422), 'UNKNOWN_PART');
    await putKey({ answers: [0, 1, 4] }).expect(400);
    await putKey({ answers: cycle(0, 101) }).expect(400);
    expect(await audits('omr_key')).toHaveLength(0);
  });

  it('a typed key: saved from the version it was read with, else 409 STALE; audited', async () => {
    const created = (await putKey({ answers: cycle() }).expect(200)).body as OmrSubjectView;
    const a = created.parts[0]!.keys[0]!;
    expect(a).toMatchObject({ setCode: 'A', questionCount: 30, source: 'TYPED' });
    expect(a.answers).toEqual(cycle());
    expect(a.updatedBy).not.toBeNull();
    // A second "new" key for the same set, or an old version: someone changed it meanwhile.
    const stale = await putKey({ answers: cycle(1) }).expect(409);
    expect(stale.body).toMatchObject({ code: 'STALE', key: { setCode: 'A' } });
    const edited = (
      await putKey({ answers: [3, ...cycle().slice(1)], updatedAt: a.updatedAt }).expect(200)
    ).body as OmrSubjectView;
    expect(edited.parts[0]!.keys[0]!.answers[0]).toBe(3);
    await code(putKey({ answers: cycle(), updatedAt: a.updatedAt }).expect(409), 'STALE');
    // The same answers again change nothing.
    const now = edited.parts[0]!.keys[0]!;
    await putKey({ answers: now.answers, updatedAt: now.updatedAt }).expect(200);
    const rows = await audits('omr_key');
    expect(rows.map((r) => r.action)).toEqual(['CREATE', 'UPDATE']);
    expect(rows[1]!.newValues).toMatchObject({
      partKey: 'MCQ',
      setCode: 'A',
      source: 'TYPED',
      changed: [{ question: 1, from: 0, to: 3 }],
    });
  });

  it("fills every set's key from the locked paper, in its set's order (audited)", async () => {
    await code(fromPaper({ paperId: draft.id, keys: await stampsOf() }).expect(409), 'NOT_LOCKED');
    // Set A's key moved on since this screen read it.
    await code(fromPaper({ keys: [] }).expect(409), 'STALE');
    const filled = (await fromPaper({ keys: await stampsOf() }).expect(200)).body as OmrSubjectView;
    const sets = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.questionPaperSet.findMany({ where: { paperId: paper.id } }),
    );
    const bySet = new Map(sets.map((x) => [x.setCode, x.answers as number[]]));
    const keys = filled.parts[0]!.keys;
    expect(keys.map((k) => [k.setCode, k.source, k.questionCount])).toEqual([
      ['A', 'PAPER', 30],
      ['B', 'PAPER', 30],
    ]);
    expect(keys[0]!.answers).toEqual(bySet.get('ক'));
    expect(keys[1]!.answers).toEqual(bySet.get('খ'));
    expect(keys[0]!.answers).toEqual(Array.from({ length: 30 }, (_, i) => (i * 3) % 4));
    const rows = (await audits('omr_key')).slice(2);
    expect(rows.map((r) => [r.action, (r.newValues as { setCode: string }).setCode])).toEqual([
      ['UPDATE', 'A'],
      ['CREATE', 'B'],
    ]);
    expect(rows[0]!.newValues).toMatchObject({
      source: 'PAPER',
      paperId: paper.id,
      paperVersion: paper.version,
    });
  });

  it('a teacher whose only section of the subject is inactive: no key, no score, print only', async () => {
    const closed = await addMember(h, s.tenantId, { roles: ['TEACHER'] });
    const sectionId = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const section = await tx.section.create({
        data: {
          tenantId: s.tenantId,
          academicYearId: s.yearId,
          classLevelId: s.class6,
          name: 'গ',
          isActive: false,
        },
      });
      await tx.sectionSubjectTeacher.create({
        data: {
          tenantId: s.tenantId,
          sectionId: section.id,
          classLevelId: s.class6,
          subjectId: s.subjects.six['MATH']!,
          userId: closed.userId,
        },
      });
      return section.id;
    });
    const token = (await otpLogin(h, closed.phone)).accessToken;
    const view = await overview(token);
    expect(view.can).toEqual({ seeKeys: false, editKeys: false, results: false, print: true });
    expect(view.parts.map((p) => [p.key, p.keys])).toEqual([['MCQ', []]]);
    expect(view.papers).toEqual([]);
    expect(JSON.stringify(view)).not.toContain('"answers"');
    const stamps = await stampsOf();
    const notYours = 'OMR_KEY_NOT_YOURS';
    await code(putKey({ answers: cycle() }, token).expect(403), notYours);
    await code(
      putKey({ setCode: 'B', answers: cycle(), updatedAt: stamps[1]!.updatedAt }, token).expect(
        403,
      ),
      notYours,
    );
    await code(fromPaper({ keys: stamps }, token).expect(403), notYours);
    await code(
      rescore({ setCode: 'A', updatedAt: stamps[0]!.updatedAt }, token).expect(403),
      notYours,
    );
    // Whatever scores answers against a key is a key route too (else guessed answers and their
    // scores would give the key away): the results, the preview and the confirm.
    await code(resultsOf(sectionId, token).expect(403), notYours);
    await code(
      http(h)
        .post(`${omr()}/results/preview`)
        .set(bearer(token))
        .send({ sectionId, partKey: 'MCQ', csv: `roll,set,q1\n1,A,a` })
        .expect(403),
      notYours,
    );
    await code(
      confirm(
        {
          sectionId,
          entries: [
            { studentId: s.students.six[0]!.id, setCode: 'A', answers: cycle(), mark: null },
          ],
          keys: stamps,
        },
        token,
      ).expect(403),
      notYours,
    );
    // Their own section's sheets print (no key, no score in them); another section's do not.
    const print = (
      await http(h).get(`${omr()}/print`).query({ sectionId }).set(bearer(token)).expect(200)
    ).body as OmrPrintView;
    expect(print.section.id).toBe(sectionId);
    for (const body of [view, print]) {
      expect(JSON.stringify(body)).not.toMatch(/"(answers|score|scoreH|right|wrong)"/);
    }
    await code(resultsOf(s.sections.six, token).expect(403), 'NOT_ASSIGNED');
    await code(
      http(h)
        .get(`${omr()}/print`)
        .query({ sectionId: s.sections.six })
        .set(bearer(token))
        .expect(403),
      'NOT_ASSIGNED',
    );
    expect(await audits('omr_scan')).toHaveLength(0);
    // The keys are as they were; the office is unaffected.
    expect(omrStamps(await keysOf(s.tokens.admin))).toEqual(stamps);
    expect((await overview(s.tokens.admin)).can.seeKeys).toBe(true);
  });

  it('typed answers: only the MCQ part is written, through the sheet’s save; a retry is a no-op', async () => {
    // The teacher has the CQ marks in already.
    const before = await sheet();
    await http(h)
      .put('/exams/sheets')
      .set(bearer(s.tokens.teacher))
      .send({
        examSubjectId: math,
        sectionId: s.sections.six,
        action: 'SAVE',
        submissionId: randomUUID(),
        baseVersion: before.sheet.version,
        entries: s.students.six.flatMap((st, i) => [
          { studentId: st.id, key: 'CQ', value: String(50 - i * 10) },
          { studentId: st.id, key: 'MCQ', value: '' },
        ]),
      })
      .expect(200);
    const view = await results();
    expect(view.students.map((x) => [x.roll, x.mark, x.scan])).toEqual([
      [1, null, null],
      [2, null, null],
      [3, null, null],
    ]);
    const keys = await keysOf();
    const [a, b] = [keys[0]!.answers, keys[1]!.answers];
    // Student 1: every answer right (set A). Student 2 (set B): 3 wrong, 2 blank, 1 marked twice.
    const second = b.map((x, i) => (i < 3 ? (x + 1) % 4 : i < 5 ? -1 : i === 5 ? -2 : x));
    const entries = [
      { studentId: s.students.six[0]!.id, setCode: 'A', answers: a, mark: null },
      { studentId: s.students.six[1]!.id, setCode: 'B', answers: second, mark: null },
    ];
    const submissionId = randomUUID();
    const stamps = omrStamps(view.keys);
    const done = (await confirm({ submissionId, entries, keys: stamps }).expect(200))
      .body as OmrConfirmResult;
    const expected = scoreOmr(second, b, 30);
    expect(expected).toMatchObject({ right: 24, wrong: 3, blank: 2, multi: 1, scoreH: 2400 });
    expect(done).toMatchObject({
      replayed: false,
      marksChanged: 2,
      results: [
        { studentId: s.students.six[0]!.id, scoreH: 3000, changed: true },
        { studentId: s.students.six[1]!.id, scoreH: 2400, changed: true },
      ],
      sheet: { status: 'DRAFT' },
    });
    const after = await sheet();
    expect(after.students.map((x) => x.marks)).toEqual([
      { CQ: { scoreH: 5000, absent: false }, MCQ: { scoreH: 3000, absent: false } },
      { CQ: { scoreH: 4000, absent: false }, MCQ: { scoreH: 2400, absent: false } },
      { CQ: { scoreH: 3000, absent: false } },
    ]);
    const sheetAudit = await audits('exam_mark_sheet');
    expect(sheetAudit.at(-1)!.newValues).toMatchObject({ action: 'SAVE', source: 'OMR' });
    expect(JSON.stringify(sheetAudit.at(-1)!.newValues)).not.toContain('"CQ"');
    const scanAudit = await audits('omr_scan');
    expect(scanAudit.map((r) => r.action)).toEqual(['CREATE', 'CREATE']);
    expect(scanAudit[1]!.newValues).toMatchObject({ setCode: 'B', source: 'TYPED', scoreH: 2400 });
    // Each keeps the mark it wrote (ET-3a.11).
    expect(
      (await scans()).map((x) => [x.setCode, x.source, x.confirmedAt !== null, x.scoreH]),
    ).toEqual([
      ['A', 'TYPED', true, 3000],
      ['B', 'TYPED', true, 2400],
    ]);

    // The same submission again: nothing is written twice.
    const retry = (await confirm({ submissionId, entries, keys: stamps }).expect(200))
      .body as OmrConfirmResult;
    // Its counts are not known again: the answer says it was saved before, nothing more.
    expect(retry).toMatchObject({ replayed: true, marksChanged: 0, keptAbsent: 0, results: [] });
    // The same answers in a new submission (from the marks now shown): no change, no audit.
    const shownNow = [
      { ...entries[0]!, mark: { scoreH: 3000, absent: false } },
      { ...entries[1]!, mark: { scoreH: 2400, absent: false } },
    ];
    const same = (await confirm({ entries: shownNow, keys: stamps }).expect(200))
      .body as OmrConfirmResult;
    expect(same).toMatchObject({ replayed: false, marksChanged: 0 });
    expect(await audits('exam_mark_sheet')).toHaveLength(sheetAudit.length);
    expect(await audits('omr_scan')).toHaveLength(2);

    const shown = await results();
    expect(shown.students[1]!.mark).toEqual({ scoreH: 2400, absent: false });
    expect(shown.students[1]!.scan).toMatchObject({
      setCode: 'B',
      answers: second,
      source: 'TYPED',
      score: expected,
    });
  });

  it('refuses a changed key, a set without a key, a wrong count and a student of another section', async () => {
    const view = await results();
    const a = (await keysOf())[0]!;
    const entry = {
      studentId: s.students.six[2]!.id,
      setCode: 'A',
      answers: a.answers,
      mark: null,
    };
    const stamps = omrStamps(view.keys);
    const old = stamps.map((k) => ({ ...k, updatedAt: '2020-01-01T00:00:00.000Z' }));
    const changed = await confirm({ entries: [entry], keys: old }).expect(409);
    expect(changed.body).toMatchObject({ code: 'KEY_CHANGED', keys: view.keys });
    await code(
      confirm({ entries: [{ ...entry, setCode: 'C' }], keys: stamps }).expect(422),
      'NO_KEY_FOR_SET',
    );
    await code(
      confirm({ entries: [{ ...entry, answers: a.answers.slice(1) }], keys: stamps }).expect(422),
      'WRONG_ANSWER_COUNT',
    );
    await code(
      confirm({
        entries: [{ ...entry, studentId: s.students.sixB[0]!.id }],
        keys: stamps,
      }).expect(422),
      'UNKNOWN_STUDENT',
    );
    expect((await sheet()).students[2]!.marks['MCQ']).toBeUndefined();
  });

  it('a CSV: previewed with each row’s problems, nothing saved; confirmed rows write marks', async () => {
    const keys = await keysOf();
    const b = keys[1]!.answers;
    const q = Array.from({ length: 30 }, (_, i) => `q${i + 1}`).join(',');
    const letters = (answers: number[]) => answers.map((x) => 'abcd'[x]).join(',');
    const csv = [
      `roll,code,set,${q}`,
      `3,${s.students.six[2]!.code},খ,${letters(b)}`,
      `9,,A,${letters(b)}`,
      `1,,X,${letters(b)}`,
      `2,,A,a,z,${letters(b.slice(2))}`,
    ].join('\n');
    const read = (await preview(csv).expect(200)).body as OmrCsvPreview;
    expect(read.problems).toEqual([]);
    expect(read.questionCount).toBe(30);
    expect(read.limits).toEqual({ rows: 200, characters: 30_000 });
    expect(read.rows.map((r) => [r.line, r.problems.map((p) => p.code)])).toEqual([
      [2, []],
      [3, ['UNKNOWN_STUDENT']],
      [4, ['BAD_SET']],
      [5, ['BAD_ANSWER']],
    ]);
    expect(read.rows[3]!.problems[0]).toMatchObject({ question: 2, text: 'z' });
    expect(read.rows[0]).toMatchObject({
      setCode: 'B',
      student: { studentId: s.students.six[2]!.id, roll: 3 },
      score: { right: 30, scoreH: 3000 },
      mark: null,
      replaces: false,
    });
    expect(read.rows[3]).toMatchObject({ mark: { scoreH: 2400 }, replaces: true });
    expect(await scans()).toHaveLength(2);
    expect((await sheet()).students[2]!.marks['MCQ']).toBeUndefined();

    const done = (
      await confirm({
        source: 'CSV',
        entries: [
          {
            studentId: s.students.six[2]!.id,
            setCode: 'B',
            answers: read.rows[0]!.answers,
            mark: read.rows[0]!.mark,
          },
        ],
        keys: omrStamps(read.keys),
      }).expect(200)
    ).body as OmrConfirmResult;
    expect(done).toMatchObject({ marksChanged: 1, results: [{ scoreH: 3000, changed: true }] });
    expect((await sheet()).students[2]!.marks['MCQ']).toEqual({ scoreH: 3000, absent: false });
    expect((await audits('omr_scan')).at(-1)!.newValues).toMatchObject({ source: 'CSV' });

    // The file's own problems stop it whole; the limits are said, not silently cut.
    const tooMany = ['roll,set,q1', ...Array.from({ length: 201 }, (_, i) => `${i + 1},A,a`)];
    const big = (await preview(tooMany.join('\n')).expect(200)).body as OmrCsvPreview;
    expect(big.problems).toEqual([expect.objectContaining({ code: 'TOO_MANY_ROWS', max: 200 })]);
    expect(big.rows).toEqual([]);
    // Fewer question columns than the set's key: the row says how many it needs.
    const short = (await preview('roll,set,q1,q2\n1,A,a,b').expect(200)).body as OmrCsvPreview;
    expect(short.rows[0]!.problems).toEqual([{ code: 'MISSING_ANSWERS', count: 2, needed: 30 }]);
    const noSet = (await preview('roll,q1\n1,a').expect(200)).body as OmrCsvPreview;
    expect(noSet.problems.map((p) => p.code)).toEqual(['NO_SET_COLUMN']);
    await preview('x'.repeat(30_001)).expect(400);
  });

  it('a confirm writes over only the marks it was shown, and an absent only when told (ET-3a.10)', async () => {
    const keys = await keysOf();
    const [a, b] = [keys[0]!.answers, keys[1]!.answers];
    const q = Array.from({ length: 30 }, (_, i) => `q${i + 1}`).join(',');
    const letters = (answers: number[]) => answers.map((x) => 'abcd'[x]).join(',');
    const one = s.students.six[0]!;
    const csv = `roll,set,${q}\n1,A,${letters(a)}`;
    const read = (await preview(csv).expect(200)).body as OmrCsvPreview;
    expect(read.rows[0]).toMatchObject({
      mark: { scoreH: 3000, absent: false },
      replaces: true,
      overwrites: null,
    });
    // The mark is changed on the marks sheet after the preview: the confirm is refused whole and
    // says the marks now; nothing is written.
    await saveSheet({ [one.id]: '25' });
    const scansBefore = await scans();
    const scanAudits = (await audits('omr_scan')).length;
    const sheetAudits = (await audits('exam_mark_sheet')).length;
    const entry = {
      studentId: one.id,
      setCode: 'A',
      answers: read.rows[0]!.answers,
      mark: read.rows[0]!.mark,
    };
    const moved = await confirm({
      source: 'CSV',
      entries: [entry],
      keys: omrStamps(read.keys),
    }).expect(409);
    expect(moved.body).toMatchObject({
      code: 'MARKS_CHANGED',
      marks: [{ studentId: one.id, mark: { scoreH: 2500, absent: false } }],
    });
    expect((await sheet()).students[0]!.marks['MCQ']).toEqual({ scoreH: 2500, absent: false });
    expect(await scans()).toEqual(scansBefore);
    expect(await audits('omr_scan')).toHaveLength(scanAudits);
    expect(await audits('exam_mark_sheet')).toHaveLength(sheetAudits);
    // Read again, the row says it writes over a typed mark; confirmed so, the OMR's mark is back.
    const again = (await preview(csv).expect(200)).body as OmrCsvPreview;
    expect(again.rows[0]).toMatchObject({ mark: { scoreH: 2500 }, overwrites: 'TYPED' });
    const back = (
      await confirm({
        source: 'CSV',
        entries: [{ ...entry, mark: again.rows[0]!.mark }],
        keys: omrStamps(again.keys),
      }).expect(200)
    ).body as OmrConfirmResult;
    expect(back).toMatchObject({ marksChanged: 1, keptAbsent: 0 });
    expect((await sheet()).students[0]!.marks['MCQ']).toEqual({ scoreH: 3000, absent: false });

    // 6 খ (the office's): its student is absent in the MCQ part. A row with a set keeps the absent
    // (no mark, no answers kept) unless that row says to write over it.
    const absentee = s.students.sixB[0]!;
    const sixB = s.sections.sixB;
    await saveSheet({ [absentee.id]: 'a' }, sixB, s.tokens.admin);
    const readB = (
      await preview(`roll,set,${q}\n${absentee.roll},B,${letters(b)}`, s.tokens.admin, sixB).expect(
        200,
      )
    ).body as OmrCsvPreview;
    expect(readB.rows[0]).toMatchObject({
      mark: { scoreH: null, absent: true },
      overwrites: 'ABSENT',
      score: { scoreH: 3000 },
    });
    const absentEntry = {
      studentId: absentee.id,
      setCode: 'B',
      answers: readB.rows[0]!.answers,
      mark: readB.rows[0]!.mark,
    };
    const kept = (
      await confirm(
        { sectionId: sixB, source: 'CSV', entries: [absentEntry], keys: omrStamps(readB.keys) },
        s.tokens.admin,
      ).expect(200)
    ).body as OmrConfirmResult;
    expect(kept).toMatchObject({
      marksChanged: 0,
      keptAbsent: 1,
      results: [{ studentId: absentee.id, scoreH: 3000, changed: false, keptAbsent: true }],
    });
    const mcqB = async () => (await sheet(sixB, s.tokens.admin)).students[0]!.marks['MCQ'] ?? null;
    expect(await mcqB()).toEqual({ scoreH: null, absent: true });
    const scansOf = async () => (await scans()).filter((x) => x.studentId === absentee.id);
    expect(await scansOf()).toEqual([]);
    const written = (
      await confirm(
        {
          sectionId: sixB,
          source: 'CSV',
          entries: [{ ...absentEntry, overwriteAbsent: true }],
          keys: omrStamps(readB.keys),
        },
        s.tokens.admin,
      ).expect(200)
    ).body as OmrConfirmResult;
    expect(written).toMatchObject({
      marksChanged: 1,
      keptAbsent: 0,
      results: [{ studentId: absentee.id, changed: true, keptAbsent: false }],
    });
    expect(await mcqB()).toEqual({ scoreH: 3000, absent: false });
    expect(await scansOf()).toMatchObject([{ setCode: 'B', scoreH: 3000, source: 'CSV' }]);
  });

  it('a key changed after a confirm: counted, flagged, re-scored; refused while a sheet with its marks is submitted (ET-3a.11)', async () => {
    const [one, two, three] = s.students.six;
    const absentee = s.students.sixB[0]!;
    // Confirmed so far: one (set A), two and three (B) in 6 ক; the absentee (B) in 6 খ. Three's
    // mark is then typed over on the marks sheet.
    await saveSheet({ [three!.id]: '28' });
    expect((await overview()).parts[0]!.used).toEqual([
      { setCode: 'A', confirmed: 1, rescore: 0 },
      { setCode: 'B', confirmed: 3, rescore: 0 },
    ]);
    const keys = await keysOf();
    const b = keys[1]!;
    const changedB = [(b.answers[0]! + 1) % 4, ...b.answers.slice(1)];
    // 6 খ's sheet is submitted with the absentee's B mark on it: B's key stays until the office
    // returns the sheet.
    const sixBSheet = await submitSheet(s.sections.sixB, s.tokens.admin);
    const inUse = await putKey({ setCode: 'B', answers: changedB, updatedAt: b.updatedAt }).expect(
      409,
    );
    expect(inUse.body).toMatchObject({
      code: 'KEY_IN_USE',
      sections: [{ id: s.sections.sixB, name: expect.any(String), status: 'SUBMITTED' }],
    });
    expect(omrStamps(await keysOf())).toEqual(omrStamps(keys));
    await returnSheet(sixBSheet);
    const saved = (
      await putKey({ setCode: 'B', answers: changedB, updatedAt: b.updatedAt }).expect(200)
    ).body as OmrSubjectView;
    // The answer says how many marks are the old key's (two's and the absentee's; three's mark is
    // typed over).
    expect(saved.parts[0]!.used).toEqual([
      { setCode: 'A', confirmed: 1, rescore: 0 },
      { setCode: 'B', confirmed: 3, rescore: 2 },
    ]);
    // The results flag each row against the sheet.
    const view = await results();
    expect(
      view.students.map((x) => [
        x.roll,
        x.mark?.scoreH,
        x.scan?.writtenH,
        x.scan?.score?.scoreH,
        x.scan?.state,
      ]),
    ).toEqual([
      [1, 3000, 3000, 3000, 'CURRENT'],
      [2, 2400, 2400, 2500, 'RESCORE'],
      [3, 2800, 3000, 2900, 'MARK_CHANGED'],
    ]);

    // The re-score, from the key as shown (409 otherwise): the teacher's own section; three's
    // typed mark is left; audited with source OMR.
    const stamp = saved.parts[0]!.keys[1]!.updatedAt;
    await code(rescore({ updatedAt: b.updatedAt }).expect(409), 'KEY_CHANGED');
    const submissionId = randomUUID();
    const sheetAudits = (await audits('exam_mark_sheet')).length;
    const done = (await rescore({ updatedAt: stamp, submissionId }).expect(200))
      .body as OmrRescoreResult;
    expect(done).toEqual({ replayed: false, marksChanged: 1, refused: [], kept: 1, notYours: 1 });
    expect((await sheet()).students.map((x) => x.marks['MCQ']?.scoreH)).toEqual([3000, 2500, 2800]);
    const sheetAudit = (await audits('exam_mark_sheet')).at(-1)!;
    expect(sheetAudit.newValues).toMatchObject({ action: 'SAVE', source: 'OMR' });
    expect(JSON.stringify(sheetAudit.newValues)).toContain(two!.id);
    expect((await audits('omr_scan')).at(-1)!.newValues).toMatchObject({
      studentId: two!.id,
      setCode: 'B',
      scoreH: 2500,
      rescore: true,
    });
    expect((await scans()).find((x) => x.studentId === two!.id)!.scoreH).toBe(2500);
    // A retry writes nothing again.
    expect((await rescore({ updatedAt: stamp, submissionId }).expect(200)).body).toMatchObject({
      replayed: true,
      marksChanged: 0,
    });
    expect(await audits('exam_mark_sheet')).toHaveLength(sheetAudits + 1);

    // The office's re-score: 6 খ's sheet was submitted again meanwhile, so it is refused there, in
    // words; B's key cannot change meanwhile (from the paper either).
    await submitSheet(s.sections.sixB, s.tokens.admin);
    const refused = (await rescore({ updatedAt: stamp }, s.tokens.admin).expect(200))
      .body as OmrRescoreResult;
    expect(refused).toEqual({
      replayed: false,
      marksChanged: 0,
      refused: [
        { sectionId: s.sections.sixB, name: expect.any(String), status: 'SUBMITTED', count: 1 },
      ],
      kept: 1,
      notYours: 0,
    });
    await code(
      fromPaper({ keys: omrStamps(saved.parts[0]!.keys) }, s.tokens.admin).expect(409),
      'KEY_IN_USE',
    );
    await returnSheet(sixBSheet);
    const office = (await rescore({ updatedAt: stamp }, s.tokens.admin).expect(200))
      .body as OmrRescoreResult;
    expect(office).toEqual({ replayed: false, marksChanged: 1, refused: [], kept: 1, notYours: 0 });
    expect((await sheet(s.sections.sixB, s.tokens.admin)).students[0]!.marks['MCQ']).toEqual({
      scoreH: 2900,
      absent: false,
    });
    expect((await scans()).find((x) => x.studentId === absentee.id)!.scoreH).toBe(2900);
    expect((await overview()).parts[0]!.used).toEqual([
      { setCode: 'A', confirmed: 1, rescore: 0 },
      { setCode: 'B', confirmed: 3, rescore: 0 },
    ]);
    // A set with confirmed answers keeps its question count: they were entered for it.
    const nowB = (await keysOf())[1]!;
    const longer = await putKey({
      setCode: 'B',
      answers: [...nowB.answers, 0],
      updatedAt: nowB.updatedAt,
    }).expect(409);
    expect(longer.body).toMatchObject({
      code: 'KEY_COUNT_IN_USE',
      setCode: 'B',
      questionCount: 30,
      confirmed: 3,
    });
    expect((await keysOf())[1]!.questionCount).toBe(30);
    expect(one).toBeDefined();
  });

  it('the counts and the re-score leave out a student who no longer sits the subject', async () => {
    const one = s.students.six[0]!;
    const a = (await keysOf())[0]!;
    const changedA = [(a.answers[0]! + 1) % 4, ...a.answers.slice(1)];
    const saved = (
      await putKey({ setCode: 'A', answers: changedA, updatedAt: a.updatedAt }).expect(200)
    ).body as OmrSubjectView;
    expect(saved.parts[0]!.used[0]).toEqual({ setCode: 'A', confirmed: 1, rescore: 1 });
    const status = (to: 'WITHDRAWN' | 'ENROLLED') =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.examCandidate.updateMany({
          where: { examId: exam.id, studentId: one.id },
          data: { status: to },
        }),
      );
    await status('WITHDRAWN');
    try {
      expect((await overview()).parts[0]!.used.map((u) => u.setCode)).toEqual(['B']);
      const done = (
        await rescore({ setCode: 'A', updatedAt: saved.parts[0]!.keys[0]!.updatedAt }).expect(200)
      ).body as OmrRescoreResult;
      expect(done).toMatchObject({ marksChanged: 0, kept: 0, notYours: 0, refused: [] });
    } finally {
      await status('ENROLLED');
    }
    // The key as it was: the mark is current again.
    const nowA = (await keysOf())[0]!;
    await putKey({ setCode: 'A', answers: a.answers, updatedAt: nowA.updatedAt }).expect(200);
    expect((await overview()).parts[0]!.used[0]).toEqual({
      setCode: 'A',
      confirmed: 1,
      rescore: 0,
    });
  });

  it('prints the section’s sheets: name, roll, code and the candidate id', async () => {
    const print = (
      await http(h)
        .get(`${omr()}/print`)
        .query({ sectionId: s.sections.six })
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as OmrPrintView;
    expect(print.subject.code).toBe('MATH');
    expect(print.section).toEqual({ id: s.sections.six, name: expect.any(String) });
    const candidates = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.examCandidate.findMany({
        where: { examId: exam.id },
        select: { id: true, studentId: true },
      }),
    );
    const candidateOf = new Map(candidates.map((c) => [c.studentId, c.id]));
    expect(print.students.map((x) => [x.roll, x.studentCode, x.candidateId])).toEqual(
      s.students.six.map((st) => [st.roll, st.code, candidateOf.get(st.id)]),
    );
    expect(JSON.stringify(print)).not.toContain(s.students.six[0]!.phone);
  });

  it('refused once the sheet is submitted or locked (409, with the reason); nothing written', async () => {
    const current = await sheet();
    await http(h)
      .put('/exams/sheets')
      .set(bearer(s.tokens.teacher))
      .send({
        examSubjectId: math,
        sectionId: s.sections.six,
        action: 'SUBMIT',
        submissionId: randomUUID(),
        baseVersion: current.sheet.version,
        entries: current.students.flatMap((st) =>
          (['CQ', 'MCQ'] as const).map((key) => ({
            studentId: st.studentId,
            key,
            value: String((st.marks[key]?.scoreH ?? 0) / 100),
          })),
        ),
      })
      .expect(200);
    const view = await results();
    expect(view.sheet.status).toBe('SUBMITTED');
    const keys = await keysOf();
    const entries = [
      {
        studentId: s.students.six[0]!.id,
        setCode: 'A',
        answers: keys[1]!.answers,
        mark: { scoreH: 3000, absent: false },
      },
    ];
    const stamps = omrStamps(view.keys);
    const before = (await audits('exam_mark_sheet')).length;
    const scanAudits = (await audits('omr_scan')).length;
    await code(confirm({ entries, keys: stamps }).expect(409), 'SHEET_SUBMITTED');
    await http(h)
      .post(`/exams/sheets/${view.sheet.id}/lock`)
      .set(bearer(s.tokens.admin))
      .expect(200);
    await code(confirm({ entries, keys: stamps }, s.tokens.admin).expect(409), 'SHEET_LOCKED');
    expect((await sheet()).students[0]!.marks['MCQ']).toEqual({ scoreH: 3000, absent: false });
    expect(await audits('exam_mark_sheet')).toHaveLength(before + 1);
    expect(await audits('omr_scan')).toHaveLength(scanAudits);
  });

  it('an upper-case id in the path is the same exam subject: two new keys of a set wait for each other', async () => {
    const upper = `/exams/${exam.id.toUpperCase()}/subjects/${math.toUpperCase()}/omr`;
    await http(h).get(upper).set(bearer(s.tokens.teacher)).expect(200);
    // Set C has no key yet: two people add it at once, one through each spelling of the path.
    const add = (base: string) =>
      http(h)
        .put(`${base}/keys`)
        .set(bearer(s.tokens.teacher))
        .send({ partKey: 'MCQ', setCode: 'C', answers: cycle(2), updatedAt: null });
    const both = await Promise.all([add(omr()), add(upper)]);
    expect(both.map((r) => [r.status, (r.body as { code?: string }).code]).sort()).toEqual([
      [200, undefined],
      [409, 'STALE'],
    ]);
    expect((await keysOf()).map((k) => k.setCode)).toEqual(['A', 'B', 'C']);
    // A set with no confirmed answers takes another question count.
    const c = (await keysOf())[2]!;
    await putKey({ setCode: 'C', answers: cycle(2, 31), updatedAt: c.updatedAt }).expect(200);
  });

  it('prints only while the exam is open', async () => {
    await http(h).post(`/exams/${exam.id}/archive`).set(bearer(s.tokens.admin)).expect(200);
    expect((await overview(s.tokens.admin)).can.print).toBe(false);
    await code(
      http(h)
        .get(`${omr()}/print`)
        .query({ sectionId: s.sections.six })
        .set(bearer(s.tokens.admin))
        .expect(409),
      'NOT_OPEN',
    );
    await http(h).post(`/exams/${exam.id}/reopen`).set(bearer(s.tokens.admin)).expect(200);
  });

  it('fill from a paper with another question count: refused for a set with confirmed answers (KEY_COUNT_IN_USE)', async () => {
    // Another open exam whose Mathematics paper has 29 MCQs (one worth 2): its sets' keys have 29,
    // while set ক's typed key has 30 and one student's answers confirmed with it.
    const admin = s.tokens.admin;
    const teacher = s.tokens.teacher;
    let model = (
      await http(h)
        .post('/exams')
        .set(bearer(admin))
        .send({
          academicYearId: s.yearId,
          kind: 'MODEL_TEST',
          nameBn: 'মডেল টেস্ট',
          nameEn: 'Model test',
          startsOn: `${s.year}-10-01`,
          endsOn: `${s.year}-10-10`,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await http(h)
      .put(`/exams/${model.id}/classes`)
      .set(bearer(admin))
      .send({ classLevelIds: [s.class6] })
      .expect(200);
    model = (await http(h).post(`/exams/${model.id}/open`).set(bearer(admin)).expect(200))
      .body as ExamDetail;
    const es = model.classes[0]!.subjects.find((x) => x.subject.code === 'MATH')!.id;
    const base = `/exams/${model.id}/subjects/${es}`;
    const created = (
      await http(h)
        .post(`${base}/papers`)
        .set(bearer(teacher))
        .send({
          title: 'মডেল টেস্ট — গণিত',
          mcqMinutes: 30,
          cqMinutes: 150,
          cqAnswerCount: 7,
          setCount: 2,
        })
        .expect(201)
    ).body as QuestionPaperView;
    const cqs = paper.items.filter((i) => i.section === 'CQ');
    const mcqs = paper.items.filter((i) => i.section === 'MCQ').slice(0, 29);
    const filled = (
      await http(h)
        .put(`${base}/papers/${created.id}/items`)
        .set(bearer(teacher))
        .send({
          version: created.version,
          items: [
            ...cqs.map((i) => ({ questionId: i.question.id, marks: 10 })),
            ...mcqs.map((i, n) => ({ questionId: i.question.id, marks: n === 0 ? 2 : 1 })),
          ],
        })
        .expect(200)
    ).body as QuestionPaperView;
    const other = (
      await http(h)
        .post(`${base}/papers/${created.id}/lock`)
        .set(bearer(admin))
        .send({ version: filled.version, questionsVersion: filled.questionsVersion })
        .expect(200)
    ).body as QuestionPaperView;
    await http(h)
      .put(`${base}/omr/keys`)
      .set(bearer(teacher))
      .send({ partKey: 'MCQ', setCode: 'A', updatedAt: null, answers: cycle() })
      .expect(200);
    const keysNow = async () =>
      ((await http(h).get(`${base}/omr`).set(bearer(teacher)).expect(200)).body as OmrSubjectView)
        .parts[0]!.keys;
    const before = await keysNow();
    const roster = (
      await http(h)
        .get(`${base}/omr/results`)
        .query({ sectionId: s.sections.six, part: 'MCQ' })
        .set(bearer(teacher))
        .expect(200)
    ).body as OmrResultsView;
    await http(h)
      .post(`${base}/omr/results/confirm`)
      .set(bearer(teacher))
      .send({
        sectionId: s.sections.six,
        partKey: 'MCQ',
        submissionId: randomUUID(),
        source: 'TYPED',
        entries: [
          { studentId: roster.students[0]!.studentId, setCode: 'A', answers: cycle(), mark: null },
        ],
        keys: omrStamps(before),
      })
      .expect(200);
    const res = await http(h)
      .post(`${base}/omr/keys/from-paper`)
      .set(bearer(teacher))
      .send({ partKey: 'MCQ', paperId: other.id, keys: omrStamps(before) })
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'KEY_COUNT_IN_USE',
      setCode: 'A',
      questionCount: 30,
      confirmed: 1,
    });
    // Nothing changed: set ক keeps its key, set খ got none.
    expect(await keysNow()).toEqual(before);
  });

  it('removing a subject, its class or the exam writes an audit row for each OMR key deleted with it (the owner, 24 Dec 2026)', async () => {
    const admin = s.tokens.admin;
    const setup = (
      await http(h)
        .post('/exams')
        .set(bearer(admin))
        .send({
          academicYearId: s.yearId,
          kind: 'PRE_TEST',
          nameBn: 'প্রাক-নির্বাচনী',
          nameEn: 'Pre-test',
          startsOn: `${s.year}-09-01`,
          endsOn: `${s.year}-09-10`,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    const setClasses = async (classLevelIds: string[]) =>
      (
        await http(h)
          .put(`/exams/${setup.id}/classes`)
          .set(bearer(admin))
          .send({ classLevelIds })
          .expect(200)
      ).body as ExamDetail;
    const mathOf = (d: ExamDetail) =>
      d.classes[0]!.subjects.find((x) => x.subject.code === 'MATH')!.id;
    /** Set ক's key of the exam's Mathematics, typed. */
    const addKey = async (d: ExamDetail) => {
      const es = mathOf(d);
      await http(h)
        .put(`/exams/${setup.id}/subjects/${es}/omr/keys`)
        .set(bearer(admin))
        .send({ partKey: 'MCQ', setCode: 'A', updatedAt: null, answers: cycle(1) })
        .expect(200);
      const keys = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.omrKey.findMany({ where: { examSubjectId: es } }),
      );
      expect(keys).toHaveLength(1);
      return keys[0]!;
    };
    /** The key is gone, with one DELETE row saying what it was (not its answers). */
    const gone = async (key: { id: string; examSubjectId: string }) => {
      const rows = (await audits('omr_key')).filter(
        (r) => r.entityId === key.id && r.action === 'DELETE',
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.oldValues).toEqual({
        examSubjectId: key.examSubjectId,
        partKey: 'MCQ',
        setCode: 'A',
        questionCount: 30,
        source: 'TYPED',
      });
      const left = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.omrKey.count({ where: { id: key.id } }),
      );
      expect(left).toBe(0);
    };

    // The subject dropped from the class.
    let detail = await setClasses([s.class6]);
    const examClassId = detail.classes[0]!.id;
    const subjectIds = detail.classes[0]!.subjects.map((x) => x.subject.id);
    const first = await addKey(detail);
    await http(h)
      .put(`/exams/${setup.id}/classes/${examClassId}/subjects`)
      .set(bearer(admin))
      .send({ subjectIds: subjectIds.filter((id) => id !== s.subjects.six['MATH']) })
      .expect(200);
    await gone(first);

    // The class dropped from the exam.
    detail = (
      await http(h)
        .put(`/exams/${setup.id}/classes/${examClassId}/subjects`)
        .set(bearer(admin))
        .send({ subjectIds })
        .expect(200)
    ).body as ExamDetail;
    const second = await addKey(detail);
    await setClasses([]);
    await gone(second);

    // The exam deleted (in setup).
    const third = await addKey(await setClasses([s.class6]));
    await http(h).delete(`/exams/${setup.id}`).set(bearer(admin)).expect(204);
    await gone(third);
  });
});
