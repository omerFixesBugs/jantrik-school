import { randomBytes, randomUUID } from 'node:crypto';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  encodeVerifyCode,
  groupVerifyCode,
  type DocumentTemplateDetail,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
  type PublicVerification,
} from '@jantrik/shared';
import { vi } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ownerClient } from './support/platform.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  testToday,
  type Harness,
} from './support/harness.js';

// Sprint 1 P9a (docs/plans/sprint-1-p9-documents-register.md, Task 6; review focus 1):
// GET /public/verify/:code answers exactly the S32 fields; malformed and unknown codes answer
// byte for byte alike; the address limits come before any database call and nothing is shared
// between addresses; a found document never spends the not-found budget. And since 6 Dec 2026: a
// read-only institute's papers answer as before, and a deleted institute's never "revoked" (the
// owner's request); they answer only that it left and its registered name, a found code with no
// not-found budget spent (proposed, decisions-pending VX-b).

const S32_KEYS = ['classAtIssue', 'institute', 'issuedOn', 'kind', 'serial', 'status', 'student'];

describe('public document verification', () => {
  let h: Harness;
  let owner: string;
  let tenantId: string;
  let studentId: string;
  /** A live card's code (text). */
  let code: string;
  let serial: string;

  const verify = (c: string, ip: string) =>
    http(h)
      .get(`/public/verify/${encodeURIComponent(c)}`)
      .set('X-Forwarded-For', ip);

  /** 26 valid characters that no document has. */
  const unknown = () => encodeVerifyCode(new Uint8Array(randomBytes(16)));
  const group = () => randomBytes(2).toString('hex');

  beforeAll(async () => {
    h = await createHarness();
    const t = await createTenant(h);
    tenantId = t.id;
    owner = (await otpLogin(h, (await addMember(h, t.id, { roles: ['OWNER'] })).phone)).accessToken;
    studentId = await withTenant(h.prisma, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const sec = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: classLevel.id, name: 'ক' },
      });
      const s = await tx.student.create({
        data: {
          tenantId: t.id,
          studentCode: `S-${randomUUID().slice(0, 8)}`,
          nameBn: 'রাফি আহমেদ',
          nameEn: 'Rafi Ahmed',
          dateOfBirth: new Date('2014-03-09'),
        },
      });
      await tx.enrolment.create({
        data: {
          tenantId: t.id,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId: classLevel.id,
          sectionId: sec.id,
          roll: 7,
        },
      });
      return s.id;
    });
    const template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'id-card-landscape-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    await http(h)
      .post('/documents/id-cards/issue')
      .set(bearer(owner))
      .send({ templateId: template.id, studentIds: [studentId] })
      .expect(200);
    const card = (
      (await http(h).get('/documents/issued').set(bearer(owner)).expect(200))
        .body as IssuedDocumentPage
    ).items[0]!;
    serial = card.serial;
    const print = (
      await http(h).post(`/documents/issued/${card.id}/print`).set(bearer(owner)).expect(200)
    ).body as IssuedDocumentPrint;
    code = print.verifyUrl.split('/v/')[1]!;
  });

  afterAll(() => h.close());

  it('a valid code: exactly the S32 fields, the serial formatted, never cached', async () => {
    // The institute names itself after a famous school in its own profile: not shown (P9-G).
    await http(h)
      .put('/institute/profile')
      .set(bearer(owner))
      .send({
        nameBn: 'ঢাকা রেসিডেনসিয়াল মডেল কলেজ',
        nameEn: 'Dhaka Residential Model College',
        shortName: null,
        eiin: '108257',
        addressBn: null,
        addressEn: null,
        phone: null,
        email: null,
        website: null,
        headTitleBn: null,
        headTitleEn: null,
        headNameBn: null,
        headNameEn: null,
        establishedYear: null,
      })
      .expect(200);
    const res = await verify(code, randomIp()).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.body as PublicVerification;
    expect(Object.keys(body).sort()).toEqual(S32_KEYS);
    expect(body).toEqual({
      // The registered name (tenants.name), never the profile's (P9-G).
      institute: { name: 'Test Institute' },
      kind: 'ID_CARD',
      serial,
      student: { nameBn: 'রাফি আহমেদ', nameEn: 'Rafi Ahmed' },
      classAtIssue: { bn: expect.stringContaining(', ক'), en: expect.stringContaining(', ক') },
      issuedOn: testToday(h),
      status: 'VALID',
    });
    expect(JSON.stringify(body)).not.toMatch(
      /2014-03-09|photo|\+880|studentId|tenant|Residential|108257/i,
    );
  });

  it('typed in lower case, in groups and with dashes: found', async () => {
    const typed = groupVerifyCode(code).toLowerCase().replace(/ /g, '-');
    await verify(typed, randomIp()).expect(200);
    await verify(groupVerifyCode(code), randomIp()).expect(200);
  });

  it('malformed and unknown codes: byte-identical 404 answers with the same headers', async () => {
    const ip = randomIp();
    const answers = await Promise.all(
      ['abc', unknown(), `${code}X`, '*'.repeat(26), 'U'.repeat(26), serial].map((c) =>
        verify(c, ip),
      ),
    );
    for (const r of answers) {
      expect(r.status).toBe(404);
      expect(r.text).toBe(answers[0]!.text);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['content-type']).toBe(answers[0]!.headers['content-type']);
    }
    expect(answers[0]!.body).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('a revoked card: REVOKED, and the reason is not shown', async () => {
    const s = await withTenant(h.prisma, tenantId, (tx) =>
      tx.issuedDocument.findFirstOrThrow({ where: { studentId }, select: { id: true } }),
    );
    // A second card for the revocation, so the first stays valid for the other tests.
    const other = await http(h)
      .post(`/documents/issued/${s.id}/reissue`)
      .set(bearer(owner))
      .send({ reason: 'LOST', note: 'secret note' })
      .expect(200);
    const res = await verify(code, randomIp()).expect(200);
    expect(res.body.status).toBe('REVOKED');
    expect(res.text).not.toMatch(/LOST|secret note/);
    const fresh = (
      await http(h).post(`/documents/issued/${other.body.id}/print`).set(bearer(owner)).expect(200)
    ).body as IssuedDocumentPrint;
    code = fresh.verifyUrl.split('/v/')[1]!;
    serial = fresh.serial;
    expect((await verify(code, randomIp()).expect(200)).body.status).toBe('VALID');
  });

  it('a broken percent escape answers as an unknown code: the same 404, no-store, counted as a miss (review of #56, 4)', async () => {
    const ip = randomIp();
    const known = await verify(unknown(), ip).expect(404);
    for (const path of [
      `/public/verify/${code}%`,
      '/public/verify/%E0%A4%A',
      '/public/verify/%zz',
    ]) {
      const res = await http(h).get(path).set('X-Forwarded-For', ip);
      expect(res.status, path).toBe(404);
      expect(res.text, path).toBe(known.text);
      expect(res.text).not.toContain(code);
      expect(res.headers['cache-control'], path).toBe('no-store');
    }
    expect(Number(await h.redis.get(`rl:verify-miss:${ip}`))).toBe(4);
  });

  it("the API's own per-address limit answers with no-store too (review of #56, 5)", async () => {
    const ip = randomIp();
    await h.redis.set(`rl:req-ip:${ip}`, 1_000_000, 'EX', 60);
    const res = await verify(code, ip).expect(429);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  describe('limits (decision P9-Q)', () => {
    it('the 31st request in a minute from one address: 429 with Retry-After; another address is not affected', async () => {
      const ip = randomIp();
      for (let i = 0; i < 30; i++) await verify(code, ip).expect(200);
      const refused = await verify(code, ip).expect(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(refused.headers['cache-control']).toBe('no-store');
      await verify(code, randomIp()).expect(200);
    });

    it('two IPv6 addresses in one /64 share a budget; another /64 does not', async () => {
      const net = `2001:db8:${group()}:${group()}`;
      for (let i = 0; i < 30; i++) await verify(code, `${net}::${(i % 2) + 1}`).expect(200);
      await verify(code, `${net}::99`).expect(429);
      await verify(code, `2001:db8:${group()}:${group()}::1`).expect(200);
    });

    it('two IPv4-mapped IPv6 addresses are two IPv4 addresses, never one bucket (review of #56, 1)', async () => {
      const [x, y] = randomBytes(2);
      const a = `198.51.100.${(x! % 250) + 1}`;
      const b = `203.0.113.${(y! % 250) + 1}`;
      for (let i = 0; i < 50; i++) {
        if (i % 25 === 0) {
          await h.redis.del(`rl:verify-min:${a}`, 'rl:verify-min:0:0:0:0::/64');
        }
        await verify('bad', `::ffff:${a}`).expect(404);
      }
      // The other address still gets its own answers: a miss is a 404, not the first one's 429.
      await verify(unknown(), `::ffff:${b}`).expect(404);
      // And the first is counted as itself, the same as without the mapping.
      expect(Number(await h.redis.get(`rl:verify-miss:${a}`))).toBe(50);
      await verify(unknown(), a).expect(429);
    });

    it('50 misses from one address: later misses and malformed codes 429 for the hour, a valid code still answers (review of #56, 3)', async () => {
      const ip = randomIp();
      // Found documents never count as misses.
      for (let i = 0; i < 5; i++) await verify(code, ip).expect(200);
      for (let i = 0; i < 25; i++) await verify(unknown(), ip).expect(404);
      // The minute's limit would stop the rest: the next minute's window, as Redis sees it.
      await h.redis.del(`rl:verify-min:${ip}`);
      for (let i = 0; i < 25; i++) await verify('bad', ip).expect(404);
      await h.redis.del(`rl:verify-min:${ip}`);
      // Spent: a guess (unknown or malformed) waits out the hour…
      const refused = await verify(unknown(), ip).expect(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(60);
      expect(refused.headers['cache-control']).toBe('no-store');
      await verify('bad', ip).expect(429);
      // …but a real paper checked from the same address (a school's Wi-Fi, a carrier's NAT) still
      // answers, so nobody sharing the address can lock verification out (P9-Q changed).
      const found = await verify(code, ip).expect(200);
      expect(found.body.serial).toBe(serial);
      expect(Number(await h.redis.get(`rl:verify-miss:${ip}`))).toBe(50);
      await verify(code, randomIp()).expect(200);
    });

    it('no database call before the address limits, and none for a malformed code', async () => {
      const prisma = h.app.get(PrismaService);
      const spy = vi.spyOn(prisma.client, '$transaction');
      try {
        const ip = randomIp();
        await verify('malformed', ip).expect(404);
        expect(spy).not.toHaveBeenCalled();
        for (let i = 0; i < 29; i++) await verify('x', ip).expect(404);
        await verify(code, ip).expect(429);
        expect(spy).not.toHaveBeenCalled();
        await verify(code, randomIp()).expect(200);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('an institute that leaves Jantrik (6 Dec 2026)', () => {
    /** A live ID card of a new institute's active student, issued and printed by its owner. */
    async function issuedCard() {
      const t = await createTenant(h);
      const ownerToken = (await otpLogin(h, (await addMember(h, t.id, { roles: ['OWNER'] })).phone))
        .accessToken;
      const student = await withTenant(h.prisma, t.id, async (tx) => {
        const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
        const s = await tx.student.create({
          data: {
            tenantId: t.id,
            studentCode: `S-${randomUUID().slice(0, 8)}`,
            nameBn: 'রাফি আহমেদ',
            nameEn: 'Rafi Ahmed',
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: t.id,
            studentId: s.id,
            academicYearId: year.id,
            classLevelId: classLevel.id,
          },
        });
        return s.id;
      });
      const template = (
        await http(h)
          .post('/documents/templates')
          .set(bearer(ownerToken))
          .send({ presetKey: 'id-card-landscape-bn' })
          .expect(201)
      ).body as DocumentTemplateDetail;
      await http(h)
        .post('/documents/id-cards/issue')
        .set(bearer(ownerToken))
        .send({ templateId: template.id, studentIds: [student] })
        .expect(200);
      const card = (
        (await http(h).get('/documents/issued').set(bearer(ownerToken)).expect(200))
          .body as IssuedDocumentPage
      ).items[0]!;
      const print = (
        await http(h).post(`/documents/issued/${card.id}/print`).set(bearer(ownerToken)).expect(200)
      ).body as IssuedDocumentPrint;
      return { tenantId: t.id, serial: card.serial, code: print.verifyUrl.split('/v/')[1]! };
    }

    /** As the schema owner: the exit and the purge change these, never the API's login. */
    async function asOwner(tenantId: string, sql: (tx: TenantTx) => Promise<unknown>) {
      const owner = ownerClient();
      try {
        await withTenant(owner, tenantId, sql);
      } finally {
        await owner.$disconnect();
      }
    }
    const setStatus = (tenantId: string, status: 'ARCHIVED' | 'DELETED') =>
      asOwner(tenantId, (tx) => tx.tenant.update({ where: { id: tenantId }, data: { status } }));
    const misses = async (ip: string) => Number((await h.redis.get(`rl:verify-miss:${ip}`)) ?? 0);

    it('read-only (ARCHIVED): 200 VALID with exactly the S32 fields, as before; no miss counted', async () => {
      const paper = await issuedCard();
      const before = (await verify(paper.code, randomIp()).expect(200)).body as PublicVerification;
      await setStatus(paper.tenantId, 'ARCHIVED');
      const ip = randomIp();
      const res = await verify(paper.code, ip).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(Object.keys(res.body as object).sort()).toEqual(S32_KEYS);
      expect(res.body).toEqual(before);
      expect(res.body).toMatchObject({
        institute: { name: 'Test Institute' },
        kind: 'ID_CARD',
        serial: paper.serial,
        status: 'VALID',
      });
      expect(await misses(ip)).toBe(0);
    });

    it('gone (DELETED): 200 with exactly the status and the registered name, no-store, no miss counted, even once the budget is spent', async () => {
      const paper = await issuedCard();
      await setStatus(paper.tenantId, 'ARCHIVED');
      await setStatus(paper.tenantId, 'DELETED');
      const ip = randomIp();
      const res = await verify(paper.code, ip).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({ status: 'INSTITUTE_LEFT', institute: { name: 'Test Institute' } });
      // Nothing of the paper: Jantrik can no longer check it.
      expect(res.text).not.toMatch(new RegExp(`${paper.serial}|ID_CARD|Rafi|রাফি|VALID|REVOKED`));
      expect(await misses(ip)).toBe(0);
      // A found code: answered even when the address has spent its not-found budget.
      await h.redis.set(`rl:verify-miss:${ip}`, 50, 'EX', 3600);
      await verify(unknown(), ip).expect(429);
      await verify(paper.code, ip).expect(200);
      expect(await misses(ip)).toBe(50);
    });

    it('after the purge (the hash kept, the register row deleted): the same answer', async () => {
      const paper = await issuedCard();
      await setStatus(paper.tenantId, 'ARCHIVED');
      // The purge's first step and its delete (X2b), as it will run them.
      await asOwner(paper.tenantId, async (tx) => {
        await tx.$executeRaw`
          INSERT INTO exit_document_codes (code_hash, institute_id)
          SELECT verify_code_hash, tenant_id FROM issued_documents
          WHERE tenant_id = ${paper.tenantId}::uuid`;
        await tx.$executeRaw`DELETE FROM issued_documents WHERE tenant_id = ${paper.tenantId}::uuid`;
      });
      const ip = randomIp();
      // Mid-purge, still read-only: the institute is leaving.
      expect((await verify(paper.code, ip).expect(200)).body).toEqual({
        status: 'INSTITUTE_LEFT',
        institute: { name: 'Test Institute' },
      });
      await setStatus(paper.tenantId, 'DELETED');
      const res = await verify(paper.code, ip).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({ status: 'INSTITUTE_LEFT', institute: { name: 'Test Institute' } });
      expect(await misses(ip)).toBe(0);
    });
  });
});
