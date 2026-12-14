import { findOrCreateUser, withTenant } from '@jantrik/db';
import type {
  DocumentRequestsResponse,
  DocumentRequestView,
  DocumentTemplateDetail,
  IssuedDocumentPrint,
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

// Workload item 2, DR-A (docs/plans/workload-items.md, docs/documents.md → Requests): a guardian
// asks for a TC or a testimonial, the office approves or rejects, and issuing the paper closes the
// request. No fee yet (DR-B).

describe('TC and testimonial requests (DR-A)', () => {
  let h: Harness;
  let tenantId: string;
  let owner: string;
  let teacher: string;
  let parent: string;
  let otherParent: string;
  let child: string;
  let sibling: string;
  let otherChild: string;
  let codes = 1;

  /** A guardian with a login; returns the guardian id and the token. */
  async function guardian(): Promise<{ id: string; token: string }> {
    const phone = randomPhone();
    const id = await withTenant(h.prisma, tenantId, async (tx) => {
      // The global users row has another name: requests show the institute's own (decision #5).
      const userId = await findOrCreateUser(tx, phone, 'Name from another institute');
      await tx.membership.create({ data: { tenantId, userId, role: 'GUARDIAN' } });
      return (await tx.guardian.create({ data: { tenantId, userId, nameEn: 'Parent', phone } })).id;
    });
    return { id, token: (await otpLogin(h, phone)).accessToken };
  }

  /** An ACTIVE Class 10 student linked to the guardian. */
  async function student(guardianId: string): Promise<string> {
    return withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_10' } });
      const section =
        (await tx.section.findFirst({
          where: { academicYearId: year.id, classLevelId: level.id },
        })) ??
        (await tx.section.create({
          data: { tenantId, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
        }));
      const roll = codes++;
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `DR-${roll}`,
          nameBn: `শিক্ষার্থী ${roll}`,
          nameEn: `S ${roll}`,
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId: level.id,
          sectionId: section.id,
          roll,
        },
      });
      await tx.studentGuardian.create({
        data: { tenantId, studentId: s.id, guardianId, relation: 'FATHER' },
      });
      return s.id;
    });
  }

  const ask = (studentId: string, body: object, token = parent) =>
    http(h).post(`/me/children/${studentId}/document-requests`).set(bearer(token)).send(body);
  const tcRequest = {
    kind: 'TC',
    details: { reason: 'বাবার বদলি', newInstitute: 'চট্টগ্রাম স্কুল' },
  };
  const testimonialRequest = {
    kind: 'TESTIMONIAL',
    details: { exam: 'এসএসসি', year: '২০২৬', roll: '১২৩৪৫৬', registrationNo: '' },
  };
  const office = (path: string, token = owner) => ({
    get: () => http(h).get(`/documents/requests${path}`).set(bearer(token)),
    post: (body: object = {}) =>
      http(h).post(`/documents/requests${path}`).set(bearer(token)).send(body),
  });
  const mine = async (studentId: string, token = parent) =>
    (
      (
        await http(h)
          .get(`/me/children/${studentId}/document-requests`)
          .set(bearer(token))
          .expect(200)
      ).body as DocumentRequestsResponse
    ).requests;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h)).id;
    const login = async (roles: ('OWNER' | 'TEACHER')[]) =>
      (await otpLogin(h, (await addMember(h, tenantId, { roles })).phone)).accessToken;
    owner = await login(['OWNER']);
    teacher = await login(['TEACHER']);
    const p = await guardian();
    const q = await guardian();
    parent = p.token;
    otherParent = q.token;
    child = await student(p.id);
    sibling = await student(p.id);
    otherChild = await student(q.id);
  });

  afterAll(() => h.close());

  it('a guardian asks for their own child only; one open request per kind', async () => {
    const tc = (await ask(child, tcRequest).expect(201)).body as DocumentRequestView;
    expect(tc).toMatchObject({
      kind: 'TC',
      status: 'REQUESTED',
      details: { reason: 'বাবার বদলি', newInstitute: 'চট্টগ্রাম স্কুল' },
      student: { id: child, code: 'DR-1', classEn: 'Class 10', roll: 1 },
      rejectReason: null,
      decidedBy: null,
      issued: null,
    });
    // Bangla digits become ASCII; an empty registration number is none.
    const tm = (await ask(child, testimonialRequest).expect(201)).body as DocumentRequestView;
    expect(tm.details).toEqual({
      exam: 'এসএসসি',
      year: 2026,
      roll: '123456',
      registrationNo: null,
    });

    expect((await ask(child, tcRequest).expect(409)).body.code).toBe('OPEN_EXISTS');
    // Not their child: 404, as for an unknown one.
    await ask(otherChild, tcRequest).expect(404);
    await http(h)
      .get(`/me/children/${otherChild}/document-requests`)
      .set(bearer(parent))
      .expect(404);
    // The details are checked by kind; staff never ask for a family (DR-1).
    await ask(sibling, { kind: 'TC', details: { exam: 'এসএসসি' } }).expect(400);
    await ask(sibling, { kind: 'OTHER', details: {} }).expect(400);
    await ask(sibling, tcRequest, owner).expect(403);
    expect((await mine(child)).map((r) => r.kind)).toEqual(['TESTIMONIAL', 'TC']);
  });

  it('the office lists, approves and rejects; the guardian cancels only before a decision', async () => {
    // Only OWNER and ADMIN see the office's list.
    await office('', teacher).get().expect(403);
    await office('', parent).get().expect(403);
    const open = (await office('').get().expect(200)).body as DocumentRequestsResponse;
    expect(open.requests.map((r) => [r.student.id, r.kind])).toEqual([
      [child, 'TC'],
      [child, 'TESTIMONIAL'],
    ]);
    const [tc] = open.requests;
    expect(tc!.requestedBy?.name).toBe('Parent');

    const approved = (await office(`/${tc!.id}/approve`).post().expect(200))
      .body as DocumentRequestView;
    expect(approved.status).toBe('APPROVED');
    expect(approved.decidedBy).not.toBeNull();
    expect(approved.requestedBy?.phone).toMatch(/^\+880/);
    // The guardian sees neither the asker's phone (a child's other guardian) nor who decided.
    const seen = (await mine(child)).find((r) => r.id === tc!.id)!;
    expect(seen.requestedBy).toEqual({ name: 'Parent', nameBn: null, phone: null });
    expect(seen.decidedBy).toBeNull();
    expect((await office(`/${tc!.id}/approve`).post().expect(409)).body.code).toBe('NOT_OPEN');
    // Approved: the guardian can no longer cancel; the office may still reject, with a reason.
    await http(h)
      .post(`/me/children/${child}/document-requests/${tc!.id}/cancel`)
      .set(bearer(parent))
      .expect(409);
    await office(`/${tc!.id}/reject`).post({ reason: '  ' }).expect(400);
    const rejected = (await office(`/${tc!.id}/reject`).post({ reason: 'বকেয়া আছে' }).expect(200))
      .body as DocumentRequestView;
    expect(rejected).toMatchObject({ status: 'REJECTED', rejectReason: 'বকেয়া আছে' });

    // A new TC request after the rejection; the guardian withdraws it; another guardian cannot.
    const again = (await ask(child, tcRequest).expect(201)).body as DocumentRequestView;
    await http(h)
      .post(`/me/children/${child}/document-requests/${again.id}/cancel`)
      .set(bearer(otherParent))
      .expect(404);
    // The right guardian, the wrong child in the path: 404.
    await http(h)
      .post(`/me/children/${sibling}/document-requests/${again.id}/cancel`)
      .set(bearer(parent))
      .expect(404);
    const cancelled = (
      await http(h)
        .post(`/me/children/${child}/document-requests/${again.id}/cancel`)
        .set(bearer(parent))
        .expect(200)
    ).body as DocumentRequestView;
    expect(cancelled.status).toBe('CANCELLED');

    const closed = (await office('?status=closed').get().expect(200))
      .body as DocumentRequestsResponse;
    expect(closed.requests.map((r) => r.status).sort()).toEqual(['CANCELLED', 'REJECTED']);
  });

  it('issuing the paper closes the open request of its kind, with its serial', async () => {
    const template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'testimonial-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    const [tm] = (await mine(child)).filter((r) => r.kind === 'TESTIMONIAL');
    expect(tm!.status).toBe('REQUESTED');
    const testimonial = (board: Record<string, unknown>, requestId?: string) =>
      http(h)
        .post('/documents/testimonials')
        .set(bearer(owner))
        .send({
          studentId: child,
          templateId: template.id,
          board: {
            board: 'ঢাকা',
            roll: '123456',
            session: '2024-2025',
            gpa: '5.00',
            ...board,
          },
          conduct: 'ভালো',
          ...(requestId ? { requestId } : {}),
        });
    // Another exam's paper does not answer an SSC 2026 request (review of #123).
    await testimonial({ exam: 'জেএসসি', year: 2023, registrationNo: '2021000001' }).expect(201);
    expect((await mine(child)).find((r) => r.id === tm!.id)!.status).toBe('REQUESTED');
    // Issued from the request (its id): closes exactly it, whatever the office typed as the exam.
    const paper = (
      await testimonial(
        { exam: 'মাধ্যমিক স্কুল সার্টিফিকেট', year: 2026, registrationNo: '2024123456' },
        tm!.id,
      ).expect(201)
    ).body as IssuedDocumentPrint;
    const [closed] = (await mine(child)).filter((r) => r.id === tm!.id);
    expect(closed).toMatchObject({ status: 'ISSUED', issued: { serial: paper.serial } });
    // Issued without approval: the issue is the decision.
    expect(closed!.decidedAt).not.toBeNull();
    // A request no longer open: refused, nothing issued.
    expect(
      (
        await testimonial(
          { exam: 'এইচএসসি', year: 2028, registrationNo: '2026000001' },
          tm!.id,
        ).expect(409)
      ).body.code,
    ).toBe('REQUEST_NOT_OPEN');
    // That exam and year is live now: asking again for it is refused (as the paper names it, or
    // an alias of it: এসএসসি is SSC).
    const again = {
      kind: 'TESTIMONIAL',
      details: { exam: 'মাধ্যমিক স্কুল সার্টিফিকেট', year: 2026 },
    };
    expect((await ask(child, again).expect(409)).body.code).toBe('TESTIMONIAL_EXISTS');

    // A TC for a student who has one: refused (TC_EXISTS).
    const tcTemplate = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'tc-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    const pending = (await ask(sibling, tcRequest).expect(201)).body as DocumentRequestView;
    await office(`/${pending.id}/approve`).post().expect(200);
    await http(h)
      .post('/documents/tc')
      .set(bearer(owner))
      .send({
        studentId: sibling,
        templateId: tcTemplate.id,
        leaving: { status: 'TRANSFERRED', leftOn: testToday(h), reason: 'বাবার বদলি' },
        conduct: 'সন্তোষজনক',
        lastClass: 'দশম শ্রেণি',
        expectedBalancePaisa: null,
      })
      .expect(201);
    expect((await mine(sibling))[0]).toMatchObject({ id: pending.id, status: 'ISSUED' });
    expect((await ask(sibling, tcRequest).expect(409)).body.code).toBe('TC_EXISTS');

    // Every step audited, the details included.
    const audit = await withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'document_request', entityId: pending.id },
        orderBy: { createdAt: 'asc' },
        select: { action: true, newValues: true },
      }),
    );
    expect(audit.map((a) => [a.action, (a.newValues as { status: string }).status])).toEqual([
      ['CREATE', 'REQUESTED'],
      ['UPDATE', 'APPROVED'],
      ['UPDATE', 'ISSUED'],
    ]);
  });
});
