import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addMember,
  createTenant,
  otpLogin,
  randomPhone,
  testYear,
  type Harness,
} from './harness.js';

export interface RoutineSchool {
  tenantId: string;
  yearId: string;
  /** Next year's academic year (a version there copies only the bell). */
  nextYearId: string;
  nextYearSection: string;
  /** Tokens and user ids. */
  admin: string;
  adminId: string;
  accountant: string;
  accountantId: string;
  /** Class teacher of 6 ক and 6 ক's Bangla subject teacher. */
  t1: string;
  t1Id: string;
  /** Section teacher of 6 খ. */
  t2: string;
  t2Id: string;
  /** A teacher with no section. */
  t3: string;
  t3Id: string;
  /** A guardian (no staff role) of a 6 ক student. */
  guardian: string;
  guardianId: string;
  child: string;
  /** The same guardian's second child, in 7 ক (the day shift). */
  child2: string;
  /** A 7 ক student of another guardian. */
  otherChild: string;
  /** Shifts: morning (প্রভাতী) and day (দিবা). */
  morning: string;
  day: string;
  class6: string;
  class7: string;
  /** Sections: 6 ক and 6 খ in the morning, 7 ক in the day shift. */
  six: string;
  sixB: string;
  seven: string;
  bangla6: string;
  math6: string;
  bangla7: string;
  /** Another institute's rows (404 here), and a teacher of it (not staff here). */
  other: {
    tenantId: string;
    sectionId: string;
    roomId: string;
    versionId: string;
    teacherId: string;
  };
}

const at = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

/**
 * An NCTB school (CORE only) for the class routine (build program item 9): two shifts, two
 * morning sections of class 6 and a day section of class 7, staff of each role, a guardian, a
 * next academic year, and another institute with a section, a room and a routine version.
 */
export async function routineSchool(h: Harness): Promise<RoutineSchool> {
  const tenantId = (await createTenant(h)).id;
  const guardianPhone = randomPhone();
  const ids = await withTenant(h.prisma, tenantId, async (tx) => {
    const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const next = testYear(h) + 1;
    const nextYear = await tx.academicYear.create({
      data: {
        tenantId,
        name: String(next),
        startDate: new Date(`${next}-01-01`),
        endDate: new Date(`${next}-12-31`),
      },
    });
    const class6 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_6' } });
    const class7 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_7' } });
    const shift = (nameBn: string, nameEn: string, start: string, end: string, sortOrder: number) =>
      tx.shift.create({
        data: { tenantId, nameBn, nameEn, startTime: at(start), endTime: at(end), sortOrder },
      });
    const morning = await shift('প্রভাতী', 'Morning', '07:00', '12:00', 1);
    const day = await shift('দিবা', 'Day', '12:30', '17:00', 2);
    const section = (
      classLevelId: string,
      name: string,
      shiftId: string,
      academicYearId = year.id,
    ) => tx.section.create({ data: { tenantId, academicYearId, classLevelId, name, shiftId } });
    const six = await section(class6.id, 'ক', morning.id);
    const sixB = await section(class6.id, 'খ', morning.id);
    const seven = await section(class7.id, 'ক', day.id);
    const nextSix = await section(class6.id, 'ক', morning.id, nextYear.id);
    const subject = (classLevelId: string, code: string) =>
      tx.subject.findFirstOrThrow({ where: { classLevelId, code }, select: { id: true } });
    /** A student enrolled in the section, with a guardian of that phone (made once per phone). */
    const enrol = async (sectionId: string, classLevelId: string, phone: string, roll = 1) => {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `R-${randomUUID().slice(0, 8)}`,
          nameBn: 'ছাত্র',
          nameEn: 'Student',
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId,
          sectionId,
          roll,
        },
      });
      const g =
        (await tx.guardian.findFirst({ where: { phone } })) ??
        (await tx.guardian.create({ data: { tenantId, nameEn: 'Parent', phone } }));
      await tx.studentGuardian.create({
        data: { tenantId, studentId: s.id, guardianId: g.id, relation: 'FATHER', isPrimary: true },
      });
      return s.id;
    };
    return {
      yearId: year.id,
      nextYearId: nextYear.id,
      nextYearSection: nextSix.id,
      morning: morning.id,
      day: day.id,
      class6: class6.id,
      class7: class7.id,
      six: six.id,
      sixB: sixB.id,
      seven: seven.id,
      bangla6: (await subject(class6.id, 'BAN')).id,
      math6: (await subject(class6.id, 'MATH')).id,
      bangla7: (await subject(class7.id, 'BAN')).id,
      child: await enrol(six.id, class6.id, guardianPhone),
      child2: await enrol(seven.id, class7.id, guardianPhone, 2),
      otherChild: await enrol(seven.id, class7.id, randomPhone()),
    };
  });

  const login = async (roles: ('ADMIN' | 'TEACHER' | 'ACCOUNTANT')[], name: string) => {
    const m = await addMember(h, tenantId, { roles, name });
    return { id: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const admin = await login(['ADMIN'], 'Head Sir');
  const accountant = await login(['ACCOUNTANT'], 'Hisab');
  const t1 = await login(['TEACHER'], 'Rafiqul Islam');
  const t2 = await login(['TEACHER'], 'Nasrin Akter');
  const t3 = await login(['TEACHER'], 'Kamal Uddin');
  const g = await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
  await withTenant(h.prisma, tenantId, async (tx) => {
    await tx.guardian.updateMany({ where: { phone: guardianPhone }, data: { userId: g.userId } });
    await tx.staffProfile.update({
      where: { tenantId_userId: { tenantId, userId: t1.id } },
      data: { nameBn: 'রফিকুল ইসলাম' },
    });
    await tx.sectionTeacher.create({
      data: { tenantId, sectionId: ids.six, userId: t1.id, isClassTeacher: true },
    });
    await tx.sectionTeacher.create({ data: { tenantId, sectionId: ids.sixB, userId: t2.id } });
    await tx.sectionSubjectTeacher.create({
      data: {
        tenantId,
        sectionId: ids.six,
        subjectId: ids.bangla6,
        classLevelId: ids.class6,
        userId: t1.id,
      },
    });
  });
  const guardian = (await otpLogin(h, guardianPhone)).accessToken;

  const otherTenant = (await createTenant(h)).id;
  const other = await withTenant(h.prisma, otherTenant, async (tx) => {
    const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const cls = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_6' } });
    const section = await tx.section.create({
      data: { tenantId: otherTenant, academicYearId: year.id, classLevelId: cls.id, name: 'ক' },
    });
    const room = await tx.classRoom.create({ data: { tenantId: otherTenant, name: '১০১' } });
    const version = await tx.routineVersion.create({
      data: { tenantId: otherTenant, academicYearId: year.id, validFrom: year.startDate },
    });
    return { tenantId: otherTenant, sectionId: section.id, roomId: room.id, versionId: version.id };
  });
  // A teacher there, active (a membership in another institute is not staff here).
  const otherTeacher = await addMember(h, otherTenant, { roles: ['TEACHER'], name: 'Elsewhere' });

  return {
    tenantId,
    ...ids,
    admin: admin.token,
    adminId: admin.id,
    accountant: accountant.token,
    accountantId: accountant.id,
    t1: t1.token,
    t1Id: t1.id,
    t2: t2.token,
    t2Id: t2.id,
    t3: t3.token,
    t3Id: t3.id,
    guardian,
    guardianId: g.userId,
    other: { ...other, teacherId: otherTeacher.userId },
  };
}
