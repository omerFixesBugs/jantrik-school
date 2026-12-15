import { withTenant } from '@jantrik/db';
import {
  todayIn,
  type AdmissionApplicationsSummary,
  type AdmissionCycleView,
  type StudentBirthdays,
} from '@jantrik/shared';
import { admissionCycle, admissionSchool, api, type AdmissionSchool } from './support/admission.js';
import { addMember, createHarness, otpLogin, type Harness } from './support/harness.js';

/*
 * The two endpoints the dashboard's "Today's work" card adds (docs/plans/phase1-workload.md,
 * item a): online applications waiting for the office, and today's birthdays.
 */

describe("Today's work: GET /admission/applications/summary", () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let open: AdmissionCycleView;

  let seq = 0;
  /** Applications straight into the table, one per (source, status) given. */
  const applications = (
    school: AdmissionSchool,
    cycle: AdmissionCycleView,
    rows: { source: 'ONLINE' | 'STAFF'; status: 'SUBMITTED' | 'REJECTED' | 'SHORTLISTED' }[],
  ) =>
    withTenant(h.prisma, school.tenantId, (tx) =>
      tx.admissionApplication.createMany({
        data: rows.map((r, i) => ({
          tenantId: school.tenantId,
          cycleId: cycle.id,
          cycleClassId: cycle.classes[0]!.id,
          applicationNo: `${school.year + 1}-${String(700000 + seq++).padStart(6, '0')}`,
          source: r.source,
          status: r.status,
          statusReason: r.status === 'REJECTED' ? 'Over the age limit' : null,
          nameBn: `আবেদনকারী ${i}`,
          nameKey: `আবেদনকারী${i}`,
          dateOfBirth: new Date('2019-01-01'),
          gender: 'FEMALE' as const,
          guardianNameBn: 'অভিভাবক',
          guardianRelation: 'MOTHER' as const,
          phone: `+88019${String(20000000 + i).padStart(8, '0')}`,
          submittedAt: new Date(),
        })),
      }),
    );
  const summary = (token: string) => api(h, token).get('/admission/applications/summary');

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h);
    other = await admissionSchool(h);
    open = await admissionCycle(h, s);
  });

  afterAll(() => h.close());

  it('nothing yet: zero, no cycle', async () => {
    const r = (await summary(s.tokens.admin).expect(200)).body as AdmissionApplicationsSummary;
    expect(r).toEqual({ onlineSubmitted: 0, cycleId: null });
  });

  it("counts SUBMITTED online applications only, never another institute's", async () => {
    await applications(s, open, [
      { source: 'ONLINE', status: 'SUBMITTED' },
      { source: 'ONLINE', status: 'SUBMITTED' },
      { source: 'ONLINE', status: 'SUBMITTED' },
      // Not waiting: decided already, or typed in by the office itself.
      { source: 'ONLINE', status: 'REJECTED' },
      { source: 'ONLINE', status: 'SHORTLISTED' },
      { source: 'STAFF', status: 'SUBMITTED' },
    ]);
    const theirs = await admissionCycle(h, other);
    await applications(other, theirs, [
      { source: 'ONLINE', status: 'SUBMITTED' },
      { source: 'ONLINE', status: 'SUBMITTED' },
    ]);

    const r = (await summary(s.tokens.owner).expect(200)).body as AdmissionApplicationsSummary;
    expect(r).toEqual({ onlineSubmitted: 3, cycleId: open.id });
    const o = (await summary(other.tokens.admin).expect(200)).body as AdmissionApplicationsSummary;
    expect(o).toEqual({ onlineSubmitted: 2, cycleId: theirs.id });
  });

  it('closing the cycle stops the form, not the review: they still count', async () => {
    await api(h, s.tokens.admin)
      .post(`/admission/cycles/${open.id}/status`, { status: 'CLOSED' })
      .expect(200);
    const r = (await summary(s.tokens.admin).expect(200)).body as AdmissionApplicationsSummary;
    expect(r).toEqual({ onlineSubmitted: 3, cycleId: open.id });
  });

  it('spread over two cycles: all of them, and no one cycle for the link', async () => {
    const second = await admissionCycle(h, s);
    await applications(s, second, [
      { source: 'ONLINE', status: 'SUBMITTED' },
      { source: 'ONLINE', status: 'SUBMITTED' },
    ]);
    const r = (await summary(s.tokens.admin).expect(200)).body as AdmissionApplicationsSummary;
    expect(r).toEqual({ onlineSubmitted: 5, cycleId: null });
    // The list the row opens (no cycle filter) shows exactly those.
    const list = (
      await api(h, s.tokens.admin)
        .get('/admission/applications?status=SUBMITTED&source=ONLINE')
        .expect(200)
    ).body as { total: number };
    expect(list.total).toBe(5);
  });

  it('owners and admins only', async () => {
    await summary(s.tokens.teacher).expect(403);
    await summary(s.tokens.accountant).expect(403);
  });
});

