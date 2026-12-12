import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type { DocumentTemplateDetail, StudentsPage, TestimonialBatchResult } from '@jantrik/shared';
import { feesSchool, type FeesSchool } from './support/fees.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

// Workload item 3 (13 Dec 2026): testimonials for a whole batch (all the SSC passers) in one go.
// POST /documents/testimonials/batch issues one each, in the order asked, with consecutive
// serials; a student who already holds one for that exam and year, a deactivated one and another
// institute's are left out and named. OWNER and ADMIN only, like one testimonial.

describe('testimonials for a batch', () => {
  let h: Harness;
  let s: FeesSchool;
  let other: FeesSchool;
  let templateId: string;

  const board = (roll: string, over: Record<string, unknown> = {}) => ({
    exam: 'মাধ্যমিক স্কুল সার্টিফিকেট (এসএসসি)',
    board: 'ঢাকা',
    roll,
    registrationNo: `20${roll}`,
    session: '২০২৪-২০২৫',
    year: 2026,
    gpa: '৫.০০',
    ...over,
  });
  const batch = (token: string, rows: unknown[], over: Record<string, unknown> = {}) =>
    http(h)
      .post('/documents/testimonials/batch')
      .set(bearer(token))
      .send({ templateId, conduct: 'ভালো', rows, ...over });

  beforeAll(async () => {
    h = await createHarness();
    s = await feesSchool(h);
    other = await feesSchool(h);
    templateId = (
      (
        await http(h)
          .post('/documents/templates')
          .set(bearer(s.tokens.owner))
          .send({ presetKey: 'testimonial-bn' })
          .expect(201)
      ).body as DocumentTemplateDetail
    ).id;
  });

  afterAll(() => h.close());

  it('issues one each, in the order asked, with consecutive serials and each row’s details', async () => {
    const ids = [s.students[2]!.id, s.students[0]!.id, s.students[1]!.id];
    const res = await batch(
      s.tokens.owner,
      ids.map((studentId, i) => ({ studentId, board: board(`10000${i}`) })),
    ).expect(200);
    const body = res.body as TestimonialBatchResult;
    expect(body.alreadyIssued).toEqual([]);
    expect(body.skipped).toEqual([]);
    expect(body.issued.map((p) => p.data.student.id)).toEqual(ids);
    const serials = body.issued.map((p) => Number(p.serial.split('-')[2]));
    expect(serials).toEqual([serials[0], serials[0]! + 1, serials[0]! + 2]);
    body.issued.forEach((p, i) => {
      expect(p.kind).toBe('TESTIMONIAL');
      expect(p.printCount).toBe(1);
      expect(p.verifyUrl).toMatch(/\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(p.data.testimonial?.board).toMatchObject({
        roll: `10000${i}`,
        registrationNo: `2010000${i}`,
        session: '2024-2025',
        gpaH: 500,
      });
      expect(p.data.testimonial?.conduct).toBe('ভালো');
    });
    // One audit row each, marked as a batch.
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'issued_document', entityId: { in: body.issued.map((p) => p.id) } },
      }),
    );
    expect(audits).toHaveLength(3);
    for (const a of audits) expect(a.newValues).toMatchObject({ kind: 'TESTIMONIAL', batch: true });
  });

  it('a second run leaves out those who hold one for that exam and year, and issues the rest', async () => {
    const res = await batch(s.tokens.admin, [
      { studentId: s.students[0]!.id, board: board('100001', { exam: 'S.S.C.' }) },
      { studentId: s.students[3]!.id, board: board('100003') },
    ]).expect(200);
    const body = res.body as TestimonialBatchResult;
    expect(body.alreadyIssued).toEqual([
      expect.objectContaining({ studentId: s.students[0]!.id, serial: expect.any(String) }),
    ]);
    expect(body.issued.map((p) => p.data.student.id)).toEqual([s.students[3]!.id]);
    // Another year is another testimonial.
    const later = await batch(s.tokens.owner, [
      {
        studentId: s.students[0]!.id,
        board: board('200001', { year: 2028, session: '2026-2027' }),
      },
    ]).expect(200);
    expect((later.body as TestimonialBatchResult).issued).toHaveLength(1);
  });

  it('a deactivated, an unknown and another institute’s student are skipped and named', async () => {
    const gone = (
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: `G-${randomUUID().slice(0, 8)}`,
            nameBn: 'চলে যাওয়া',
            dateOfBirth: new Date('2010-01-01'),
            deletedAt: new Date(),
          },
        }),
      )
    ).id;
    const unknown = randomUUID();
    const rows = [
      { studentId: unknown, board: board('300001') },
      { studentId: other.students[0]!.id, board: board('300002') },
      { studentId: gone, board: board('300003') },
    ];
    const body = (await batch(s.tokens.owner, rows).expect(200)).body as TestimonialBatchResult;
    expect(body.issued).toEqual([]);
    expect(body.skipped).toEqual(
      expect.arrayContaining([
        { studentId: unknown, why: 'NOT_FOUND' },
        { studentId: other.students[0]!.id, why: 'NOT_FOUND' },
        { studentId: gone, why: 'DEACTIVATED' },
      ]),
    );
    expect(JSON.stringify(body)).not.toContain(other.students[0]!.code);
  });

  it('the student list finds last year’s section (the batch page picks the SSC passers there)', async () => {
    const past = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const year = await tx.academicYear.create({
        data: {
          tenantId: s.tenantId,
          name: '2019',
          startDate: new Date('2019-01-01'),
          endDate: new Date('2019-12-31'),
          isCurrent: false,
        },
      });
      const section = await tx.section.create({
        data: {
          tenantId: s.tenantId,
          academicYearId: year.id,
          classLevelId: s.class9,
          name: 'খ',
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: s.students[1]!.id,
          academicYearId: year.id,
          classLevelId: s.class9,
          sectionId: section.id,
          roll: 41,
        },
      });
      return { yearId: year.id, sectionId: section.id };
    });
    const list = (query: Record<string, string>) =>
      http(h)
        .get(`/students?${new URLSearchParams({ sort: 'roll', ...query })}`)
        .set(bearer(s.tokens.owner))
        .expect(200);
    const then = (await list({ academicYearId: past.yearId, sectionId: past.sectionId }))
      .body as StudentsPage;
    expect(then.items.map((x) => x.id)).toEqual([s.students[1]!.id]);
    expect(then.items[0]!.enrolment?.roll).toBe(41);
    // Without the year, the filters speak of the current year: that section has nobody now.
    const now = (await list({ sectionId: past.sectionId })).body as StudentsPage;
    expect(now.total).toBe(0);
    // Another institute's year names nothing here.
    const otherYear = await withTenant(h.prisma, other.tenantId, (tx) =>
      tx.academicYear.findFirstOrThrow({ where: { isCurrent: true }, select: { id: true } }),
    );
    const foreign = (await list({ academicYearId: otherYear.id, sectionId: past.sectionId }))
      .body as StudentsPage;
    expect(foreign.total).toBe(0);
    // ...even with no other filter (not the whole roll of students).
    expect(((await list({ academicYearId: otherYear.id })).body as StudentsPage).total).toBe(0);
  });

  it('refuses a teacher, a student twice, a repeated board number, too many rows and a bad row as a whole', async () => {
    const row = { studentId: s.students[1]!.id, board: board('400001') };
    await batch(s.tokens.teacher, [row]).expect(403);
    await batch(s.tokens.accountant, [row]).expect(403);
    await batch(s.tokens.owner, [row, row]).expect(400);
    await batch(s.tokens.owner, []).expect(400);
    // A sheet filled down by mistake: one registration number, or one roll, for two students.
    const second = s.students[2]!.id;
    await batch(s.tokens.owner, [
      row,
      { studentId: second, board: board('400009', { registrationNo: '20400001' }) },
    ]).expect(400);
    await batch(s.tokens.owner, [
      row,
      { studentId: second, board: board('400001', { registrationNo: '20400009' }) },
    ]).expect(400);
    await batch(
      s.tokens.owner,
      Array.from({ length: 101 }, () => ({ studentId: randomUUID(), board: board('1') })),
    ).expect(400);
    await batch(s.tokens.owner, [
      { studentId: s.students[1]!.id, board: board('400002', { gpa: '6.00' }) },
    ]).expect(400);
  });
});
