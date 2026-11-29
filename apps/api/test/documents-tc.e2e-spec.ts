import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  fieldText,
  type DocumentTemplateDetail,
  type FeeHeadView,
  type FeeLedger,
  type IssuedDocumentDetail,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
  type PublicVerification,
  type TcCheck,
} from '@jantrik/shared';
import { feesSchool, type FeesSchool } from './support/fees.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  type Harness,
} from './support/harness.js';

// Sprint 1 P9b, Task 11 (docs/plans/sprint-1-p9-documents-register.md; review focus 6, money):
// a transfer certificate and the leaving commit together or not at all; unpaid dues need a reason
// (S25) and the balance the person saw must still be the balance; one live TC per student; a
// returned student's TC is no longer valid; the paper claims "all dues paid" only at zero.

describe('transfer certificates', () => {
  let h: Harness;
  let s: FeesSchool;
  let template: DocumentTemplateDetail;
  let year: number;
  /** Rolls are unique in a section: the first student created gets 12. */
  let rolls = 12;

  const owner = (path: string) => ({
    get: () => http(h).get(path).set(bearer(s.tokens.owner)),
    post: (body: object = {}) => http(h).post(path).set(bearer(s.tokens.owner)).send(body),
  });

  /** A student of this school, admitted long ago, in a class (`9`: 1 500 taka a month; `7`: none). */
  async function student(tenantId: string, cls: '7' | '9'): Promise<string> {
    return withTenant(h.prisma, tenantId, async (tx) => {
      const yr = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ where: { code: `CLASS_${cls}` } });
      const section =
        (await tx.section.findFirst({
          where: { academicYearId: yr.id, classLevelId: classLevel.id },
        })) ??
        (await tx.section.create({
          data: { tenantId, academicYearId: yr.id, classLevelId: classLevel.id, name: 'ক' },
        }));
      const st = await tx.student.create({
        data: {
          tenantId,
          studentCode: `T-${randomUUID().slice(0, 8)}`,
          nameBn: 'তানভীর হাসান',
          nameEn: 'Tanvir Hasan',
          createdAt: dateToDb(addDays(s.yearStart, -400)),
        },
        select: { id: true },
      });
      await tx.enrolment.create({
        data: {
          tenantId,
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

  const leaving = () => ({
    status: 'TRANSFERRED',
    leftOn: s.today,
    reason: 'বাবার বদলি',
  });

  const body = (studentId: string, over: Record<string, unknown> = {}) => ({
    studentId,
    templateId: template.id,
    leaving: leaving(),
    conduct: 'সন্তোষজনক',
    lastClass: 'নবম শ্রেণি',
    expectedBalancePaisa: 0,
    ...over,
  });

  const check = async (studentId: string) =>
    (await owner(`/documents/tc/check?studentId=${studentId}`).get().expect(200)).body as TcCheck;

  const studentRow = (studentId: string, tenantId = s.tenantId) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.student.findUniqueOrThrow({
        where: { id: studentId },
        select: { status: true, leftOn: true, leaveReason: true },
      }),
    );

  const tcs = (studentId: string, tenantId = s.tenantId) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.issuedDocument.findMany({ where: { studentId, kind: 'TC' } }),
    );

  const audits = (entityId: string, entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await feesSchool(h);
    year = Number(s.today.slice(0, 4));
    const admin = (path: string) => http(h).post(path).set(bearer(s.tokens.admin));
    const put = (path: string) => http(h).put(path).set(bearer(s.tokens.admin));
    const tuition = (
      await admin('/fees/heads')
        .send({
          nameBn: 'মাসিক বেতন',
          nameEn: 'Monthly tuition',
          kind: 'TUITION',
          frequency: 'MONTHLY',
          dueDay: 10,
          fine: { type: 'NONE', amountPaisa: 0, capPaisa: null },
        })
        .expect(201)
    ).body as FeeHeadView;
    await put('/fees/amounts')
      .send({
        academicYearId: s.yearId,
        amounts: [{ feeHeadId: tuition.id, classLevelId: s.class9, amountPaisa: 150000 }],
      })
      .expect(200);
    // Dues from this month: a class 9 student owes this month's 1 500 taka.
    await put('/fees/settings')
      .send({
        duesFrom: `${s.months.current}-01`,
        receiptSmsEnabled: false,
        sibling: null,
        receiptNote: null,
      })
      .expect(200);
    template = (await owner('/documents/templates').post({ presetKey: 'tc-bn' }).expect(201))
      .body as DocumentTemplateDetail;
  });

  afterAll(() => h.close());

  it('an ACTIVE student without dues leaves with the TC: one transaction, both audited', async () => {
    const id = await student(s.tenantId, '7');
    const c = await check(id);
    expect(c).toMatchObject({
      student: { id, status: 'ACTIVE', leftOn: null },
      lastEnrolment: { classBn: 'সপ্তম শ্রেণি', section: 'ক', roll: 12 },
      publishedExams: [],
      balance: { paisa: 0, asOf: s.today },
      liveTc: null,
    });
    const paper = (await owner('/documents/tc').post(body(id)).expect(201))
      .body as IssuedDocumentPrint;
    expect(paper.serial).toBe(`TC-${year}-0001`);
    expect(paper.kind).toBe('TC');
    expect(paper.printCount).toBe(1);
    expect(paper.verifyUrl).toMatch(/\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(paper.template).toMatchObject({ id: template.id, version: template.version });
    expect(paper.data.tc).toEqual({
      leftOn: s.today,
      leaveStatus: 'TRANSFERRED',
      leaveReason: 'বাবার বদলি',
      conduct: 'সন্তোষজনক',
      lastClass: 'নবম শ্রেণি',
      lastExam: null,
      remarks: null,
      balancePaisa: 0,
      duesReason: null,
    });
    expect(paper.data.document.serial).toBe(paper.serial);
    expect(paper.data.enrolment).toMatchObject({ classBn: 'সপ্তম শ্রেণি', roll: 12 });
    expect(fieldText('tc.dues_note', paper.data, 'bn', 'TC')).toBe('সকল পাওনা পরিশোধিত। ');

    expect(await studentRow(id)).toEqual({
      status: 'TRANSFERRED',
      leftOn: dateToDb(s.today),
      leaveReason: 'বাবার বদলি',
    });
    const [issueAudit] = await audits(paper.id, 'issued_document');
    expect(issueAudit).toMatchObject({
      action: 'CREATE',
      newValues: {
        kind: 'TC',
        serial: paper.serial,
        studentId: id,
        templateVersion: template.version,
        duesOverridden: false,
        balancePaisa: 0,
      },
    });
    const leaveAudit = (await audits(id, 'student')).at(-1);
    expect(leaveAudit).toMatchObject({
      action: 'UPDATE',
      newValues: { status: 'TRANSFERRED', leftOn: s.today },
    });
    // The register shows it VALID (the student has left), with the class at issue.
    const page = (await owner(`/documents/issued?studentId=${id}`).get().expect(200))
      .body as IssuedDocumentPage;
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      serial: paper.serial,
      state: { state: 'VALID' },
      classAtIssue: { bn: 'সপ্তম শ্রেণি, ক' },
    });
  });

  it('ACTIVE without a leaving: 422 LEAVING_REQUIRED, nothing written', async () => {
    const id = await student(s.tenantId, '7');
    const res = await owner('/documents/tc')
      .post(body(id, { leaving: undefined }))
      .expect(422);
    expect(res.body.code).toBe('LEAVING_REQUIRED');
    expect((await studentRow(id)).status).toBe('ACTIVE');
    expect(await tcs(id)).toEqual([]);
  });

  it('a leaver needs no leaving, and may not send one (422 ALREADY_LEFT)', async () => {
    const id = await student(s.tenantId, '7');
    await owner(`/students/${id}/leave`)
      .post({ status: 'GRADUATED', leftOn: s.today, reason: null })
      .expect(200);
    const refused = await owner('/documents/tc').post(body(id)).expect(422);
    expect(refused.body.code).toBe('ALREADY_LEFT');
    const paper = (
      await owner('/documents/tc')
        .post(body(id, { leaving: undefined }))
        .expect(201)
    ).body as IssuedDocumentPrint;
    expect(paper.data.tc).toMatchObject({
      leaveStatus: 'GRADUATED',
      leftOn: s.today,
      leaveReason: null,
    });
    expect(fieldText('tc.leave_reason', paper.data, 'bn', 'TC')).toBe('শিক্ষা সমাপ্ত');
    expect((await studentRow(id)).status).toBe('GRADUATED');
  });

  describe('dues (S25, P9-M)', () => {
    it('1 500 taka due, no reason: 409 TC_DUES_UNPAID and the student still ACTIVE (rolled back)', async () => {
      const id = await student(s.tenantId, '9');
      expect((await check(id)).balance).toEqual({ paisa: 150000, asOf: s.today });
      const noReason = await owner('/documents/tc')
        .post(body(id, { expectedBalancePaisa: 150000 }))
        .expect(409);
      expect(noReason.body).toMatchObject({
        code: 'TC_DUES_UNPAID',
        balancePaisa: 150000,
      });
      const short = await owner('/documents/tc')
        .post(body(id, { expectedBalancePaisa: 150000, duesReason: 'পরে দেবে' }))
        .expect(409);
      expect(short.body.code).toBe('TC_DUES_UNPAID');
      expect((await studentRow(id)).status).toBe('ACTIVE');
      expect(await tcs(id)).toEqual([]);

      // With a reason: issued; the balance and the reason in the snapshot and the audit; no
      // "dues paid" line on the paper.
      const reason = 'অভিভাবক পরে পরিশোধের লিখিত অঙ্গীকার দিয়েছেন';
      const paper = (
        await owner('/documents/tc')
          .post(body(id, { expectedBalancePaisa: 150000, duesReason: reason }))
          .expect(201)
      ).body as IssuedDocumentPrint;
      expect(paper.data.tc).toMatchObject({ balancePaisa: 150000, duesReason: reason });
      expect(fieldText('tc.dues_note', paper.data, 'bn', 'TC')).toBe('');
      const [audit] = await audits(paper.id, 'issued_document');
      expect(audit!.newValues).toMatchObject({ duesOverridden: true, balancePaisa: 150000 });
      expect(JSON.stringify(audit!.newValues)).not.toContain(reason);
      expect((await studentRow(id)).status).toBe('TRANSFERRED');
      // The TC wrote no payment, and no due beyond the student's own generation.
      const ledger = (
        await http(h)
          .get(`/fees/students/${id}/ledger`)
          .set(bearer(s.tokens.accountant))
          .expect(200)
      ).body as FeeLedger;
      expect(ledger.payments).toEqual([]);
      expect(ledger.totals.balance).toBe(150000);
    });

    it('a TC and a counter payment for one student at once: they take turns, never a deadlock', async () => {
      for (let i = 0; i < 4; i++) {
        const id = await student(s.tenantId, '9');
        const seen = (await check(id)).balance!.paisa;
        const ledger = (
          await http(h)
            .get(`/fees/students/${id}/ledger`)
            .set(bearer(s.tokens.accountant))
            .expect(200)
        ).body as FeeLedger;
        const due = ledger.dues.find((d) => d.status === 'OPEN')!;
        const [tc, payment] = await Promise.all([
          owner('/documents/tc').post(
            body(id, { expectedBalancePaisa: seen, duesReason: 'বাকি টাকা পরে দেবে বলেছেন' }),
          ),
          http(h)
            .post('/fees/payments')
            .set(bearer(s.tokens.accountant))
            .send({
              studentId: id,
              dueIds: [due.id],
              amountPaisa: 50000,
              expectedOutstandingPaisa: due.balance.total,
              clientRequestId: randomUUID(),
            }),
        ]);
        // The payment always lands (a leaver may still pay); the TC either saw the old balance
        // and committed first, or saw the payment and answered DUES_CHANGED.
        expect(payment.status).toBe(201);
        expect([201, 409]).toContain(tc.status);
        if (tc.status === 409) expect(tc.body.code).toBe('DUES_CHANGED');
      }
    });

    it('the balance changed meanwhile (a payment at the counter): 409 DUES_CHANGED', async () => {
      const id = await student(s.tenantId, '9');
      const seen = (await check(id)).balance!.paisa;
      expect(seen).toBe(150000);
      const ledger = (
        await http(h)
          .get(`/fees/students/${id}/ledger`)
          .set(bearer(s.tokens.accountant))
          .expect(200)
      ).body as FeeLedger;
      const due = ledger.dues.find((d) => d.status === 'OPEN')!;
      await http(h)
        .post('/fees/payments')
        .set(bearer(s.tokens.accountant))
        .send({
          studentId: id,
          dueIds: [due.id],
          amountPaisa: 50000,
          expectedOutstandingPaisa: due.balance.total,
          clientRequestId: randomUUID(),
        })
        .expect(201);
      const res = await owner('/documents/tc')
        .post(body(id, { expectedBalancePaisa: seen, duesReason: 'বাকি টাকা পরে দেবে বলেছেন' }))
        .expect(409);
      expect(res.body).toMatchObject({ code: 'DUES_CHANGED', balancePaisa: 100000 });
      expect((await studentRow(id)).status).toBe('ACTIVE');
      // Without the FEES answer the person must not claim a balance either.
      const nullClaim = await owner('/documents/tc')
        .post(body(id, { expectedBalancePaisa: null }))
        .expect(409);
      expect(nullClaim.body.code).toBe('DUES_CHANGED');
    });

    it('without the FEES module: no dues check, no claim on the paper', async () => {
      const t = await createTenant(h);
      const token = (await otpLogin(h, (await addMember(h, t.id, { roles: ['ADMIN'] })).phone))
        .accessToken;
      const tpl = (
        await http(h)
          .post('/documents/templates')
          .set(bearer(token))
          .send({ presetKey: 'tc-bn' })
          .expect(201)
      ).body as DocumentTemplateDetail;
      const id = await student(t.id, '9');
      const c = (
        await http(h).get(`/documents/tc/check?studentId=${id}`).set(bearer(token)).expect(200)
      ).body as TcCheck;
      expect(c.balance).toBeNull();
      const paper = (
        await http(h)
          .post('/documents/tc')
          .set(bearer(token))
          .send(body(id, { templateId: tpl.id, expectedBalancePaisa: null }))
          .expect(201)
      ).body as IssuedDocumentPrint;
      expect(paper.data.tc).toMatchObject({ balancePaisa: null, duesReason: null });
      expect(fieldText('tc.dues_note', paper.data, 'bn', 'TC')).toBe('');
      expect(paper.serial).toBe(`TC-${year}-0001`);
    });
  });

  describe('one live TC, reissue, validity', () => {
    it('a live TC: 409 TC_EXISTS; reissue: the old REVOKED, a new serial, linked; again: 409', async () => {
      const id = await student(s.tenantId, '7');
      const first = (await owner('/documents/tc').post(body(id)).expect(201))
        .body as IssuedDocumentPrint;
      const again = await owner('/documents/tc')
        .post(body(id, { leaving: undefined }))
        .expect(409);
      expect(again.body).toMatchObject({ code: 'TC_EXISTS', serial: first.serial });
      expect((await check(id)).liveTc).toEqual({ id: first.id, serial: first.serial });

      const { studentId: _, leaving: __, ...fields } = body(id);
      const second = (
        await owner(`/documents/tc/${first.id}/reissue`)
          .post({ ...fields, reason: 'WRONG_DATA', note: 'ভুল শ্রেণি', lastClass: 'অষ্টম শ্রেণি' })
          .expect(200)
      ).body as IssuedDocumentPrint;
      expect(second.serial).not.toBe(first.serial);
      expect(second.data.tc?.lastClass).toBe('অষ্টম শ্রেণি');
      const old = (await owner(`/documents/issued/${first.id}`).get().expect(200))
        .body as IssuedDocumentDetail;
      expect(old).toMatchObject({
        state: { state: 'REVOKED' },
        revokeReason: 'WRONG_DATA',
        revokeNote: 'ভুল শ্রেণি',
        reissuedAs: { id: second.id, serial: second.serial },
      });
      const stale = await owner(`/documents/tc/${first.id}/reissue`)
        .post({ ...fields, reason: 'WRONG_DATA' })
        .expect(409);
      expect(stale.body.code).toBe('ALREADY_REVOKED');
      // The register's generic reissue is for ID cards only.
      const elsewhere = await owner(`/documents/issued/${second.id}/reissue`)
        .post({ reason: 'WRONG_DATA' })
        .expect(422);
      expect(elsewhere.body.code).toBe('REISSUE_ELSEWHERE');
    });

    it('two TCs at once for one student: one is issued, the other 409', async () => {
      const id = await student(s.tenantId, '7');
      const answers = await Promise.all([
        owner('/documents/tc').post(body(id)),
        owner('/documents/tc').post(body(id)),
      ]);
      expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await tcs(id)).filter((d) => d.revokedAt === null)).toHaveLength(1);
    });

    it('a returned student’s TC: NOT_VALID in the register, REVOKED on the public page', async () => {
      const id = await student(s.tenantId, '7');
      const paper = (await owner('/documents/tc').post(body(id)).expect(201))
        .body as IssuedDocumentPrint;
      const code = paper.verifyUrl.split('/v/')[1]!;
      const ip = randomIp();
      const publicly = async () =>
        (await http(h).get(`/public/verify/${code}`).set('X-Forwarded-For', ip).expect(200))
          .body as PublicVerification;
      expect((await publicly()).status).toBe('VALID');
      await owner(`/students/${id}/return`).post().expect(200);
      const page = (await owner(`/documents/issued?studentId=${id}`).get().expect(200))
        .body as IssuedDocumentPage;
      expect(page.items[0]!.state).toEqual({ state: 'NOT_VALID', why: 'RETURNED' });
      expect((await publicly()).status).toBe('REVOKED');
      // A reprint is refused while it is not valid.
      const reprint = await owner(`/documents/issued/${paper.id}/print`).post().expect(409);
      expect(reprint.body.code).toBe('DOCUMENT_NOT_VALID');
    });

    it('the snapshot stays as issued after the student is renamed', async () => {
      const id = await student(s.tenantId, '7');
      const paper = (await owner('/documents/tc').post(body(id)).expect(201))
        .body as IssuedDocumentPrint;
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({ where: { id }, data: { nameBn: 'নতুন নাম', nameEn: 'New Name' } }),
      );
      const detail = (await owner(`/documents/issued/${paper.id}`).get().expect(200))
        .body as IssuedDocumentDetail;
      expect(detail.data.student.nameBn).toBe('তানভীর হাসান');
      expect(detail.nameBn).toBe('তানভীর হাসান');
      const reprint = (await owner(`/documents/issued/${paper.id}/print`).post().expect(200))
        .body as IssuedDocumentPrint;
      expect(reprint.data.student.nameEn).toBe('Tanvir Hasan');
      expect(reprint.data.tc).toEqual(paper.data.tc);
      expect(reprint.verifyUrl).toBe(paper.verifyUrl);
    });
  });

  describe('who and which student', () => {
    it('a deactivated student: 409; another institute’s student: 404; a teacher: 403', async () => {
      const gone = await student(s.tenantId, '7');
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({ where: { id: gone }, data: { deletedAt: new Date() } }),
      );
      expect((await owner('/documents/tc').post(body(gone)).expect(409)).body.code).toBe(
        'DEACTIVATED',
      );
      expect(
        (await owner(`/documents/tc/check?studentId=${gone}`).get().expect(409)).body.code,
      ).toBe('DEACTIVATED');

      const other = await createTenant(h);
      const theirs = await student(other.id, '7');
      await owner('/documents/tc').post(body(theirs)).expect(404);
      await owner(`/documents/tc/check?studentId=${theirs}`).get().expect(404);
      expect((await studentRow(theirs, other.id)).status).toBe('ACTIVE');

      const mine = await student(s.tenantId, '7');
      await http(h)
        .post('/documents/tc')
        .set(bearer(s.tokens.teacher))
        .send(body(mine))
        .expect(403);
      await http(h)
        .get(`/documents/tc/check?studentId=${mine}`)
        .set(bearer(s.tokens.accountant))
        .expect(403);
      expect((await studentRow(mine)).status).toBe('ACTIVE');
    });

    it('another kind’s template: 422 KIND_MISMATCH, nothing written', async () => {
      const id = await student(s.tenantId, '7');
      const card = (
        await owner('/documents/templates').post({ presetKey: 'id-card-landscape-bn' }).expect(201)
      ).body as DocumentTemplateDetail;
      const res = await owner('/documents/tc')
        .post(body(id, { templateId: card.id }))
        .expect(422);
      expect(res.body.code).toBe('KIND_MISMATCH');
      expect((await studentRow(id)).status).toBe('ACTIVE');
    });
  });
});
