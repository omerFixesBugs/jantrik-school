import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  dateToDb,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type ExamDetail,
  type InstituteProfile,
  type IssuedDocumentDetail,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
  type MarkSheetView,
  type MarksheetIssueResult,
  type ReportCards,
} from '@jantrik/shared';
import sharp from 'sharp';
import { fillAndLock, publishedClass6 } from './support/exam-marks.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';

// Sprint 1 P9b, Task 14 (docs/plans/sprint-1-p9-documents-register.md; S29, P9-O, F1): report
// cards print with the institute's MARKSHEET header, footer and watermark (the head's signature
// and the seal only for OWNER/ADMIN), and OWNER/ADMIN issue a published class's marksheets through
// the register: a serial, a QR, a snapshot of the card at the class's published version. The
// issue takes the exam class FOR SHARE, so it never mixes versions with a publish; a republish
// shows the issued ones as "changed since issue" while a reprint keeps the issued marks.

const png = (r: number) =>
  sharp({
    create: { width: 40, height: 40, channels: 4, background: { r, g: 90, b: 60, alpha: 1 } },
  })
    .png()
    .toBuffer();

/** six[0] 85 % everywhere, the others 70 %. */
const marks = (s: ExamsSchool) => (_code: string, key: string, studentId: string) => {
  const level = studentId === s.students.six[0]!.id ? 0.85 : 0.7;
  const full = key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100;
  return String(Math.round(full * level));
};

