import { randomBytes } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  encodeVerifyCode,
  groupVerifyCode,
  type DocumentTemplateDetail,
  type FeeStudentHit,
  type IssuedDocumentPrint,
} from '@jantrik/shared';
import { feesSchool, type FeesSchool } from './support/fees.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

// Workload item 1 (13 Dec 2026): the fee counter scans the QR on a student's ID card (a camera or
// a USB scanner, which types the verification URL) and opens that student's ledger.
// GET /fees/students/by-card answers the counter's student, only for this institute's live ID
// cards and only to the counter's roles.

describe('fee counter: scan an ID card', () => {
  let h: Harness;
  let s: FeesSchool;
  let other: FeesSchool;
  /** students[0]'s live card: its verification URL and its code. */
  let url: string;
  let code: string;

  const scan = (token: string, text: string) =>
    http(h)
      .get(`/fees/students/by-card?code=${encodeURIComponent(text)}`)
      .set(bearer(token));

  /** Prints a student's live ID card and returns its verification URL. */
  async function print(school: FeesSchool, studentId: string): Promise<string> {
    const card = await withTenant(h.prisma, school.tenantId, (tx) =>
      tx.issuedDocument.findFirstOrThrow({
        where: { studentId, kind: 'ID_CARD', revokedAt: null },
        select: { id: true },
      }),
    );
    const printed = (
      await http(h)
        .post(`/documents/issued/${card.id}/print`)
        .set(bearer(school.tokens.owner))
        .expect(200)
    ).body as IssuedDocumentPrint;
    return printed.verifyUrl;
  }

  async function issueCard(school: FeesSchool, studentId: string): Promise<string> {
    const template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(school.tokens.owner))
        .send({ presetKey: 'id-card-landscape-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    await http(h)
      .post('/documents/id-cards/issue')
      .set(bearer(school.tokens.owner))
      .send({ templateId: template.id, studentIds: [studentId] })
      .expect(200);
    return print(school, studentId);
  }

  beforeAll(async () => {
    h = await createHarness();
    s = await feesSchool(h);
    other = await feesSchool(h);
    url = await issueCard(s, s.students[0]!.id);
    code = url.split('/v/')[1]!;
  });

  afterAll(() => h.close());

  it('the URL a scanner types, the bare code and the printed groups all open the student', async () => {
    for (const text of [
      url,
      `${url}\n`,
      `${url}?x=1`,
      code,
      code.toLowerCase(),
      groupVerifyCode(code),
    ]) {
      const res = await scan(s.tokens.accountant, text).expect(200);
      const hit = res.body as FeeStudentHit;
      expect(hit.id).toBe(s.students[0]!.id);
      expect(hit.studentCode).toBe(s.students[0]!.code);
    }
  });

  it('the counter roles only: owner and admin too, a teacher or guardian is refused', async () => {
    await scan(s.tokens.owner, url).expect(200);
    await scan(s.tokens.admin, url).expect(200);
    await scan(s.tokens.teacher, url).expect(403);
    await scan(s.tokens.guardian, url).expect(403);
  });

  it('unknown codes, junk and another institute’s card are all 404 CARD_NOT_FOUND', async () => {
    const unknown = encodeVerifyCode(new Uint8Array(randomBytes(16)));
    for (const text of [unknown, `https://x.test/v/${unknown}`, 'Rahim', '01712345678']) {
      const res = await scan(s.tokens.accountant, text).expect(404);
      expect(res.body.code).toBe('CARD_NOT_FOUND');
    }
    // The same card at another institute's counter names nothing there (RLS and the tenant).
    const res = await scan(other.tokens.owner, url).expect(404);
    expect(res.body.code).toBe('CARD_NOT_FOUND');
    expect(res.text).not.toContain(s.students[0]!.id);
  });

  it('only ID cards count: a testimonial’s QR is 404, as is a deleted student’s card', async () => {
    const template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(s.tokens.owner))
        .send({ presetKey: 'testimonial-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    const paper = (
      await http(h)
        .post('/documents/testimonials')
        .set(bearer(s.tokens.owner))
        .send({
          studentId: s.students[1]!.id,
          templateId: template.id,
          board: {
            exam: 'SSC',
            board: 'Dhaka',
            roll: '123456',
            registrationNo: '1234567890',
            session: '2024-2025',
            year: 2026,
            gpa: '5.00',
          },
          conduct: 'Good',
        })
        .expect(201)
    ).body as IssuedDocumentPrint;
    let res = await scan(s.tokens.accountant, paper.verifyUrl).expect(404);
    expect(res.body.code).toBe('CARD_NOT_FOUND');

    const cardUrl = await issueCard(s, s.students[2]!.id);
    await scan(s.tokens.accountant, cardUrl).expect(200);
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.update({ where: { id: s.students[2]!.id }, data: { deletedAt: new Date() } }),
    );
    res = await scan(s.tokens.accountant, cardUrl).expect(404);
    expect(res.body.code).toBe('CARD_NOT_FOUND');
  });

  it('an empty or over-long code is a 400', async () => {
    await scan(s.tokens.accountant, '').expect(400);
    await scan(s.tokens.accountant, 'x'.repeat(257)).expect(400);
  });

  it('a reissued card: the old one is 409 CARD_REVOKED, the new one opens the student', async () => {
    const old = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.issuedDocument.findFirstOrThrow({
        where: { studentId: s.students[0]!.id, kind: 'ID_CARD', revokedAt: null },
        select: { id: true },
      }),
    );
    await http(h)
      .post(`/documents/issued/${old.id}/reissue`)
      .set(bearer(s.tokens.owner))
      .send({ reason: 'LOST' })
      .expect(200);
    const res = await scan(s.tokens.accountant, url).expect(409);
    expect(res.body.code).toBe('CARD_REVOKED');
    const fresh = await print(s, s.students[0]!.id);
    expect(fresh).not.toBe(url);
    expect(((await scan(s.tokens.accountant, fresh).expect(200)).body as FeeStudentHit).id).toBe(
      s.students[0]!.id,
    );
  });
});
