import { randomUUID } from 'node:crypto';
import {
  addDays,
  type AttendanceSettings,
  type AttendanceStatus,
  type ExamDetail,
  type FallingMarksReport,
  type LowAttendanceReport,
  type PublishCheck,
} from '@jantrik/shared';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { fillAndLock } from './support/exam-marks.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import { school, type School } from './support/school.js';

/*
 * Students needing attention (docs/plans/phase1-workload.md, item d): the attendance half
 * (GET /attendance/reports/low-attendance) and the exams half (GET /exams/reports/falling).
 */

describe('GET /attendance/reports/low-attendance', () => {
  let h: Harness;
  let s: School;

  const day = (n: number) => addDays(testToday(h), n);
  const submit = (date: string, statuses: AttendanceStatus[], sectionId = s.sectionA) =>
    http(h)
      .put('/attendance/sessions')
      .set(bearer(s.admin))
      .send({
        sectionId,
        date,
        periodNo: 0,
        baseVersion: 0,
        submissionId: randomUUID(),
        records: (sectionId === s.sectionA ? s.a : s.b).map((st, i) => ({
          studentId: st.id,
          status: statuses[i],
        })),
      })
      .expect(200);
  const read = async (token = s.admin) =>
    (await http(h).get('/attendance/reports/low-attendance').set(bearer(token)).expect(200))
      .body as LowAttendanceReport;
  const settings = async () =>
    (await http(h).get('/attendance/settings').set(bearer(s.admin)).expect(200))
      .body as AttendanceSettings;

  beforeAll(async () => {
    h = await createHarness();
    s = await school(h, { settings: { absentSmsEnabled: false }, yearAroundToday: true });
    // Twelve school days. a[0] always present (100 %); a[1] absent on 4 (66.7 %); a[2] absent on 3
    // (75 %, not below 75); b[0] has only 2 registers, too few to judge.
    for (let n = 1; n <= 12; n++) {
      await submit(day(-n), [
        'PRESENT',
        n <= 4 ? 'ABSENT' : 'PRESENT',
        n <= 3 ? 'ABSENT' : n === 4 ? 'LATE' : 'PRESENT',
      ]);
    }
    await submit(day(-1), ['ABSENT'], s.sectionB);
    await submit(day(-2), ['ABSENT'], s.sectionB);
  });
  afterAll(() => h.close());

  it('lists students strictly below the threshold, with enough days, lowest first', async () => {
    const r = await read();
    expect(r).toMatchObject({
      from: day(-12),
      to: testToday(h),
      schoolDays: 12,
      thresholdPercent: 75,
      leaveCountsAsAbsent: false,
    });
    expect(r.students).toHaveLength(1);
    expect(r.students[0]).toMatchObject({
      id: s.a[1]!.id,
      roll: 2,
      section: { id: s.sectionA, name: 'A' },
      guardianPhone: s.a[1]!.phone,
      counts: { present: 8, absent: 4, late: 0, leave: 0 },
    });
    expect(r.students[0]!.percent).toBeCloseTo(66.67, 1);
  });

  it('follows the setting, and a client that does not send it leaves it unchanged', async () => {
    const before = await settings();
    expect(before.attentionAttendancePercent).toBe(75);
    await http(h)
      .put('/attendance/settings')
      .set(bearer(s.admin))
      .send({ ...before, attentionAttendancePercent: 80 })
      .expect(200);
    const r = await read();
    expect(r.thresholdPercent).toBe(80);
    expect(r.students.map((x) => x.id)).toEqual([s.a[1]!.id, s.a[2]!.id]);

    // Built before the field: the PUT leaves it out.
    const { attentionAttendancePercent: _left, ...old } = await settings();
    await http(h).put('/attendance/settings').set(bearer(s.admin)).send(old).expect(200);
    expect((await settings()).attentionAttendancePercent).toBe(80);

    for (const bad of [0, 101, 'abc']) {
      await http(h)
        .put('/attendance/settings')
        .set(bearer(s.admin))
        .send({ ...old, attentionAttendancePercent: bad })
        .expect(400);
    }
    // Bangla digits are accepted, as for the other numbers.
    await http(h)
      .put('/attendance/settings')
      .set(bearer(s.admin))
      .send({ ...old, attentionAttendancePercent: '৭৫' })
      .expect(200);
    expect((await settings()).attentionAttendancePercent).toBe(75);
  });

  it('counts leave as absent when the institute says so', async () => {
    // Its own school: 14 days, a[0] on leave 3 and absent 2. Leave left out: 9 of 11 (81.8 %,
    // not low); leave as absent: 9 of 14 (64.3 %).
    const own = await school(h, { settings: { absentSmsEnabled: false }, yearAroundToday: true });
    for (let n = 1; n <= 14; n++) {
      await http(h)
        .put('/attendance/sessions')
        .set(bearer(own.admin))
        .send({
          sectionId: own.sectionA,
          date: day(-n),
          periodNo: 0,
          baseVersion: 0,
          submissionId: randomUUID(),
          records: own.a.map((st, i) => ({
            studentId: st.id,
            status: i > 0 ? 'PRESENT' : n <= 3 ? 'LEAVE' : n <= 5 ? 'ABSENT' : 'PRESENT',
          })),
        })
        .expect(200);
    }
    const ownRead = async () =>
      (await http(h).get('/attendance/reports/low-attendance').set(bearer(own.admin)).expect(200))
        .body as LowAttendanceReport;
    expect((await ownRead()).students).toEqual([]);
    const before = (await http(h).get('/attendance/settings').set(bearer(own.admin)).expect(200))
      .body as AttendanceSettings;
    await http(h)
      .put('/attendance/settings')
      .set(bearer(own.admin))
      .send({ ...before, leaveCountsAsAbsent: true })
      .expect(200);
    const r = await ownRead();
    expect(r.leaveCountsAsAbsent).toBe(true);
    expect(r.students.map((x) => x.id)).toEqual([own.a[0]!.id]);
    expect(r.students[0]!.counts).toEqual({ present: 9, absent: 2, late: 0, leave: 3 });
    expect(r.students[0]!.percent).toBeCloseTo(64.29, 1);
  });

  it('OWNER/ADMIN only; another institute sees only its own', async () => {
    await http(h).get('/attendance/reports/low-attendance').set(bearer(s.teacher)).expect(403);
    const other = await school(h, { settings: { absentSmsEnabled: false } });
    const r = await read(other.admin);
    expect(r).toMatchObject({ from: null, schoolDays: 0, students: [] });
  });
});

