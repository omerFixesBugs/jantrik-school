import { withTenant } from '@jantrik/db';
import {
  hijriAcademicYearName,
  proposeHijriYear,
  type MeContext,
  type PromotionRunDetail,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupDepartment,
  type StudentFilters,
  type StudentsPage,
  type SwitchCheck,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createStudent,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';

// Build program item 1 (docs/plans/qawmi-structure.md): departments group class levels (any
// institute type; a Qawmi madrasa gets Nurani/Maktab, Nazera, Hifz and Kitab from its template).
// Every staff member reads them; owners and admins change them; one in use is deactivated, not
// deleted. And the Hijri academic year: proposed from the institute's setting.
describe('departments', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(() => h.close());

  type Role = 'OWNER' | 'ADMIN' | 'TEACHER' | 'ACCOUNTANT' | 'STAFF' | 'GUARDIAN';
  const login = async (tenantId: string, role: Role) =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles: [role] })).phone)).accessToken;
  const api = (token: string) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object) => http(h).post(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
    put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
    del: (path: string) => http(h).delete(path).set(bearer(token)),
  });
  const departments = async (token: string) =>
    (await api(token).get('/setup/departments').expect(200)).body as SetupDepartment[];
  const classLevels = async (token: string) =>
    (await api(token).get('/setup/class-levels').expect(200)).body as SetupClassLevel[];

  it('a Qawmi madrasa lists its four departments; each class names its own', async () => {
    const t = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const owner = await login(t.id, 'OWNER');
    const list = await departments(owner);
    expect(list.map((d) => [d.code, d.nameBn, d.usage.classLevels])).toEqual([
      ['NURANI', 'নূরানী / মক্তব', 3],
      ['NAZERA', 'নাযেরা', 1],
      ['HIFZ', 'হিফযুল কুরআন', 1],
      ['KITAB', 'কিতাব', 13],
    ]);
    const byId = new Map(list.map((d) => [d.id, d.code]));
    const hifz = (await classLevels(owner)).find((c) => c.tracksHifz)!;
    expect(hifz).toMatchObject({ code: 'HIFZ', nameBn: 'হিফয জামাত' });
    expect(byId.get(hifz.departmentId!)).toBe('HIFZ');
    // The department's word, from the type's template.
    const ctx = (await api(owner).get('/me/context').expect(200)).body as MeContext;
    expect(ctx.labels['department']).toEqual({ bn: 'বিভাগ', en: 'Department' });
  });

  it('owners and admins create, edit, deactivate and delete; audited', async () => {
    const t = await createTenant(h);
    const admin = await login(t.id, 'ADMIN');
    expect(await departments(admin)).toEqual([]);
    const created = (
      await api(admin)
        .post('/setup/departments', {
          code: 'primary',
          nameBn: 'প্রাথমিক',
          nameEn: 'Primary',
          sortOrder: 1,
        })
        .expect(201)
    ).body as SetupDepartment;
    expect(created).toMatchObject({
      code: 'PRIMARY',
      nameAr: null,
      isActive: true,
      usage: { classLevels: 0 },
    });
    await api(admin)
      .post('/setup/departments', { code: 'PRIMARY', nameBn: 'আবার', nameEn: 'Again' })
      .expect(409);
    await api(admin)
      .post('/setup/departments', { code: 'AR', nameBn: 'আ', nameEn: 'A', nameAr: 'Latin' })
      .expect(400);
    const edited = (
      await api(admin)
        .patch(`/setup/departments/${created.id}`, { nameEn: 'Primary wing', nameAr: 'الابتدائية' })
        .expect(200)
    ).body as SetupDepartment;
    expect(edited).toMatchObject({ nameEn: 'Primary wing', nameAr: 'الابتدائية', sortOrder: 1 });

    // A class in it: it can no longer be deleted, only deactivated.
    const class1 = (await classLevels(admin))[0]!;
    const placed = (
      await api(admin)
        .patch(`/setup/class-levels/${class1.id}`, { departmentId: created.id })
        .expect(200)
    ).body as SetupClassLevel;
    expect(placed.departmentId).toBe(created.id);
    const inUse = await api(admin).del(`/setup/departments/${created.id}`).expect(409);
    expect(inUse.body).toMatchObject({ code: 'IN_USE', usage: { classLevels: 1 } });
    await api(admin).patch(`/setup/departments/${created.id}`, { isActive: false }).expect(200);
    // Deactivated: kept by the class already in it, refused for another one.
    await api(admin)
      .patch(`/setup/class-levels/${class1.id}`, { nameEn: 'Class One', departmentId: created.id })
      .expect(200);
    const class2 = (await classLevels(admin))[1]!;
    const refused = await api(admin)
      .patch(`/setup/class-levels/${class2.id}`, { departmentId: created.id })
      .expect(422);
    expect(refused.body).toMatchObject({ code: 'INACTIVE' });
    await api(admin)
      .post('/setup/class-levels', {
        code: 'NEW',
        nameBn: 'নতুন',
        nameEn: 'New',
        departmentId: created.id,
      })
      .expect(422);

    // Out of it again: now it can be deleted.
    const cleared = (
      await api(admin).patch(`/setup/class-levels/${class1.id}`, { departmentId: null }).expect(200)
    ).body as SetupClassLevel;
    expect(cleared.departmentId).toBeNull();
    await api(admin).del(`/setup/departments/${created.id}`).expect(204);
    expect(await departments(admin)).toEqual([]);

    const audit = await withTenant(h.prisma, t.id, (tx) =>
      tx.auditLog.findMany({
        where: { entity: { in: ['department', 'class_level'] } },
        orderBy: { createdAt: 'asc' },
        select: { entity: true, action: true, newValues: true },
      }),
    );
    expect(audit.map((r) => `${r.entity}:${r.action}`)).toEqual([
      'department:CREATE',
      'department:UPDATE',
      'class_level:UPDATE',
      'department:UPDATE',
      'class_level:UPDATE',
      'class_level:UPDATE',
      'department:DELETE',
    ]);
    expect(audit[2]!.newValues).toMatchObject({ departmentId: created.id });
  });

  it("another institute's department is not found, for a class or by id", async () => {
    const a = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const b = await createTenant(h);
    const [ownerA, adminB] = [await login(a.id, 'OWNER'), await login(b.id, 'ADMIN')];
    const theirs = (await departments(ownerA))[0]!;
    expect(await departments(adminB)).toEqual([]);
    await api(adminB).patch(`/setup/departments/${theirs.id}`, { nameEn: 'x' }).expect(404);
    await api(adminB).del(`/setup/departments/${theirs.id}`).expect(404);
    const mine = (await classLevels(adminB))[0]!;
    await api(adminB)
      .patch(`/setup/class-levels/${mine.id}`, { departmentId: theirs.id })
      .expect(404);
    await api(adminB)
      .post('/setup/class-levels', {
        code: 'X',
        nameBn: 'x',
        nameEn: 'x',
        departmentId: theirs.id,
      })
      .expect(404);
    await api(adminB)
      .patch(`/setup/class-levels/${mine.id}`, { departmentId: 'not-a-uuid' })
      .expect(400);
  });

  it('staff read them; only owners and admins change them; guardians do not even read', async () => {
    const t = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const owner = await login(t.id, 'OWNER');
    const some = (await departments(owner))[0]!;
    for (const role of ['TEACHER', 'ACCOUNTANT', 'STAFF'] as const) {
      const token = await login(t.id, role);
      expect((await departments(token)).map((d) => d.id)).toContain(some.id);
      await api(token)
        .post('/setup/departments', { code: 'X', nameBn: 'x', nameEn: 'x' })
        .expect(403);
      await api(token).patch(`/setup/departments/${some.id}`, { nameEn: 'x' }).expect(403);
      await api(token).del(`/setup/departments/${some.id}`).expect(403);
    }
    const guardian = await login(t.id, 'GUARDIAN');
    await api(guardian).get('/setup/departments').expect(403);
    await http(h).get('/setup/departments').expect(401);
  });

  it('the student list filters by department (this year’s class)', async () => {
    const t = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const owner = await login(t.id, 'OWNER');
    const all = await departments(owner);
    const [hifzDept, kitabDept] = ['HIFZ', 'KITAB'].map((code) =>
      all.find((d) => d.code === code)!,
    );
    const year = (
      (await api(owner).get('/setup/academic-years').expect(200)).body as SetupAcademicYear[]
    )[0]!;
    const classes = await classLevels(owner);
    const enrol = async (code: string, classCode: string) => {
      const studentId = (await createStudent(h, t.id, code)).id;
      const classLevelId = classes.find((c) => c.code === classCode)!.id;
      await withTenant(h.prisma, t.id, async (tx) => {
        const section = await tx.section.create({
          data: { tenantId: t.id, academicYearId: year.id, classLevelId, name: code },
        });
        await tx.enrolment.create({
          data: {
            tenantId: t.id,
            studentId,
            academicYearId: year.id,
            classLevelId,
            sectionId: section.id,
          },
        });
      });
      return studentId;
    };
    const hafez = await enrol('H-1', 'HIFZ');
    const talib = await enrol('K-1', 'MIZAN');
    const list = async (departmentId: string) =>
      (
        (await api(owner).get(`/students?departmentId=${departmentId}`).expect(200))
          .body as StudentsPage
      ).items.map((s) => s.id);
    expect(await list(hifzDept!.id)).toEqual([hafez]);
    expect(await list(kitabDept!.id)).toEqual([talib]);
    const filters = (await api(owner).get('/students/filters').expect(200)).body as StudentFilters;
    expect(filters.departments.map((d) => d.nameBn)).toEqual([
      'নূরানী / মক্তব',
      'নাযেরা',
      'হিফযুল কুরআন',
      'কিতাব',
    ]);
    expect(filters.classLevels.find((c) => c.id === classes[0]!.id)?.departmentId).toBe(
      classes[0]!.departmentId,
    );
  });
});

