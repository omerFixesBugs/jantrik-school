import { randomUUID } from 'node:crypto';
import { provisionTenant, withTenant } from '@jantrik/db';
import { DEVICE_SETTINGS_DEFAULTS, addDays, addMonths, dateToDb } from '@jantrik/shared';
import {
  addMember,
  bearer,
  http,
  otpLogin,
  randomPhone,
  testToday,
  testYear,
  yearRange,
  type Harness,
} from './harness.js';

export interface HifzSchool {
  tenantId: string;
  /** Tokens. */
  admin: string;
  /** The ustad of halaqa A. */
  teacher: string;
  /** The ustad of halaqa B only. */
  otherTeacher: string;
  /** The guardian of A's first student. */
  guardian: string;
  /** The Hifzul Quran class's two halaqas (sections), and a Mizan section (no Hifz). */
  halaqaA: string;
  halaqaB: string;
  mizan: string;
  /** Halaqa A's students by roll, B's one, Mizan's one. */
  a: string[];
  b: string[];
  m: string[];
}

/**
 * A Qawmi madrasa with HIFZ (and ATTENDANCE for its settings): halaqa A (3 students, its ustad),
 * halaqa B (1 student, another ustad), a Mizan section (no Hifz; A's ustad teaches it too), no
 * weekly off days and a two-day edit window for teachers. The year covers the last three months.
 */
export async function hifzSchool(
  h: Harness,
  opts: { modules?: ('ATTENDANCE' | 'HIFZ')[] } = {},
): Promise<HifzSchool> {
  const tenant = await provisionTenant(h.prisma, {
    slug: `m-${randomUUID().slice(0, 8)}`,
    name: 'নূর মাদ্রাসা',
    instituteTypeKey: 'QAWMI',
    status: 'ACTIVE',
    modules: opts.modules ?? ['ATTENDANCE', 'HIFZ'],
    academicYear: yearRange(testYear(h)),
  });
  const tenantId = tenant.id;
  const guardianPhone = randomPhone();
  const ids = await withTenant(h.prisma, tenantId, async (tx) => {
    // The year runs from three months before this month for a year, so the weeks before today
    // are in it on every day (1 January too), as school.ts's `yearAroundToday`.
    const month = testToday(h).slice(0, 7);
    const year = await tx.academicYear.update({
      where: { id: (await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } })).id },
      data: {
        startDate: dateToDb(`${addMonths(month, -3)}-01`),
        endDate: dateToDb(addDays(`${addMonths(month, 9)}-01`, -1)),
      },
    });
    const hifz = await tx.classLevel.findFirstOrThrow({ where: { code: 'HIFZ' } });
    const mizan = await tx.classLevel.findFirstOrThrow({ where: { code: 'MIZAN' } });
    const section = (classLevelId: string, name: string) =>
      tx.section.create({ data: { tenantId, academicYearId: year.id, classLevelId, name } });
    const halaqaA = await section(hifz.id, 'ক');
    const halaqaB = await section(hifz.id, 'খ');
    const mizanA = await section(mizan.id, 'ক');
    const enrol = async (sectionId: string, classLevelId: string, roll: number, phone?: string) => {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `H-${randomUUID().slice(0, 8)}`,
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
      halaqaA: halaqaA.id,
      halaqaB: halaqaB.id,
      mizan: mizanA.id,
      a: [
        await enrol(halaqaA.id, hifz.id, 1, guardianPhone),
        await enrol(halaqaA.id, hifz.id, 2),
        await enrol(halaqaA.id, hifz.id, 3),
      ],
      b: [await enrol(halaqaB.id, hifz.id, 1)],
      m: [await enrol(mizanA.id, mizan.id, 1)],
    };
  });

  const login = async (roles: ('ADMIN' | 'TEACHER')[]) => {
    const m = await addMember(h, tenantId, { roles, name: `Ustad ${roles[0]}` });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const admin = await login(['ADMIN']);
  const teacher = await login(['TEACHER']);
  const otherTeacher = await login(['TEACHER']);
  const g = await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
  await withTenant(h.prisma, tenantId, (tx) =>
    tx.guardian.updateMany({ where: { phone: guardianPhone }, data: { userId: g.userId } }),
  );
  const guardian = (await otpLogin(h, guardianPhone)).accessToken;

  // A halaqa's teachers are its section's teachers (MP-15).
  await withTenant(h.prisma, tenantId, async (tx) => {
    await tx.sectionTeacher.create({
      data: { tenantId, sectionId: ids.halaqaA, userId: teacher.userId, isClassTeacher: true },
    });
    await tx.sectionTeacher.create({
      data: { tenantId, sectionId: ids.halaqaB, userId: otherTeacher.userId },
    });
    await tx.sectionTeacher.create({
      data: { tenantId, sectionId: ids.mizan, userId: teacher.userId },
    });
  });
  if ((opts.modules ?? ['ATTENDANCE', 'HIFZ']).includes('ATTENDANCE')) {
    await http(h)
      .put('/attendance/settings')
      .set(bearer(admin.token))
      .send({
        mode: 'DAILY',
        weeklyOffDays: [],
        editWindowDays: 2,
        leaveCountsAsAbsent: false,
        absentSmsEnabled: false,
        absentSmsTemplate: null,
        absentSmsDelayMinutes: 0,
        dailySmsCap: null,
        ...DEVICE_SETTINGS_DEFAULTS,
      })
      .expect(200);
  }
  return {
    tenantId,
    admin: admin.token,
    teacher: teacher.token,
    otherTeacher: otherTeacher.token,
    guardian,
    ...ids,
  };
}