describe('marksheets: report cards through the MARKSHEET layout, issued through the register', () => {
  let h: Harness;
  let s: ExamsSchool;
  let exam: ExamDetail;
  let ec6: string;
  let ec9: string;
  let template: DocumentTemplateDetail;
  let signatureId: string;
  let sealId: string;
  let logoId: string;
  /** The live marksheets of section ক (the latest issue). */
  let first: MarksheetIssueResult;

  const as = (token: string) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body?: object) => http(h).post(path).set(bearer(token)).send(body),
    put: (path: string, body?: object) => http(h).put(path).set(bearer(token)).send(body),
  });
  const admin = () => as(s.tokens.admin);
  const issue = (body: object, token = s.tokens.admin, ec = ec6) =>
    as(token).post(`/exams/${exam.id}/classes/${ec}/marksheets`, body);
  const reportCards = (token: string, sectionId = s.sections.six) =>
    as(token).get(`/exams/${exam.id}/report-cards?sectionId=${sectionId}`);
  const register = async (query = '?kind=MARKSHEET') =>
    (await admin().get(`/documents/issued${query}`).expect(200)).body as IssuedDocumentPage;
  const publish = (baseVersion: number) =>
    admin().post(`/exams/${exam.id}/classes/${ec6}/publish`, { baseVersion }).expect(200);

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    const today = testToday(h);
    exam = (
      await admin()
        .post('/exams', {
          academicYearId: s.yearId,
          kind: 'HALF_YEARLY',
          nameBn: 'অর্ধবার্ষিক',
          nameEn: 'Half-yearly',
          startsOn: today,
          endsOn: today,
          resultMode: 'GPA',
        })
        .expect(201)
    ).body as ExamDetail;
    await admin()
      .put(`/exams/${exam.id}/classes`, { classLevelIds: [s.class6, s.class9] })
      .expect(200);
    exam = (await admin().post(`/exams/${exam.id}/open`).expect(200)).body as ExamDetail;
    ec6 = exam.classes.find((c) => c.classLevel.id === s.class6)!.id;
    ec9 = exam.classes.find((c) => c.classLevel.id === s.class9)!.id;
    // Class 6 only: class 9 stays unpublished.
    await fillAndLock(
      h,
      s.tokens.admin,
      { ...exam, classes: exam.classes.filter((c) => c.id === ec6) },
      { [s.class6]: [s.sections.six, s.sections.sixB] },
      marks(s),
    );
    await publish(0);
    const upload = async (slot: 'logo' | 'signature' | 'seal', r: number) =>
      (
        (
          await http(h)
            .put(`/institute/profile/${slot}`)
            .set(bearer(s.tokens.admin))
            .attach('file', await png(r), { filename: `${slot}.png`, contentType: 'image/png' })
            .expect(200)
        ).body as InstituteProfile
      )[slot]!.id;
    logoId = await upload('logo', 10);
    signatureId = await upload('signature', 20);
    sealId = await upload('seal', 30);
    template = (
      await admin().post('/documents/templates', { presetKey: 'marksheet-header-bn' }).expect(201)
    ).body as DocumentTemplateDetail;
  });
  afterAll(() => h.close());

  describe('report cards with the MARKSHEET layout (S29)', () => {
    it('without a default template: no layout (today’s header), the profile still comes', async () => {
      const r = (await reportCards(s.tokens.admin).expect(200)).body as ReportCards;
      expect(r.layout).toBeNull();
      expect(r.common.images.logo).toMatchObject({ fileId: logoId });
      expect(r.academicYear).toBeTruthy();
      expect(r.cards).toHaveLength(3);
    });

    it('with one: its current version’s header and footer around the unchanged body', async () => {
      await admin().post(`/documents/templates/${template.id}/default`).expect(200);
      const r = (await reportCards(s.tokens.admin).expect(200)).body as ReportCards;
      expect(r.layout).toMatchObject({
        templateId: template.id,
        version: template.version,
        presetKey: null,
        kind: 'MARKSHEET',
        page: 'A4',
        orientation: 'PORTRAIT',
      });
      expect(r.layout!.front.bands).toEqual({ header: 450, footer: 350 });
      // The body is today's: every card, its subjects and its summary.
      expect(r.cards).toHaveLength(3);
      expect(r.cards[0]!.subjects.length).toBeGreaterThan(5);
      // OWNER/ADMIN: the head's signature and the seal print.
      expect(r.common.images.signature).toMatchObject({ fileId: signatureId });
      expect(r.common.images.seal).toMatchObject({ fileId: sealId });
    });

    it('F1: a teacher’s and a guardian’s answer has no signature or seal id', async () => {
      const teacher = (await reportCards(s.tokens.teacher).expect(200)).body as ReportCards;
      expect(teacher.layout).not.toBeNull();
      expect(teacher.common.images).toMatchObject({ signature: null, seal: null });
      expect(teacher.common.images.logo).toMatchObject({ fileId: logoId });
      const guardian = (
        await as(s.tokens.guardian)
          .get(`/me/children/${s.students.six[0]!.id}/results/${ec6}`)
          .expect(200)
      ).body as ReportCards;
      expect(guardian.layout).not.toBeNull();
      expect(guardian.common.images).toMatchObject({ signature: null, seal: null });
      for (const answer of [teacher, guardian]) {
        const text = JSON.stringify(answer);
        expect(text).not.toContain(signatureId);
        expect(text).not.toContain(sealId);
      }
    });
  });

  describe('issuing marksheets', () => {
    it('an unpublished class: 422 NOT_PUBLISHED, nothing issued', async () => {
      const r = await issue({ templateId: template.id, replace: false }, s.tokens.admin, ec9);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('NOT_PUBLISHED');
      expect((await register()).total).toBe(0);
    });

    it('a published section: one each, serial and QR, the snapshot the card at its version', async () => {
      const cards = (await reportCards(s.tokens.admin).expect(200)).body as ReportCards;
      const res = await issue({
        sectionId: s.sections.six,
        templateId: template.id,
        replace: false,
      });
      expect(res.status).toBe(200);
      first = res.body as MarksheetIssueResult;
      expect(first.issued).toHaveLength(3);
      expect(first.alreadyIssued).toEqual([]);
      expect(first.replaced).toEqual([]);
      const year = testToday(h).slice(0, 4);
      expect(first.issued.map((i) => i.serial).sort()).toEqual([
        `MS-${year}-0001`,
        `MS-${year}-0002`,
        `MS-${year}-0003`,
      ]);
      expect(first.template).toMatchObject({ id: template.id, version: template.version });
      expect(first.papers).toHaveLength(3);
      for (const p of first.papers) {
        expect(p.verifyUrl).toMatch(/\/v\/[0-9A-Z]{26}$/);
        expect(p.data.document.serial).toBe(p.serial);
        expect(p.data.marksheet).toMatchObject({ examClassId: ec6, publishedVersion: 1 });
        const card = cards.cards.find((c) => c.student.id === p.studentId)!;
        expect(p.data.marksheet!.card).toEqual(card);
        expect(p.data.marksheet!.report.publishedVersion).toBe(1);
        // The class it was sat in, the exam's.
        expect(p.data.enrolment).toMatchObject({ section: 'ক', roll: card.roll });
        expect(p.data.exam).toMatchObject({ nameBn: 'অর্ধবার্ষিক', nameEn: 'Half-yearly' });
      }
      const listed = await register();
      expect(listed.total).toBe(3);
      for (const d of listed.items) {
        expect(d).toMatchObject({ kind: 'MARKSHEET', changedSinceIssue: false });
        expect(d.state.state).toBe('VALID');
        expect(d.classAtIssue.bn).toContain('ক');
      }
      const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { entity: 'issued_document', action: 'CREATE' } }),
      );
      expect(audits).toHaveLength(3);
      for (const a of audits) {
        expect(a.newValues).toMatchObject({
          kind: 'MARKSHEET',
          examId: exam.id,
          publishedVersion: 1,
        });
      }
    });

    it('a second issue skips them; with replace they are revoked (REPLACED) and issued anew', async () => {
      const again = (
        await issue({ sectionId: s.sections.six, templateId: template.id, replace: false }).expect(
          200,
        )
      ).body as MarksheetIssueResult;
      expect(again.issued).toEqual([]);
      expect(again.papers).toEqual([]);
      expect(again.alreadyIssued.map((a) => a.serial).sort()).toEqual(
        first.issued.map((i) => i.serial).sort(),
      );
      const replaced = (
        await issue({ sectionId: s.sections.six, templateId: template.id, replace: true }).expect(
          200,
        )
      ).body as MarksheetIssueResult;
      expect(replaced.replaced.map((r) => r.serial).sort()).toEqual(
        first.issued.map((i) => i.serial).sort(),
      );
      expect(replaced.issued).toHaveLength(3);
      const year = testToday(h).slice(0, 4);
      expect(replaced.issued.map((i) => i.serial).sort()).toEqual([
        `MS-${year}-0004`,
        `MS-${year}-0005`,
        `MS-${year}-0006`,
      ]);
      const old = (
        await admin().get(`/documents/issued/${first.issued[0]!.documentId}`).expect(200)
      ).body as IssuedDocumentDetail;
      expect(old).toMatchObject({ revokeReason: 'REPLACED' });
      expect(old.state.state).toBe('REVOKED');
      first = replaced;
    });

    it('the whole class: section খ’s student is issued, ক’s are skipped', async () => {
      const r = (await issue({ templateId: template.id, replace: false }).expect(200))
        .body as MarksheetIssueResult;
      expect(r.issued.map((i) => i.studentId)).toEqual([s.students.sixB[0]!.id]);
      expect(r.alreadyIssued).toHaveLength(3);
    });

    it('without templateId: the default design, though another fits (MK-3); nothing saved', async () => {
      const other = (
        await admin().post('/documents/templates', { presetKey: 'marksheet-header-en' }).expect(201)
      ).body as DocumentTemplateDetail;
      const count = () =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.documentTemplate.count({ where: { kind: 'MARKSHEET' } }),
        );
      const before = await count();
      const r = (await issue({ sectionId: s.sections.sixB, replace: true }).expect(200))
        .body as MarksheetIssueResult;
      expect(r.template).toMatchObject({ id: template.id, version: template.version });
      expect(r.template.id).not.toBe(other.id);
      expect(r.replaced).toHaveLength(1);
      expect(r.issued).toHaveLength(1);
      expect(await count()).toBe(before);
      // The designs the page offers (MK-2): the live A4 portrait ones, the default first.
      const designs = (await admin().get('/exams/marksheets/designs').expect(200))
        .body as DocumentTemplateItem[];
      expect(designs.map((d) => [d.id, d.isDefault])).toEqual([
        [template.id, true],
        [other.id, false],
      ]);
      await as(s.tokens.teacher).get('/exams/marksheets/designs').expect(403);
    });

    it('refuses a template of another kind, a teacher, another institute’s class', async () => {
      const idCard = (
        await admin()
          .post('/documents/templates', { presetKey: 'id-card-landscape-bn' })
          .expect(201)
      ).body as DocumentTemplateDetail;
      const wrong = await issue({ templateId: idCard.id, replace: false });
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('KIND_MISMATCH');
      await issue({ templateId: template.id, replace: false }, s.tokens.teacher).expect(403);
      const other = await examsSchool(h);
      await http(h)
        .post(`/exams/${exam.id}/classes/${ec6}/marksheets`)
        .set(bearer(other.tokens.admin))
        .send({ templateId: template.id, replace: false })
        .expect(404);
    });

    it('the public page shows its seven fields for a marksheet: no marks, GPA, phone or photo', async () => {
      const paper = first.papers[0]!;
      const code = paper.verifyUrl.split('/v/')[1]!;
      const r = await http(h).get(`/public/verify/${code}`).expect(200);
      expect(Object.keys(r.body as object).sort()).toEqual(
        ['classAtIssue', 'institute', 'issuedOn', 'kind', 'serial', 'status', 'student'].sort(),
      );
      expect(r.body).toMatchObject({ kind: 'MARKSHEET', serial: paper.serial, status: 'VALID' });
      const text = JSON.stringify(r.body);
      for (const banned of ['gpa', 'totalH', 'percent', 'letter', 'subjects', 'photo', 'phone']) {
        expect(text.toLowerCase()).not.toContain(banned.toLowerCase());
      }
      const card = paper.data.marksheet!.card;
      expect(text).not.toContain(String(card.totalH));
    });
  });

  describe('a republish (P9-O)', () => {
    it('the register shows the issued ones as changed since issue; a reprint keeps the issued marks', async () => {
      const paper = first.papers.find((p) => p.studentId === s.students.six[1]!.id)!;
      const before = paper.data.marksheet!.card;
      const view = (
        await admin()
          .get('/exams/sheets')
          .query({
            examSubjectId: exam.classes
              .find((c) => c.id === ec6)!
              .subjects.find((x) => x.subject.code === 'BAN')!.id,
            sectionId: s.sections.six,
          })
          .expect(200)
      ).body as MarkSheetView;
      await admin()
        .put(`/exams/sheets/${view.sheet.id}/corrections`, {
          baseVersion: view.sheet.version,
          reason: 'Recounted roll 2 CQ',
          entries: [{ studentId: s.students.six[1]!.id, key: 'CQ', value: '69' }],
        })
        .expect(200);
      // Not yet republished: nothing changed for the issued papers.
      expect((await register()).items.every((d) => !d.changedSinceIssue)).toBe(true);
      await publish(1);
      const listed = await register('?kind=MARKSHEET&state=VALID');
      expect(listed.items).toHaveLength(4);
      expect(listed.items.every((d) => d.changedSinceIssue)).toBe(true);
      const detail = (await admin().get(`/documents/issued/${paper.id}`).expect(200))
        .body as IssuedDocumentDetail;
      expect(detail.changedSinceIssue).toBe(true);
      // The reprint is the paper as issued: version 1's marks.
      const reprint = (await admin().post(`/documents/issued/${paper.id}/print`).expect(200))
        .body as IssuedDocumentPrint;
      expect(reprint.data.marksheet!.publishedVersion).toBe(1);
      expect(reprint.data.marksheet!.card).toEqual(before);
      const now = (await reportCards(s.tokens.admin).expect(200)).body as ReportCards;
      expect(now.publishedVersion).toBe(2);
      expect(now.cards.find((c) => c.student.id === s.students.six[1]!.id)!.totalH).not.toBe(
        before.totalH,
      );
    });

    it('an issue while a publish holds the class waits for it and snapshots the new version only', async () => {
      const ids = s.students.six.map((x) => x.id);
      let issuing: Promise<{ status: number; body: MarksheetIssueResult }> | undefined;
      await withTenant(
        h.prisma,
        s.tenantId,
        async (tx) => {
          const [me] = await tx.$queryRaw<{ xid: string }[]>`
            SELECT (txid_current() % 4294967296)::text AS xid`;
          const xid = me!.xid;
          // A publish in progress: the class FOR UPDATE, its snapshot rewritten as version 3.
          await tx.$queryRaw`SELECT id FROM public.exam_classes WHERE id = ${ec6}::uuid FOR UPDATE`;
          await tx.$executeRaw`
            UPDATE public.exam_results
               SET total_h = total_h + 100, published_version = 3
             WHERE exam_class_id = ${ec6}::uuid`;
          await tx.$executeRaw`
            UPDATE public.exam_classes SET published_version = 3 WHERE id = ${ec6}::uuid`;
          issuing = issue({
            sectionId: s.sections.six,
            templateId: template.id,
            replace: true,
          }).then((r) => ({ status: r.status, body: r.body as MarksheetIssueResult }));
          await vi.waitFor(
            async () => {
              const [w] = await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks
                 WHERE NOT granted
                   AND ((locktype = 'transactionid' AND transactionid::text = ${xid})
                     OR (locktype = 'tuple' AND relation = 'public.exam_classes'::regclass))`;
              if (w!.n < 1) throw new Error('the issue is not waiting yet');
            },
            { timeout: 15_000, interval: 25 },
          );
        },
        { timeout: 30_000 },
      );
      const r = await issuing!;
      expect(r.status).toBe(200);
      expect(r.body.issued).toHaveLength(3);
      const results = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.examResult.findMany({ where: { examClassId: ec6, studentId: { in: ids } } }),
      );
      for (const p of r.body.papers) {
        expect(p.data.marksheet!.publishedVersion).toBe(3);
        expect(p.data.marksheet!.report.publishedVersion).toBe(3);
        expect(p.data.marksheet!.card.totalH).toBe(
          results.find((x) => x.studentId === p.studentId)!.totalH,
        );
      }
    });

    it('unpublished since issue: changed since issue too', async () => {
      await admin()
        .post(`/exams/${exam.id}/classes/${ec6}/unpublish`, { reason: 'A wrong mark' })
        .expect(200);
      const listed = await register('?kind=MARKSHEET&state=VALID');
      expect(listed.items.every((d) => d.changedSinceIssue)).toBe(true);
      // And no new marksheet while it is unpublished.
      const r = await issue({ templateId: template.id, replace: true });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('NOT_PUBLISHED');
    });
  });

  it('two issues at once with no design saved: one standard design, both issued with it (MK-3)', async () => {
    const x = await examsSchool(h);
    const { exam: e, examClassId } = await publishedClass6(h, x);
    const at = (sectionId: string) =>
      http(h)
        .post(`/exams/${e.id}/classes/${examClassId}/marksheets`)
        .set(bearer(x.tokens.admin))
        .send({ sectionId, replace: false })
        .then((r) => ({ status: r.status, body: r.body as MarksheetIssueResult }));
    const [a, b] = await Promise.all([at(x.sections.six), at(x.sections.sixB)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.issued).toHaveLength(3);
    expect(b.body.issued).toHaveLength(1);
    const designs = await withTenant(h.prisma, x.tenantId, (tx) =>
      tx.documentTemplate.findMany({ where: { kind: 'MARKSHEET' } }),
    );
    expect(designs).toHaveLength(1);
    expect(designs[0]).toMatchObject({ sourcePresetKey: 'marksheet-header-bn', isDefault: true });
    expect([a.body.template.id, b.body.template.id]).toEqual([designs[0]!.id, designs[0]!.id]);
  });

  it('without templateId: a default that does not fit is passed over; with none that fits, the standard design is saved and made the default (MK-3)', async () => {
    const x = await examsSchool(h);
    const { exam: e, examClassId } = await publishedClass6(h, x);
    const as = (path: string, body: object = {}) =>
      http(h).post(path).set(bearer(x.tokens.admin)).send(body);
    const created = async (body: object) =>
      (await as('/documents/templates', body).expect(201)).body as DocumentTemplateDetail;
    const small = await created({
      kind: 'MARKSHEET',
      page: 'A5',
      orientation: 'PORTRAIT',
      name: 'Small',
    });
    const fits = await created({ presetKey: 'marksheet-header-en' });
    await as(`/documents/templates/${small.id}/default`).expect(200);
    const issue = async (replace: boolean) =>
      (
        await as(`/exams/${e.id}/classes/${examClassId}/marksheets`, {
          sectionId: x.sections.six,
          replace,
        }).expect(200)
      ).body as MarksheetIssueResult;
    const designs = () =>
      withTenant(h.prisma, x.tenantId, (tx) =>
        tx.documentTemplate.findMany({ where: { kind: 'MARKSHEET' } }),
      );

    // The default is A5: the first design that fits is used, and nothing is saved.
    expect((await issue(false)).template.id).toBe(fits.id);
    expect(await designs()).toHaveLength(2);

    // The fitting one archived, none fits: the standard design is saved, made the default (the A5
    // one demoted) and used.
    await as(`/documents/templates/${fits.id}/archive`).expect(200);
    const r = await issue(true);
    const after = await designs();
    expect(after).toHaveLength(3);
    const standard = after.find((d) => d.id !== small.id && d.id !== fits.id)!;
    expect(standard).toMatchObject({
      sourcePresetKey: 'marksheet-header-bn',
      isDefault: true,
      archivedAt: null,
    });
    expect(after.find((d) => d.id === small.id)!.isDefault).toBe(false);
    expect(r.template.id).toBe(standard.id);
  });

  it('at most 100 students in one issue: 422 TOO_MANY with the count', async () => {
    const t = await createTenant(h, { modules: ['EXAMS'] });
    const member = await addMember(h, t.id, { roles: ['OWNER'] });
    const owner = (await otpLogin(h, member.phone)).accessToken;
    const year = testToday(h);
    const f = await withTenant(h.prisma, t.id, async (tx) => {
      const current = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const section = await tx.section.create({
        data: {
          tenantId: t.id,
          academicYearId: current.id,
          classLevelId: classLevel.id,
          name: 'A',
        },
      });
      const e = await tx.exam.create({
        data: {
          tenantId: t.id,
          academicYearId: current.id,
          kind: 'OTHER',
          nameBn: 'বড় পরীক্ষা',
          nameEn: 'Big',
          startsOn: dateToDb(year),
          endsOn: dateToDb(year),
          resultMode: 'GPA',
          meritOrder: ['GPA', 'TOTAL_MARKS', 'ROLL'],
          failedRanking: 'AFTER_PASSED',
          status: 'OPEN',
        },
      });
      const examClass = await tx.examClass.create({
        data: {
          tenantId: t.id,
          examId: e.id,
          classLevelId: classLevel.id,
          isPublished: true,
          publishedVersion: 1,
          publishedAt: new Date(),
        },
      });
      const students = Array.from({ length: 101 }, () => ({
        id: randomUUID(),
        tenantId: t.id,
        studentCode: `B-${randomUUID().slice(0, 8)}`,
        nameEn: 'Many',
      }));
      await tx.student.createMany({ data: students });
      await tx.examCandidate.createMany({
        data: students.map((st, i) => ({
          tenantId: t.id,
          examId: e.id,
          studentId: st.id,
          classLevelId: classLevel.id,
          sectionId: section.id,
          roll: i + 1,
        })),
      });
      await tx.examResult.createMany({
        data: students.map((st, i) => ({
          tenantId: t.id,
          examId: e.id,
          examClassId: examClass.id,
          classLevelId: classLevel.id,
          studentId: st.id,
          sectionId: section.id,
          roll: i + 1,
          totalH: 50000,
          fullMarks: 600,
          percentH: 8333,
          gpaH: 500,
          passed: true,
          failedSubjects: 0,
          subjects: [],
          publishedVersion: 1,
        })),
      });
      return { examId: e.id, examClassId: examClass.id };
    });
    // Without templateId and no design yet: refused before the design is looked for (MK-3), so
    // none is saved and the templates' create throttle (in Redis, outside the transaction) is
    // untouched.
    const none = await http(h)
      .post(`/exams/${f.examId}/classes/${f.examClassId}/marksheets`)
      .set(bearer(owner))
      .send({ replace: false });
    expect(none.status).toBe(422);
    expect(none.body).toMatchObject({ code: 'TOO_MANY', count: 101 });
    expect(await withTenant(h.prisma, t.id, (tx) => tx.documentTemplate.count())).toBe(0);
    expect(await h.redis.get(`rl:document-template-create:${member.userId}`)).toBeNull();
    const tpl = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'marksheet-header-en' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    const r = await http(h)
      .post(`/exams/${f.examId}/classes/${f.examClassId}/marksheets`)
      .set(bearer(owner))
      .send({ templateId: tpl.id, replace: false });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'TOO_MANY', count: 101 });
    const rows = await withTenant(h.prisma, t.id, (tx) => tx.issuedDocument.count());
    expect(rows).toBe(0);
  });
});