describe('the Hijri academic year (build program item 1)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(() => h.close());

  const login = async (tenantId: string, role: 'OWNER' | 'ADMIN' | 'TEACHER') =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles: [role] })).phone)).accessToken;
  const context = async (token: string) =>
    ((await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext).calendar;

  it.each([
    ['QAWMI', 'HIJRI'],
    ['ALIYA', 'GREGORIAN'],
    ['NCTB_SCHOOL_BN', 'GREGORIAN'],
    ['COACHING', 'GREGORIAN'],
  ])('a %s institute proposes %s years until someone saves', async (type, calendar) => {
    const t = await createTenant(h, { instituteTypeKey: type });
    const teacher = await login(t.id, 'TEACHER');
    expect((await context(teacher)).academicYearCalendar).toBe(calendar);
    const owner = await login(t.id, 'OWNER');
    const res = await http(h).get('/setup/calendar').set(bearer(owner)).expect(200);
    expect(res.body).toMatchObject({ academicYearCalendar: calendar });
  });

  it('an admin chooses; audited apart from the Hijri date; omitted leaves it; bad values 400', async () => {
    const t = await createTenant(h);
    const admin = await login(t.id, 'ADMIN');
    const teacher = await login(t.id, 'TEACHER');
    const save = (body: object) => http(h).put('/setup/calendar').set(bearer(admin)).send(body);
    const res = await save({
      showHijri: false,
      hijriAdjustDays: 0,
      academicYearCalendar: 'HIJRI',
    }).expect(200);
    expect(res.body).toEqual({
      showHijri: false,
      hijriAdjustDays: 0,
      academicYearCalendar: 'HIJRI',
    });
    expect((await context(teacher)).academicYearCalendar).toBe('HIJRI');
    // Omitted: left as it is (an older screen saving only the Hijri date).
    const kept = await save({ showHijri: true, hijriAdjustDays: 1 }).expect(200);
    expect(kept.body).toEqual({
      showHijri: true,
      hijriAdjustDays: 1,
      academicYearCalendar: 'HIJRI',
    });
    // The same again changes nothing.
    await save({ showHijri: true, hijriAdjustDays: 1, academicYearCalendar: 'HIJRI' }).expect(200);
    await save({ showHijri: true, hijriAdjustDays: 1, academicYearCalendar: 'GREGORIAN' }).expect(
      200,
    );
    for (const academicYearCalendar of ['LUNAR', 'hijri', 1, null]) {
      await save({ showHijri: true, hijriAdjustDays: 1, academicYearCalendar }).expect(400);
    }
    const row = await withTenant(h.prisma, t.id, (tx) =>
      tx.academicYearSettings.findFirstOrThrow(),
    );
    expect(row.calendar).toBe('GREGORIAN');
    const audit = await withTenant(h.prisma, t.id, (tx) =>
      tx.auditLog.findMany({
        where: { entity: { in: ['calendar_settings', 'academic_year_settings'] } },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audit.map((r) => [r.entity, r.action, r.oldValues, r.newValues])).toEqual([
      [
        'calendar_settings',
        'CREATE',
        { showHijri: false, hijriAdjustDays: 0 },
        { showHijri: false, hijriAdjustDays: 0 },
      ],
      [
        'academic_year_settings',
        'CREATE',
        { academicYearCalendar: 'GREGORIAN' },
        { academicYearCalendar: 'HIJRI' },
      ],
      [
        'calendar_settings',
        'UPDATE',
        { showHijri: false, hijriAdjustDays: 0 },
        { showHijri: true, hijriAdjustDays: 1 },
      ],
      [
        'academic_year_settings',
        'UPDATE',
        { academicYearCalendar: 'HIJRI' },
        { academicYearCalendar: 'GREGORIAN' },
      ],
    ]);
    // Teachers neither read nor change it here.
    await http(h)
      .put('/setup/calendar')
      .set(bearer(teacher))
      .send({ showHijri: true, hijriAdjustDays: 0, academicYearCalendar: 'HIJRI' })
      .expect(403);
  });

  it('the proposed Hijri year is a year like any other: created, sections copied, the switch check answers', async () => {
    const t = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const owner = await login(t.id, 'OWNER');
    const { hijriAdjustDays } = await context(owner);
    const [current] = (await http(h).get('/setup/academic-years').set(bearer(owner)).expect(200))
      .body as SetupAcademicYear[];
    const hifz = (
      (await http(h).get('/setup/class-levels').set(bearer(owner)).expect(200))
        .body as SetupClassLevel[]
    ).find((c) => c.code === 'HIFZ')!;
    await http(h)
      .post('/setup/sections')
      .set(bearer(owner))
      .send({ academicYearId: current!.id, classLevelId: hifz.id, name: 'ক' })
      .expect(201);
    // The year after the current (Gregorian) one, as the dialog proposes it: 1 Shawwal to the
    // last day of Shaban, both mid-month.
    const proposal = proposeHijriYear({ after: current! }, hijriAdjustDays)!;
    expect(proposal.startDate > current!.startDate).toBe(true);
    expect(proposal.startDate.endsWith('-01')).toBe(false);
    const next = (
      await http(h)
        .post('/setup/academic-years')
        .set(bearer(owner))
        .send({
          name: hijriAcademicYearName(proposal.hijriYear, 'bn'),
          startDate: proposal.startDate,
          endDate: proposal.endDate,
          copySectionsFrom: current!.id,
        })
        .expect(201)
    ).body as SetupAcademicYear;
    expect(next).toMatchObject({
      name: hijriAcademicYearName(proposal.hijriYear, 'bn'),
      startDate: proposal.startDate,
      endDate: proposal.endDate,
      sectionCount: 1,
      isCurrent: false,
    });
    const check = (
      await http(h)
        .get(`/promotions/switch-check?toYearId=${next.id}`)
        .set(bearer(owner))
        .expect(200)
    ).body as SwitchCheck;
    expect(check).toMatchObject({ toYear: { id: next.id }, fromYear: { id: current!.id } });
    // And one with none before it: the year in progress (or, in Ramadan, the coming one).
    expect(proposeHijriYear({ today: testToday(h) }, hijriAdjustDays)).not.toBeNull();
  });

  it('promotion stays within a department: the Hifz jamaat is not moved on to class 1 (QS-17)', async () => {
    const t = await createTenant(h, { instituteTypeKey: 'QAWMI' });
    const owner = await login(t.id, 'OWNER');
    const api = (token: string) => ({
      get: (path: string) => http(h).get(path).set(bearer(token)),
      post: (path: string, body: object) => http(h).post(path).set(bearer(token)).send(body),
    });
    const [current] = (await api(owner).get('/setup/academic-years').expect(200))
      .body as SetupAcademicYear[];
    const classes = (await api(owner).get('/setup/class-levels').expect(200))
      .body as SetupClassLevel[];
    const idOf = (code: string) => classes.find((c) => c.code === code)!.id;
    const studentIn = async (code: string, classCode: string) => {
      const studentId = (await createStudent(h, t.id, code)).id;
      await withTenant(h.prisma, t.id, async (tx) => {
        const section = await tx.section.create({
          data: {
            tenantId: t.id,
            academicYearId: current!.id,
            classLevelId: idOf(classCode),
            name: 'ক',
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: t.id,
            studentId,
            academicYearId: current!.id,
            classLevelId: idOf(classCode),
            sectionId: section.id,
          },
        });
      });
    };
    for (const code of ['HIFZ', 'NAZERA', 'CLASS_5', 'DAWRAH']) await studentIn(`S-${code}`, code);
    const proposal = proposeHijriYear({ after: current! }, 0)!;
    const next = (
      await api(owner)
        .post('/setup/academic-years', {
          name: hijriAcademicYearName(proposal.hijriYear, 'bn'),
          startDate: proposal.startDate,
          endDate: proposal.endDate,
        })
        .expect(201)
    ).body as SetupAcademicYear;
    const run = async (code: string) =>
      (
        await api(owner)
          .post('/promotions', {
            fromYearId: current!.id,
            toYearId: next.id,
            classLevelId: idOf(code),
          })
          .expect(201)
      ).body as PromotionRunDetail;

    // A department's last class: no next class; its students stay until the office picks.
    for (const code of ['HIFZ', 'NAZERA']) {
      const r = await run(code);
      expect(r.nextClassLevel, code).toBeNull();
      expect(r.rows, code).toHaveLength(1);
      expect(r.rows[0], code).toMatchObject({
        decision: 'REPEAT',
        targetClassLevel: { id: idOf(code) },
        leaveStatus: null,
      });
    }
    // Within a department: the next class of that department (class 5 → Mizan, by sort order).
    const five = await run('CLASS_5');
    expect(five.nextClassLevel).toMatchObject({ id: idOf('MIZAN') });
    expect(five.rows[0]).toMatchObject({
      decision: 'PROMOTE',
      targetClassLevel: { id: idOf('MIZAN') },
    });
    // The last class of all keeps today's rule: its students graduate.
    const dawrah = await run('DAWRAH');
    expect(dawrah.nextClassLevel).toBeNull();
    expect(dawrah.rows[0]).toMatchObject({ decision: 'LEAVE', leaveStatus: 'GRADUATED' });
  });
});
