import { withTenant } from '@jantrik/db';
import { classCodeToken, type StudentProfile, type StudentSettings } from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';

const birthReg = () => `2013${String(Math.floor(Math.random() * 1e13)).padStart(13, '0')}`;

/**
 * The student ID format (flexible assessment plan §6, SID): {CLASS} with a counter per year and
 * class (SID-1), imported codes kept and moving the counter, a changed code retired for good
 * with a reason (SID-2).
 */
describe('students: the ID format, imported codes and retired codes (SID)', () => {
  let h: Harness;
  let tenantId: string;
  let admin: string;
  let yearId: string;
  let yy: string;
  let first: { id: string; token: string };
  let second: { id: string; token: string };

  const admit = (classLevelId: string, studentCode?: string) =>
    http(h)
      .post('/students')
      .set(bearer(admin))
      .send({
        nameBn: 'তাসনিম রহমান',
        gender: 'FEMALE',
        birthRegistrationNo: birthReg(),
        guardians: [
          { phone: randomPhone(), nameBn: 'হাবিবুর', relation: 'FATHER', isPrimary: true },
        ],
        enrolment: { academicYearId: yearId, classLevelId, sectionId: null, roll: null },
        ...(studentCode ? { studentCode } : {}),
      });
  const codeOf = async (classLevelId: string, studentCode?: string) =>
    ((await admit(classLevelId, studentCode).expect(201)).body as StudentProfile).studentCode;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h)).id;
    admin = (await otpLogin(h, (await addMember(h, tenantId, { roles: ['ADMIN'] })).phone))
      .accessToken;
    const ids = await withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const [c1, c2] = await tx.classLevel.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        take: 2,
      });
      return { year, c1: c1!, c2: c2! };
    });
    yearId = ids.year.id;
    yy = String(ids.year.startDate.getUTCFullYear() % 100).padStart(2, '0');
    first = { id: ids.c1.id, token: classCodeToken(ids.c1.code) };
    second = { id: ids.c2.id, token: classCodeToken(ids.c2.code) };
    await http(h)
      .put('/students/settings')
      .set(bearer(admin))
      .send({ codePrefix: 'SID', codePattern: '{PREFIX}-{YY}-{CLASS}-{NNN}' })
      .expect(200);
  });
  afterAll(() => h.close());

  it('{CLASS}: one counter a class and year', async () => {
    expect(await codeOf(first.id)).toBe(`SID-${yy}-${first.token}-001`);
    expect(await codeOf(first.id)).toBe(`SID-${yy}-${first.token}-002`);
    expect(await codeOf(second.id)).toBe(`SID-${yy}-${second.token}-001`);
    const settings = (await http(h).get('/students/settings').set(bearer(admin)).expect(200))
      .body as StudentSettings;
    expect(settings.example).toBe(`SID-${yy}-${first.token}-003`);
  });

  it('an imported code is kept as given, and one that fits moves its counter past it', async () => {
    expect(await codeOf(first.id, `SID-${yy}-${first.token}-050`)).toBe(
      `SID-${yy}-${first.token}-050`,
    );
    expect(await codeOf(first.id)).toBe(`SID-${yy}-${first.token}-051`);
    // Another form: kept, the counters untouched; up to 40 characters.
    expect(await codeOf(second.id, 'OLD-77')).toBe('OLD-77');
    expect(await codeOf(second.id, 'A'.repeat(40))).toBe('A'.repeat(40));
    expect(await codeOf(second.id)).toBe(`SID-${yy}-${second.token}-002`);
  });

  it('a changed code needs a reason and is never given again', async () => {
    const student = (await admit(second.id).expect(201)).body as StudentProfile;
    const old = student.studentCode;
    expect(old).toBe(`SID-${yy}-${second.token}-003`);
    const patch = (id: string, body: object) =>
      http(h).patch(`/students/${id}`).set(bearer(admin)).send(body);
    expect((await patch(student.id, { studentCode: 'NEW-1' }).expect(422)).body.code).toBe(
      'REASON_REQUIRED',
    );
    const changed = (
      await patch(student.id, {
        studentCode: 'NEW-1',
        codeChangeReason: 'Typed wrong at admission',
      }).expect(200)
    ).body as StudentProfile;
    expect(changed.studentCode).toBe('NEW-1');
    // The old code: not for a new student, nor for another's edit.
    expect((await admit(first.id, old).expect(409)).body.code).toBe('DUPLICATE');
    const other = (await admit(first.id).expect(201)).body as StudentProfile;
    await patch(other.id, { studentCode: old, codeChangeReason: 'Reuse it' }).expect(409);
    // Nor generated: the counter set back still skips it.
    await withTenant(h.prisma, tenantId, (tx) =>
      tx.studentCodeCounter.updateMany({
        where: { scope: second.token },
        data: { nextValue: 3 },
      }),
    );
    expect(await codeOf(second.id)).toBe(`SID-${yy}-${second.token}-004`);
    const stored = await withTenant(h.prisma, tenantId, async (tx) => ({
      retired: await tx.retiredStudentCode.findMany({ select: { code: true, reason: true } }),
      audit: await tx.auditLog.findFirst({
        where: { entity: 'student', entityId: student.id, action: 'UPDATE' },
        select: { oldValues: true, newValues: true },
      }),
    }));
    expect(stored.retired).toEqual([{ code: old, reason: 'Typed wrong at admission' }]);
    expect(stored.audit).toMatchObject({
      oldValues: { studentCode: old },
      newValues: { studentCode: 'NEW-1', codeChangeReason: 'Typed wrong at admission' },
    });
  });

  it('a code that only looks like the pattern is kept, its counter untouched (review of #122)', async () => {
    await http(h)
      .put('/students/settings')
      .set(bearer(admin))
      .send({ codePrefix: 'SID', codePattern: '{PREFIX}-{YEAR}-{NNNN}' })
      .expect(200);
    // Year 1234 is outside the counters' 1900–2200: no counter, no 500.
    expect(await codeOf(first.id, 'SID-1234-0001')).toBe('SID-1234-0001');
    const counters = await withTenant(h.prisma, tenantId, (tx) =>
      tx.studentCodeCounter.count({ where: { year: { lt: 1900 } } }),
    );
    expect(counters).toBe(0);
    // {CLASS} must be followed by - / _ or the end, and appear once.
    for (const codePattern of ['{PREFIX}-{CLASS}{YEAR}{NNNN}', '{CLASS}-{CLASS}-{NNN}']) {
      await http(h)
        .put('/students/settings')
        .set(bearer(admin))
        .send({ codePrefix: 'SID', codePattern })
        .expect(400);
    }
  });
});