describe('GET /exams/reports/falling', () => {
  let h: Harness;
  let s: ExamsSchool;

  /** Class 6 sits an exam; `level` gives each student's share of every paper. */
  const sit = async (
    nameEn: string,
    level: (studentId: string, code: string, key: string) => number | 'a',
  ) => {
    let exam = (
      await http(h)
        .post('/exams')
        .set(bearer(s.tokens.admin))
        .send({
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: nameEn,
          nameEn,
          startsOn: testToday(h),
          endsOn: testToday(h),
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
    await fillAndLock(
      h,
      s.tokens.admin,
      exam,
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      (code, key, studentId) => {
        const share = level(studentId, code, key);
        if (share === 'a') return 'a';
        const full = key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100;
        return String(Math.round(full * share));
      },
    );
    const ecId = exam.classes[0]!.id;
    const check = (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ecId}/publish-check`)
        .set(bearer(s.tokens.admin))
        .expect(200)
    ).body as PublishCheck;
    await http(h)
      .post(`/exams/${exam.id}/classes/${ecId}/publish`)
      .set(bearer(s.tokens.admin))
      .send({ baseVersion: check.publishedVersion })
      .expect(200);
    return exam;
  };
  const read = async (token = s.tokens.admin) =>
    (await http(h).get('/exams/reports/falling').set(bearer(token)).expect(200))
      .body as FallingMarksReport;

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
  });
  afterAll(() => h.close());

  it('needs two published exams of a class', async () => {
    await sit('First', () => 0.8);
    expect(await read()).toEqual({ classes: [], students: [] });
  });

  it('compares the two latest: a drop of 10 points, a newly failed subject', async () => {
    const [six0, six1, six2] = s.students.six.map((x) => x.id);
    const sixB0 = s.students.sixB[0]!.id;
    // six[0] steady; six[1] from 80 % to 60 %; six[2] fails Bangla's CQ; sixB[0] misses it all.
    const second = await sit('Second', (id, code, key) =>
      id === six1
        ? 0.6
        : id === six2 && code === 'BAN' && key === 'CQ'
          ? 20 / 70
          : id === sixB0
            ? 'a'
            : 0.8,
    );
    const r = await read();
    expect(r.classes).toEqual([
      expect.objectContaining({
        classLevel: expect.objectContaining({ id: s.class6 }),
        previous: expect.objectContaining({ nameEn: 'First' }),
        latest: expect.objectContaining({ nameEn: 'Second', examId: second.id }),
      }),
    ]);
    expect(r.students.map((x) => x.id)).toEqual([six1, six2]);
    expect(r.students[0]).toMatchObject({
      dropH: 2000,
      newlyFailed: [],
      previous: { percentH: 8000 },
      latest: { percentH: 6000 },
      section: { id: s.sections.six },
      guardianPhone: expect.any(String),
    });
    expect(r.students[1]!.newlyFailed.map((x) => x.code)).toEqual(['BAN']);
    expect(r.students.some((x) => x.id === six0 || x.id === sixB0)).toBe(false);
  });

  it('a third exam: only the latest two count', async () => {
    await sit('Third', () => 0.8);
    // Second (six[1] 60 %) → Third (80 %): nobody fell.
    const r = await read();
    expect(r.classes[0]).toMatchObject({
      previous: { nameEn: 'Second' },
      latest: { nameEn: 'Third' },
    });
    expect(r.students).toEqual([]);
  });

  it('OWNER/ADMIN only; another institute sees nothing; the module gates it', async () => {
    for (const token of [s.tokens.teacher, s.tokens.accountant, s.tokens.guardian]) {
      await http(h).get('/exams/reports/falling').set(bearer(token)).expect(403);
    }
    const other = await examsSchool(h);
    expect(await read(other.tokens.admin)).toEqual({ classes: [], students: [] });
    const noExams = await examsSchool(h, { modules: ['ATTENDANCE'] });
    await http(h).get('/exams/reports/falling').set(bearer(noExams.tokens.admin)).expect(403);
    // Each half has its own module: without ATTENDANCE the attendance half is refused too.
    const noAttendance = await examsSchool(h, { modules: ['EXAMS'] });
    await http(h)
      .get('/attendance/reports/low-attendance')
      .set(bearer(noAttendance.tokens.admin))
      .expect(403);
  });
});
