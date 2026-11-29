import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  ChildResultItem,
  ExamDetail,
  GradingSchemeView,
  MarkSheetView,
  ReportCards,
  ResultSmsPreview,
  SetupClassLevel,
  SetupLabel,
  SetupSubject,
  Tabulation,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  testToday,
  type Harness,
} from './support/harness.js';
import { fillAndLock } from './support/exam-marks.js';

/**
 * Madrasa pack 1a: a Qawmi madrasa (the QAWMI template) runs a Befaq-style annual in DIVISION mode
 * for its Mizan jamaat, three kitabs of 100 marks each (pass 33):
 * roll 1 — 90, 85, 80 (85 %): Mumtaz, 1st;
 * roll 2 — 70, 60, 65 (65 %): Jayyid Jiddan, 2nd;
 * roll 3 — 100, 100, 30 (76.67 %, a failed kitab): Rasib, failed, 3rd (after the passed ones).
 * The band edges are the template's defaults, to verify against a real Befaq marksheet.
 */
const KITABS = ['MIZANUS_SARF', 'MUNSHAIB', 'URDU'];
const SCORES: Record<number, number[]> = { 1: [90, 85, 80], 2: [70, 60, 65], 3: [100, 100, 30] };

describe('DIVISION results in a Qawmi madrasa (madrasa pack 1a)', () => {
  let h: Harness;
  let tenantId: string;
  let admin: string;
  let teacher: string;
  let guardian: string;
  let mizan: string;
  let sectionId: string;
  let students: { id: string; roll: number }[];
  let exam: ExamDetail;
  let ecId: string;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h, { instituteTypeKey: 'QAWMI', modules: ['EXAMS'] })).id;
    const guardianPhone = randomPhone();
    ({ mizan, sectionId, students } = await withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ where: { code: 'MIZAN' } });
      const section = await tx.section.create({
        data: { tenantId, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const out: { id: string; roll: number }[] = [];
      for (const roll of [1, 2, 3]) {
        const st = await tx.student.create({
          data: {
            tenantId,
            studentCode: `Q-${randomUUID().slice(0, 8)}`,
            nameBn: `তালিবে ইলম ${roll}`,
            nameEn: `Talib ${roll}`,
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId,
            studentId: st.id,
            academicYearId: year.id,
            classLevelId: level.id,
            sectionId: section.id,
            roll,
          },
        });
        if (roll === 1) {
          const g = await tx.guardian.create({
            data: { tenantId, nameBn: 'অভিভাবক', nameEn: 'Parent', phone: guardianPhone },
          });
          await tx.studentGuardian.create({
            data: {
              tenantId,
              studentId: st.id,
              guardianId: g.id,
              relation: 'FATHER',
              isPrimary: true,
            },
          });
        }
        out.push({ id: st.id, roll });
      }
      return { mizan: level.id, sectionId: section.id, students: out };
    }));
    admin = (await otpLogin(h, (await addMember(h, tenantId, { roles: ['ADMIN'] })).phone))
      .accessToken;
    const t = await addMember(h, tenantId, { roles: ['TEACHER'] });
    teacher = (await otpLogin(h, t.phone)).accessToken;
    const g = await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
    await withTenant(h.prisma, tenantId, (tx) =>
      tx.guardian.updateMany({ where: { phone: guardianPhone }, data: { userId: g.userId } }),
    );
    guardian = (await otpLogin(h, guardianPhone)).accessToken;
  });
  afterAll(() => h.close());

  it('the setup shows the Kitab label, the Arabic names and the division scheme', async () => {
    const labels = (await http(h).get('/setup/labels').set(bearer(admin)).expect(200))
      .body as SetupLabel[];
    expect(labels.find((l) => l.key === 'subject')).toMatchObject({ bn: 'কিতাব', en: 'Kitab' });
    expect(labels.find((l) => l.key === 'class_level')).toMatchObject({ bn: 'জামাত' });
    const levels = (await http(h).get('/setup/class-levels').set(bearer(admin)).expect(200))
      .body as SetupClassLevel[];
    expect(levels.find((c) => c.id === mizan)).toMatchObject({
      nameBn: 'মীযান',
      nameAr: 'الميزان',
    });
    const subjects = (
      await http(h)
        .get('/setup/subjects')
        .query({ classLevelId: mizan })
        .set(bearer(admin))
        .expect(200)
    ).body as SetupSubject[];
    expect(subjects.find((s) => s.code === 'MIZANUS_SARF')).toMatchObject({
      nameAr: 'ميزان الصرف',
    });
    const schemes = (await http(h).get('/exams/grading').set(bearer(admin)).expect(200))
      .body as GradingSchemeView[];
    expect(schemes[0]).toMatchObject({ isDefault: true, defaultResultMode: 'DIVISION' });
    expect(schemes[0]!.bands[0]).toMatchObject({
      letter: 'Mumtaz',
      nameBn: 'মুমতায',
      nameAr: 'ممتاز',
    });
  });

  it('an Arabic name is saved, audited and cleared; a non-Arabic one is refused', async () => {
    const created = (
      await http(h)
        .post('/setup/subjects')
        .set(bearer(admin))
        .send({
          classLevelId: mizan,
          code: 'ADAB',
          nameBn: 'আদব',
          nameEn: 'Adab',
          nameAr: ' الأدب ',
        })
        .expect(201)
    ).body as SetupSubject;
    expect(created.nameAr).toBe('الأدب');
    await http(h)
      .patch(`/setup/subjects/${created.id}`)
      .set(bearer(admin))
      .send({ nameAr: 'Adab' })
      .expect(400);
    await http(h)
      .patch(`/setup/subjects/${created.id}`)
      .set(bearer(admin))
      .send({ nameAr: 'الأدب‮' })
      .expect(400);
    const cleared = (
      await http(h)
        .patch(`/setup/subjects/${created.id}`)
        .set(bearer(admin))
        .send({ nameAr: '' })
        .expect(200)
    ).body as SetupSubject;
    expect(cleared.nameAr).toBeNull();
    const audit = await withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entity: 'subject', entityId: created.id, action: 'UPDATE' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit.oldValues).toMatchObject({ nameAr: 'الأدب' });
    expect(audit.newValues).toMatchObject({ nameAr: null });
    const level = (
      await http(h)
        .patch(`/setup/class-levels/${mizan}`)
        .set(bearer(admin))
        .send({ nameAr: 'جماعة الميزان' })
        .expect(200)
    ).body as SetupClassLevel;
    expect(level.nameAr).toBe('جماعة الميزان');
    await http(h)
      .patch(`/setup/class-levels/${mizan}`)
      .set(bearer(admin))
      .send({ nameAr: 'الميزان' })
      .expect(200);
  });

  it('a DIVISION exam publishes divisions: names, places, no GPA', async () => {
    const today = testToday(h);
    exam = (
      await http(h)
        .post('/exams')
        .set(bearer(admin))
        .send({
          academicYearId: (
            await withTenant(h.prisma, tenantId, (tx) =>
              tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } }),
            )
          ).id,
          kind: 'ANNUAL',
          nameBn: 'বার্ষিক পরীক্ষা',
          nameEn: 'Annual',
          startsOn: today,
          endsOn: today,
          resultMode: 'DIVISION',
        })
        .expect(201)
    ).body as ExamDetail;
    expect(exam.resultMode).toBe('DIVISION');
    expect(exam.meritOrder).toEqual(['TOTAL_MARKS', 'ROLL']);
    exam = (
      await http(h)
        .put(`/exams/${exam.id}/classes`)
        .set(bearer(admin))
        .send({ classLevelIds: [mizan] })
        .expect(200)
    ).body as ExamDetail;
    ecId = exam.classes[0]!.id;
    const kitabIds = await withTenant(h.prisma, tenantId, (tx) =>
      tx.subject.findMany({ where: { classLevelId: mizan, code: { in: KITABS } } }),
    );
    await http(h)
      .put(`/exams/${exam.id}/classes/${ecId}/subjects`)
      .set(bearer(admin))
      .send({ subjectIds: KITABS.map((c) => kitabIds.find((k) => k.code === c)!.id) })
      .expect(200);
    exam = (await http(h).post(`/exams/${exam.id}/open`).set(bearer(admin)).expect(200))
      .body as ExamDetail;

    // The marks preview grades by the division bands, with their names.
    const sheet = (
      await http(h)
        .get('/exams/sheets')
        .query({ examSubjectId: exam.classes[0]!.subjects[0]!.id, sectionId })
        .set(bearer(admin))
        .expect(200)
    ).body as MarkSheetView;
    expect(sheet.grading?.bands.map((b) => b.nameBn)).toContain('মুমতায');

    const roll = new Map(students.map((s) => [s.id, s.roll]));
    await fillAndLock(h, admin, exam, { [mizan]: [sectionId] }, (code, _key, studentId) =>
      String(SCORES[roll.get(studentId)!]![KITABS.indexOf(code)]),
    );
    await http(h)
      .post(`/exams/${exam.id}/classes/${ecId}/publish`)
      .set(bearer(admin))
      .send({ baseVersion: 0 })
      .expect(200);

    const t = (
      await http(h)
        .get(`/exams/${exam.id}/classes/${ecId}/tabulation`)
        .set(bearer(admin))
        .expect(200)
    ).body as Tabulation;
    expect(t.source).toBe('PUBLISHED');
    expect(t.exam.resultMode).toBe('DIVISION');
    expect(t.bands.find((b) => b.letter === 'Rasib')).toMatchObject({ nameBn: 'রাসিব' });
    const byRoll = (n: number) => t.rows.find((r) => r.roll === n)!;
    expect(byRoll(1)).toMatchObject({
      letter: 'Mumtaz',
      passed: true,
      classPosition: 1,
      gpaH: null,
    });
    expect(byRoll(2)).toMatchObject({ letter: 'Jayyid Jiddan', passed: true, classPosition: 2 });
    expect(byRoll(3)).toMatchObject({
      letter: 'Rasib',
      passed: false,
      failedSubjects: 1,
      classPosition: 3,
    });
    expect(byRoll(3).subjects.map((s) => s.letter)).toEqual(['Mumtaz', 'Mumtaz', 'Rasib']);
    expect(t.subjects[0]!.subject).toMatchObject({ nameAr: 'ميزان الصرف' });
  });

  it('the CSV has the division column with names in its language, no GPA column', async () => {
    const csv = async (locale: 'bn' | 'en') =>
      (
        await http(h)
          .get(`/exams/${exam.id}/classes/${ecId}/tabulation/csv`)
          .query({ locale })
          .set(bearer(admin))
          .buffer(true)
          .parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
          })
          .expect(200)
      ).body.toString('utf8') as string;
    const en = await csv('en');
    expect(en.split('\n')[0]).toContain('Division');
    expect(en.split('\n')[0]).not.toContain('GPA');
    expect(en).toContain('Jayyid Jiddan');
    const bn = await csv('bn');
    expect(bn.split('\n')[0]).toContain('ডিভিশন');
    expect(bn).toContain('মুমতায');
    expect(bn).toContain('রাসিব');
  });

  it('report cards carry the division key with Arabic names', async () => {
    const cards = (
      await http(h)
        .get(`/exams/${exam.id}/report-cards`)
        .query({ sectionId })
        .set(bearer(admin))
        .expect(200)
    ).body as ReportCards;
    expect(cards.exam.resultMode).toBe('DIVISION');
    expect(cards.grading?.bands.map((b) => b.nameAr)).toEqual([
      'ممتاز',
      'جيد جدا',
      'جيد',
      'مقبول',
      'راسب',
    ]);
    expect(cards.classLevel).toMatchObject({ nameAr: 'الميزان' });
    expect(cards.cards[0]).toMatchObject({ letter: 'Mumtaz', gpaH: null });
    expect(cards.cards[0]!.subjects[0]!.subject).toMatchObject({ nameAr: 'ميزان الصرف' });
  });

  it("the guardian sees the child's division; the SMS names it in Bangla", async () => {
    const list = (
      await http(h).get(`/me/children/${students[0]!.id}/results`).set(bearer(guardian)).expect(200)
    ).body as ChildResultItem[];
    expect(list[0]).toMatchObject({ letter: 'Mumtaz', gpaH: null });
    expect(list[0]!.bands.find((b) => b.letter === 'Mumtaz')).toMatchObject({ nameBn: 'মুমতায' });
    await http(h).get(`/me/children/${students[1]!.id}/results`).set(bearer(guardian)).expect(404);

    const preview = (
      await http(h)
        .post(`/exams/${exam.id}/classes/${ecId}/sms/preview`)
        .set(bearer(admin))
        .expect(200)
    ).body as ResultSmsPreview;
    expect(preview.sampleText).toContain('ডিভিশন মুমতায');
  });

  it('a teacher without the sheet is still refused; the grading default can be switched', async () => {
    await http(h)
      .get(`/exams/${exam.id}/classes/${ecId}/publish-check`)
      .set(bearer(teacher))
      .expect(403);
    const scheme = (
      (await http(h).get('/exams/grading').set(bearer(admin)).expect(200))
        .body as GradingSchemeView[]
    )[0]!;
    const rules = {
      roundingMode: scheme.roundingMode,
      gpaMax: scheme.gpaMax,
      optionalBonusAbove: scheme.optionalBonusAbove,
      gpaDecimals: scheme.gpaDecimals,
      gpaRounding: scheme.gpaRounding,
      compulsoryFailZero: scheme.compulsoryFailZero,
    };
    const saved = (
      await http(h)
        .put(`/exams/grading/${scheme.id}`)
        .set(bearer(admin))
        .send({ ...rules, defaultResultMode: 'GPA' })
        .expect(200)
    ).body as GradingSchemeView;
    expect(saved.defaultResultMode).toBe('GPA');
    await http(h)
      .put(`/exams/grading/${scheme.id}`)
      .set(bearer(admin))
      .send({ ...rules, defaultResultMode: 'MARKS' })
      .expect(400);
    // Left out: unchanged.
    const kept = (
      await http(h).put(`/exams/grading/${scheme.id}`).set(bearer(admin)).send(rules).expect(200)
    ).body as GradingSchemeView;
    expect(kept.defaultResultMode).toBe('GPA');
  });
});
