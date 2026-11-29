import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  fieldText,
  type DocumentTemplateDetail,
  type IssuedDocumentDetail,
  type IssuedDocumentPrint,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  testYear,
  type Harness,
} from './support/harness.js';

// Sprint 1 P9b, Task 12 (docs/plans/sprint-1-p9-documents-register.md, decision P9-P): the board
// exam details are typed at issue (Bangla digits accepted, identifiers stored ASCII, the GPA in
// hundredths) and kept in the snapshot; one live testimonial per exam and year; reissue.

describe('testimonials', () => {
  let h: Harness;
  let tenantId: string;
  let owner: string;
  let teacher: string;
  let admin: string;
  let template: DocumentTemplateDetail;
  let rolls = 1;

  async function student(tid = tenantId): Promise<string> {
    return withTenant(h.prisma, tid, async (tx) => {
      const yr = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_10' } });
      const section =
        (await tx.section.findFirst({
          where: { academicYearId: yr.id, classLevelId: classLevel.id },
        })) ??
        (await tx.section.create({
          data: { tenantId: tid, academicYearId: yr.id, classLevelId: classLevel.id, name: 'ক' },
        }));
      const st = await tx.student.create({
        data: {
          tenantId: tid,
          studentCode: `M-${randomUUID().slice(0, 8)}`,
          nameBn: 'নুসরাত জাহান',
          nameEn: 'Nusrat Jahan',
        },
        select: { id: true },
      });
      await tx.enrolment.create({
        data: {
          tenantId: tid,
          studentId: st.id,
          academicYearId: yr.id,
          classLevelId: classLevel.id,
          sectionId: section.id,
          roll: rolls++,
        },
      });
      return st.id;
    });
  }

  const board = (over: Record<string, unknown> = {}) => ({
    exam: 'মাধ্যমিক স্কুল সার্টিফিকেট',
    board: 'ঢাকা',
    roll: '১২৩৪৫৬',
    registrationNo: '২০২৪১২৩৪৫৬',
    session: '২০২৪-২০২৫',
    year: '২০২৬',
    gpa: '৫.০০',
    ...over,
  });

  const issue = (studentId: string, over: Record<string, unknown> = {}, token = owner) =>
    http(h)
      .post('/documents/testimonials')
      .set(bearer(token))
      .send({
        studentId,
        templateId: template.id,
        board: board(),
        conduct: 'ভালো',
        ...over,
      });

  beforeAll(async () => {
    h = await createHarness();
    const t = await createTenant(h);
    tenantId = t.id;
    const login = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[]) =>
      (await otpLogin(h, (await addMember(h, t.id, { roles })).phone)).accessToken;
    owner = await login(['OWNER']);
    teacher = await login(['TEACHER']);
    admin = await login(['ADMIN']);
    template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'testimonial-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
  });

  afterAll(() => h.close());

  it('Bangla digits in roll, registration, session, year and GPA: stored ASCII, the GPA in hundredths', async () => {
    const id = await student();
    const paper = (await issue(id).expect(201)).body as IssuedDocumentPrint;
    expect(paper.serial).toBe(`TM-${testYear(h)}-0001`);
    expect(paper.data.testimonial).toEqual({
      board: {
        exam: 'মাধ্যমিক স্কুল সার্টিফিকেট',
        board: 'ঢাকা',
        roll: '123456',
        registrationNo: '2024123456',
        session: '2024-2025',
        year: 2026,
        gpaH: 500,
        resultText: null,
      },
      conduct: 'ভালো',
      remarks: null,
    });
    // As the bn template prints them.
    expect(fieldText('board.result', paper.data, 'bn', 'TESTIMONIAL')).toBe('জিপিএ ৫.০০');
    expect(fieldText('board.roll', paper.data, 'bn', 'TESTIMONIAL')).toBe('123456');
    // The register keeps it; a testimonial stays valid while the student studies on.
    const detail = (
      await http(h).get(`/documents/issued/${paper.id}`).set(bearer(owner)).expect(200)
    ).body as IssuedDocumentDetail;
    expect(detail).toMatchObject({ kind: 'TESTIMONIAL', state: { state: 'VALID' } });
    expect(detail.data.testimonial).toEqual(paper.data.testimonial);
    const [audit] = await withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'issued_document', entityId: paper.id } }),
    );
    expect(audit).toMatchObject({
      action: 'CREATE',
      newValues: { kind: 'TESTIMONIAL', serial: paper.serial, examYear: 2026 },
    });
  });

  it('one live testimonial per exam and year: the same again 409; another exam or year issued', async () => {
    const id = await student();
    const first = (await issue(id).expect(201)).body as IssuedDocumentPrint;
    const again = await issue(id, {
      board: board({ exam: '  মাধ্যমিক  স্কুল সার্টিফিকেট ', gpa: '4.5' }),
    }).expect(409);
    expect(again.body).toMatchObject({ code: 'TESTIMONIAL_EXISTS', serial: first.serial });
    await issue(id, {
      board: board({ exam: 'উচ্চ মাধ্যমিক সার্টিফিকেট', year: '2028' }),
    }).expect(201);
    await issue(id, { board: board({ year: '২০২৭' }) }).expect(201);
    const live = await withTenant(h.prisma, tenantId, (tx) =>
      tx.issuedDocument.count({ where: { studentId: id, kind: 'TESTIMONIAL', revokedAt: null } }),
    );
    expect(live).toBe(3);
  });

  it('two at once for the same exam: one issued, the other 409', async () => {
    const id = await student();
    const answers = await Promise.all([issue(id), issue(id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('reissue: the old revoked with the reason, a corrected one; again 409', async () => {
    const id = await student();
    const first = (await issue(id).expect(201)).body as IssuedDocumentPrint;
    const second = (
      await http(h)
        .post(`/documents/testimonials/${first.id}/reissue`)
        .set(bearer(owner))
        .send({
          reason: 'WRONG_DATA',
          templateId: template.id,
          board: board({ gpa: null, resultText: 'প্রথম বিভাগ' }),
          conduct: 'ভালো',
        })
        .expect(200)
    ).body as IssuedDocumentPrint;
    expect(second.serial).not.toBe(first.serial);
    expect(second.data.testimonial?.board).toMatchObject({ gpaH: null, resultText: 'প্রথম বিভাগ' });
    expect(fieldText('board.result', second.data, 'bn', 'TESTIMONIAL')).toBe('প্রথম বিভাগ');
    const old = (await http(h).get(`/documents/issued/${first.id}`).set(bearer(owner)).expect(200))
      .body as IssuedDocumentDetail;
    expect(old).toMatchObject({ revokeReason: 'WRONG_DATA', reissuedAs: { id: second.id } });
    const stale = await http(h)
      .post(`/documents/testimonials/${first.id}/reissue`)
      .set(bearer(owner))
      .send({ reason: 'WRONG_DATA', templateId: template.id, board: board(), conduct: 'ভালো' })
      .expect(409);
    expect(stale.body.code).toBe('ALREADY_REVOKED');
    // A TC's route does not reissue a testimonial.
    const wrong = await http(h)
      .post(`/documents/tc/${second.id}/reissue`)
      .set(bearer(owner))
      .send({
        reason: 'WRONG_DATA',
        templateId: template.id,
        conduct: 'ভালো',
        lastClass: 'দশম',
        expectedBalancePaisa: null,
      })
      .expect(422);
    expect(wrong.body.code).toBe('KIND_MISMATCH');
  });

  it('validation: a GPA or the result in words; lengths; strict bodies', async () => {
    const id = await student();
    await issue(id, { board: board({ gpa: '' }) }).expect(400);
    await issue(id, { board: board({ gpa: '৫.৫' }) }).expect(400);
    await issue(id, { board: board({ roll: '12 34<' }) }).expect(400);
    await issue(id, { board: board({ exam: 'x'.repeat(121) }) }).expect(400);
    await issue(id, { conduct: 'x'.repeat(121) }).expect(400);
    await issue(id, { remarks: 'x'.repeat(501) }).expect(400);
    await issue(id, { board: board({ year: '1999' }) }).expect(400);
    await issue(id, { extra: true }).expect(400);
    const none = await withTenant(h.prisma, tenantId, (tx) =>
      tx.issuedDocument.count({ where: { studentId: id } }),
    );
    expect(none).toBe(0);
  });

  it('a left student gets one too; a deactivated one 409; another institute’s 404; a teacher 403', async () => {
    const left = await student();
    await http(h)
      .post(`/students/${left}/leave`)
      .set(bearer(owner))
      .send({ status: 'GRADUATED', leftOn: `${testYear(h)}-01-15`, reason: null })
      .expect(200);
    await issue(left).expect(201);

    const gone = await student();
    await withTenant(h.prisma, tenantId, (tx) =>
      tx.student.update({ where: { id: gone }, data: { deletedAt: new Date() } }),
    );
    expect((await issue(gone).expect(409)).body.code).toBe('DEACTIVATED');

    const other = await createTenant(h);
    await issue(await student(other.id)).expect(404);
    await issue(await student(), {}, teacher).expect(403);
  });

  describe('review round 1 of #57', () => {
    it('an ADMIN issues one (gap 10)', async () => {
      await issue(await student(), {}, admin).expect(201);
    });

    it('a reissue that clashes with another live exam: 409, the old one stays live (gap 11)', async () => {
      const id = await student();
      await issue(id).expect(201);
      const hsc = (
        await issue(id, {
          board: board({ exam: 'উচ্চ মাধ্যমিক', year: '2028', registrationNo: '77' }),
        }).expect(201)
      ).body as IssuedDocumentPrint;
      const clash = await http(h)
        .post(`/documents/testimonials/${hsc.id}/reissue`)
        .set(bearer(owner))
        .send({ reason: 'WRONG_DATA', templateId: template.id, board: board(), conduct: 'ভালো' })
        .expect(409);
      expect(clash.body.code).toBe('TESTIMONIAL_EXISTS');
      const old = (await http(h).get(`/documents/issued/${hsc.id}`).set(bearer(owner)).expect(200))
        .body as IssuedDocumentDetail;
      expect(old.revokedAt).toBeNull();
      expect(old.state.state).toBe('VALID');
    });

    it('the same exam however it is written, or by its registration number (nit)', async () => {
      const id = await student();
      await issue(id, { board: board({ exam: 'S.S.C.' }) }).expect(201);
      expect(
        (await issue(id, { board: board({ exam: 'এসএসসি', registrationNo: '1' }) }).expect(409))
          .body.code,
      ).toBe('TESTIMONIAL_EXISTS');
      expect(
        (await issue(id, { board: board({ exam: 'মাধ্যমিক স্কুল সার্টিফিকেট' }) }).expect(409)).body
          .code,
      ).toBe('TESTIMONIAL_EXISTS');
    });

    it('a typed NUL is a 400, never a 500 (nit)', async () => {
      await issue(await student(), { conduct: 'ভালো\u0000' }).expect(400);
    });
  });
});