describe("Today's work: GET /students/birthdays", () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let teacherToken: string;
  const ids: Record<string, string> = {};

  const birthdays = (token: string, date?: string) =>
    api(h, token).get(`/students/birthdays${date ? `?date=${date}` : ''}`);
  const codes = (r: StudentBirthdays) => r.items.map((i) => i.studentCode);

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h);
    other = await admissionSchool(h);
    const teacher = await addMember(h, s.tenantId, { roles: ['TEACHER'] });
    teacherToken = (await otpLogin(h, teacher.phone)).accessToken;

    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const tenantId = s.tenantId;
      // This year's class 6 ক (the fixture's) and a class 7 section.
      const sectionB = await tx.section.create({
        data: { tenantId, academicYearId: s.yearId, classLevelId: s.class7, name: 'খ' },
      });
      const add = async (
        code: string,
        dateOfBirth: string | null,
        place: { classLevelId: string; sectionId: string; roll: number } | null,
        extra: { status?: 'INACTIVE'; deletedAt?: Date } = {},
      ) => {
        const st = await tx.student.create({
          data: {
            tenantId,
            studentCode: code,
            nameEn: `Student ${code}`,
            nameBn: `শিক্ষার্থী ${code}`,
            dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
            ...extra,
          },
        });
        if (place) {
          await tx.enrolment.create({
            data: { tenantId, studentId: st.id, academicYearId: s.yearId, ...place },
          });
        }
        ids[code] = st.id;
      };
      const in6 = (roll: number) => ({
        classLevelId: s.class6,
        sectionId: s.sectionThisYear,
        roll,
      });
      const in7 = (roll: number) => ({ classLevelId: s.class7, sectionId: sectionB.id, roll });
      await add('B-701', '2014-03-10', in7(1));
      await add('B-602', '2015-03-10', in6(2));
      await add('B-601', '2015-03-10', in6(1));
      await add('B-900', '2015-03-10', null); // not enrolled this year
      await add('B-603', '2016-02-29', in6(3)); // a leap-day birthday
      await add('B-604', '2015-02-28', in6(4));
      await add('B-605', '2015-03-11', in6(5)); // the next day
      await add('B-606', null, in6(6)); // no date of birth
      await add('B-607', '2015-03-10', in6(7), { status: 'INACTIVE' });
      await add('B-608', '2015-03-10', in6(8), { deletedAt: new Date() });
      // The teacher teaches class 6 ক only.
      await tx.sectionTeacher.create({
        data: { tenantId, sectionId: s.sectionThisYear, userId: teacher.userId },
      });
    });
    await withTenant(h.prisma, other.tenantId, (tx) =>
      tx.student.create({
        data: {
          tenantId: other.tenantId,
          studentCode: 'B-OTHER',
          nameEn: 'Elsewhere',
          dateOfBirth: new Date('2015-03-10'),
        },
      }),
    );
  });

  afterAll(() => h.close());

  it('ACTIVE students born on that day, in class, section and roll order, with the age they turn', async () => {
    const r = (await birthdays(s.tokens.admin, '2027-03-10').expect(200)).body as StudentBirthdays;
    expect(r.date).toBe('2027-03-10');
    // Class 6 before class 7 (the class order), by roll; those not enrolled last. Inactive,
    // removed, undated and the next day's students are not there, nor another institute's.
    expect(codes(r)).toEqual(['B-601', 'B-602', 'B-701', 'B-900']);
    const first = r.items[0]!;
    expect(first).toMatchObject({
      id: ids['B-601'],
      nameEn: 'Student B-601',
      nameBn: 'শিক্ষার্থী B-601',
      turns: 12,
      enrolment: { classLevel: { id: s.class6 }, section: { id: s.sectionThisYear, name: 'ক' } },
    });
    expect(r.items.find((i) => i.studentCode === 'B-701')?.turns).toBe(13);
    expect(r.items.find((i) => i.studentCode === 'B-900')?.enrolment).toBeNull();
  });

  it('29 February birthdays show on 28 February in a year without one, on their day in a leap year', async () => {
    const plain = (await birthdays(s.tokens.admin, '2027-02-28').expect(200))
      .body as StudentBirthdays;
    expect(codes(plain)).toEqual(['B-603', 'B-604']);
    expect(plain.items.find((i) => i.studentCode === 'B-603')?.turns).toBe(11);

    const leapEve = (await birthdays(s.tokens.admin, '2028-02-28').expect(200))
      .body as StudentBirthdays;
    expect(codes(leapEve)).toEqual(['B-604']);
    const leapDay = (await birthdays(s.tokens.admin, '2028-02-29').expect(200))
      .body as StudentBirthdays;
    expect(codes(leapDay)).toEqual(['B-603']);
  });

  it("today in the institute's timezone when no date is given", async () => {
    // Read on both sides of the request, in case the run crosses midnight in Dhaka.
    const before = todayIn('Asia/Dhaka');
    const r = (await birthdays(s.tokens.owner).expect(200)).body as StudentBirthdays;
    expect([before, todayIn('Asia/Dhaka')]).toContain(r.date);
  });

  it("a teacher sees only their own sections' students", async () => {
    const r = (await birthdays(teacherToken, '2027-03-10').expect(200)).body as StudentBirthdays;
    expect(codes(r)).toEqual(['B-601', 'B-602']);
  });

  it("never another institute's students", async () => {
    const r = (await birthdays(other.tokens.admin, '2027-03-10').expect(200))
      .body as StudentBirthdays;
    expect(codes(r)).toEqual(['B-OTHER']);
  });

  it('validates the date; accountants have no access', async () => {
    await birthdays(s.tokens.admin, '2027-02-30').expect(400);
    await birthdays(s.tokens.admin, 'tomorrow').expect(400);
    await birthdays(s.tokens.accountant, '2027-03-10').expect(403);
  });
});
