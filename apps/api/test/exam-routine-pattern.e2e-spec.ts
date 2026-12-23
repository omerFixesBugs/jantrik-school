import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  isoWeekday,
  type ExamDetail,
  type ExamRoomView,
  type ExamRoutinePatternSources,
  type ExamRoutinePreview,
  type ExamSubjectView,
  type IsoDate,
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

// ET-6: a new exam's date sheet starts from the last exam's pattern. The sources list (the last
// exam before the window first), the preview (each paper where the source's paper of the same
// class, subject and group sat, counted in exam days; NOT_IN_PATTERN for the rest) and apply (the
// generator's guards and write; papers not in the pattern keep their date). OWNER/ADMIN, module
// EXAMS, the institute's own exams.

describe('exams: the routine from the last exam’s pattern (ET-6)', () => {
  let h: Harness;
  let s: ExamsSchool;
  /** June, classes 6 and 9, dated by the generator (two sittings); Higher Maths undated. */
  let june: ExamDetail;
  /** September, class 6 only, dated: the last exam before November. */
  let september: ExamDetail;
  /** December, classes 6 and 9, dated, then archived: after November, still listed. */
  let december: ExamDetail;
  /** November: the new exam, classes 6 and 9. */
  let exam: ExamDetail;
  const holidays: IsoDate[] = [];

  const on = (md: string) => `${s.year}-${md}` as IsoDate;
  const api = (token = s.tokens.admin) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object) => http(h).post(path).set(bearer(token)).send(body),
  });
  const sources = async (id = exam.id) =>
    (await api().get(`/exams/${id}/routine/pattern-sources`).expect(200))
      .body as ExamRoutinePatternSources;
  const preview = (sourceExamId: string, id = exam.id, token = s.tokens.admin) =>
    api(token).post(`/exams/${id}/routine/pattern/preview`, { sourceExamId });
  const apply = (body: object, id = exam.id, token = s.tokens.admin) =>
    api(token).post(`/exams/${id}/routine/pattern/apply`, body);
  const detail = async (id = exam.id) =>
    (await api().get(`/exams/${id}`).expect(200)).body as ExamDetail;
  const papers = (d: ExamDetail) => d.classes.flatMap((c) => c.subjects);
  const paper = (d: ExamDetail, classLevelId: string, code: string) =>
    d.classes
      .find((c) => c.classLevel.id === classLevelId)!
      .subjects.find((x) => x.subject.code === code)!;
  const audit = (ids: string[]) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'exam_subjects', entityId: { in: ids } },
        orderBy: { createdAt: 'asc' },
      }),
    );
  const setSubject = (
    examId: string,
    sub: ExamSubjectView,
    examDate: IsoDate | null,
    startTime: string | null,
  ) =>
    http(h)
      .put(`/exams/${examId}/subjects/${sub.id}`)
      .set(bearer(s.tokens.admin))
      .send({
        examDate,
        startTime,
        passRule: sub.passRule,
        components: sub.components,
        passGroups: sub.passGroups,
      })
      .expect(200);
  const createExam = async (
    startsOn: IsoDate,
    endsOn: IsoDate,
    classLevelIds: string[],
    nameEn = 'Exam',
  ) => {
    const created = (
      await api()
        .post('/exams', {
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: `পরীক্ষা ${nameEn}`,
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
        .send({ classLevelIds })
        .expect(200)
    ).body as ExamDetail;
  };
  /** Date every paper with the generator, as the office would have. */
  const generate = async (d: ExamDetail, rules: object = {}) => {
    const r = (await api().post(`/exams/${d.id}/routine/preview`, rules).expect(200))
      .body as ExamRoutinePreview;
    expect(r.unplaced).toEqual([]);
    return (
      await api().post(`/exams/${d.id}/routine/apply`, { rules, version: r.version }).expect(200)
    ).body as ExamDetail;
  };
  /**
   * Where the pattern puts each of the new exam's papers: the source paper's day counted in its
   * exam days (no Fridays, no holidays) from its first paper day, onto the new window's exam days.
   */
  const expected = (source: ExamDetail, target: ExamDetail, examDays: IsoDate[]) => {
    const dated = papers(source).filter((p) => p.examDate);
    const first = dated.map((p) => p.examDate!).sort()[0]!;
    const counted = (date: IsoDate) => {
      let n = 0;
      for (let d = first; d < date; d = addDays(d, 1)) {
        if (isoWeekday(d) !== 5 && !holidays.includes(d)) n += 1;
      }
      return n;
    };
    const out = new Map<string, { date: IsoDate; startTime: string }>();
    for (const p of papers(target)) {
      const from = dated.find(
        (x) => x.subject.id === p.subject.id && x.studyGroupId === p.studyGroupId,
      );
      if (from)
        out.set(p.id, { date: examDays[counted(from.examDate!)]!, startTime: from.startTime! });
    }
    return out;
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    // A holiday in June's and in November's window (on weekdays; Friday is the weekly off day).
    for (const day of [on('06-09'), on('11-10')]) {
      const d = isoWeekday(day) === 5 ? addDays(day, 1) : day;
      holidays.push(d);
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.holiday.create({
          data: {
            tenantId: s.tenantId,
            startDate: new Date(d),
            endDate: new Date(d),
            nameBn: 'ছুটি',
            nameEn: 'Holiday',
          },
        }),
      );
    }
    // The science student takes Biology and Higher Maths.
    await http(h)
      .put(`/exams/setup/sections/${s.sections.nine}/subject-choices`)
      .set(bearer(s.tokens.admin))
      .send({
        students: [
          {
            studentId: s.students.nine[0]!.id,
            choices: [
              { subjectId: s.subjects.nine['BIO'], kind: 'COMPULSORY' },
              { subjectId: s.subjects.nine['HMATH'], kind: 'OPTIONAL' },
            ],
          },
        ],
      })
      .expect(200);
    june = await createExam(on('06-01'), on('06-30'), [s.class6, s.class9], 'June');
    june = await generate(june, { startTimes: ['09:30', '13:00'], papersPerDay: 2 });
    await setSubject(june.id, paper(june, s.class9, 'HMATH'), null, null);
    june = await detail(june.id);
    september = await createExam(on('09-01'), on('09-20'), [s.class6], 'September');
    september = await generate(september);
    december = await createExam(on('12-01'), on('12-24'), [s.class6, s.class9], 'December');
    december = await generate(december);
    exam = await createExam(on('11-01'), on('11-30'), [s.class6, s.class9], 'November');
  });
  afterAll(() => h.close());

  it('lists the exams that date this one’s papers, the last before its window first', async () => {
    // Not listed: an exam with no dated paper, and one whose papers run over 120 days.
    const undated = await createExam(on('08-01'), on('08-10'), [s.class6], 'Undated');
    const long = await createExam(on('01-15'), on('01-31'), [s.class6], 'Long');
    await setSubject(long.id, paper(long, s.class6, 'BAN'), on('01-15'), '10:00');
    await setSubject(long.id, paper(long, s.class6, 'ENG'), on('07-01'), '10:00');
    // December archived still counts.
    await http(h).post(`/exams/${december.id}/open`).set(bearer(s.tokens.admin)).expect(200);
    await http(h).post(`/exams/${december.id}/archive`).set(bearer(s.tokens.admin)).expect(200);

    const list = await sources();
    expect(list.defaultId).toBe(september.id);
    expect(list.sources.map((x) => x.id)).toEqual([september.id, december.id, june.id]);
    const dated = (d: ExamDetail) => papers(d).filter((p) => p.examDate);
    const days = (d: ExamDetail) =>
      dated(d)
        .map((p) => p.examDate!)
        .sort();
    expect(list.sources[0]).toEqual({
      id: september.id,
      nameBn: 'পরীক্ষা September',
      nameEn: 'September',
      academicYear: { id: s.yearId, name: String(s.year) },
      firstDay: days(september)[0],
      lastDay: days(september).at(-1),
      papers: dated(september).length,
      // Its class 6 papers are this exam's class 6 papers.
      matched: papers(september).length,
      startTimes: ['10:00'],
    });
    // June: Higher Maths has no date there; its times are the generator's two sittings.
    expect(list.sources[2]).toMatchObject({
      papers: papers(june).length - 1,
      matched: papers(june).length - 1,
      startTimes: ['09:30', '13:00'],
    });
    expect(list.sources.map((x) => x.id)).not.toContain(undated.id);
    expect(list.sources.map((x) => x.id)).not.toContain(long.id);
    expect((await preview(long.id).expect(422)).body).toMatchObject({
      code: 'PATTERN_TOO_LONG',
      maxDays: 120,
    });
    expect((await preview(undated.id).expect(422)).body.code).toBe('NO_PATTERN');

    // A class 9 exam in October: September (class 6 only) dates none of its papers.
    const nine = await createExam(on('10-01'), on('10-20'), [s.class9], 'Nine');
    const forNine = await sources(nine.id);
    expect(forNine.defaultId).toBe(june.id);
    expect(forNine.sources.map((x) => x.id)).toEqual([june.id, december.id]);
    // An exam in January: nothing before it, so no default; the others are still offered.
    const first = await createExam(on('01-02'), on('01-10'), [s.class6], 'January');
    const forFirst = await sources(first.id);
    expect(forFirst.defaultId).toBeNull();
    expect(forFirst.sources.map((x) => x.id)).toEqual([december.id, september.id, june.id]);
  });

  it('previews the draft from the pattern and saves nothing', async () => {
    const r = (await preview(june.id).expect(200)).body as ExamRoutinePreview;
    expect(r.version).toMatch(/^[0-9a-f]{32}$/);
    // November's exam days: no Friday, not the holiday.
    expect(r.examDays.some((d) => isoWeekday(d) === 5 || holidays.includes(d))).toBe(false);
    const want = expected(june, exam, r.examDays);
    expect(want.size).toBe(papers(exam).length - 1);
    expect(
      new Map(r.slots.map((x) => [x.paperId, { date: x.date, startTime: x.startTime }])),
    ).toEqual(want);
    // The first paper day is November's first exam day; two sittings a day as in June.
    expect(r.slots[0]!.date).toBe(r.examDays[0]);
    expect(new Set(r.slots.map((x) => x.startTime))).toEqual(new Set(['09:30', '13:00']));
    const hmath = paper(exam, s.class9, 'HMATH').id;
    expect(r.unplaced).toEqual([{ paperId: hmath, reason: 'NOT_IN_PATTERN' }]);
    // The generator's draft was clash-free, so the pattern's is; Higher Maths has no date yet.
    expect(r).toMatchObject({ conflicts: [], unscheduled: 1, replaces: 0, withMarks: [] });
    expect(papers(await detail()).every((p) => p.examDate === null)).toBe(true);
    expect(await audit(papers(exam).map((p) => p.id))).toEqual([]);
    // The same exam and source: the same preview.
    expect((await preview(june.id).expect(200)).body).toEqual(r);
  });

  it('refuses this exam itself, another institute’s exam and a malformed id', async () => {
    expect((await preview(exam.id).expect(422)).body.code).toBe('SAME_EXAM');
    const elsewhere = await examsSchool(h);
    const theirs = await http(h)
      .post('/exams')
      .set(bearer(elsewhere.tokens.admin))
      .send({
        academicYearId: elsewhere.yearId,
        kind: 'HALF_YEARLY',
        nameBn: 'অন্য পরীক্ষা',
        nameEn: 'Theirs',
        startsOn: on('06-01'),
        endsOn: on('06-10'),
        resultMode: 'GPA',
      })
      .expect(201);
    for (const id of [theirs.body.id as string, randomUUID(), 'not-a-uuid', '1']) {
      expect((await preview(id).expect(404)).body.code).toBe('SOURCE_NOT_FOUND');
      expect((await apply({ sourceExamId: id, version: 'x' }).expect(404)).body.code).toBe(
        'SOURCE_NOT_FOUND',
      );
    }
    // Their admin cannot read or write ours.
    const their = api(elsewhere.tokens.admin);
    await their.get(`/exams/${exam.id}/routine/pattern-sources`).expect(404);
    await preview(june.id, exam.id, elsewhere.tokens.admin).expect(404);
    await apply({ sourceExamId: june.id, version: 'x' }, exam.id, elsewhere.tokens.admin).expect(
      404,
    );
    // Bounds: a missing or too long id, an unknown field.
    await preview('').expect(400);
    await preview('x'.repeat(101)).expect(400);
    await api().post(`/exams/${exam.id}/routine/pattern/preview`, {}).expect(400);
    await api()
      .post(`/exams/${exam.id}/routine/pattern/preview`, { sourceExamId: june.id, rules: {} })
      .expect(400);
    await api().get('/exams/not-a-uuid/routine/pattern-sources').expect(400);
  });

  it('OWNER/ADMIN only, module EXAMS', async () => {
    for (const token of [s.tokens.teacher, s.tokens.accountant, s.tokens.guardian]) {
      await api(token).get(`/exams/${exam.id}/routine/pattern-sources`).expect(403);
      await preview(june.id, exam.id, token).expect(403);
      await apply({ sourceExamId: june.id, version: 'x' }, exam.id, token).expect(403);
    }
    await preview(june.id, exam.id, s.tokens.owner).expect(200);
    const off = (await createTenant(h, { modules: ['ATTENDANCE'] })).id;
    const owner = await addMember(h, off, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    await api(token).get(`/exams/${exam.id}/routine/pattern-sources`).expect(403);
    await preview(june.id, exam.id, token).expect(403);
    await apply({ sourceExamId: june.id, version: 'x' }, exam.id, token).expect(403);
  });

  it('refuses a stale preview (409 PREVIEW_CHANGED): the exam, the source or another source', async () => {
    const before = (await preview(june.id).expect(200)).body as ExamRoutinePreview;
    // Another source than the one previewed.
    expect(
      (await apply({ sourceExamId: september.id, version: before.version }).expect(409)).body.code,
    ).toBe('PREVIEW_CHANGED');
    // The source's routine changed: June's English moved by a day.
    const eng = paper(june, s.class6, 'ENG');
    await setSubject(june.id, eng, addDays(eng.examDate!, 1), eng.startTime);
    expect(
      (await apply({ sourceExamId: june.id, version: before.version }).expect(409)).body.code,
    ).toBe('PREVIEW_CHANGED');
    await setSubject(june.id, eng, eng.examDate, eng.startTime);
    // Back as it was: the same version again.
    expect(((await preview(june.id).expect(200)).body as ExamRoutinePreview).version).toBe(
      before.version,
    );
    // This exam's side changed: a room was added.
    const room = (
      await api().post('/exams/rooms', { name: 'কক্ষ', rows: 10, cols: 10 }).expect(201)
    ).body as ExamRoomView;
    expect(
      (await apply({ sourceExamId: june.id, version: before.version }).expect(409)).body.code,
    ).toBe('PREVIEW_CHANGED');
    await http(h).delete(`/exams/rooms/${room.id}`).set(bearer(s.tokens.admin)).expect(204);
    expect(papers(await detail()).every((p) => p.examDate === null)).toBe(true);
  });

  it('refuses papers past the window (422 ROUTINE_INCOMPLETE)', async () => {
    // A Monday and Tuesday: June's later days fall past them.
    const monday = [3, 4, 5, 6, 7, 8, 9]
      .map((d) => on(`11-0${d}`))
      .find((d) => isoWeekday(d) === 1)!;
    const short = await createExam(monday, addDays(monday, 1), [s.class6, s.class9], 'Short');
    const r = (await preview(june.id, short.id).expect(200)).body as ExamRoutinePreview;
    expect(r.unplaced.some((u) => u.reason === 'WINDOW_FULL')).toBe(true);
    expect(r.slots.every((x) => x.date === monday || x.date === addDays(monday, 1))).toBe(true);
    const refused = await apply({ sourceExamId: june.id, version: r.version }, short.id).expect(
      422,
    );
    expect(refused.body.code).toBe('ROUTINE_INCOMPLETE');
    // Only what the window lacks: the paper not in the pattern is no reason.
    expect(refused.body.unplaced).toEqual(r.unplaced.filter((u) => u.reason === 'WINDOW_FULL'));
    expect(papers(await detail(short.id)).every((p) => p.examDate === null)).toBe(true);
  });

  it('applies: the pattern’s papers dated, one audit row each; the rest keep their date', async () => {
    // Higher Maths, not in June's pattern, was dated by hand: it stays.
    const hmath = paper(exam, s.class9, 'HMATH');
    await setSubject(exam.id, hmath, on('11-28'), '11:00');
    const r = (await preview(june.id).expect(200)).body as ExamRoutinePreview;
    expect(r.unscheduled).toBe(0);
    const out = (await apply({ sourceExamId: june.id, version: r.version }).expect(200))
      .body as ExamDetail;
    for (const p of papers(out)) {
      const slot = r.slots.find((x) => x.paperId === p.id);
      expect([p.examDate, p.startTime]).toEqual(
        slot ? [slot.date, slot.startTime] : [on('11-28'), '11:00'],
      );
    }
    const moved = papers(out).filter((p) => p.id !== hmath.id);
    const rows = await audit(moved.map((p) => p.id));
    expect(rows).toHaveLength(moved.length);
    for (const row of rows) {
      expect(row.action).toBe('UPDATE');
      expect(row.oldValues).toEqual({ examDate: null, startTime: null });
      expect(row.newValues).toMatchObject({ source: 'routine-pattern', sourceExamId: june.id });
    }
    // Higher Maths: only its hand edit's row, none from the pattern.
    expect(
      (await audit([hmath.id])).filter(
        (x) => (x.newValues as { source?: string } | null)?.source === 'routine-pattern',
      ),
    ).toEqual([]);
    // Again: nothing changes, nothing written.
    const again = (await preview(june.id).expect(200)).body as ExamRoutinePreview;
    expect(again.replaces).toBe(0);
    await apply({ sourceExamId: june.id, version: again.version }).expect(200);
    expect(await audit(moved.map((p) => p.id))).toHaveLength(moved.length);
    exam = out;
  });

  it('refuses to move a paper with marks (409 MARKS_EXIST), and an archived exam', async () => {
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(s.tokens.admin)).expect(200))
      .body as ExamDetail;
    const eng6 = paper(exam, s.class6, 'ENG');
    await http(h)
      .put('/exams/sheets')
      .set(bearer(s.tokens.admin))
      .send({
        examSubjectId: eng6.id,
        sectionId: s.sections.sixB,
        submissionId: randomUUID(),
        baseVersion: 0,
        action: 'SAVE',
        entries: eng6.components.map((c) => ({
          studentId: s.students.sixB[0]!.id,
          key: c.key,
          value: '10',
        })),
      })
      .expect(200);
    // From September's pattern English would move (a day sooner or later than June's).
    const r = (await preview(september.id).expect(200)).body as ExamRoutinePreview;
    expect(r.withMarks).toEqual([eng6.id]);
    const refused = await apply({ sourceExamId: september.id, version: r.version }).expect(409);
    expect(refused.body).toMatchObject({ code: 'MARKS_EXIST', examSubjectIds: [eng6.id] });
    expect(paper(await detail(), s.class6, 'ENG').examDate).toBe(eng6.examDate);

    await http(h).post(`/exams/${exam.id}/archive`).set(bearer(s.tokens.admin)).expect(200);
    expect(
      (await apply({ sourceExamId: september.id, version: r.version }).expect(409)).body.code,
    ).toBe('ARCHIVED');
    // Read only, still allowed.
    await preview(september.id).expect(200);
    await api().get(`/exams/${exam.id}/routine/pattern-sources`).expect(200);
  });
});
