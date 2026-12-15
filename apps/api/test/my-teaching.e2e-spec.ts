import { withTenant } from '@jantrik/db';
import type { MyTeaching } from '@jantrik/shared';
import { admissionSchool, api, type AdmissionSchool } from './support/admission.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';

/*
 * GET /staff/me/teaching (docs/plans/phase1-workload.md, item b): the teacher's home asks what
 * the caller teaches this year. Only the caller's own rows, the current year's active sections and
 * active subjects, never another institute's.
 */

describe('GET /staff/me/teaching', () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let teacherToken: string;
  let colleagueToken: string;
  const ids: Record<string, string> = {};

  const teaching = async (token: string) =>
    (await api(h, token).get('/staff/me/teaching').expect(200)).body as MyTeaching;
  const subjectRows = (r: MyTeaching) =>
    r.subjects.map(
      (x) => `${x.section.classLevel.id === s.class6 ? '6' : '7'}${x.section.name}:${x.subject.id}`,
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h);
    other = await admissionSchool(h);
    const teacher = await addMember(h, s.tenantId, { roles: ['TEACHER'] });
    const colleague = await addMember(h, s.tenantId, { roles: ['TEACHER'] });
    teacherToken = (await otpLogin(h, teacher.phone)).accessToken;
    colleagueToken = (await otpLogin(h, colleague.phone)).accessToken;

    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const tenantId = s.tenantId;
      // This year: class 6 ক (the fixture's), class 7 খ, and a class 7 section no longer in use.
      const sec7 = await tx.section.create({
        data: { tenantId, academicYearId: s.yearId, classLevelId: s.class7, name: 'খ' },
      });
      const closed = await tx.section.create({
        data: {
          tenantId,
          academicYearId: s.yearId,
          classLevelId: s.class7,
          name: 'গ',
          isActive: false,
        },
      });
      const subject = (classLevelId: string, code: string, sortOrder: number, isActive = true) =>
        tx.subject.create({
          data: {
            tenantId,
            classLevelId,
            code,
            nameBn: `বিষয় ${code}`,
            nameEn: `Subject ${code}`,
            sortOrder,
            isActive,
          },
        });
      const math6 = await subject(s.class6, 'T-MATH6', 1);
      const sci6 = await subject(s.class6, 'T-SCI6', 2);
      const old6 = await subject(s.class6, 'T-OLD6', 3, false);
      const math7 = await subject(s.class7, 'T-MATH7', 1);
      Object.assign(ids, { sec7: sec7.id, math6: math6.id, sci6: sci6.id, math7: math7.id });

      // Class teacher of 6 ক; a plain teacher of 7 খ; class teacher of next year's 6 ক and of
      // the closed section (neither counts).
      await tx.sectionTeacher.createMany({
        data: [
          { tenantId, sectionId: s.sectionThisYear, userId: teacher.userId, isClassTeacher: true },
          { tenantId, sectionId: sec7.id, userId: teacher.userId, isClassTeacher: false },
          { tenantId, sectionId: s.sectionA, userId: teacher.userId, isClassTeacher: true },
          { tenantId, sectionId: closed.id, userId: teacher.userId, isClassTeacher: true },
          { tenantId, sectionId: sec7.id, userId: colleague.userId, isClassTeacher: true },
        ],
      });
      // Subjects: listed out of order on purpose; the closed section, next year and an inactive
      // subject never show; the colleague's own row is theirs only.
      await tx.sectionSubjectTeacher.createMany({
        data: [
          {
            sectionId: sec7.id,
            subjectId: math7.id,
            classLevelId: s.class7,
            userId: teacher.userId,
          },
          {
            sectionId: s.sectionThisYear,
            subjectId: sci6.id,
            classLevelId: s.class6,
            userId: teacher.userId,
          },
          {
            sectionId: s.sectionThisYear,
            subjectId: math6.id,
            classLevelId: s.class6,
            userId: teacher.userId,
          },
          {
            sectionId: s.sectionThisYear,
            subjectId: old6.id,
            classLevelId: s.class6,
            userId: teacher.userId,
          },
          {
            sectionId: s.sectionA,
            subjectId: math6.id,
            classLevelId: s.class6,
            userId: teacher.userId,
          },
          {
            sectionId: closed.id,
            subjectId: math7.id,
            classLevelId: s.class7,
            userId: teacher.userId,
          },
          {
            sectionId: s.sectionThisYear,
            subjectId: math6.id,
            classLevelId: s.class6,
            userId: colleague.userId,
          },
        ].map((r) => ({ tenantId, ...r })),
      });

      // 6 ক: three active students, one inactive, one deleted, and one in next year's 6 ক.
      let roll = 0;
      const student = async (
        sectionId: string,
        yearId: string,
        extra: { status?: 'INACTIVE'; deletedAt?: Date } = {},
      ) => {
        roll += 1;
        const st = await tx.student.create({
          data: { tenantId, studentCode: `T-${roll}`, nameEn: `Student ${roll}`, ...extra },
        });
        await tx.enrolment.create({
          data: {
            tenantId,
            studentId: st.id,
            academicYearId: yearId,
            classLevelId: s.class6,
            sectionId,
            roll,
          },
        });
      };
      await student(s.sectionThisYear, s.yearId);
      await student(s.sectionThisYear, s.yearId);
      await student(s.sectionThisYear, s.yearId);
      await student(s.sectionThisYear, s.yearId, { status: 'INACTIVE' });
      await student(s.sectionThisYear, s.yearId, { deletedAt: new Date() });
      await student(s.sectionA, s.nextYearId);
    });
  });

  afterAll(() => h.close());

  it("a teacher's class and subjects: this year's, active, in class order", async () => {
    const r = await teaching(teacherToken);
    expect(r.year?.id).toBe(s.yearId);
    expect(r.classTeacherOf).toEqual([
      {
        section: {
          id: s.sectionThisYear,
          name: 'ক',
          classLevel: expect.objectContaining({ id: s.class6 }),
        },
        studentCount: 3,
      },
    ]);
    expect(subjectRows(r)).toEqual([`6ক:${ids.math6}`, `6ক:${ids.sci6}`, `7খ:${ids.math7}`]);
    expect(r.subjects[0]!.subject).toEqual({
      id: ids.math6,
      code: 'T-MATH6',
      nameBn: 'বিষয় T-MATH6',
      nameEn: 'Subject T-MATH6',
    });
  });

  it("a colleague sees only their own rows, never the teacher's", async () => {
    const r = await teaching(colleagueToken);
    expect(r.classTeacherOf.map((c) => c.section.id)).toEqual([ids.sec7]);
    expect(r.classTeacherOf[0]!.studentCount).toBe(0);
    expect(subjectRows(r)).toEqual([`6ক:${ids.math6}`]);
  });

  it('staff without teaching rows get empty lists', async () => {
    for (const token of [s.tokens.accountant, s.tokens.admin]) {
      const r = await teaching(token);
      expect(r).toEqual({
        year: { id: s.yearId, name: expect.any(String) },
        classTeacherOf: [],
        subjects: [],
      });
    }
  });

  it('a teacher of two institutes sees only the one they are signed in to', async () => {
    // Teaching rows point at the global users table: the same person's rows in one institute
    // must never follow them into the other.
    const phone = randomPhone();
    const both = await addMember(h, s.tenantId, { phone, roles: ['TEACHER'] });
    await addMember(h, other.tenantId, { phone, roles: ['TEACHER'] });
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const tenantId = s.tenantId;
      const sec = await tx.section.create({
        data: { tenantId, academicYearId: s.yearId, classLevelId: s.class6, name: 'ঘ' },
      });
      await tx.sectionTeacher.create({
        data: { tenantId, sectionId: sec.id, userId: both.userId, isClassTeacher: true },
      });
      await tx.sectionSubjectTeacher.create({
        data: {
          tenantId,
          sectionId: sec.id,
          subjectId: ids.math6!,
          classLevelId: s.class6,
          userId: both.userId,
        },
      });
    });
    const login = await otpLogin(h, phone);
    const into = async (tenantId: string) =>
      (
        await http(h)
          .post('/auth/switch-tenant')
          .set(bearer(login.accessToken))
          .send({ tenantId })
          .expect(200)
      ).body.accessToken as string;

    const here = await teaching(await into(s.tenantId));
    expect(here.classTeacherOf).toHaveLength(1);
    expect(here.subjects).toHaveLength(1);
    const there = await teaching(await into(other.tenantId));
    expect(there).toEqual({
      year: { id: other.yearId, name: expect.any(String) },
      classTeacherOf: [],
      subjects: [],
    });
  });

  it('guardians may not ask', async () => {
    const guardian = await addMember(h, s.tenantId, { roles: ['GUARDIAN'] });
    const token = (await otpLogin(h, guardian.phone)).accessToken;
    await api(h, token).get('/staff/me/teaching').expect(403);
  });

  it('no current year: year null, empty lists', async () => {
    await withTenant(h.prisma, other.tenantId, (tx) =>
      tx.academicYear.updateMany({ where: { isCurrent: true }, data: { isCurrent: false } }),
    );
    const r = await teaching(other.tokens.teacher);
    expect(r).toEqual({ year: null, classTeacherOf: [], subjects: [] });
  });
});
