import { randomUUID } from 'node:crypto';
import { provisionTenant, withTenant } from '@jantrik/db';
import { dateToDb } from '@jantrik/shared';
import { addMember, otpLogin, randomPhone, testYear, yearRange, type Harness } from './harness.js';

export interface BoardSchool {
  tenantId: string;
  /** Tokens. */
  owner: string;
  admin: string;
  teacher: string;
  accountant: string;
  guardian: string;
  dawrahClassId: string;
  mishkatClassId: string;
  /** Dawrah's sections A and B. */
  sectionA: string;
  sectionB: string;
  /** Dawrah A's students by roll (1, 2, 3), Dawrah B's one, Mishkat's two. */
  a: string[];
  b: string[];
  mishkat: string[];
  /** A Dawrah A student who left (TRANSFERRED), still enrolled this year. */
  leaver: string;
}

/**
 * A Qawmi madrasa with EXAMS: Dawrah A (rolls 1–3, created out of order; the first with full
 * parents' names and a birth date, the second with a father only as a guardian), Dawrah B (one),
 * Mishkat (two) and a leaver; an owner, an admin, a teacher, an accountant and a guardian.
 */
export async function boardSchool(
  h: Harness,
  opts: { modules?: 'EXAMS'[] } = {},
): Promise<BoardSchool> {
  const tenant = await provisionTenant(h.prisma, {
    slug: `br-${randomUUID().slice(0, 8)}`,
    name: 'নূর মাদ্রাসা',
    instituteTypeKey: 'QAWMI',
    status: 'ACTIVE',
    modules: opts.modules ?? ['EXAMS'],
    academicYear: yearRange(testYear(h)),
  });
  const tenantId = tenant.id;
  const ids = await withTenant(h.prisma, tenantId, async (tx) => {
    const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const dawrah = await tx.classLevel.findFirstOrThrow({ where: { code: 'DAWRAH' } });
    const mishkat = await tx.classLevel.findFirstOrThrow({ where: { code: 'MISHKAT' } });
    const section = (classLevelId: string, name: string) =>
      tx.section.create({ data: { tenantId, academicYearId: year.id, classLevelId, name } });
    const sectionA = await section(dawrah.id, 'ক');
    const sectionB = await section(dawrah.id, 'খ');
    const mishkatA = await section(mishkat.id, 'ক');
    const enrol = async (
      sectionId: string,
      classLevelId: string,
      roll: number,
      extra: Record<string, unknown> = {},
      father?: { nameBn: string; nameEn: string | null },
    ) => {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `B-${randomUUID().slice(0, 8)}`,
          nameBn: `তালিবুল ইলম ${roll}`,
          nameEn: `Student ${roll}`,
          ...extra,
        },
      });
      await tx.enrolment.create({
        data: { tenantId, studentId: s.id, academicYearId: year.id, classLevelId, sectionId, roll },
      });
      if (father) {
        const g = await tx.guardian.create({ data: { tenantId, ...father, phone: randomPhone() } });
        await tx.studentGuardian.create({
          data: {
            tenantId,
            studentId: s.id,
            guardianId: g.id,
            relation: 'FATHER',
            isPrimary: true,
          },
        });
      }
      return s.id;
    };
    // Rolls 2, 3, 1 created in that order: the class list orders them by roll.
    const r2 = await enrol(sectionA.id, dawrah.id, 2, {}, { nameBn: 'করিম', nameEn: null });
    const r3 = await enrol(sectionA.id, dawrah.id, 3);
    const r1 = await enrol(sectionA.id, dawrah.id, 1, {
      fatherNameBn: 'আব্দুর রহমান',
      fatherNameEn: 'Abdur Rahman',
      motherNameBn: 'আমিনা খাতুন',
      motherNameEn: 'Amina Khatun',
      dateOfBirth: dateToDb('2005-03-04'),
    });
    const leaver = await enrol(sectionA.id, dawrah.id, 9, {
      status: 'TRANSFERRED',
      leftOn: dateToDb(`${testYear(h)}-01-15`),
    });
    return {
      dawrahClassId: dawrah.id,
      mishkatClassId: mishkat.id,
      sectionA: sectionA.id,
      sectionB: sectionB.id,
      a: [r1, r2, r3],
      b: [await enrol(sectionB.id, dawrah.id, 1)],
      mishkat: [await enrol(mishkatA.id, mishkat.id, 1), await enrol(mishkatA.id, mishkat.id, 2)],
      leaver,
    };
  });
  const login = async (role: 'OWNER' | 'ADMIN' | 'TEACHER' | 'ACCOUNTANT' | 'GUARDIAN') =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles: [role], name: role })).phone))
      .accessToken;
  return {
    tenantId,
    owner: await login('OWNER'),
    admin: await login('ADMIN'),
    teacher: await login('TEACHER'),
    accountant: await login('ACCOUNTANT'),
    guardian: await login('GUARDIAN'),
    ...ids,
  };
}
