import { withTenant } from '@jantrik/db';
import type {
  DrawnQuestions,
  ExamDetail,
  QuestionChapters,
  QuestionPaperList,
  QuestionPaperOverview,
  QuestionPaperPrint,
  QuestionPaperView,
  QuestionView,
} from '@jantrik/shared';
import sharp from 'sharp';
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

// Phase 2 item 2b (docs/plans/phase2.md → Item 2 → 2b): question papers. The subject's teachers
// (a section of the exam's year) and OWNER/ADMIN build a paper from the bank; another subject's
// teacher gets 403, another institute 404, a guardian 403 on every route (P2-2.13). The marks check
// (P2-2.15), the version (409 STALE), the lock with its sets and copies (P2-2.16, P2-2.17), unlock
// only before the exam (P2-2.18), the picture kept (P2-2.19), the print and its audit (P2-2.20),
// deleting a draft and keeping the exam subject (P2-2.21).

describe('question papers (phase 2 item 2b)', () => {
  const clock = new FakeClock('2026-10-21T04:00:00.000Z');
  let h: Harness;
  let s: ExamsSchool;
  let math: string;
  let bangla: string;
  /** The annual exam (1–20 November): not started. */
  let annual: ExamDetail;
  /** A class test that started on 1 October. */
  let started: ExamDetail;
  let mathPaperOf: (exam: ExamDetail) => string;
  let banglaOf: (exam: ExamDetail) => string;
  const mcqs: QuestionView[] = [];
  const cqs: QuestionView[] = [];
  let chapterOne: string;
  let chapterTwo: string;

  const code = async (res: Promise<{ body: unknown }>, expected: string) =>
    expect(((await res).body as { code?: string }).code).toBe(expected);
  const papersOf = (exam: ExamDetail, examSubjectId: string) =>
    `/exams/${exam.id}/subjects/${examSubjectId}/papers`;
  const audits = (entity: string, entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );

  const createExam = async (startsOn: string, endsOn: string, nameEn: string) => {
    const created = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'ANNUAL',
          nameBn: 'বার্ষিক পরীক্ষা',
          nameEn,
          startsOn,
          endsOn,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    return (
      await http(h)
        .put(`/exams/${created.id}/classes`)
        .set(bearer(s.tokens.admin))
        .send({ classLevelIds: [s.class6] })
        .expect(200)
    ).body as ExamDetail;
  };
  const subjectOf = (exam: ExamDetail, subjectId: string) =>
    exam.classes[0]!.subjects.find((x) => x.subject.id === subjectId)!.id;

  const create = (
    exam: ExamDetail,
    body: Record<string, unknown> = {},
    token = s.tokens.teacher,
    subjectId = math,
  ) =>
    http(h)
      .post(papersOf(exam, subjectOf(exam, subjectId)))
      .set(bearer(token))
      .send({ title: 'বার্ষিক পরীক্ষা — গণিত', mcqMinutes: 30, cqMinutes: 150, ...body });
  const paperUrl = (p: QuestionPaperView) =>
    `/exams/${p.examId}/subjects/${p.examSubjectId}/papers/${p.id}`;
  const get = async (p: QuestionPaperView, token = s.tokens.teacher) =>
    (await http(h).get(paperUrl(p)).set(bearer(token)).expect(200)).body as QuestionPaperView;
  const saveItems = (
    p: QuestionPaperView,
    items: { questionId: string; marks: number }[],
    token = s.tokens.teacher,
    version = p.version,
  ) =>
    http(h)
      .put(`${paperUrl(p)}/items`)
      .set(bearer(token))
      .send({ version, items });
  const fullItems = (mcqCount = 30, cqCount = 8) => [
    ...cqs.slice(0, cqCount).map((q) => ({ questionId: q.id, marks: 10 })),
    ...mcqs.slice(0, mcqCount).map((q) => ({ questionId: q.id, marks: 1 })),
  ];
  const lock = (p: QuestionPaperView, token = s.tokens.admin) =>
    http(h)
      .post(`${paperUrl(p)}/lock`)
      .set(bearer(token))
      .send({ version: p.version, questionsVersion: p.questionsVersion });

  /** A draft that fits: 30 one-mark MCQs and "any 7" of 8 CQs of 10 marks. */
  const readyPaper = async (exam = annual, body: Record<string, unknown> = {}) => {
    const p = (await create(exam, { cqAnswerCount: 7, ...body }).expect(201))
      .body as QuestionPaperView;
    return (await saveItems(p, fullItems()).expect(200)).body as QuestionPaperView;
  };

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await examsSchool(h);
    math = s.subjects.six['MATH']!;
    bangla = s.subjects.six['BAN']!;
    const assign = (section: string, subjectId: string, userId: string) =>
      http(h)
        .put(`/exams/setup/sections/${section}/subject-teachers`)
        .set(bearer(s.tokens.admin))
        .send({ assignments: [{ subjectId, userIds: [userId] }] })
        .expect(200);
    await assign(s.sections.six, math, s.userIds.teacher);
    await assign(s.sections.sixB, bangla, s.userIds.otherTeacher);
    annual = await createExam('2026-11-01', '2026-11-20', 'Annual exam');
    started = await createExam('2026-10-01', '2026-10-30', 'Class test');
    mathPaperOf = (exam) => subjectOf(exam, math);
    banglaOf = (exam) => subjectOf(exam, bangla);
    // The bank: two chapters; 32 MCQs (the first half in chapter 1) and 9 NCTB CQs.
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
          chapters: [{ name: 'বাস্তব সংখ্যা' }, { name: 'সেট' }],
        })
        .expect(200)
    ).body as QuestionChapters;
    chapterOne = saved.chapters[0]!.id;
    chapterTwo = saved.chapters[1]!.id;
    for (let i = 0; i < 32; i++) {
      mcqs.push(
        (
          await http(h)
            .post('/question-bank/questions')
            .set(bearer(s.tokens.teacher))
            .send({
              subjectId: math,
              chapterId: i < 16 ? chapterOne : chapterTwo,
              kind: 'MCQ',
              language: 'bn',
              stem: `${i + 1} + ${i + 2} = কত?`,
              ...(i === 0 ? { statements: ['এক', 'দুই', 'তিন'] } : {}),
              options: [0, 1, 2, 3].map((k) => `উত্তর ${i}-${k}`),
              answer: i % 4,
            })
            .expect(201)
        ).body as QuestionView,
      );
    }
    for (let i = 0; i < 9; i++) {
      cqs.push(
        (
          await http(h)
            .post('/question-bank/questions')
            .set(bearer(s.tokens.teacher))
            .send({
              subjectId: math,
              chapterId: chapterOne,
              kind: 'CQ',
              language: 'bn',
              stem: `উদ্দীপক ${i + 1}`,
              cqTemplate: 'FOUR_LEVELS',
              parts: [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${i}-${marks}`, marks })),
            })
            .expect(201)
        ).body as QuestionView,
      );
    }
  }, 120_000);
  afterAll(() => h.close());

  it('who: the subject’s teachers and OWNER/ADMIN; another subject’s teacher 403', async () => {
    const list = (
      await http(h)
        .get(papersOf(annual, mathPaperOf(annual)))
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionPaperList;
    expect(list.canCreate).toBe(true);
    expect(list.examSubject.parts.map((p) => [p.key, p.kind, p.fullMarks])).toEqual([
      ['CQ', 'CQ', 70],
      ['MCQ', 'MCQ', 30],
    ]);
    await code(
      http(h)
        .get(papersOf(annual, mathPaperOf(annual)))
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
    await code(create(annual, {}, s.tokens.otherTeacher).expect(403), 'NOT_ASSIGNED');
    await http(h)
      .get(papersOf(annual, mathPaperOf(annual)))
      .set(bearer(s.tokens.accountant))
      .expect(403);
    // The tab's list: a teacher's own subjects only; the office every one.
    const mine = (await http(h).get('/exams/papers').set(bearer(s.tokens.teacher)).expect(200))
      .body as QuestionPaperOverview;
    const subjects = (o: QuestionPaperOverview, examId: string) =>
      o.exams
        .find((e) => e.id === examId)!
        .classes.flatMap((c) => c.subjects.map((x) => x.subject.id));
    expect(subjects(mine, annual.id)).toEqual([math]);
    const theirs = (
      await http(h).get('/exams/papers').set(bearer(s.tokens.otherTeacher)).expect(200)
    ).body as QuestionPaperOverview;
    expect(subjects(theirs, annual.id)).toEqual([bangla]);
    const office = (await http(h).get('/exams/papers').set(bearer(s.tokens.admin)).expect(200))
      .body as QuestionPaperOverview;
    expect(subjects(office, annual.id)).toEqual(expect.arrayContaining([math, bangla]));
  });

  it('a guardian gets 403 on every paper route; another institute 404', async () => {
    const p = await readyPaper(annual, { title: 'অভিভাবকের জন্য নয়' });
    const locked = (await lock(p).expect(200)).body as QuestionPaperView;
    const url = paperUrl(locked);
    for (const token of [s.tokens.guardian, s.tokens.otherGuardian]) {
      await http(h).get('/exams/papers').set(bearer(token)).expect(403);
      await http(h)
        .get(papersOf(annual, mathPaperOf(annual)))
        .set(bearer(token))
        .expect(403);
      await http(h)
        .post(papersOf(annual, mathPaperOf(annual)))
        .set(bearer(token))
        .send({ title: 'x' })
        .expect(403);
      await http(h).get(url).set(bearer(token)).expect(403);
      await http(h).get(`${url}/print?set=খ`).set(bearer(token)).expect(403);
      await http(h)
        .get(`${url}/items/${locked.items[0]!.id}/picture`)
        .set(bearer(token))
        .expect(403);
      await http(h)
        .put(`${url}/items`)
        .set(bearer(token))
        .send({ version: 1, items: [] })
        .expect(403);
      await http(h).post(`${url}/unlock`).set(bearer(token)).send({ reason: 'x' }).expect(403);
    }
    // Another institute's owner: nothing of this one's exists for them.
    const other = await createTenant(h, { modules: ['EXAMS'] });
    const owner = await addMember(h, other.id, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    await http(h).get(url).set(bearer(token)).expect(404);
    await http(h).get(`${url}/print?set=ক`).set(bearer(token)).expect(404);
    await http(h)
      .get(papersOf(annual, mathPaperOf(annual)))
      .set(bearer(token))
      .expect(404);
    const overview = (await http(h).get('/exams/papers').set(bearer(token)).expect(200))
      .body as QuestionPaperOverview;
    expect(overview.exams).toEqual([]);
    // Unlock to leave the exam subject free for the next tests' locks.
    await http(h)
      .post(`${url}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'পরীক্ষার জন্য' })
      .expect(200);
  });

  it('create: every part a paper can cover by default; an unknown part 422; audited', async () => {
    const p = (await create(annual).expect(201)).body as QuestionPaperView;
    expect(p).toMatchObject({
      status: 'DRAFT',
      coveredParts: ['CQ', 'MCQ'],
      setCount: 4,
      language: 'bn',
      mcqMinutes: 30,
      cqMinutes: 150,
      items: [],
      sets: [],
      can: { edit: true, lock: false, unlock: false, print: false, delete: true },
    });
    expect(p.check.problems.map((x) => x.code)).toEqual(['EMPTY', 'MCQ_SHORT', 'CQ_SHORT']);
    await code(create(annual, { coveredParts: ['PRACTICAL'] }).expect(422), 'UNKNOWN_PART');
    const created = await audits('question_paper', p.id);
    expect(created.map((a) => a.action)).toEqual(['CREATE']);
    expect(created[0]!.actorUserId).toBe(s.userIds.teacher);
  });

  it('items: the marks check says what is missing; STALE; another subject 422; MCQs first', async () => {
    const p = (await create(annual, { cqAnswerCount: 7 }).expect(201)).body as QuestionPaperView;
    const short = (await saveItems(p, fullItems(25, 6)).expect(200)).body as QuestionPaperView;
    expect(short.check).toMatchObject({
      mcq: { target: 30, count: 25, total: 25 },
      cq: { target: 70, count: 6, answerCount: 7, total: null },
      ready: false,
    });
    expect(short.check.problems).toEqual([
      { code: 'MCQ_SHORT', by: 5 },
      { code: 'CQ_CHOICE_TOO_MANY', by: 1 },
    ]);
    // MCQs first whatever the order sent; each section in the order sent.
    expect(short.items.slice(0, 2).map((i) => i.question.id)).toEqual([mcqs[0]!.id, mcqs[1]!.id]);
    expect(short.items.at(-1)!.question.id).toBe(cqs[5]!.id);
    // An old copy is refused.
    await code(saveItems(p, fullItems(), s.tokens.teacher, p.version).expect(409), 'STALE');
    // Uneven CQ marks with "any 7" (and a CQ's marks not its parts' sum).
    const uneven = fullItems(30, 8);
    uneven[0] = { ...uneven[0]!, marks: 5 };
    const unevenView = (await saveItems(short, uneven).expect(200)).body as QuestionPaperView;
    expect(unevenView.check.problems).toEqual([
      { code: 'CQ_UNEVEN' },
      { code: 'CQ_MARKS_NOT_PARTS', by: 1 },
    ]);
    const ready = (await saveItems(unevenView, fullItems()).expect(200)).body as QuestionPaperView;
    expect(ready.check).toMatchObject({
      mcq: { target: 30, count: 30, total: 30 },
      cq: { target: 70, count: 8, answerCount: 7, total: 70 },
      problems: [],
      ready: true,
    });
    // The teacher may not lock it; the office may (can.lock).
    expect(ready.can.lock).toBe(false);
    expect((await get(ready, s.tokens.admin)).can.lock).toBe(true);
    // Another subject's question is not this paper's.
    const banglaQ = (
      await http(h)
        .post('/question-bank/questions')
        .set(bearer(s.tokens.otherTeacher))
        .send({
          subjectId: bangla,
          kind: 'MCQ',
          language: 'bn',
          stem: 'বাংলা প্রশ্ন',
          options: ['ক', 'খ', 'গ', 'ঘ'],
          answer: 0,
        })
        .expect(201)
    ).body as QuestionView;
    await code(
      saveItems(ready, [{ questionId: banglaQ.id, marks: 1 }]).expect(422),
      'WRONG_SUBJECT',
    );
    // An archived question is not added (one already on the paper stays).
    const extra = mcqs[31]!;
    await http(h)
      .post(`/question-bank/questions/${extra.id}/archive`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
    await code(
      saveItems(ready, [...fullItems(), { questionId: extra.id, marks: 1 }]).expect(422),
      'ARCHIVED_QUESTION',
    );
    await http(h)
      .post(`/question-bank/questions/${extra.id}/unarchive`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
    const saves = await audits('question_paper', p.id);
    expect(saves.at(-1)!.newValues).toMatchObject({ items: 38, mcq: 30, cq: 8 });
  });

  it('lock: OWNER/ADMIN only, only a paper that fits, from the version reviewed; then nothing changes', async () => {
    const draft = (await create(annual).expect(201)).body as QuestionPaperView;
    await code(lock(draft).expect(422), 'PAPER_NOT_READY');
    const p = await readyPaper();
    await lock(p, s.tokens.teacher).expect(403);
    // A question edited after the head looked: the lock is refused.
    const q = mcqs[3]!;
    const edited = (
      await http(h)
        .patch(`/question-bank/questions/${q.id}`)
        .set(bearer(s.tokens.teacher))
        .send({
          version: q.version,
          kind: 'MCQ',
          language: 'bn',
          stem: 'সংশোধিত প্রশ্ন',
          options: q.options,
          answer: q.answer,
          chapterId: q.chapterId,
        })
        .expect(200)
    ).body as QuestionView;
    mcqs[3] = edited;
    await code(lock(p).expect(409), 'STALE');
    const fresh = await get(p, s.tokens.admin);
    const locked = (await lock(fresh, s.tokens.owner).expect(200)).body as QuestionPaperView;
    expect(locked).toMatchObject({
      status: 'LOCKED',
      sets: ['ক', 'খ', 'গ', 'ঘ'],
      can: { edit: false, lock: false, unlock: true, print: true, delete: false },
    });
    expect(locked.lockedBy?.id).toBe(s.userIds.owner);
    // Nothing changes a locked paper.
    await code(saveItems(locked, fullItems()).expect(409), 'PAPER_LOCKED');
    await code(
      http(h)
        .patch(paperUrl(locked))
        .set(bearer(s.tokens.teacher))
        .send({ title: 'নতুন', coveredParts: ['CQ', 'MCQ'], version: locked.version })
        .expect(409),
      'PAPER_LOCKED',
    );
    await code(
      http(h).delete(paperUrl(locked)).set(bearer(s.tokens.admin)).expect(409),
      'PAPER_LOCKED',
    );
    await code(lock(locked).expect(409), 'PAPER_LOCKED');
    // The bank may still change its question: the paper keeps the copy it locked.
    await http(h)
      .patch(`/question-bank/questions/${edited.id}`)
      .set(bearer(s.tokens.teacher))
      .send({
        version: edited.version,
        kind: 'MCQ',
        language: 'bn',
        stem: 'আবার সংশোধিত',
        options: edited.options,
        answer: edited.answer,
        chapterId: edited.chapterId,
      })
      .expect(200);
    const after = await get(locked);
    expect(after.items.find((i) => i.question.id === edited.id)!.question.stem).toBe(
      'সংশোধিত প্রশ্ন',
    );
    // A used question is archived, never deleted.
    await code(
      http(h)
        .delete(`/question-bank/questions/${mcqs[5]!.id}`)
        .set(bearer(s.tokens.teacher))
        .expect(409),
      'REFERENCE_CONFLICT',
    );
    // Another paper covering the same parts cannot be locked too.
    const second = await readyPaper();
    await code(lock(second).expect(409), 'PART_TAKEN');
    const lockAudit = (await audits('question_paper', locked.id)).at(-1)!;
    expect(lockAudit.actorUserId).toBe(s.userIds.owner);
    expect(lockAudit.newValues).toMatchObject({
      status: 'LOCKED',
      sets: ['ক', 'খ', 'গ', 'ঘ'],
      mcq: 30,
      cq: 8,
    });
    await http(h)
      .post(`${paperUrl(locked)}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'পরের পরীক্ষার জন্য' })
      .expect(200);
  });

  it('the picture of a question a locked paper prints is kept until the exam is over', async () => {
    const q = mcqs[6]!;
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    await http(h)
      .put(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' })
      .expect(200);
    const p = await readyPaper();
    const locked = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    const item = locked.items.find((i) => i.question.id === q.id)!;
    expect(item.question.picture).not.toBeNull();
    await http(h)
      .get(`${paperUrl(locked)}/items/${item.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(200)
      .expect('Content-Type', /image\/png/);
    // The answer names no paper: the teacher may not be one who reads it.
    const refused = (
      await http(h)
        .delete(`/question-bank/questions/${q.id}/picture`)
        .set(bearer(s.tokens.teacher))
        .expect(409)
    ).body as Record<string, unknown>;
    expect(refused).toMatchObject({ code: 'IN_LOCKED_PAPER', papers: 1 });
    expect(refused).not.toHaveProperty('title');
    await code(
      http(h)
        .put(`/question-bank/questions/${q.id}/picture`)
        .set(bearer(s.tokens.teacher))
        .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' })
        .expect(409),
      'IN_LOCKED_PAPER',
    );
    await http(h)
      .post(`${paperUrl(locked)}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'ছবি বদলাতে হবে' })
      .expect(200);
    await http(h)
      .delete(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
  });

  it('print: only locked; set খ has every MCQ once and its own key; every print audited', async () => {
    const p = await readyPaper(annual, { setCount: 2 });
    await code(
      http(h)
        .get(`${paperUrl(p)}/print?set=ক`)
        .set(bearer(s.tokens.admin))
        .expect(409),
      'NOT_LOCKED',
    );
    const locked = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    expect(locked.sets).toEqual(['ক', 'খ']);
    // Once locked, the paper's view shows no answer: only the audited print has the key.
    for (const token of [s.tokens.admin, s.tokens.teacher]) {
      const view = await get(locked, token);
      expect(view.items.map((i) => i.question.answer)).toEqual(view.items.map(() => null));
    }
    expect(locked.items.every((i) => i.question.answer === null)).toBe(true);
    const print = (
      await http(h)
        .get(`${paperUrl(locked)}/print?set=খ`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionPaperPrint;
    expect(print).toMatchObject({
      setCode: 'খ',
      sets: ['ক', 'খ'],
      language: 'bn',
      subject: { code: 'MATH' },
      mcq: { minutes: 30, fullMarks: 30 },
      cq: { minutes: 150, fullMarks: 70, answerCount: 7 },
    });
    expect(print.mcq.questions).toHaveLength(30);
    expect(print.cq.questions.map((q) => q.stem)).toEqual(cqs.slice(0, 8).map((q) => q.stem));
    // Every MCQ once; each printed option list is the question's own, and the key points at the
    // option that was right as written.
    const byStem = new Map(p.items.map((i) => [i.question.stem, i.question]));
    expect(new Set(print.mcq.questions.map((q) => q.stem)).size).toBe(30);
    for (const [i, printed] of print.mcq.questions.entries()) {
      const q = byStem.get(printed.stem)!;
      expect([...printed.options].sort()).toEqual([...q.options!].sort());
      expect(printed.options[print.key[i]!.answer]).toBe(q.options![q.answer!]);
      expect(print.key[i]!.number).toBe(i + 1);
    }
    // A multiple-completion MCQ keeps its statements in order.
    const multi = print.mcq.questions.find((q) => q.statements)!;
    expect(multi.statements).toEqual(['এক', 'দুই', 'তিন']);
    // Set ক is the builder's order; খ differs from it.
    const first = (
      await http(h)
        .get(`${paperUrl(locked)}/print?set=ক`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as QuestionPaperPrint;
    expect(first.mcq.questions.map((q) => q.stem)).toEqual(
      locked.items.filter((i) => i.section === 'MCQ').map((i) => i.question.stem),
    );
    expect(print.mcq.questions.map((q) => q.stem)).not.toEqual(
      first.mcq.questions.map((q) => q.stem),
    );
    await code(
      http(h)
        .get(`${paperUrl(locked)}/print?set=গ`)
        .set(bearer(s.tokens.admin))
        .expect(404),
      'NO_SUCH_SET',
    );
    await http(h)
      .get(`${paperUrl(locked)}/print?set=X`)
      .set(bearer(s.tokens.admin))
      .expect(400);
    // Another subject's teacher reads no print.
    await http(h)
      .get(`${paperUrl(locked)}/print?set=খ`)
      .set(bearer(s.tokens.otherTeacher))
      .expect(403);
    const prints = await audits('question_paper_print', locked.id);
    expect(
      prints.map((a) => [a.actorUserId, (a.newValues as { setCode: string }).setCode]),
    ).toEqual([
      [s.userIds.teacher, 'খ'],
      [s.userIds.admin, 'ক'],
    ]);
    await http(h)
      .post(`${paperUrl(locked)}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'আবার দেখা দরকার' })
      .expect(200);
  });

  it('unlock: OWNER/ADMIN with a reason, only before the exam’s first day', async () => {
    const p = await readyPaper();
    const locked = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    const unlock = (body: Record<string, unknown>, token = s.tokens.admin) =>
      http(h)
        .post(`${paperUrl(locked)}/unlock`)
        .set(bearer(token))
        .send(body);
    await unlock({ reason: 'ভুল' }, s.tokens.teacher).expect(403);
    await unlock({ reason: '  ' }).expect(400);
    const draft = (await unlock({ reason: 'একটি প্রশ্নে ভুল আছে' }).expect(200))
      .body as QuestionPaperView;
    expect(draft).toMatchObject({ status: 'DRAFT', sets: [], lockedAt: null, lockedBy: null });
    await code(unlock({ reason: 'আবার' }).expect(409), 'NOT_LOCKED');
    const audit = (await audits('question_paper', locked.id)).at(-1)!;
    expect(audit.actorUserId).toBe(s.userIds.admin);
    expect(audit.newValues).toMatchObject({ status: 'DRAFT', reason: 'একটি প্রশ্নে ভুল আছে' });
    // The class test started on 1 October: its locked paper stays locked.
    const late = await readyPaper(started);
    const lateLocked = (await lock(await get(late, s.tokens.admin)).expect(200))
      .body as QuestionPaperView;
    expect(lateLocked.can.unlock).toBe(false);
    await code(
      http(h)
        .post(`${paperUrl(lateLocked)}/unlock`)
        .set(bearer(s.tokens.owner))
        .send({ reason: 'দেরিতে' })
        .expect(409),
      'EXAM_STARTED',
    );
    // From the exam's start the subject's teacher still reads it (marking); the other one not.
    expect((await get(lateLocked)).status).toBe('LOCKED');
    await http(h).get(paperUrl(lateLocked)).set(bearer(s.tokens.otherTeacher)).expect(403);
  });

  it('draw: random questions from chapters, never archived or excluded, nothing saved', async () => {
    const p = (await create(annual).expect(201)).body as QuestionPaperView;
    const draw = async (body: Record<string, unknown>) =>
      (
        await http(h)
          .post(`${paperUrl(p)}/draw`)
          .set(bearer(s.tokens.teacher))
          .send(body)
          .expect(200)
      ).body as DrawnQuestions;
    const two = await draw({ kind: 'MCQ', count: 5, chapterIds: [chapterTwo] });
    expect(two.available).toBe(16);
    expect(two.questions).toHaveLength(5);
    expect(two.questions.every((q) => q.chapterId === chapterTwo && q.kind === 'MCQ')).toBe(true);
    const excluded = mcqs.slice(16, 30).map((q) => q.id);
    const rest = await draw({
      kind: 'MCQ',
      count: 10,
      chapterIds: [chapterTwo],
      exclude: excluded,
    });
    expect(rest.available).toBe(2);
    expect(rest.questions.map((q) => q.id).sort()).toEqual([mcqs[30]!.id, mcqs[31]!.id].sort());
    const none = await draw({ kind: 'CQ', count: 3, chapterIds: ['none'] });
    expect(none).toEqual({ questions: [], available: 0 });
    expect((await get(p)).items).toEqual([]);
  });

  it('a draft is deleted; a paper keeps its exam subject in the exam', async () => {
    const p = (await create(annual).expect(201)).body as QuestionPaperView;
    // Bangla's paper (the other teacher's) holds Bangla in the exam.
    const banglaPaper = (
      await create(annual, { title: 'বাংলা' }, s.tokens.otherTeacher, bangla).expect(201)
    ).body as QuestionPaperView;
    const subjects = annual.classes[0]!.subjects.map((x) => x.subject.id);
    await code(
      http(h)
        .put(`/exams/${annual.id}/classes/${annual.classes[0]!.id}/subjects`)
        .set(bearer(s.tokens.admin))
        .send({ subjectIds: subjects.filter((id) => id !== bangla) })
        .expect(409),
      'REFERENCE_CONFLICT',
    );
    await http(h).delete(paperUrl(banglaPaper)).set(bearer(s.tokens.teacher)).expect(403);
    await http(h).delete(paperUrl(banglaPaper)).set(bearer(s.tokens.otherTeacher)).expect(204);
    await http(h).delete(paperUrl(p)).set(bearer(s.tokens.teacher)).expect(204);
    await http(h).get(paperUrl(p)).set(bearer(s.tokens.teacher)).expect(404);
    expect((await audits('question_paper', p.id)).map((a) => a.action)).toEqual([
      'CREATE',
      'DELETE',
    ]);
    expect(banglaOf(annual)).toBe(banglaPaper.examSubjectId);
  });

  it('who, more: a paper under another exam subject or exam 404; class 9’s maths teacher, a staff member and another subject’s teacher 403', async () => {
    const p = (await create(annual, { title: 'অন্য পথে' }).expect(201)).body as QuestionPaperView;
    const under = (examId: string, examSubjectId: string) =>
      `/exams/${examId}/subjects/${examSubjectId}/papers/${p.id}`;
    for (const url of [
      under(annual.id, banglaOf(annual)),
      under(started.id, mathPaperOf(started)),
      under(started.id, p.examSubjectId),
    ]) {
      await http(h).get(url).set(bearer(s.tokens.admin)).expect(404);
      await http(h)
        .patch(url)
        .set(bearer(s.tokens.admin))
        .send({ title: 'x', coveredParts: ['CQ', 'MCQ'], version: p.version })
        .expect(404);
      await http(h)
        .put(`${url}/items`)
        .set(bearer(s.tokens.admin))
        .send({ version: p.version, items: [] })
        .expect(404);
      await http(h).get(`${url}/print?set=ক`).set(bearer(s.tokens.admin)).expect(404);
      await http(h).delete(url).set(bearer(s.tokens.admin)).expect(404);
    }
    // Class 9's maths teacher teaches maths, but not class 6's.
    const nineMath = s.subjects.nine['MATH'];
    expect(nineMath).toBeDefined();
    const nine = await addMember(h, s.tenantId, { roles: ['TEACHER'] });
    await http(h)
      .put(`/exams/setup/sections/${s.sections.nine}/subject-teachers`)
      .set(bearer(s.tokens.admin))
      .send({ assignments: [{ subjectId: nineMath, userIds: [nine.userId] }] })
      .expect(200);
    const nineToken = (await otpLogin(h, nine.phone)).accessToken;
    const staff = await addMember(h, s.tenantId, { roles: ['STAFF'] });
    const staffToken = (await otpLogin(h, staff.phone)).accessToken;
    for (const token of [nineToken, staffToken]) {
      await http(h).get(paperUrl(p)).set(bearer(token)).expect(403);
      await http(h)
        .get(papersOf(annual, mathPaperOf(annual)))
        .set(bearer(token))
        .expect(403);
      await create(annual, {}, token).expect(403);
      await saveItems(p, fullItems(), token).expect(403);
      await http(h)
        .get(`${paperUrl(p)}/print?set=ক`)
        .set(bearer(token))
        .expect(403);
    }
    await code(http(h).get(paperUrl(p)).set(bearer(nineToken)).expect(403), 'NOT_ASSIGNED');
    // Another subject's teacher changes nothing of it.
    await code(
      http(h)
        .patch(paperUrl(p))
        .set(bearer(s.tokens.otherTeacher))
        .send({ title: 'বদল', coveredParts: ['CQ', 'MCQ'], version: p.version })
        .expect(403),
      'NOT_ASSIGNED',
    );
    await code(saveItems(p, fullItems(), s.tokens.otherTeacher).expect(403), 'NOT_ASSIGNED');
    await code(
      http(h)
        .post(`${paperUrl(p)}/draw`)
        .set(bearer(s.tokens.otherTeacher))
        .send({ kind: 'MCQ', count: 1, chapterIds: [] })
        .expect(403),
      'NOT_ASSIGNED',
    );
    const after = await get(p);
    expect([after.title, after.version, after.items]).toEqual(['অন্য পথে', p.version, []]);
  });

  it('a CQ’s marks are its parts’ sum: one that differs is flagged and the paper does not lock', async () => {
    const p = (await create(annual).expect(201)).body as QuestionPaperView;
    // Seven CQs whose parts add up to 10 each, saved as 8, 12 and five 10s: 70 in all.
    const items = [
      ...cqs.slice(0, 7).map((q, i) => ({ questionId: q.id, marks: [8, 12][i] ?? 10 })),
      ...mcqs.slice(0, 30).map((q) => ({ questionId: q.id, marks: 1 })),
    ];
    const saved = (await saveItems(p, items).expect(200)).body as QuestionPaperView;
    expect(saved.check.cq).toMatchObject({ target: 70, count: 7, total: 70 });
    expect(saved.check.problems).toEqual([{ code: 'CQ_MARKS_NOT_PARTS', by: 2 }]);
    expect(saved.check.ready).toBe(false);
    await code(lock(await get(saved, s.tokens.admin)).expect(422), 'PAPER_NOT_READY');
  });

  it('parts: a locked paper’s parts are not changed; parts changed anyway stop the print (409 PARTS_CHANGED)', async () => {
    const exam = await createExam('2026-11-01', '2026-11-20', 'Parts exam');
    const es = exam.classes[0]!.subjects.find((x) => x.subject.id === math)!;
    const p = await readyPaper(exam);
    const locked = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    const setSubject = (components: typeof es.components, examDate = es.examDate) =>
      http(h).put(`/exams/${exam.id}/subjects/${es.id}`).set(bearer(s.tokens.admin)).send({
        examDate,
        startTime: es.startTime,
        passRule: es.passRule,
        components,
        passGroups: es.passGroups,
      });
    const marks = (key: string, fullMarks: number) =>
      es.components.map((c) => (c.key === key ? { ...c, fullMarks } : c));
    await code(setSubject(marks('MCQ', 25)).expect(409), 'PAPER_LOCKED');
    await code(
      setSubject(
        es.components.map((c) => ({
          ...c,
          fullMarks: c.key === 'CQ' ? 75 : c.key === 'MCQ' ? 25 : c.fullMarks,
        })),
      ).expect(409),
      'PAPER_LOCKED',
    );
    // The date still moves; a part the paper does not cover is not its business.
    await setSubject(es.components, '2026-11-05').expect(200);
    expect((await get(locked, s.tokens.admin)).can.print).toBe(true);
    // Parts changed another way (a paper locked before this rule): the print is refused.
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const mcq = await tx.examSubjectComponent.findFirstOrThrow({
        where: { examSubjectId: es.id, key: 'MCQ' },
      });
      await tx.examSubjectComponent.delete({ where: { id: mcq.id } });
      await tx.examSubjectComponent.create({
        data: {
          tenantId: mcq.tenantId,
          examSubjectId: mcq.examSubjectId,
          key: mcq.key,
          kind: mcq.kind,
          nameBn: mcq.nameBn,
          nameEn: mcq.nameEn,
          fullMarks: 25,
          passMarks: mcq.passMarks,
          sortOrder: mcq.sortOrder,
        },
      });
    });
    const after = await get(locked, s.tokens.admin);
    expect(after.check.problems).toEqual([{ code: 'MCQ_OVER', by: 5 }]);
    expect(after.can).toMatchObject({ print: false, unlock: true });
    const refused = (
      await http(h)
        .get(`${paperUrl(locked)}/print?set=ক`)
        .set(bearer(s.tokens.admin))
        .expect(409)
    ).body as { code: string; check: { ready: boolean } };
    expect(refused).toMatchObject({ code: 'PARTS_CHANGED', check: { ready: false } });
    expect(await audits('question_paper_print', locked.id)).toEqual([]);
  });

  it('re-lock: the same MCQs keep their sets (the seed is kept and audited); other MCQs get new ones', async () => {
    const exam = await createExam('2026-11-01', '2026-11-20', 'Seed exam');
    const p = await readyPaper(exam, { setCount: 2 });
    const printB = async (paper: QuestionPaperView) =>
      (
        await http(h)
          .get(`${paperUrl(paper)}/print?set=খ`)
          .set(bearer(s.tokens.admin))
          .expect(200)
      ).body as QuestionPaperPrint;
    const lockAudit = async () =>
      (await audits('question_paper', p.id))
        .filter((a) => (a.newValues as { status?: string } | null)?.status === 'LOCKED')
        .at(-1)!.newValues as { seed: string; seedReused: boolean };
    const unlock = async (paper: QuestionPaperView) =>
      (
        await http(h)
          .post(`${paperUrl(paper)}/unlock`)
          .set(bearer(s.tokens.admin))
          .send({ reason: 'একটি সৃজনশীল প্রশ্ন বদলাতে হবে' })
          .expect(200)
      ).body as QuestionPaperView;
    const first = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    const one = await lockAudit();
    expect(one).toMatchObject({ seed: expect.any(String), seedReused: false });
    const printed = await printB(first);
    // Unlocked to swap a CQ: the MCQs are the same, so set খ prints as it did.
    const mcqItems = (from: number) =>
      mcqs.slice(from, from + 30).map((q) => ({ questionId: q.id, marks: 1 }));
    const cqItems = [...cqs.slice(0, 7), cqs[8]!].map((q) => ({ questionId: q.id, marks: 10 }));
    const swapped = (await saveItems(await unlock(first), [...cqItems, ...mcqItems(0)]).expect(200))
      .body as QuestionPaperView;
    const second = (await lock(await get(swapped, s.tokens.admin)).expect(200))
      .body as QuestionPaperView;
    expect(await lockAudit()).toMatchObject({ seed: one.seed, seedReused: true });
    const again = await printB(second);
    expect(again.mcq.questions.map((q) => q.stem)).toEqual(
      printed.mcq.questions.map((q) => q.stem),
    );
    expect(again.mcq.questions.map((q) => q.options)).toEqual(
      printed.mcq.questions.map((q) => q.options),
    );
    expect(again.key).toEqual(printed.key);
    expect(again.cq.questions.at(-1)!.stem).toBe(cqs[8]!.stem);
    // Another MCQ list: new sets from a new seed.
    const other = (await saveItems(await unlock(second), [...cqItems, ...mcqItems(1)]).expect(200))
      .body as QuestionPaperView;
    await lock(await get(other, s.tokens.admin)).expect(200);
    const three = await lockAudit();
    expect(three.seedReused).toBe(false);
    expect(three.seed).not.toBe(one.seed);
  });

  it('unlock is refused from the exam’s first day in Dhaka, though UTC is still the day before', async () => {
    const exam = await createExam('2026-10-22', '2026-10-30', 'Tomorrow exam');
    const p = await readyPaper(exam);
    const locked = (await lock(await get(p, s.tokens.admin)).expect(200)).body as QuestionPaperView;
    const unlock = () =>
      http(h)
        .post(`${paperUrl(locked)}/unlock`)
        .set(bearer(s.tokens.admin))
        .send({ reason: 'শেষ মুহূর্তের ভুল' });
    try {
      // 00:30 on 22 October in Dhaka (18:30 UTC on the 21st): the exam's first day.
      clock.set('2026-10-21T18:30:00.000Z');
      expect((await get(locked, s.tokens.admin)).can.unlock).toBe(false);
      await code(unlock().expect(409), 'EXAM_STARTED');
      // 23:30 on 21 October in Dhaka: the day before.
      clock.set('2026-10-21T17:30:00.000Z');
      expect((await get(locked, s.tokens.admin)).can.unlock).toBe(true);
      await unlock().expect(200);
    } finally {
      clock.set('2026-10-21T04:00:00.000Z');
    }
  });

  it('two heads locking at once: one paper locks; the same paper twice locks once', async () => {
    const exam = await createExam('2026-11-01', '2026-11-20', 'Race exam');
    const one = await get(await readyPaper(exam), s.tokens.admin);
    const two = await get(await readyPaper(exam), s.tokens.admin);
    const race = await Promise.all([lock(one, s.tokens.admin), lock(two, s.tokens.owner)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((race.find((r) => r.status === 409)!.body as { code: string }).code).toBe('PART_TAKEN');
    const winner = race[0]!.status === 200 ? one : two;
    await http(h)
      .post(`${paperUrl(winner)}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'আবার লক করা হবে' })
      .expect(200);
    const fresh = await get(winner, s.tokens.admin);
    const twice = await Promise.all([lock(fresh, s.tokens.admin), lock(fresh, s.tokens.owner)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((twice.find((r) => r.status === 409)!.body as { code: string }).code).toBe(
      'PAPER_LOCKED',
    );
    const locks = (await audits('question_paper', winner.id)).filter(
      (a) => (a.newValues as { status?: string } | null)?.status === 'LOCKED',
    );
    expect(locks).toHaveLength(2);
  });

  it('the head may ask for new sets: a re-lock of the same MCQs then shuffles afresh (audited)', async () => {
    const exam = await createExam('2026-11-01', '2026-11-20', 'Leak exam');
    const p = await readyPaper(exam, { setCount: 2 });
    expect((await get(p, s.tokens.admin)).keepsSets).toBe(false);
    const lockWith = (paper: QuestionPaperView, body: Record<string, unknown>) =>
      http(h)
        .post(`${paperUrl(paper)}/lock`)
        .set(bearer(s.tokens.admin))
        .send({ version: paper.version, questionsVersion: paper.questionsVersion, ...body });
    const unlock = async (paper: QuestionPaperView) =>
      (
        await http(h)
          .post(`${paperUrl(paper)}/unlock`)
          .set(bearer(s.tokens.admin))
          .send({ reason: 'প্রশ্ন ফাঁস হয়েছে' })
          .expect(200)
      ).body as QuestionPaperView;
    const lockAudit = async () =>
      (await audits('question_paper', p.id))
        .filter((a) => (a.newValues as { status?: string } | null)?.status === 'LOCKED')
        .at(-1)!.newValues as { seed: string; seedReused: boolean; newSets: boolean };
    const first = (await lockWith(await get(p, s.tokens.admin), {}).expect(200))
      .body as QuestionPaperView;
    const one = await lockAudit();
    expect(one).toMatchObject({ seedReused: false, newSets: false });
    // Unlocked with the same MCQs: a lock now keeps the sets, unless the head asks for new ones.
    const draft = await get(await unlock(first), s.tokens.admin);
    expect(draft.keepsSets).toBe(true);
    await lockWith(draft, { newSets: true }).expect(200);
    const two = await lockAudit();
    expect(two).toMatchObject({ seedReused: false, newSets: true });
    expect(two.seed).not.toBe(one.seed);
    await lockWith(draft, { newSets: 'yes' }).expect(400);
  });

  it('a picture changed after the head looked: the lock is refused (409 STALE)', async () => {
    const exam = await createExam('2026-11-01', '2026-11-20', 'Picture exam');
    // mcqs[31] is in no locked paper, so its picture may change.
    const items = [
      ...cqs.slice(0, 8).map((q) => ({ questionId: q.id, marks: 10 })),
      ...mcqs.slice(2, 32).map((q) => ({ questionId: q.id, marks: 1 })),
    ];
    const p = (await create(exam, { cqAnswerCount: 7 }).expect(201)).body as QuestionPaperView;
    await saveItems(p, items).expect(200);
    const reviewed = await get(p, s.tokens.admin);
    expect(reviewed.check.ready).toBe(true);
    const png = await sharp({
      create: { width: 120, height: 80, channels: 3, background: '#000000' },
    })
      .png()
      .toBuffer();
    await http(h)
      .put(`/question-bank/questions/${mcqs[31]!.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .attach('file', png, { filename: 'swapped.png', contentType: 'image/png' })
      .expect(200);
    await code(lock(reviewed).expect(409), 'STALE');
    const fresh = await get(p, s.tokens.admin);
    expect(fresh.questionsVersion).not.toBe(reviewed.questionsVersion);
    const locked = (await lock(fresh).expect(200)).body as QuestionPaperView;
    await http(h)
      .post(`${paperUrl(locked)}/unlock`)
      .set(bearer(s.tokens.admin))
      .send({ reason: 'ছবি দেখা হয়নি' })
      .expect(200);
    await http(h)
      .delete(`/question-bank/questions/${mcqs[31]!.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(200);
  });
});
