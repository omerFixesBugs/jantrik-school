import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  type AdmissionCycleView,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type FeeSummary,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
  type MarksheetIssueResult,
  type MeContext,
  type ModuleTrialRequestView,
  type PlatformInstituteDetail,
  type PublicVerification,
} from '@jantrik/shared';
import type { Test } from 'supertest';
import { ReconcileService } from '../src/payments/reconcile.service.js';
import { admissionCycle, admissionSchool, type AdmissionSchool } from './support/admission.js';
import { publishedClass6 } from './support/exam-marks.js';
import { examsSchool } from './support/exams.js';
import { startFakeSslcommerz, type FakeSslcommerz } from './support/fake-sslcommerz.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  randomIp,
  testToday,
  type Harness,
} from './support/harness.js';
import {
  childFees,
  extraDue,
  intentRow,
  ipnFields,
  onlineSchool,
  payAtGateway,
  postIpn,
  postReturn,
  PUBLIC_API,
  PUBLIC_WEB,
  resetStartBudgets,
  startPayment,
  waitStatus,
  type OnlineSchool,
} from './support/payments.js';
import { platform, platformAdminCookie } from './support/platform.js';

type Method = 'get' | 'post' | 'put' | 'patch';
type Route = [Method, string, object?];

/**
 * Self-serve step 2a (docs/plans/self-serve-saas.md → "4a as built", SS-2a; Tier C): admission,
 * notices and broadcasts, documents, and online payments leave CORE and FEES for ADMISSION,
 * NOTICES, DOCUMENTS and ONLINE_PAYMENTS. While one is off, every one of its routes answers the
 * module guard's refusal (403 "Module not enabled"); on, they work, and nothing was deleted. The
 * public routes keep what was promised (SS-2a.4): an issued paper stays verifiable with DOCUMENTS
 * off, and money paid at the gateway still posts with ONLINE_PAYMENTS off (the apply form's own
 * rule is tested in admission-public.e2e-spec.ts). ONLINE_PAYMENTS needs FEES (SS-2a.5). Issuing
 * marksheets needs EXAMS only (the owner's decision of 28 Dec 2026, MK-1 to MK-5).
 */
