import { randomUUID } from 'node:crypto';
import { provisionTenant, withTenant } from '@jantrik/db';
import { addDays, addMonths, dateToDb } from '@jantrik/shared';
import {
  addMember,
  MODULES_BEFORE_2A,
  otpLogin,
  randomPhone,
  testToday,
  testYear,
  yearRange,
  type Harness,
} from './harness.js';

export interface DiarySchool {
  tenantId: string;
  yearId: string;
  yearStart: string;
  /** Tokens and user ids. */
  admin: string;
  adminUserId: string;
  /** A section teacher (the class teacher) of Class 9 A. */
  classTeacher: string;
  classTeacherUserId: string;
  /** The Mathematics teacher of Class 9 A and B (section_subject_teachers), no section of their own. */
  mathTeacher: string;
  mathTeacherUserId: string;
  /** Class 9 B's section teacher only. */
  otherTeacher: string;
  accountant: string;
  /** The guardian of `child` (A) and of `leftChild` (A, transferred). */
  guardian: string;
  guardianPhone: string;
  /** Class 9's sections A and B, and a Class 6 section. */
  sectionA: string;
  sectionB: string;
  class6: string;
  class9Id: string;
  scienceGroupId: string;
  /** Class 9's subjects: compulsory, the Science group's, the Science pool (optional), Business. */
  math: string;
  eng: string;
  phy: string;
  bio: string;
  hmath: string;
  acc: string;
  class6Subject: string;
  /** A's student in the Science group who chose Higher Maths (not Biology). */
  child: string;
  /** A's student who left (TRANSFERRED), the same guardian's. */
  leftChild: string;
  /** B's student, another guardian's. */
  otherChild: string;
}

/**
 * An NCTB school with DIARY only: Class 9 A (a class teacher, a Mathematics teacher who also
 * teaches B, the guardian's two children), Class 9 B (its own teacher, a student), a Class 6
 * section; the attendance settings' edit window is 2 days, Friday off. The year covers the three
 * months before this one and nine after.
 */
export async function diarySchool(
  h: Harness,
  opts: { modules?: 'DIARY'[] } = {},
): Promise<DiarySchool> {
  const tenant = await provisionTenant(h.prisma, {
    slug: `dy-${randomUUID().slice(0, 8)}`,
    name: 'আদর্শ উচ্চ বিদ্যালয়',
    instituteTypeKey: 'NCTB_SCHOOL_BN',
    status: 'ACTIVE',
    // NOTICES among MODULES_BEFORE_2A: the diary's evening SMS is drafted as a broadcast.
    modules: [...(opts.modules ?? ['DIARY']), ...MODULES_BEFORE_2A],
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
    await tx.attendanceSettings.update({
      where: { tenantId },
      data: { editWindowDays: 2, weeklyOffDays: [5] },
    });
    const class9 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_9' } });
    const class6 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_6' } });
    const science = await tx.studyGroup.findFirstOrThrow({ where: { code: 'SCIENCE' } });
    const subject = async (classLevelId: string, code: string) =>
      (await tx.subject.findFirstOrThrow({ where: { classLevelId, code }, select: { id: true } }))
        .id;
    const section = (classLevelId: string, name: string) =>
      tx.section.create({ data: { tenantId, academicYearId: year.id, classLevelId, name } });
    const sectionA = await section(class9.id, 'ক');
    const sectionB = await section(class9.id, 'খ');
    const class6A = await section(class6.id, 'ক');
    const enrol = async (
      sectionId: string,
      roll: number,
      opts: { phone?: string; studyGroupId?: string; status?: 'TRANSFERRED' } = {},
    ) => {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `D-${randomUUID().slice(0, 8)}`,
          nameBn: `শিক্ষার্থী ${roll}`,
          nameEn: `Student ${roll}`,
          ...(opts.status ? { status: opts.status, leftOn: dateToDb(yearStart) } : {}),
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId: class9.id,
          sectionId,
          roll,
          studyGroupId: opts.studyGroupId ?? null,
        },
      });
      const g = opts.phone ? await tx.guardian.findFirst({ where: { phone: opts.phone } }) : null;
      const guardian =
        g ??
        (await tx.guardian.create({
          data: { tenantId, nameEn: 'Parent', phone: opts.phone ?? randomPhone() },
        }));
      await tx.studentGuardian.create({
        data: {
          tenantId,
          studentId: s.id,
          guardianId: guardian.id,
          relation: 'MOTHER',
          isPrimary: true,
        },
      });
      return s.id;
    };
    const hmath = await subject(class9.id, 'HMATH');
    const child = await enrol(sectionA.id, 1, { phone: guardianPhone, studyGroupId: science.id });
    await tx.studentSubjectChoice.create({
      data: {
        tenantId,
        academicYearId: year.id,
        studentId: child,
        subjectId: hmath,
        kind: 'OPTIONAL',
      },
    });
    return {
      yearId: year.id,
      class9Id: class9.id,
      scienceGroupId: science.id,
      sectionA: sectionA.id,
      sectionB: sectionB.id,
      class6: class6A.id,
      math: await subject(class9.id, 'MATH'),
      eng: await subject(class9.id, 'ENG'),
      phy: await subject(class9.id, 'PHY'),
      bio: await subject(class9.id, 'BIO'),
      hmath,
      acc: await subject(class9.id, 'ACC'),
      class6Subject: await subject(class6.id, 'MATH'),
      child,
      leftChild: await enrol(sectionA.id, 2, { phone: guardianPhone, status: 'TRANSFERRED' }),
      otherChild: await enrol(sectionB.id, 1),
    };
  });

  const login = async (roles: ('ADMIN' | 'TEACHER' | 'ACCOUNTANT')[], name: string) => {
    const m = await addMember(h, tenantId, { roles, name });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const admin = await login(['ADMIN'], 'Headmaster');
  const classTeacher = await login(['TEACHER'], 'Class Teacher');
  const mathTeacher = await login(['TEACHER'], 'Math Teacher');
  const otherTeacher = await login(['TEACHER'], 'B Teacher');
  const accountant = await login(['ACCOUNTANT'], 'Accountant');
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
    for (const sectionId of [ids.sectionA, ids.sectionB]) {
      await tx.sectionSubjectTeacher.create({
        data: {
          tenantId,
          sectionId,
          subjectId: ids.math,
          classLevelId: ids.class9Id,
          userId: mathTeacher.userId,
        },
      });
    }
  });
  return {
    tenantId,
    yearStart,
    guardianPhone,
    admin: admin.token,
    adminUserId: admin.userId,
    classTeacher: classTeacher.token,
    classTeacherUserId: classTeacher.userId,
    mathTeacher: mathTeacher.token,
    mathTeacherUserId: mathTeacher.userId,
    otherTeacher: otherTeacher.token,
    accountant: accountant.token,
    guardian,
    ...ids,
  };
}
