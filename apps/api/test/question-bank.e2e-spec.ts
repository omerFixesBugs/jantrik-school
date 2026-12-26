import { withTenant } from '@jantrik/db';
import type {
  QuestionBankSubjects,
  QuestionChapters,
  QuestionList,
  QuestionView,
} from '@jantrik/shared';
import sharp from 'sharp';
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

// Phase 2 item 2a (docs/plans/phase2.md → Item 2): the question bank. A subject's teachers (any
// section of the class, this year) and OWNER/ADMIN write its chapters and questions (P2-2.1);
// another subject's teacher gets 403 or nothing in a list; another institute sees nothing (ET-1).
// The zod rules (P2-2.4, P2-2.5), the version check (P2-2.2), archive and delete (P2-2.8), the
// picture (P2-2.3) and the audit.

describe('the question bank (phase 2 item 2a)', () => {
  let h: Harness;
  let s: ExamsSchool;
  let math: string;
  let bangla: string;
  let science9: string;

  const refused = async (res: Promise<{ body: unknown }>, code: string) =>
    expect(((await res).body as { code?: string }).code).toBe(code);

  const mcq = (over: Record<string, unknown> = {}) => ({
    subjectId: math,
    kind: 'MCQ',
    language: 'bn',
    stem: 'একটি ত্রিভুজের তিন কোণের সমষ্টি কত?',
    options: ['৯০°', '১৮০°', '২৭০°', '৩৬০°'],
    answer: 1,
    ...over,
  });
  const cq = (over: Record<string, unknown> = {}) => ({
    subjectId: math,
    kind: 'CQ',
    language: 'bn',
    stem: 'একটি আয়তক্ষেত্রের দৈর্ঘ্য ১২ মিটার এবং প্রস্থ ৫ মিটার।',
    cqTemplate: 'FOUR_LEVELS',
    parts: [
      { text: 'আয়তক্ষেত্র কাকে বলে?', marks: 1 },
      { text: 'ক্ষেত্রফলের সূত্রটি ব্যাখ্যা করো।', marks: 2 },
      { text: 'ক্ষেত্রফল নির্ণয় করো।', marks: 3 },
      { text: 'কর্ণের দৈর্ঘ্য নির্ণয় করে পিথাগোরাসের উপপাদ্য যাচাই করো।', marks: 4 },
    ],
    ...over,
  });
  const create = (body: Record<string, unknown>, token = s.tokens.teacher) =>
    http(h).post('/question-bank/questions').set(bearer(token)).send(body);
  const list = async (query: string, token = s.tokens.teacher) =>
    (await http(h).get(`/question-bank/questions?${query}`).set(bearer(token)).expect(200))
      .body as QuestionList;
  const chapters = (body: Record<string, unknown>, token = s.tokens.teacher) =>
    http(h).put('/question-bank/chapters').set(bearer(token)).send(body);
  /** A subject's chapters with the list's version, which a PUT sends back (review of #161). */
  const chapterList = async (subjectId: string, token = s.tokens.teacher) =>
    (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${subjectId}`)
        .set(bearer(token))
        .expect(200)
    ).body as QuestionChapters;
  const audits = (entity: string, entityId?: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity, ...(entityId ? { entityId } : {}) },
        orderBy: { createdAt: 'asc' },
      }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    math = s.subjects.six['MATH']!;
    bangla = s.subjects.six['BAN']!;
    science9 = s.subjects.nine['PHY']!;
    // The teacher takes class 6 Maths in 6 ক; the other teacher Bangla, in 6 খ only.
    const assign = (section: string, subjectId: string, userId: string) =>
      http(h)
        .put(`/exams/setup/sections/${section}/subject-teachers`)
        .set(bearer(s.tokens.admin))
        .send({ assignments: [{ subjectId, userIds: [userId] }] })
        .expect(200);
    await assign(s.sections.six, math, s.userIds.teacher);
    await assign(s.sections.sixB, bangla, s.userIds.otherTeacher);
  });
  afterAll(() => h.close());

  it("subjects: a teacher's own this year; OWNER/ADMIN every class; others refused", async () => {
    const mine = (
      await http(h).get('/question-bank/subjects').set(bearer(s.tokens.teacher)).expect(200)
    ).body as QuestionBankSubjects;
    expect(mine.classes).toHaveLength(1);
    expect(mine.classes[0]).toMatchObject({ id: s.class6 });
    expect(mine.classes[0]!.subjects.map((x) => x.id)).toEqual([math]);
    const theirs = (
      await http(h).get('/question-bank/subjects').set(bearer(s.tokens.otherTeacher)).expect(200)
    ).body as QuestionBankSubjects;
    expect(theirs.classes.flatMap((c) => c.subjects.map((x) => x.id))).toEqual([bangla]);
    const all = (
      await http(h).get('/question-bank/subjects').set(bearer(s.tokens.admin)).expect(200)
    ).body as QuestionBankSubjects;
    expect(all.classes.map((c) => c.id)).toEqual(expect.arrayContaining([s.class6, s.class9]));
    expect(all.classes.find((c) => c.id === s.class6)!.subjects.map((x) => x.id)).toEqual(
      expect.arrayContaining([math, bangla]),
    );
    await http(h).get('/question-bank/subjects').set(bearer(s.tokens.accountant)).expect(403);
    await http(h).get('/question-bank/subjects').set(bearer(s.tokens.guardian)).expect(403);
    await http(h).get('/question-bank/questions').set(bearer(s.tokens.guardian)).expect(403);
  });

  it("a last year's subject teacher is not this year's (P2-2.1)", async () => {
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const old = await tx.academicYear.create({
        data: {
          tenantId: s.tenantId,
          name: 'Old',
          startDate: new Date(Date.UTC(s.year - 1, 0, 1)),
          endDate: new Date(Date.UTC(s.year - 1, 11, 31)),
        },
      });
      const section = await tx.section.create({
        data: { tenantId: s.tenantId, academicYearId: old.id, classLevelId: s.class6, name: 'ক' },
      });
      await tx.sectionSubjectTeacher.create({
        data: {
          tenantId: s.tenantId,
          sectionId: section.id,
          subjectId: math,
          classLevelId: s.class6,
          userId: s.userIds.otherTeacher,
        },
      });
    });
    await refused(
      http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
  });

  it('chapters: the list saved in one PUT (add, rename, swap, reorder, remove); others refused', async () => {
    const first = (
      await chapters({
        subjectId: math,
        version: (await chapterList(math)).version,
        chapters: [{ name: 'বাস্তব সংখ্যা' }, { name: 'সেট' }, { name: 'বীজগণিত' }],
      }).expect(200)
    ).body as QuestionChapters;
    expect(first.chapters.map((c) => [c.name, c.sortOrder, c.questionCount])).toEqual([
      ['বাস্তব সংখ্যা', 0, 0],
      ['সেট', 1, 0],
      ['বীজগণিত', 2, 0],
    ]);
    const [real, set, algebra] = first.chapters;
    // Two chapters swap their names, the third moves to the top and is renamed.
    const swapped = (
      await chapters({
        subjectId: math,
        version: first.version,
        chapters: [
          { id: algebra!.id, name: 'বীজগাণিতিক রাশি' },
          { id: real!.id, name: 'সেট' },
          { id: set!.id, name: 'বাস্তব সংখ্যা' },
        ],
      }).expect(200)
    ).body as QuestionChapters;
    expect(swapped.chapters.map((c) => [c.id, c.name])).toEqual([
      [algebra!.id, 'বীজগাণিতিক রাশি'],
      [real!.id, 'সেট'],
      [set!.id, 'বাস্তব সংখ্যা'],
    ]);
    // The admin reads it; the other subject's teacher neither reads nor writes it.
    await http(h)
      .get(`/question-bank/chapters?subjectId=${math}`)
      .set(bearer(s.tokens.admin))
      .expect(200);
    await refused(
      http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
    await refused(
      chapters(
        { subjectId: math, version: swapped.version, chapters: [] },
        s.tokens.otherTeacher,
      ).expect(403),
      'NOT_ASSIGNED',
    );
    // Bangla's chapter is not one of Maths'.
    const ban = (
      await chapters(
        {
          subjectId: bangla,
          version: (await chapterList(bangla, s.tokens.otherTeacher)).version,
          chapters: [{ name: 'গদ্য' }],
        },
        s.tokens.otherTeacher,
      ).expect(200)
    ).body as QuestionChapters;
    await refused(
      chapters({
        subjectId: math,
        version: swapped.version,
        chapters: [...swapped.chapters, ban.chapters[0]!].map((c) => ({ id: c.id, name: c.name })),
      }).expect(422),
      'UNKNOWN_CHAPTER',
    );
    const version = swapped.version;
    await chapters({ subjectId: math, version, chapters: [{ name: 'এক' }, { name: 'এক' }] }).expect(
      400,
    );
    await chapters({ subjectId: math, version, chapters: [{ name: 'a\nb' }] }).expect(400);
    const created = await audits('question_chapter');
    expect(created.filter((a) => a.action === 'CREATE')).toHaveLength(4);
    expect(created.filter((a) => a.action === 'UPDATE').length).toBeGreaterThanOrEqual(3);
  });

  it('chapters: a save from a list someone changed meanwhile is refused (409 STALE)', async () => {
    // The admin adds a chapter while the other teacher's dialog still shows the first list.
    const start = await chapterList(bangla, s.tokens.admin);
    const added = (
      await chapters(
        {
          subjectId: bangla,
          version: start.version,
          chapters: [...start.chapters.map((c) => ({ id: c.id, name: c.name })), { name: 'পদ্য' }],
        },
        s.tokens.admin,
      ).expect(200)
    ).body as QuestionChapters;
    // Renaming from the old list would drop the new chapter: refused, with the list as it is.
    const res = await chapters(
      {
        subjectId: bangla,
        version: start.version,
        chapters: start.chapters.map((c) => ({ id: c.id, name: 'গদ্যাংশ' })),
      },
      s.tokens.otherTeacher,
    ).expect(409);
    expect(res.body).toMatchObject({ code: 'STALE', chapters: { version: added.version } });
    expect(
      (res.body as { chapters: QuestionChapters }).chapters.chapters.map((c) => c.name),
    ).toEqual(['গদ্য', 'পদ্য']);
    // From the current list it saves; without a version it is not read at all.
    await chapters(
      {
        subjectId: bangla,
        version: added.version,
        chapters: added.chapters.map((c) => ({ id: c.id, name: c.name })),
      },
      s.tokens.otherTeacher,
    ).expect(200);
    await chapters({ subjectId: bangla, chapters: [] }, s.tokens.otherTeacher).expect(400);
  });

  it('questions: an MCQ, a multiple-completion MCQ, an NCTB CQ and a free CQ; the zod rules', async () => {
    const chapter = (
      (
        await http(h)
          .get(`/question-bank/chapters?subjectId=${math}`)
          .set(bearer(s.tokens.teacher))
          .expect(200)
      ).body as QuestionChapters
    ).chapters[0]!;
    const one = (await create(mcq({ chapterId: chapter.id, tags: ['ঢা. বো. ২০২৩'] })).expect(201))
      .body as QuestionView;
    expect(one).toMatchObject({
      kind: 'MCQ',
      chapterId: chapter.id,
      answer: 1,
      marks: 1,
      difficulty: 'MEDIUM',
      // Kept with ASCII digits (review of #161).
      tags: ['ঢা. বো. 2023'],
      statements: null,
      parts: null,
      archivedAt: null,
      version: 1,
      createdBy: { id: s.userIds.teacher },
    });
    const multi = (
      await create(
        mcq({
          stem: 'নিচের তথ্যগুলো লক্ষ করো:',
          statements: ['২ একটি মৌলিক সংখ্যা', '৯ একটি মৌলিক সংখ্যা', '১ মৌলিক নয়'],
          options: ['i ও ii', 'i ও iii', 'ii ও iii', 'i, ii ও iii'],
          answer: 1,
          difficulty: 'HARD',
        }),
      ).expect(201)
    ).body as QuestionView;
    expect(multi.statements).toHaveLength(3);
    const levels = (await create(cq({ chapterId: chapter.id })).expect(201)).body as QuestionView;
    expect(levels).toMatchObject({
      kind: 'CQ',
      cqTemplate: 'FOUR_LEVELS',
      marks: 10,
      options: null,
    });
    const free = (
      await create(
        cq({
          language: 'ar',
          stem: 'اقرأ النص التالي ثم أجب عن الأسئلة.',
          cqTemplate: 'FREE',
          parts: [
            { text: 'ما هو الفعل الماضي؟', marks: 5 },
            { text: 'أعرب الجملة.', marks: 15 },
          ],
        }),
      ).expect(201)
    ).body as QuestionView;
    expect(free).toMatchObject({ language: 'ar', marks: 20, cqTemplate: 'FREE' });

    // The zod rules: four options and one answer; NCTB 1-2-3-4; free parts 1-20.
    for (const bad of [
      mcq({ options: ['a', 'b', 'c'] }),
      mcq({ answer: 4 }),
      mcq({ statements: ['only one'] }),
      mcq({ parts: cq().parts }),
      cq({ parts: cq().parts.slice(0, 3) }),
      cq({ parts: [...cq().parts].reverse() }),
      cq({ cqTemplate: 'FREE', parts: [{ text: 'x', marks: 21 }] }),
      cq({ cqTemplate: 'FREE', parts: [] }),
      cq({ options: mcq().options }),
      mcq({ stem: '   ' }),
      mcq({ language: 'ur' }),
      mcq({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }),
      { ...mcq(), kind: 'TRUE_FALSE' },
    ]) {
      await create(bad).expect(400);
    }
    // A chapter of another subject; another subject's teacher; a subject of another institute.
    const banChapter = (
      (
        await http(h)
          .get(`/question-bank/chapters?subjectId=${bangla}`)
          .set(bearer(s.tokens.admin))
          .expect(200)
      ).body as QuestionChapters
    ).chapters[0]!;
    await refused(create(mcq({ chapterId: banChapter.id })).expect(422), 'UNKNOWN_CHAPTER');
    await refused(create(mcq(), s.tokens.otherTeacher).expect(403), 'NOT_ASSIGNED');
    await refused(create(mcq({ subjectId: science9 })).expect(403), 'NOT_ASSIGNED');
    // OWNER/ADMIN write any subject.
    await create(mcq({ subjectId: bangla, stem: 'বাংলা প্রশ্ন' }), s.tokens.owner).expect(201);

    const created = await audits('question', one.id);
    expect(created).toHaveLength(1);
    expect(created[0]!.newValues).toMatchObject({ kind: 'MCQ', stemLength: one.stem.length });
    // The audit keeps the length, never the text.
    expect(JSON.stringify(created[0]!.newValues)).not.toContain('ত্রিভুজ');
  });

  it('the list: filters by chapter, kind, difficulty, tag and text; a teacher sees only theirs', async () => {
    const all = await list(`subjectId=${math}`);
    expect(all.total).toBe(4);
    expect(all.pageSize).toBe(50);
    const chapterId = all.questions.find((q) => q.chapterId)!.chapterId!;
    expect((await list(`subjectId=${math}&chapterId=${chapterId}`)).total).toBe(2);
    expect((await list(`subjectId=${math}&chapterId=none`)).total).toBe(2);
    expect((await list(`subjectId=${math}&kind=CQ`)).total).toBe(2);
    expect((await list(`subjectId=${math}&difficulty=HARD`)).total).toBe(1);
    const tagged = await list(`subjectId=${math}&tag=${encodeURIComponent('ঢা. বো. ২০২৩')}`);
    expect(tagged.questions.map((q) => q.tags)).toEqual([['ঢা. বো. 2023']]);
    // Text: in an option, in a statement, in a CQ part (Arabic), case-insensitive; % is literal.
    expect((await list(`subjectId=${math}&q=${encodeURIComponent('১৮০')}`)).total).toBe(1);
    expect((await list(`subjectId=${math}&q=${encodeURIComponent('মৌলিক নয়')}`)).total).toBe(1);
    expect((await list(`subjectId=${math}&q=${encodeURIComponent('أعرب')}`)).total).toBe(1);
    expect((await list(`subjectId=${math}&q=${encodeURIComponent('পিথাগোরাস')}`)).total).toBe(1);
    expect((await list(`subjectId=${math}&q=%25`)).total).toBe(0);
    expect((await list(`subjectId=${math}&q=marks`)).total).toBe(0);
    // Without a subject: the teacher's own subjects only; the other teacher sees none of Maths'.
    expect((await list('')).total).toBe(4);
    const theirs = await list('', s.tokens.otherTeacher);
    // Nor through the text search without a subject (review of #161).
    expect((await list(`q=${encodeURIComponent('ত্রিভুজ')}`, s.tokens.otherTeacher)).total).toBe(0);
    expect((await list(`q=${encodeURIComponent('ত্রিভুজ')}`)).total).toBe(1);
    expect(theirs.questions.every((q) => q.subjectId === bangla)).toBe(true);
    await refused(
      http(h)
        .get(`/question-bank/questions?subjectId=${math}`)
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
    await refused(
      http(h)
        .get(`/question-bank/questions/${all.questions[0]!.id}`)
        .set(bearer(s.tokens.otherTeacher))
        .expect(403),
      'NOT_ASSIGNED',
    );
    // The admin sees every subject's.
    expect((await list('', s.tokens.admin)).total).toBe(5);
    // Counts on the chapters and the subjects.
    const ch = (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionChapters;
    expect(ch.chapters.find((c) => c.id === chapterId)!.questionCount).toBe(2);
    expect(ch.unchaptered).toBe(2);
  });

  it('digits: a tag and the text are found with Bangla or ASCII digits (review of #161)', async () => {
    // Tags are kept with ASCII digits (shown in Bangla digits in bn), whichever were typed.
    for (const tag of ['ঢা. বো. 2023', 'ঢা. বো. ২০২৩']) {
      const found = await list(`subjectId=${math}&tag=${encodeURIComponent(tag)}`);
      expect(found.questions.map((q) => q.tags)).toEqual([['ঢা. বো. 2023']]);
    }
    // The option "১৮০°" is found by "180" and by "১৮০".
    expect((await list(`subjectId=${math}&q=180`)).total).toBe(1);
    expect((await list(`subjectId=${math}&q=${encodeURIComponent('১৮০')}`)).total).toBe(1);
    // The same tag typed both ways is one tag, given twice.
    await create(mcq({ tags: ['ঢা. বো. ২০২৩', 'ঢা. বো. 2023'] })).expect(400);
  });

  it('the text search reads the words, never the JSON around them (review of #161)', async () => {
    // In Physics (9), written by the admin, so the Maths counts of the other tests stay.
    const admin = s.tokens.admin;
    const search = async (q: string, page = 1) =>
      list(`subjectId=${science9}&q=${encodeURIComponent(q)}&page=${page}`, admin);
    const made: QuestionView[] = [];
    const add = async (body: Record<string, unknown>) =>
      made.push((await create(body, admin).expect(201)).body as QuestionView);
    await add(
      mcq({
        subjectId: science9,
        language: 'en',
        stem: 'Which unit is right?',
        options: ['newton', 'joule', 'watt', 'pascal'],
        statements: ['first one', 'second one'],
      }),
    );
    await add(
      cq({
        subjectId: science9,
        language: 'en',
        stem: 'A ball falls.',
        parts: [
          { text: 'What is mass?', marks: 1 },
          { text: 'line one\nline two', marks: 2 },
          { text: 'Find the speed.', marks: 3 },
          { text: 'Explain the fall.', marks: 4 },
        ],
      }),
    );
    // JSON's brackets, quotes, separators and escapes are no question's text.
    for (const q of ['[', ']', '"', '\\', '", "', 'n"']) expect((await search(q)).total).toBe(0);
    expect((await search('line two')).total).toBe(1);

    // Text that really holds them is found by them, a quote typed as a quote.
    await add(
      mcq({
        subjectId: science9,
        language: 'en',
        stem: 'Which is said?',
        options: ['say "yes"', 'a [list]', 'back\\slash', 'none'],
      }),
    );
    await add(
      cq({
        subjectId: science9,
        language: 'en',
        stem: 'A cart moves.',
        parts: [
          { text: 'What is "force"?', marks: 1 },
          { text: 'Explain inertia.', marks: 2 },
          { text: 'Find the push.', marks: 3 },
          { text: 'Compare the two.', marks: 4 },
        ],
      }),
    );
    expect((await search('"yes"')).total).toBe(1);
    expect((await search('"force"')).total).toBe(1);
    expect((await search('"')).total).toBe(2);
    expect((await search('[list]')).total).toBe(1);
    expect((await search('[')).total).toBe(1);
    expect((await search('back\\slash')).total).toBe(1);
    expect((await search('\\')).total).toBe(1);
    // A page past the end still says how many there are.
    const past = await search('a', 2);
    expect(past.questions).toEqual([]);
    expect(past.total).toBe(4);

    for (const q of made) {
      await http(h).delete(`/question-bank/questions/${q.id}`).set(bearer(admin)).expect(204);
    }
  });

  it('an edit: the whole content from its version (409 STALE otherwise); the kind is fixed', async () => {
    const q = (await list(`subjectId=${math}&kind=MCQ&difficulty=MEDIUM`)).questions[0]!;
    const patch = (body: Record<string, unknown>, token = s.tokens.teacher) =>
      http(h).patch(`/question-bank/questions/${q.id}`).set(bearer(token)).send(body);
    const { subjectId: _s, ...body } = mcq();
    const edited = (
      await patch({ ...body, stem: 'ত্রিভুজের কোণগুলোর সমষ্টি কত?', answer: 1, version: 1 }).expect(
        200,
      )
    ).body as QuestionView;
    expect(edited).toMatchObject({
      version: 2,
      stem: 'ত্রিভুজের কোণগুলোর সমষ্টি কত?',
      chapterId: null,
    });
    // An edit from the old copy is refused, with the question as it is now.
    const stale = await patch({ ...body, version: 1 }).expect(409);
    expect(stale.body).toMatchObject({ code: 'STALE', question: { version: 2 } });
    await refused(patch({ ...cq(), subjectId: undefined, version: 2 }).expect(422), 'KIND_FIXED');
    await patch({ ...body, version: 2, options: ['a', 'b'] }).expect(400);
    await refused(
      patch({ ...body, version: 2 }, s.tokens.otherTeacher).expect(403),
      'NOT_ASSIGNED',
    );
    // The admin edits it too (P2-2.2: shared within the subject).
    // Not into another subject's chapter (review of #161).
    const banChapter = (await chapterList(bangla, s.tokens.admin)).chapters[0]!;
    await refused(
      patch({ ...body, chapterId: banChapter.id, version: 2 }).expect(422),
      'UNKNOWN_CHAPTER',
    );
    await patch({ ...body, version: 2 }, s.tokens.admin).expect(200);
    const updates = (await audits('question', q.id)).filter((a) => a.action === 'UPDATE');
    expect(updates[0]!.newValues).toMatchObject({
      version: 2,
      changed: expect.arrayContaining(['stem', 'chapterId', 'tags']),
    });
  });

  it('archive and unarchive: out of the list and the counts, then back', async () => {
    const q = (await list(`subjectId=${math}&kind=CQ`)).questions[0]!;
    const post = (path: string, token = s.tokens.teacher) =>
      http(h).post(`/question-bank/questions/${q.id}/${path}`).set(bearer(token));
    const archived = (await post('archive').expect(200)).body as QuestionView;
    expect(archived.archivedAt).not.toBeNull();
    await post('archive').expect(200); // a second time changes nothing
    expect((await list(`subjectId=${math}`)).total).toBe(3);
    expect((await list(`subjectId=${math}&archived=true`)).questions.map((x) => x.id)).toEqual([
      q.id,
    ]);
    expect((await list(`subjectId=${math}&archived=all`)).total).toBe(4);
    await post('archive', s.tokens.otherTeacher).expect(403);
    expect(((await post('unarchive').expect(200)).body as QuestionView).archivedAt).toBeNull();
    expect((await list(`subjectId=${math}`)).total).toBe(4);
    const rows = (await audits('question', q.id)).filter((a) => a.action === 'UPDATE');
    expect(rows.map((a) => a.newValues)).toEqual([{ archived: true }, { archived: false }]);
  });

  it('a picture: stored through the file store, read by the subject’s writers, removed with the question', async () => {
    const q = (await create(mcq({ stem: 'চিত্রটি দেখো।' })).expect(201)).body as QuestionView;
    const png = await sharp({
      create: { width: 900, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        {
          input: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><circle cx="450" cy="300" r="200" stroke="#000" stroke-width="8" fill="none"/></svg>',
          ),
        },
      ])
      .png()
      .toBuffer();
    const put = (token = s.tokens.teacher) =>
      http(h)
        .put(`/question-bank/questions/${q.id}/picture`)
        .set(bearer(token))
        .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' });
    const withPicture = (await put().expect(200)).body as QuestionView;
    expect(withPicture.picture).toMatchObject({ width: 900, height: 600 });
    const got = await http(h)
      .get(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.admin))
      .expect(200);
    expect(got.headers['content-type']).toBe('image/png');
    await http(h)
      .get(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.otherTeacher))
      .expect(403);
    await put(s.tokens.otherTeacher).expect(403);
    // Replaced: the old file goes; removed: none is left.
    const replaced = (await put().expect(200)).body as QuestionView;
    expect(replaced.picture!.id).not.toBe(withPicture.picture!.id);
    const files = () =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.storedFile.count({ where: { kind: 'QUESTION_IMAGE' } }),
      );
    expect(await files()).toBe(1);
    const cleared = (
      await http(h)
        .delete(`/question-bank/questions/${q.id}/picture`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionView;
    expect(cleared.picture).toBeNull();
    expect(await files()).toBe(0);
    await http(h)
      .get(`/question-bank/questions/${q.id}/picture`)
      .set(bearer(s.tokens.teacher))
      .expect(404);
    // A question deleted with its picture leaves the file to the recycle bin (P2-7a.6): it goes
    // when the bin purges the item (recycle-bin.e2e-spec.ts).
    await put().expect(200);
    expect(await files()).toBe(1);
    await http(h)
      .delete(`/question-bank/questions/${q.id}`)
      .set(bearer(s.tokens.teacher))
      .expect(204);
    expect(await files()).toBe(1);
  });

  it('delete: an unused question goes (audited); a chapter with questions stays (409)', async () => {
    const q = (await create(mcq({ stem: 'মুছে ফেলার প্রশ্ন' })).expect(201)).body as QuestionView;
    await http(h)
      .delete(`/question-bank/questions/${q.id}`)
      .set(bearer(s.tokens.otherTeacher))
      .expect(403);
    await http(h)
      .delete(`/question-bank/questions/${q.id}`)
      .set(bearer(s.tokens.teacher))
      .expect(204);
    await http(h).get(`/question-bank/questions/${q.id}`).set(bearer(s.tokens.teacher)).expect(404);
    expect((await audits('question', q.id)).map((a) => a.action)).toEqual(['CREATE', 'DELETE']);

    const current = (
      await http(h)
        .get(`/question-bank/chapters?subjectId=${math}`)
        .set(bearer(s.tokens.teacher))
        .expect(200)
    ).body as QuestionChapters;
    const used = current.chapters.find((c) => c.questionCount > 0)!;
    const res = await chapters({
      subjectId: math,
      version: current.version,
      chapters: current.chapters
        .filter((c) => c.id !== used.id)
        .map((c) => ({ id: c.id, name: c.name })),
    }).expect(409);
    expect(res.body).toMatchObject({ code: 'CHAPTER_IN_USE', chapterId: used.id });
  });

  it('a subject with a question bank is in use: deleting it says so (409 IN_USE)', async () => {
    const subject = (
      await http(h)
        .post('/setup/subjects')
        .set(bearer(s.tokens.admin))
        .send({ classLevelId: s.class6, code: 'QBANK', nameBn: 'প্রশ্ন', nameEn: 'Questions' })
        .expect(201)
    ).body as { id: string };
    const start = await chapterList(subject.id, s.tokens.admin);
    await chapters(
      { subjectId: subject.id, version: start.version, chapters: [{ name: 'এক' }] },
      s.tokens.admin,
    ).expect(200);
    const res = await http(h)
      .delete(`/setup/subjects/${subject.id}`)
      .set(bearer(s.tokens.admin))
      .expect(409);
    expect(res.body).toMatchObject({ code: 'IN_USE', usage: { questions: 1 } });
  });

  it('a search with a control character is refused (400), not a server error', async () => {
    await http(h)
      .get(`/question-bank/questions?subjectId=${math}&q=a%00b`)
      .set(bearer(s.tokens.teacher))
      .expect(400);
  });

  it('another institute sees nothing and changes nothing', async () => {
    const mine = (await list(`subjectId=${math}`)).questions[0]!;
    const other = await createTenant(h, { modules: ['EXAMS'] });
    const admin = await addMember(h, other.id, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, admin.phone)).accessToken;
    expect((await list('', token)).total).toBe(0);
    await http(h).get(`/question-bank/questions/${mine.id}`).set(bearer(token)).expect(404);
    await http(h)
      .patch(`/question-bank/questions/${mine.id}`)
      .set(bearer(token))
      .send({ ...mcq(), subjectId: undefined, version: mine.version })
      .expect(404);
    await http(h).delete(`/question-bank/questions/${mine.id}`).set(bearer(token)).expect(404);
    await http(h)
      .post(`/question-bank/questions/${mine.id}/archive`)
      .set(bearer(token))
      .expect(404);
    await http(h).get(`/question-bank/chapters?subjectId=${math}`).set(bearer(token)).expect(404);
    await create(mcq(), token).expect(404);
    // Nor its chapters, nor a question's picture (review of #161).
    await http(h)
      .put('/question-bank/chapters')
      .set(bearer(token))
      .send({ subjectId: math, version: 'any', chapters: [{ name: 'বাইরের' }] })
      .expect(404);
    await http(h).get(`/question-bank/questions/${mine.id}/picture`).set(bearer(token)).expect(404);
    const png = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    await http(h)
      .put(`/question-bank/questions/${mine.id}/picture`)
      .set(bearer(token))
      .attach('file', png, { filename: 'x.png', contentType: 'image/png' })
      .expect(404);
    expect((await chapterList(math)).chapters.map((c) => c.name)).not.toContain('বাইরের');
    const subjects = (await http(h).get('/question-bank/subjects').set(bearer(token)).expect(200))
      .body as QuestionBankSubjects;
    expect(subjects.classes.flatMap((c) => c.subjects.map((x) => x.id))).not.toContain(math);

    // Without the EXAMS module the bank is closed.
    const noExams = await createTenant(h, { modules: ['ATTENDANCE'] });
    const owner = await addMember(h, noExams.id, { roles: ['OWNER'] });
    const ownerToken = (await otpLogin(h, owner.phone)).accessToken;
    await http(h).get('/question-bank/subjects').set(bearer(ownerToken)).expect(403);
  });
});