describe('module keys: ADMISSION, NOTICES, DOCUMENTS and ONLINE_PAYMENTS', () => {
  let h: Harness;
  let fake: FakeSslcommerz;
  let p: ReturnType<typeof platform>;
  /** With the admission CRM on, and the four (the harness's default). */
  let a: AdmissionSchool;
  /** Fees, exams and an SSLCommerz sandbox account (the fake) on, and the four. */
  let s: OnlineSchool;
  let reconcile: ReconcileService;

  const send = (token: string, [method, path, body]: Route): Test => {
    const r = http(h)[method](path).set(bearer(token));
    return method === 'get' ? r : r.send(body ?? {});
  };
  const call = (token: string, method: Method, path: string, body?: object) =>
    send(token, [method, path, body]);
  /** Every route listed refuses `token` with the module guard's words (not a role's, not a 404). */
  const expectOff = async (token: string, routes: Route[]) => {
    for (const route of routes) {
      const res = await send(token, route);
      expect([res.status, res.body.message], `${route[0]} ${route[1]}`).toEqual([
        403,
        'Module not enabled',
      ]);
    }
  };
  const switchModule = async (tenantId: string, module: string, enabled: boolean) =>
    (
      await p
        .put(`/platform/institutes/${tenantId}/modules/${module}`)
        .send({ enabled })
        .expect(200)
    ).body as PlatformInstituteDetail;
  const modulesOf = async (token: string) =>
    ((await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext).modules;
  const id = () => randomUUID();

  beforeAll(async () => {
    fake = await startFakeSslcommerz();
    fake.sendIpn = false;
    h = await createHarness({
      payments: { sslcommerzBaseUrl: fake.url, apiPublicUrl: PUBLIC_API, webPublicUrl: PUBLIC_WEB },
    });
    p = platform(h, await platformAdminCookie(h));
    a = await admissionSchool(h, { modules: ['ADMISSION_CRM'] });
    s = await onlineSchool(h, fake, { modules: ['FEES', 'ATTENDANCE', 'EXAMS'] });
    reconcile = h.app.get(ReconcileService);
  });

  afterAll(async () => {
    await h.close();
    await fake.close();
  });

  it('ADMISSION: off refuses every admission route, the CRM’s too; on, the cycle is back', async () => {
    const owner = a.tokens.owner;
    const cycle = await admissionCycle(h, a);
    const cc = cycle.classes[0]!.id;
    await call(owner, 'get', '/admission/leads').expect(200);

    const detail = await switchModule(a.tenantId, 'ADMISSION', false);
    expect(detail.modules.find((m) => m.key === 'ADMISSION')).toMatchObject({ enabled: false });
    expect(await modulesOf(owner)).not.toContain('ADMISSION');
    await expectOff(owner, [
      ['get', '/admission/options'],
      ['get', '/admission/cycles'],
      ['post', '/admission/cycles', {}],
      ['get', `/admission/cycles/${cycle.id}`],
      ['patch', `/admission/cycles/${cycle.id}`, { nameEn: 'x' }],
      ['post', `/admission/cycles/${cycle.id}/status`, { status: 'CLOSED' }],
      ['put', `/admission/cycles/${cycle.id}/classes`, {}],
      ['get', `/admission/cycle-classes/${cc}/sections`],
      ['get', '/admission/applications'],
      ['get', '/admission/applications/summary'],
      ['get', '/admission/applications.csv'],
      ['post', '/admission/applications', {}],
      ['get', `/admission/applications/${id()}`],
      ['patch', `/admission/applications/${id()}`, {}],
      ['post', `/admission/applications/${id()}/status`, {}],
      ['get', `/admission/applications/${id()}/photo`],
      ['put', `/admission/applications/${id()}/photo`, {}],
      ['post', `/admission/applications/${id()}/approve`, {}],
      ['post', `/admission/cycle-classes/${cc}/bulk-approve`, {}],
      ['get', `/admission/cycle-classes/${cc}/bulk-approve`],
      ['get', `/admission/cycle-classes/${cc}/test`],
      ['patch', `/admission/cycle-classes/${cc}/test`, {}],
      ['post', `/admission/cycle-classes/${cc}/test-rolls`, {}],
      ['get', `/admission/cycle-classes/${cc}/admit-cards`],
      ['get', `/admission/cycle-classes/${cc}/scores`],
      ['put', `/admission/cycle-classes/${cc}/scores`, {}],
      ['get', `/admission/cycle-classes/${cc}/merit`],
      ['post', `/admission/cycle-classes/${cc}/merit`, {}],
      ['post', `/admission/cycle-classes/${cc}/publish`, {}],
      ['post', `/admission/cycle-classes/${cc}/move-up`, {}],
      ['get', `/admission/cycle-classes/${cc}/result-sms/preview`],
      ['post', `/admission/cycle-classes/${cc}/result-sms`, {}],
      ['get', `/admission/result-sms/${id()}`],
      // The admission CRM (on) needs ADMISSION too (SS-2a.6): its forms use the cycles.
      ['get', '/admission/leads'],
      ['get', '/admission/lead-sources'],
    ]);
    await expectOff(a.tokens.admin, [['get', '/admission/cycles']]);

    await switchModule(a.tenantId, 'ADMISSION', true);
    expect(await modulesOf(owner)).toContain('ADMISSION');
    const cycles = (await call(a.tokens.admin, 'get', '/admission/cycles').expect(200))
      .body as AdmissionCycleView[];
    expect(cycles.map((c) => c.id)).toEqual([cycle.id]);
    await call(owner, 'get', '/admission/leads').expect(200);
  });

  it('NOTICES: off refuses notices and broadcasts to every role, and the website’s copy from a notice; on, they are back', async () => {
    const g = await addMember(h, a.tenantId, { roles: ['GUARDIAN'], name: 'অভিভাবক' });
    const guardian = (await otpLogin(h, g.phone)).accessToken;
    const everyone = [
      a.tokens.owner,
      a.tokens.admin,
      a.tokens.teacher,
      a.tokens.accountant,
      guardian,
    ];
    for (const token of everyone) await call(token, 'get', '/notices').expect(200);

    await switchModule(a.tenantId, 'NOTICES', false);
    expect(await modulesOf(a.tokens.owner)).not.toContain('NOTICES');
    await expectOff(a.tokens.owner, [
      ['get', '/notices'],
      ['get', '/notices/unread-count'],
      ['get', '/notices/manage'],
      ['get', `/notices/manage/${id()}`],
      ['post', '/notices', {}],
      ['get', `/notices/${id()}`],
      ['post', `/notices/${id()}/read`, {}],
      ['put', `/notices/${id()}`, {}],
      ['post', `/notices/${id()}/publish`, {}],
      ['post', `/notices/${id()}/withdraw`, {}],
      ['get', `/notices/${id()}/reads`],
      ['get', '/broadcasts'],
      ['get', '/broadcasts/alerts'],
      ['get', `/broadcasts/${id()}`],
      ['post', '/broadcasts', {}],
      ['put', `/broadcasts/${id()}`, {}],
      ['post', `/broadcasts/${id()}/preview`, {}],
      ['post', `/broadcasts/${id()}/send`, {}],
      ['post', `/broadcasts/${id()}/schedule`, {}],
      ['post', `/broadcasts/${id()}/cancel`, {}],
      ['post', `/website/posts/from-notice/${id()}`, {}],
    ]);
    for (const token of everyone) {
      await expectOff(token, [
        ['get', '/notices'],
        ['get', '/notices/unread-count'],
      ]);
    }
    // The rest of the website builder is CORE.
    await call(a.tokens.admin, 'get', '/website/posts').expect(200);

    await switchModule(a.tenantId, 'NOTICES', true);
    expect(await modulesOf(a.tokens.owner)).toContain('NOTICES');
    for (const token of everyone) await call(token, 'get', '/notices').expect(200);
    await call(a.tokens.owner, 'get', '/broadcasts').expect(200);
    const copy = await call(a.tokens.admin, 'post', `/website/posts/from-notice/${id()}`);
    expect(copy.status).toBe(404);
  });

  it('DOCUMENTS: off refuses every documents route and the guardian’s requests; the print photos and the public verification keep working', async () => {
    const owner = s.tokens.owner;
    const child = s.students[0]!.id;
    const template = (
      await call(owner, 'post', '/documents/templates', {
        presetKey: 'id-card-landscape-bn',
      }).expect(201)
    ).body as DocumentTemplateDetail;
    await call(owner, 'post', '/documents/id-cards/issue', {
      templateId: template.id,
      studentIds: [child],
    }).expect(200);
    const card = (
      (await call(owner, 'get', '/documents/issued').expect(200)).body as IssuedDocumentPage
    ).items[0]!;
    const print = (await call(owner, 'post', `/documents/issued/${card.id}/print`).expect(200))
      .body as IssuedDocumentPrint;
    const code = print.verifyUrl.split('/v/')[1]!;

    await switchModule(s.tenantId, 'DOCUMENTS', false);
    expect(await modulesOf(owner)).not.toContain('DOCUMENTS');
    await expectOff(owner, [
      ['get', '/documents/presets'],
      ['get', '/documents/templates'],
      ['post', '/documents/templates', {}],
      ['get', `/documents/templates/${template.id}`],
      ['put', `/documents/templates/${template.id}`, {}],
      ['post', `/documents/templates/${template.id}/default`, {}],
      ['post', `/documents/templates/${template.id}/archive`, {}],
      ['post', `/documents/templates/${template.id}/restore`, {}],
      ['get', `/documents/templates/${template.id}/versions`],
      ['get', `/documents/templates/${template.id}/versions/1`],
      ['get', '/documents/preview-data'],
      ['post', '/documents/id-cards/print-data', {}],
      ['get', '/documents/issued'],
      ['get', `/documents/issued/${card.id}`],
      ['post', `/documents/issued/${card.id}/print`, {}],
      ['post', `/documents/issued/${card.id}/revoke`, {}],
      ['post', `/documents/issued/${card.id}/reissue`, {}],
      ['post', '/documents/id-cards/issue', {}],
      ['get', `/documents/tc/check?studentId=${child}`],
      ['post', '/documents/tc', {}],
      ['post', `/documents/tc/${id()}/reissue`, {}],
      ['post', '/documents/testimonials', {}],
      ['post', '/documents/testimonials/batch', {}],
      ['post', `/documents/testimonials/${id()}/reissue`, {}],
      ['get', '/documents/requests'],
      ['get', '/documents/requests/fees'],
      ['put', '/documents/requests/fees', {}],
      ['get', `/documents/requests/${id()}`],
      ['post', `/documents/requests/${id()}/approve`, {}],
      ['post', `/documents/requests/${id()}/reject`, {}],
    ]);
    await expectOff(s.tokens.guardian, [
      ['get', `/me/children/${child}/document-requests`],
      ['post', `/me/children/${child}/document-requests`, {}],
      ['post', `/me/children/${child}/document-requests/${id()}/cancel`, {}],
    ]);
    // The print photos stay CORE: exams' admit cards and report cards load them too.
    await call(owner, 'post', '/documents/photos', { studentIds: [child] }).expect(200);
    // An issued card stays verifiable (SS-2a.4).
    const verified = (
      await http(h)
        .get(`/public/verify/${encodeURIComponent(code)}`)
        .set('X-Forwarded-For', randomIp())
        .expect(200)
    ).body as PublicVerification;
    expect(verified).toMatchObject({ kind: 'ID_CARD', serial: card.serial, status: 'VALID' });

    await switchModule(s.tenantId, 'DOCUMENTS', true);
    expect(await modulesOf(owner)).toContain('DOCUMENTS');
    const issued = (await call(owner, 'get', '/documents/issued').expect(200))
      .body as IssuedDocumentPage;
    expect(issued.items.map((d) => d.id)).toEqual([card.id]);
    await call(s.tokens.guardian, 'get', `/me/children/${child}/document-requests`).expect(200);
  });

  it('marksheets need EXAMS only (MK-1 to MK-5): with DOCUMENTS off the designs read and an issue saves the standard design once; EXAMS off refuses both', async () => {
    const x = await examsSchool(h);
    const admin = x.tokens.admin;
    const { exam, examClassId } = await publishedClass6(h, x);
    const marksheets = `/exams/${exam.id}/classes/${examClassId}/marksheets`;
    const issue = async (body: object) =>
      (await call(admin, 'post', marksheets, body).expect(200)).body as MarksheetIssueResult;
    const designs = async () =>
      (await call(admin, 'get', '/exams/marksheets/designs').expect(200))
        .body as DocumentTemplateItem[];
    const saved = () =>
      withTenant(h.prisma, x.tenantId, (tx) =>
        tx.documentTemplate.findMany({ where: { kind: 'MARKSHEET' } }),
      );

    await switchModule(x.tenantId, 'DOCUMENTS', false);
    expect(await modulesOf(admin)).not.toContain('DOCUMENTS');
    // The designs, read under exams (MK-2): none saved yet. OWNER and ADMIN only.
    expect(await designs()).toEqual([]);
    await call(x.tokens.owner, 'get', '/exams/marksheets/designs').expect(200);
    await call(x.tokens.teacher, 'get', '/exams/marksheets/designs').expect(403);
    // Editing designs and the register stay DOCUMENTS (MK-5).
    await expectOff(admin, [
      ['get', '/documents/templates?kind=MARKSHEET'],
      ['post', '/documents/templates', { presetKey: 'marksheet-header-bn' }],
      ['get', '/documents/issued?kind=MARKSHEET'],
    ]);

    // No design saved and no templateId (MK-3): the standard design is saved through the
    // templates' own create (version 1, audited), made the default, and the issue uses it.
    const first = await issue({ sectionId: x.sections.six, replace: false });
    expect(first.issued).toHaveLength(3);
    const [design, ...more] = await saved();
    expect(more).toEqual([]);
    expect(design).toMatchObject({
      sourcePresetKey: 'marksheet-header-bn',
      locale: 'bn',
      page: 'A4',
      orientation: 'PORTRAIT',
      isDefault: true,
      version: 1,
      archivedAt: null,
    });
    expect(first.template).toMatchObject({ id: design!.id, version: 1, kind: 'MARKSHEET' });
    const history = await withTenant(h.prisma, x.tenantId, async (tx) => ({
      versions: await tx.documentTemplateVersion.count({ where: { templateId: design!.id } }),
      // One transaction, one timestamp: in the order of their actions (CREATE, then UPDATE).
      audits: (
        await tx.auditLog.findMany({
          where: { entity: 'document_template', entityId: design!.id },
          orderBy: { action: 'asc' },
        })
      ).map((a) => [a.action, a.newValues]),
    }));
    expect(history.versions).toBe(1);
    expect(history.audits).toEqual([
      ['CREATE', expect.objectContaining({ source: { preset: 'marksheet-header-bn' } })],
      ['UPDATE', { isDefault: true }],
    ]);
    expect((await designs()).map((d) => [d.id, d.isDefault])).toEqual([[design!.id, true]]);

    // A second issue uses it: no second design.
    const second = await issue({ sectionId: x.sections.sixB, replace: false });
    expect(second.issued).toHaveLength(1);
    expect(second.template.id).toBe(design!.id);
    // Without the register's reissue (DOCUMENTS), "replace" issues a marksheet again (MK-5).
    const again = await issue({ sectionId: x.sections.six, replace: true });
    expect(again.replaced).toHaveLength(3);
    expect(again.issued).toHaveLength(3);
    expect(again.template.id).toBe(design!.id);
    expect(await saved()).toHaveLength(1);

    // EXAMS off: the designs and the issue refuse, DOCUMENTS or not.
    await switchModule(x.tenantId, 'EXAMS', false);
    await expectOff(admin, [
      ['get', '/exams/marksheets/designs'],
      ['post', marksheets, { replace: false }],
    ]);
    await switchModule(x.tenantId, 'DOCUMENTS', true);
    await expectOff(admin, [
      ['get', '/exams/marksheets/designs'],
      ['post', marksheets, { replace: false }],
    ]);
  });

  it('ONLINE_PAYMENTS: off refuses every online-payment route and hides the dashboard’s count and the guardian’s button; money paid at the gateway still posts', async () => {
    s.today = testToday(h);
    await resetStartBudgets(h);
    const child = s.students[0]!.id;
    const guardian = s.tokens.guardian;
    /** A due of its own and a payment for it waiting at the gateway (READY). */
    const ready = async (studentId: string) => {
      const due = await extraDue(h, s, studentId, { amountPaisa: 120000, dueDate: s.today });
      const view = await startPayment(h, guardian, studentId, {
        dueIds: [due.id],
        expected: 120000,
      });
      return intentRow(h, s.tenantId, view.id);
    };
    const paymentsOf = (intentId: string) =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.feePayment.findMany({ where: { paymentIntentId: intentId } }),
      );
    const toReview = async () =>
      ((await call(s.tokens.admin, 'get', '/fees/summary').expect(200)).body as FeeSummary)
        .onlineToReview;

    // Started while on (one for each of two siblings): one is paid and signalled, the other paid
    // with a high risk and found by the reconciliation (it waits for review).
    const paid = await ready(child);
    const viaGateway = await payAtGateway(h, fake, s.tenantId, paid.id);
    const risky = await ready(s.students[1]!.id);
    expect((await childFees(h, guardian, child)).online.available).toBe(true);

    await switchModule(s.tenantId, 'ONLINE_PAYMENTS', false);
    expect(await modulesOf(s.tokens.owner)).not.toContain('ONLINE_PAYMENTS');
    await expectOff(guardian, [
      ['post', `/me/children/${child}/fees/online-payments`, {}],
      ['get', `/me/children/${child}/fees/online-payments/${paid.id}`],
      ['post', `/me/children/${child}/fees/online-payments/${paid.id}/abandon`, {}],
    ]);
    await expectOff(s.tokens.owner, [
      ['get', '/fees/online-payments/account'],
      ['put', '/fees/online-payments/account', {}],
      ['post', '/fees/online-payments/account/test', {}],
      ['post', '/fees/online-payments/account/enable', {}],
      ['post', '/fees/online-payments/account/disable', {}],
      ['get', '/fees/online-payments'],
      ['get', '/fees/online-payments/review'],
      ['get', '/fees/online-payments/review/count'],
      ['post', `/fees/online-payments/signals/${id()}/refunded-outside`, {}],
      ['post', `/fees/online-payments/signals/${id()}/dismiss`, {}],
      ['get', `/fees/online-payments/${paid.id}`],
      ['post', `/fees/online-payments/${paid.id}/check`, {}],
      ['post', `/fees/online-payments/${paid.id}/apply`, {}],
      ['post', `/fees/online-payments/${paid.id}/refunded-outside`, {}],
      ['post', `/fees/online-payments/${paid.id}/dismiss`, {}],
      ['get', '/fees/reports/online-payments'],
      ['get', '/fees/reports/online-payments/csv'],
    ]);
    await expectOff(s.tokens.accountant, [['get', '/fees/online-payments/review']]);
    // The guardian's fees page: no "Pay online", nothing in progress; the fees themselves stay.
    expect((await childFees(h, guardian, child)).online).toEqual({
      available: false,
      inProgress: null,
    });

    // The gateway's signals for money already paid: the IPN and the return post it (SS-2a.4).
    await postIpn(h, s.slug, ipnFields(viaGateway)).expect(200);
    await postReturn(h, s.slug, viaGateway.tranId, 'success', ipnFields(viaGateway)).expect(303);
    await waitStatus(h, s.tenantId, paid.id, 'PAID');
    expect(await paymentsOf(paid.id)).toHaveLength(1);
    // The reconciliation finds the other one: recorded for review, never posted.
    await payAtGateway(h, fake, s.tenantId, risky.id, {
      fields: { risk_level: '1', risk_title: 'Risky' },
    });
    await reconcile.run({ tenantId: s.tenantId, intentId: risky.id, step: 'manual' });
    expect((await intentRow(h, s.tenantId, risky.id)).status).toBe('NEEDS_REVIEW');
    // The dashboard's fee card counts nothing to review while the module is off.
    expect(await toReview()).toBe(0);

    // On again: the review waits there, and the guardian may pay online again.
    await switchModule(s.tenantId, 'ONLINE_PAYMENTS', true);
    expect(await modulesOf(s.tokens.owner)).toContain('ONLINE_PAYMENTS');
    expect(await toReview()).toBe(1);
    await call(s.tokens.admin, 'get', '/fees/online-payments/review').expect(200);
    await call(s.tokens.owner, 'get', '/fees/online-payments/account').expect(200);
    expect((await childFees(h, guardian, child)).online.available).toBe(true);
  });

  it('ONLINE_PAYMENTS needs FEES: with FEES off its routes refuse, though it is on', async () => {
    await switchModule(s.tenantId, 'FEES', false);
    const modules = await modulesOf(s.tokens.owner);
    expect(modules).toContain('ONLINE_PAYMENTS');
    expect(modules).not.toContain('FEES');
    await expectOff(s.tokens.owner, [
      ['get', '/fees/online-payments/account'],
      ['get', '/fees/online-payments/review'],
      ['get', '/fees/reports/online-payments'],
    ]);
    await expectOff(s.tokens.guardian, [
      ['post', `/me/children/${s.students[0]!.id}/fees/online-payments`, {}],
    ]);
    await switchModule(s.tenantId, 'FEES', true);
    await call(s.tokens.owner, 'get', '/fees/online-payments/account').expect(200);
  });

  it('a new institute has none of the four unless chosen; an owner may ask for a trial of each', async () => {
    const t = await admissionSchool(h, { bare: true });
    expect(await modulesOf(t.tokens.owner)).toEqual(['CORE']);
    await call(t.tokens.owner, 'get', '/admission/cycles').expect(403);
    await call(t.tokens.owner, 'get', '/notices').expect(403);
    await call(t.tokens.owner, 'get', '/documents/issued').expect(403);
    const ask = (module: string) =>
      http(h).post('/plan/module-requests').set(bearer(t.tokens.owner)).send({ module });
    for (const module of ['ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS']) {
      const made = (await ask(module).expect(201)).body as ModuleTrialRequestView;
      expect(made.module).toBe(module);
    }
    const on = await switchModule(t.tenantId, 'NOTICES', true);
    expect(on.modules.find((m) => m.key === 'NOTICES')).toMatchObject({ enabled: true });
    await call(t.tokens.owner, 'get', '/notices').expect(200);
    expect((await ask('NOTICES').expect(409)).body).toMatchObject({ code: 'MODULE_ALREADY_ON' });
  });
});
