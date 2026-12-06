import { randomUUID } from 'node:crypto';
import { provisionTenant, withTenant } from '@jantrik/db';
import { addDays, addMonths, dateToDb } from '@jantrik/shared';
import {
  addMember,
  otpLogin,
  randomPhone,
  testToday,
  testYear,
  yearRange,
  type Harness,
} from './harness.js';

export interface LessonEvalSchool {
  tenantId: string;
  yearStart: string;
  /** Tokens. */
  admin: string;
  adminUserId: string;
  /** A section teacher (the class teacher) of Mizan A. */
  classTeacher: string;
  /** Mizan A's Urdu teacher only (section_subject_teachers), no section of their own. */
  urduTeacher: string;
  /** Mizan B's teacher only. */
  otherTeacher: string;
  /** The guardian of A's first student. */
  guardian: string;
  /** Mizan's sections A and B, and a Class 1 section. */
  sectionA: string;
  sectionB: string;
  class1: string;
  mizanClassId: string;
  yearId: string;
  /** Mizan's kitabs (Sarf has no books; Urdu has two), and a kitab of Class 1. */
  sarf: string;
  urdu: string;
  farsi: string;
  class1Subject: string;
  urduBooks: string[];
  /** A's students by roll, B's one. */
  a: string[];
  b: string[];
}

/**
 * A Qawmi madrasa with LESSON_EVAL only: Mizan A (3 students, a class teacher, an Urdu teacher),
 * Mizan B (1 student, another teacher), a Class 1 section; Urdu has two books. The year covers
 * the three months before this one and nine after, so the weeks before today are in it.
 */
export async function lessonEvalSchool(
  h: Harness,
  opts: { modules?: 'LESSON_EVAL'[] } = {},
): Promise<LessonEvalSchool> {
  const tenant = await provisionTenant(h.prisma, {
    slug: `le-${randomUUID().slice(0, 8)}`,
    name: 'নূর মাদ্রাসা',
    instituteTypeKey: 'QAWMI',
    status: 'ACTIVE',
    modules: opts.modules ?? ['LESSON_EVAL'],
    academicYear: yearRange(testYear(h)),
  });
  const tenantId = tenant.id;
  const guardianPhone = randomPhone();
  const month = testToday(h).slice(0, 7);
  const yearStart = `${addMonths(month, -3)}-01`;
  const ids = await withTenant(h.prisma, tenantId, async (tx) => {
    const year = await tx.academicYear.update({
      where: { id: (await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } })).id },
      data: {
        startDate: dateToDb(yearStart),
        endDate: dateToDb(addDays(`${addMonths(month, 9)}-01`, -1)),
      },
    });
    const mizan = await tx.classLevel.findFirstOrThrow({ where: { code: 'MIZAN' } });
    const class1 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_1' } });
    const subject = (classLevelId: string, code: string) =>
      tx.subject.findFirstOrThrow({ where: { classLevelId, code }, select: { id: true } });
    const urdu = await subject(mizan.id, 'URDU');
    const books = [];
    for (const [i, nameBn] of ['উর্দু কী পহেলী', 'উর্দু কী দোসরী'].entries()) {
      books.push(
        await tx.subjectBook.create({
          data: { tenantId, subjectId: urdu.id, nameBn, sortOrder: i + 1 },
        }),
      );
    }
    const section = (classLevelId: string, name: string) =>
      tx.section.create({ data: { tenantId, academicYearId: year.id, classLevelId, name } });
    const sectionA = await section(mizan.id, 'ক');
    const sectionB = await section(mizan.id, 'খ');
    const class1A = await section(class1.id, 'ক');
    const enrol = async (sectionId: string, classLevelId: string, roll: number, phone?: string) => {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `L-${randomUUID().slice(0, 8)}`,
          nameBn: `তালিবুল ইলম ${roll}`,
          nameEn: `Student ${roll}`,
        },
      });
      await tx.enrolment.create({
        data: { tenantId, studentId: s.id, academicYearId: year.id, classLevelId, sectionId, roll },
      });
      const g = await tx.guardian.create({
        data: { tenantId, nameEn: 'Parent', phone: phone ?? randomPhone() },
      });
      await tx.studentGuardian.create({
        data: { tenantId, studentId: s.id, guardianId: g.id, relation: 'FATHER', isPrimary: true },
      });
      return s.id;
    };
    return {
      mizanClassId: mizan.id,
      yearId: year.id,
      sectionA: sectionA.id,
      sectionB: sectionB.id,
      class1: class1A.id,
      sarf: (await subject(mizan.id, 'MIZANUS_SARF')).id,
      urdu: urdu.id,
      farsi: (await subject(mizan.id, 'FARSI')).id,
      class1Subject: (await tx.subject.findFirstOrThrow({ where: { classLevelId: class1.id } })).id,
      urduBooks: books.map((b) => b.id),
      // Rolls 2, 1, 3 created in that order: the sheet lists them by roll.
      a: await (async () => {
        const r2 = await enrol(sectionA.id, mizan.id, 2);
        const r1 = await enrol(sectionA.id, mizan.id, 1, guardianPhone);
        const r3 = await enrol(sectionA.id, mizan.id, 3);
        return [r1, r2, r3];
      })(),
      b: [await enrol(sectionB.id, mizan.id, 1)],
    };
  });

  const login = async (roles: ('ADMIN' | 'TEACHER')[], name: string) => {
    const m = await addMember(h, tenantId, { roles, name });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const admin = await login(['ADMIN'], 'Muhtamim');
  const classTeacher = await login(['TEACHER'], 'Ustad Sarf');
  const urduTeacher = await login(['TEACHER'], 'Ustad Urdu');
  const otherTeacher = await login(['TEACHER'], 'Ustad B');
  const g = await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
  await withTenant(h.prisma, tenantId, (tx) =>
    tx.guardian.updateMany({ where: { phone: guardianPhone }, data: { userId: g.userId } }),
  );
  const guardian = (await otpLogin(h, guardianPhone)).accessToken;

  await withTenant(h.prisma, tenantId, async (tx) => {
    await tx.sectionTeacher.create({
      data: {
        tenantId,
        sectionId: ids.sectionA,
        userId: classTeacher.userId,
        isClassTeacher: true,
      },
    });
    await tx.sectionTeacher.create({
      data: { tenantId, sectionId: ids.sectionB, userId: otherTeacher.userId },
    });
    await tx.sectionSubjectTeacher.create({
      data: {
        tenantId,
        sectionId: ids.sectionA,
        subjectId: ids.urdu,
        classLevelId: ids.mizanClassId,
        userId: urduTeacher.userId,
      },
    });
  });
  return {
    tenantId,
    yearStart,
    admin: admin.token,
    adminUserId: admin.userId,
    classTeacher: classTeacher.token,
    urduTeacher: urduTeacher.token,
    otherTeacher: otherTeacher.token,
    guardian,
    ...ids,
  };
}
