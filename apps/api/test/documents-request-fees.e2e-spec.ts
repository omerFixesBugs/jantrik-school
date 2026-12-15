import { findOrCreateUser, withTenant } from '@jantrik/db';
import type {
  DocumentRequestFeesView,
  DocumentRequestsResponse,
  DocumentRequestView,
  DocumentTemplateDetail,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';

// Workload item 2, DR-B (docs/plans/workload-items.md, docs/documents.md → Requests): the fee of a
// request, charged once at approval under an OTHER head (period `DOC:<request id>`), cancelled
// when refused, and paid before the paper unless the issuer says why not (DR-5).

describe('request fees (DR-B)', () => {
  let h: Harness;
  let tenantId: string;
  let owner: string;
  let parent: string;
  let child: string;
  let headId: string;
  let template: DocumentTemplateDetail;

  const ask = (body: object) =>
    http(h).post(`/me/children/${child}/document-requests`).set(bearer(parent)).send(body);
  const office = (path: string) => ({
    get: () => http(h).get(`/documents/requests${path}`).set(bearer(owner)),
    post: (body: object = {}) =>
      http(h).post(`/documents/requests${path}`).set(bearer(owner)).send(body),
    put: (body: object) => http(h).put(`/documents/requests${path}`).set(bearer(owner)).send(body),
  });
  const testimonialRequest = { kind: 'TESTIMONIAL', details: { exam: 'এসএসসি', year: 2026 } };
  const dueOf = (id: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.feeDue.findFirst({
        where: { periodKey: `DOC:${id}` },
        select: { amountPaisa: true, status: true, fineType: true, cancelReason: true },
      }),
    );

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h, { modules: ['FEES'] })).id;
    owner = (await otpLogin(h, (await addMember(h, tenantId, { roles: ['OWNER'] })).phone))
      .accessToken;
    const phone = randomPhone();
    ({ child, headId } = await withTenant(h.prisma, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, phone, 'Parent');
      await tx.membership.create({ data: { tenantId, userId, role: 'GUARDIAN' } });
      const g = await tx.guardian.create({ data: { tenantId, userId, nameEn: 'Parent', phone } });
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_10' } });
      const section = await tx.section.create({
        data: { tenantId, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const s = await tx.student.create({
        data: { tenantId, studentCode: 'FEE-1', nameBn: 'ফাহিম', nameEn: 'Fahim' },
      });
      await tx.enrolment.create({
        data: {
          tenantId,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId: level.id,
          sectionId: section.id,
          roll: 1,
        },
      });
      await tx.studentGuardian.create({
        data: { tenantId, studentId: s.id, guardianId: g.id, relation: 'FATHER' },
      });
      const head = await tx.feeHead.create({
        data: {
          tenantId,
          nameBn: 'সনদ ফি',
          nameEn: 'Certificate fee',
          kind: 'OTHER',
          frequency: 'ONE_TIME',
        },
      });
      return { child: s.id, headId: head.id };
    }));
    parent = (await otpLogin(h, phone)).accessToken;
    template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'testimonial-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
  });

  afterAll(() => h.close());

  it('the office sets a fee per kind under an OTHER head; no fee is free', async () => {
    const empty = (await office('/fees').get().expect(200)).body as DocumentRequestFeesView;
    expect(empty).toEqual({
      fees: [],
      heads: [{ id: headId, nameBn: 'সনদ ফি', nameEn: 'Certificate fee' }],
      feesOn: true,
    });
    await office('/fees')
      .put({ fees: [{ kind: 'TESTIMONIAL', feeHeadId: crypto.randomUUID(), amountPaisa: 10000 }] })
      .expect(422);
    // A boarders' OTHER head is not offered nor accepted: its dues follow a seat (review of #124).
    const hostel = await withTenant(h.prisma, tenantId, (tx) =>
      tx.feeHead.create({
        data: {
          tenantId,
          nameBn: 'হোস্টেল ফি',
          nameEn: 'Hostel fee',
          kind: 'OTHER',
          frequency: 'MONTHLY',
          dueDay: 10,
          audience: 'BOARDERS',
        },
      }),
    );
    expect(
      ((await office('/fees').get().expect(200)).body as DocumentRequestFeesView).heads,
    ).toEqual([{ id: headId, nameBn: 'সনদ ফি', nameEn: 'Certificate fee' }]);
    await office('/fees')
      .put({ fees: [{ kind: 'TESTIMONIAL', feeHeadId: hostel.id, amountPaisa: 10000 }] })
      .expect(422);
    const set = (
      await office('/fees')
        .put({ fees: [{ kind: 'TESTIMONIAL', feeHeadId: headId, amountPaisa: 10000 }] })
        .expect(200)
    ).body as DocumentRequestFeesView;
    expect(set.fees).toEqual([{ kind: 'TESTIMONIAL', feeHeadId: headId, amountPaisa: 10000 }]);
  });

  it('approval charges once; the paper waits for the fee or a reason; refusing cancels it', async () => {
    const r = (await ask(testimonialRequest).expect(201)).body as DocumentRequestView;
    // The office sees what approving will charge; nothing is charged yet.
    const [seen] = ((await office('').get().expect(200)).body as DocumentRequestsResponse).requests;
    expect(seen).toMatchObject({ id: r.id, feeOnApproval: 10000, fee: null });
    expect(await dueOf(r.id)).toBeNull();

    const approved = (await office(`/${r.id}/approve`).post().expect(200))
      .body as DocumentRequestView;
    expect(approved.fee).toEqual({ amountPaisa: 10000, owedPaisa: 10000, cancelled: false });
    expect(await dueOf(r.id)).toEqual({
      amountPaisa: 10000,
      status: 'OPEN',
      fineType: 'NONE',
      cancelReason: null,
    });
    await office(`/${r.id}/approve`).post().expect(409);
    expect(
      await withTenant(h.prisma, tenantId, (tx) =>
        tx.feeDue.count({ where: { periodKey: `DOC:${r.id}` } }),
      ),
    ).toBe(1);
    // The guardian sees the fee to pay.
    const mine = (
      (await http(h).get(`/me/children/${child}/document-requests`).set(bearer(parent)).expect(200))
        .body as DocumentRequestsResponse
    ).requests;
    expect(mine[0]!.fee).toEqual({ amountPaisa: 10000, owedPaisa: 10000, cancelled: false });

    // Issuing with the fee unpaid: refused without a reason, and nothing issued.
    const issue = (over: object = {}) =>
      http(h)
        .post('/documents/testimonials')
        .set(bearer(owner))
        .send({
          studentId: child,
          templateId: template.id,
          board: {
            exam: 'এসএসসি',
            board: 'ঢাকা',
            roll: '123456',
            registrationNo: '2024123456',
            session: '2024-2025',
            year: 2026,
            gpa: '5.00',
          },
          conduct: 'ভালো',
          requestId: r.id,
          ...over,
        });
    const refused = await issue().expect(409);
    expect(refused.body).toMatchObject({ code: 'REQUEST_FEE_UNPAID', owedPaisa: 10000 });
    await issue({ requestFeeReason: 'কম' }).expect(400);
    await issue({ requestFeeReason: 'অভিভাবক কাল ফি দেবেন বলেছেন' }).expect(201);
    const theirs = (
      (await http(h).get(`/me/children/${child}/document-requests`).set(bearer(parent)).expect(200))
        .body as DocumentRequestsResponse
    ).requests.find((x) => x.id === r.id)!;
    expect(theirs).toMatchObject({
      status: 'ISSUED',
      feeOverrideReason: null,
      feeOnApproval: null,
    });
    const closed = (await office(`/${r.id}`).get().expect(200)).body as DocumentRequestView;
    expect(closed).toMatchObject({
      status: 'ISSUED',
      feeOverrideReason: 'অভিভাবক কাল ফি দেবেন বলেছেন',
      fee: { owedPaisa: 10000 },
    });

    // Another request, approved and refused: its unpaid fee is cancelled.
    const again = (
      await ask({ kind: 'TESTIMONIAL', details: { exam: 'এইচএসসি', year: 2028 } }).expect(201)
    ).body as DocumentRequestView;
    await office(`/${again.id}/approve`).post().expect(200);
    const rejected = (await office(`/${again.id}/reject`).post({ reason: 'ভুল আবেদন' }).expect(200))
      .body as DocumentRequestView;
    expect(rejected.fee).toEqual({ amountPaisa: 10000, owedPaisa: 0, cancelled: true });
    expect(await dueOf(again.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Request refused: ভুল আবেদন',
    });
  });

  it('the batch leaves out a student whose request fee is unpaid', async () => {
    const r = (
      await ask({ kind: 'TESTIMONIAL', details: { exam: 'এসএসসি', year: 2027 } }).expect(201)
    ).body as DocumentRequestView;
    await office(`/${r.id}/approve`).post().expect(200);
    const res = await http(h)
      .post('/documents/testimonials/batch')
      .set(bearer(owner))
      .send({
        templateId: template.id,
        conduct: 'ভালো',
        rows: [
          {
            studentId: child,
            board: {
              exam: 'এসএসসি',
              board: 'ঢাকা',
              roll: '223456',
              registrationNo: '2025123456',
              session: '2025-2026',
              year: 2027,
              gpa: '5.00',
            },
          },
        ],
      })
      .expect(200);
    expect(res.body).toMatchObject({
      issued: [],
      skipped: [{ studentId: child, why: 'REQUEST_FEE_UNPAID' }],
    });
    const still = (await office(`/${r.id}`).get().expect(200)).body as DocumentRequestView;
    expect(still.status).toBe('APPROVED');
  });

  it('without the fees module requests are free and there is nothing to set', async () => {
    const plain = (await createTenant(h)).id;
    const token = (await otpLogin(h, (await addMember(h, plain, { roles: ['OWNER'] })).phone))
      .accessToken;
    const view = (await http(h).get('/documents/requests/fees').set(bearer(token)).expect(200))
      .body as DocumentRequestFeesView;
    expect(view.feesOn).toBe(false);
    const res = await http(h)
      .put('/documents/requests/fees')
      .set(bearer(token))
      .send({ fees: [{ kind: 'TC', feeHeadId: crypto.randomUUID(), amountPaisa: 5000 }] })
      .expect(409);
    expect(res.body).toMatchObject({ code: 'FEES_OFF' });
    await http(h).put('/documents/requests/fees').set(bearer(token)).send({ fees: [] }).expect(200);
  });

  it('a kind without a fee is approved with nothing to pay (DR-4)', async () => {
    const tc = (await ask({ kind: 'TC', details: { reason: 'বাবার বদলি' } }).expect(201))
      .body as DocumentRequestView;
    const approved = (await office(`/${tc.id}/approve`).post().expect(200))
      .body as DocumentRequestView;
    expect(approved).toMatchObject({ status: 'APPROVED', fee: null });
    expect(await dueOf(tc.id)).toBeNull();
  });

  it("a deactivated student's open requests can still be refused, the fee cancelled", async () => {
    const { requests } = (await office('').get().expect(200)).body as DocumentRequestsResponse;
    expect(requests.map((r) => r.status)).toEqual(['APPROVED', 'APPROVED']);
    await http(h).post(`/students/${child}/deactivate`).set(bearer(owner)).expect(200);
    for (const r of requests) {
      await office(`/${r.id}/reject`).post({ reason: 'ভুল ভর্তি' }).expect(200);
    }
    const charged = requests.find((r) => r.kind === 'TESTIMONIAL')!;
    expect(await dueOf(charged.id)).toMatchObject({ status: 'CANCELLED' });
  });
});
