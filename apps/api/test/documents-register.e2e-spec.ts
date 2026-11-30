import { createHash, randomUUID } from 'node:crypto';
import { withTenant, type Role } from '@jantrik/db';
import {
  decodeVerifyCode,
  type DocumentTemplateDetail,
  type IdCardIssueResult,
  type IdCardPrintData,
  type IssuedDocumentDetail,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
} from '@jantrik/shared';
import sharp from 'sharp';
import { DocumentCodes } from '../src/documents/document-codes.js';
import { reserveSerials } from '../src/documents/serials.js';
import { FakeClock } from './support/clock.js';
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

// Sprint 1 P9a (docs/plans/sprint-1-p9-documents-register.md, Tasks 3 and 4; review focus 3, 4,
// 5 and 7): issuing with gap-free serials and a snapshot, the register, print again, revoke,
// reissue, the ID cards' issue and their QR in the print data. The code never appears in plain
// text anywhere we keep data.

const DAY = 24 * 3600_000;

interface School {
  tenantId: string;
  owner: string;
  sectionId: string;
  students: string[];
  template: DocumentTemplateDetail;
}

describe('the issued documents register', () => {
  let h: Harness;
  let clock: FakeClock;
  let a: School;
  let b: School;

  const login = async (tenantId: string, roles: Role[]) =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles })).phone)).accessToken;

  async function section(tenantId: string, n: number, name: string, photo = false) {
    return withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const sec = await tx.section.create({
        data: { tenantId, academicYearId: year.id, classLevelId: classLevel.id, name },
      });
      const ids: string[] = [];
      for (let roll = 1; roll <= n; roll++) {
        let photoFileId: string | null = null;
        if (photo && roll === 1) {
          const bytes = await sharp({
            create: { width: 30, height: 40, channels: 3, background: { r: 9, g: 90, b: 60 } },
          })
            .jpeg()
            .toBuffer();
          photoFileId = (
            await tx.storedFile.create({
              data: {
                tenantId,
                kind: 'STUDENT_PHOTO',
                mime: 'image/jpeg',
                bytes,
                sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                width: 30,
                height: 40,
              },
              select: { id: true },
            })
          ).id;
        }
        const s = await tx.student.create({
          data: {
            tenantId,
            studentCode: `S-${randomUUID().slice(0, 8)}`,
            nameBn: `ছাত্র ${roll}`,
            nameEn: `Student ${roll}`,
            dateOfBirth: new Date('2014-03-09'),
            photoFileId,
          },
          select: { id: true },
        });
        await tx.enrolment.create({
          data: {
            tenantId,
            studentId: s.id,
            academicYearId: year.id,
            classLevelId: classLevel.id,
            sectionId: sec.id,
            roll,
          },
        });
        ids.push(s.id);
      }
      return { sectionId: sec.id, students: ids };
    });
  }

  async function school(n: number, photo = false): Promise<School> {
    const t = await createTenant(h);
    const owner = await login(t.id, ['OWNER']);
    const template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(owner))
        .send({ presetKey: 'id-card-landscape-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    return { tenantId: t.id, owner, template, ...(await section(t.id, n, 'A', photo)) };
  }

  const issue = (s: School, studentIds: string[], replace = false) =>
    http(h)
      .post('/documents/id-cards/issue')
      .set(bearer(s.owner))
      .send({ templateId: s.template.id, studentIds, replace });

  const register = async (s: School, query = '') =>
    (await http(h).get(`/documents/issued${query}`).set(bearer(s.owner)).expect(200))
      .body as IssuedDocumentPage;

  const liveCard = async (s: School, studentId: string) =>
    (await register(s, `?studentId=${studentId}&state=VALID`)).items[0]!;

  beforeAll(async () => {
    clock = new FakeClock(`${testToday()}T04:00:00.000Z`);
    h = await createHarness({ clock });
    a = await school(30, true);
    b = await school(2);
  });

  afterAll(() => h.close());

  describe('serials (review focus 4)', () => {
    it('20 issues at once: serials 1 to 20, no gap, no duplicate', async () => {
      const s = await school(20);
      const answers = await Promise.all(s.students.map((id) => issue(s, [id])));
      for (const r of answers) expect(r.status).toBe(200);
      const serials = answers.map((r) => (r.body as IdCardIssueResult).issued[0]!.serial).sort();
      const year = testToday(h).slice(0, 4);
      expect(serials).toEqual(
        Array.from({ length: 20 }, (_, i) => `ID-${year}-${String(i + 1).padStart(4, '0')}`),
      );
    });

    it('a rolled-back reservation gives its numbers back; a new year starts at 1', async () => {
      const s = await school(1);
      class Rollback extends Error {}
      await expect(
        withTenant(h.prisma, s.tenantId, async (tx) => {
          expect(await reserveSerials(tx, s.tenantId, 'TC', 2031, 3)).toBe(1);
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);
      await withTenant(h.prisma, s.tenantId, async (tx) => {
        expect(await reserveSerials(tx, s.tenantId, 'TC', 2031, 1)).toBe(1);
        expect(await reserveSerials(tx, s.tenantId, 'TC', 2031, 100)).toBe(2);
        expect(await reserveSerials(tx, s.tenantId, 'TC', 2031, 1)).toBe(102);
        expect(await reserveSerials(tx, s.tenantId, 'TC', 2032, 1)).toBe(1);
        expect(await reserveSerials(tx, s.tenantId, 'TESTIMONIAL', 2031, 1)).toBe(1);
      });
    });
  });

  describe('ID cards (S31)', () => {
    it('a section of 30: 30 live cards; again: none, 30 already issued; with replace: 30 replaced and 30 new', async () => {
      const first = (await issue(a, a.students).expect(200)).body as IdCardIssueResult;
      expect(first.issued).toHaveLength(30);
      expect(new Set(first.issued.map((i) => i.serial)).size).toBe(30);
      const again = (await issue(a, a.students).expect(200)).body as IdCardIssueResult;
      expect(again).toMatchObject({ issued: [], replaced: [], skipped: [] });
      expect(again.alreadyIssued).toHaveLength(30);
      const s29 = a.students.slice(1, 30);
      const replaced = (await issue(a, s29, true).expect(200)).body as IdCardIssueResult;
      expect(replaced.issued).toHaveLength(29);
      expect(replaced.replaced).toHaveLength(29);
      const old = (await register(a, '?kind=ID_CARD&state=REVOKED')).items;
      expect(old).toHaveLength(29);
      expect(old.every((d) => d.revokeReason === 'REPLACED')).toBe(true);
      const card = await liveCard(a, a.students[1]!);
      const detail = (
        await http(h).get(`/documents/issued/${card.id}`).set(bearer(a.owner)).expect(200)
      ).body as IssuedDocumentDetail;
      expect(detail.reissueOf?.serial).toBe(
        old.find((d) => d.student.id === a.students[1])!.serial,
      );
    });

    it('two issues for one student at once: one live card', async () => {
      const s = await school(1);
      const [x, y] = await Promise.all([issue(s, s.students), issue(s, s.students)]);
      const issued = [x, y].flatMap((r) =>
        r.status === 200 ? (r.body as IdCardIssueResult).issued : [],
      );
      expect(issued).toHaveLength(1);
      expect((await register(s, '?state=VALID')).total).toBe(1);
    });

    it('a leaver gets no card; more than 100 is refused', async () => {
      const s = await school(2);
      await http(h)
        .post(`/students/${s.students[1]}/leave`)
        .set(bearer(s.owner))
        .send({ status: 'TRANSFERRED', leftOn: testToday(h) })
        .expect(200);
      const r = (await issue(s, s.students).expect(200)).body as IdCardIssueResult;
      expect(r.issued.map((i) => i.studentId)).toEqual([s.students[0]]);
      expect(r.skipped).toEqual([{ studentId: s.students[1], why: 'NOT_ACTIVE' }]);
      const many = Array.from({ length: 101 }, () => randomUUID());
      await issue(s, many).expect(422);
    });

    it('print data: issued students carry the snapshot and the QR address and count a print; the others print without', async () => {
      const s = await school(3);
      await issue(s, [s.students[0]!]).expect(200);
      const data = (
        await http(h)
          .post('/documents/id-cards/print-data')
          .set(bearer(s.owner))
          .send({ templateId: s.template.id, sectionId: s.sectionId })
          .expect(200)
      ).body as IdCardPrintData;
      const [one, two] = data.students;
      expect(one!.card).toMatchObject({ serial: expect.stringMatching(/^ID-\d{4}-0001$/) });
      expect(one!.card!.verifyUrl).toMatch(
        /^http:\/\/localhost:3000\/v\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/,
      );
      expect(one!.card!.data.document.serial).toBe(one!.card!.serial);
      expect(two!.card).toBeNull();
      expect(data.elsewhere).toEqual([]);
      expect((await liveCard(s, s.students[0]!)).printCount).toBe(2);
    });

    it("a leaver's card is NOT_VALID (left) in the register; after a return it is VALID again", async () => {
      const s = await school(1);
      await issue(s, s.students).expect(200);
      await http(h)
        .post(`/students/${s.students[0]}/leave`)
        .set(bearer(s.owner))
        .send({ status: 'TRANSFERRED', leftOn: testToday(h) })
        .expect(200);
      const [card] = (await register(s)).items;
      expect(card!.state).toEqual({ state: 'NOT_VALID', why: 'LEFT' });
      expect((await register(s, '?state=NOT_VALID')).total).toBe(1);
      expect((await register(s, '?state=VALID')).total).toBe(0);
      await http(h)
        .post(`/documents/issued/${card!.id}/print`)
        .set(bearer(s.owner))
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DOCUMENT_NOT_VALID'));
      await http(h).post(`/students/${s.students[0]}/return`).set(bearer(s.owner)).expect(200);
      expect((await register(s)).items[0]!.state).toEqual({ state: 'VALID', why: null });
    });
  });

  describe('print again, the snapshot (review focus 3)', () => {
    it('keeps what was issued after the student, the profile and the template change', async () => {
      const id = a.students[0]!;
      const card = await liveCard(a, id);
      await withTenant(h.prisma, a.tenantId, (tx) =>
        tx.student.update({ where: { id }, data: { nameBn: 'নতুন নাম', nameEn: 'New Name' } }),
      );
      await http(h)
        .put('/institute/profile')
        .set(bearer(a.owner))
        .send({
          nameBn: 'অন্য নাম',
          nameEn: 'Another Name',
          shortName: null,
          eiin: null,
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
      const tpl = (
        await http(h).get(`/documents/templates/${a.template.id}`).set(bearer(a.owner)).expect(200)
      ).body as DocumentTemplateDetail;
      await http(h)
        .put(`/documents/templates/${a.template.id}`)
        .set(bearer(a.owner))
        .send({
          expectedVersion: tpl.version,
          name: 'Changed',
          locale: tpl.locale,
          page: tpl.page,
          orientation: tpl.orientation,
          sheet: tpl.sheet,
          front: { ...tpl.front, elements: tpl.front.elements.slice(1) },
          back: tpl.back,
        })
        .expect(200);
      const detail = (
        await http(h).get(`/documents/issued/${card.id}`).set(bearer(a.owner)).expect(200)
      ).body as IssuedDocumentDetail;
      expect(detail.data.student.nameBn).toBe('ছাত্র 1');
      expect(detail.templateVersion).toBe(1);
      expect(detail.nameBn).toBe('ছাত্র 1');
      const print = (
        await http(h).post(`/documents/issued/${card.id}/print`).set(bearer(a.owner)).expect(200)
      ).body as IssuedDocumentPrint;
      expect(print.data.student.nameBn).toBe('ছাত্র 1');
      expect(print.template.version).toBe(1);
      expect(print.template.front).toEqual(a.template.front);
      expect(print.data.document.serial).toBe(card.serial);
      // The section's print now leaves this card out until it is reissued (another version).
      expect(print.duplicate).toBe(false);
    });

    it('counts prints; a print the next day is a duplicate; a changed photo is not printed', async () => {
      const id = a.students[0]!;
      const card = await liveCard(a, id);
      const before = card.printCount;
      const same = (
        await http(h).post(`/documents/issued/${card.id}/print`).set(bearer(a.owner)).expect(200)
      ).body as IssuedDocumentPrint;
      expect(same.printCount).toBe(before + 1);
      expect(same.unchanged.photo).toBe(true);
      // A new photo replaces (and deletes) the old file.
      const bytes = await sharp({
        create: { width: 40, height: 50, channels: 3, background: { r: 200, g: 9, b: 9 } },
      })
        .jpeg()
        .toBuffer();
      await http(h)
        .put(`/students/${id}/photo`)
        .set(bearer(a.owner))
        .attach('file', bytes, { filename: 'p.jpg', contentType: 'image/jpeg' })
        .expect(200);
      clock.advance(DAY);
      try {
        const next = (
          await http(h).post(`/documents/issued/${card.id}/print`).set(bearer(a.owner)).expect(200)
        ).body as IssuedDocumentPrint;
        expect(next.duplicate).toBe(true);
        expect(next.unchanged.photo).toBe(false);
        expect((await liveCard(a, id)).lastPrintedAt).not.toBeNull();
      } finally {
        clock.advance(-DAY);
      }
    });
  });

  describe('revoke and reissue (review focus 7)', () => {
    it('revokes with a reason, audited; again 409; two at once: one 200 and one 409; a revoked print 409', async () => {
      const s = await school(2);
      await issue(s, s.students).expect(200);
      const [x, y] = (await register(s)).items;
      const revoked = (
        await http(h)
          .post(`/documents/issued/${x!.id}/revoke`)
          .set(bearer(s.owner))
          .send({ reason: 'LOST', note: 'হারিয়ে গেছে' })
          .expect(200)
      ).body as IssuedDocumentDetail;
      expect(revoked).toMatchObject({ revokeReason: 'LOST', revokeNote: 'হারিয়ে গেছে' });
      expect(revoked.state.state).toBe('REVOKED');
      const audit = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { entity: 'issued_document', entityId: x!.id } }),
      );
      expect(audit.map((r) => r.action).sort()).toEqual(['CREATE', 'UPDATE']);
      await http(h)
        .post(`/documents/issued/${x!.id}/revoke`)
        .set(bearer(s.owner))
        .send({ reason: 'LOST' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ALREADY_REVOKED'));
      await http(h)
        .post(`/documents/issued/${x!.id}/print`)
        .set(bearer(s.owner))
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DOCUMENT_REVOKED'));
      // REPLACED is for reissues only.
      await http(h)
        .post(`/documents/issued/${y!.id}/revoke`)
        .set(bearer(s.owner))
        .send({ reason: 'REPLACED' })
        .expect(400);
      const both = await Promise.all(
        [0, 1].map(() =>
          http(h)
            .post(`/documents/issued/${y!.id}/revoke`)
            .set(bearer(s.owner))
            .send({ reason: 'DAMAGED' }),
        ),
      );
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('reissue: the old revoked with its reason, a new serial and code, the chain; two at once give one new row', async () => {
      const s = await school(1);
      await issue(s, s.students).expect(200);
      const old = (await register(s)).items[0]!;
      const answers = await Promise.all(
        [0, 1].map(() =>
          http(h)
            .post(`/documents/issued/${old.id}/reissue`)
            .set(bearer(s.owner))
            .send({ reason: 'DAMAGED' }),
        ),
      );
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      const fresh = answers.find((r) => r.status === 200)!.body as IssuedDocumentDetail;
      expect(fresh.serial).not.toBe(old.serial);
      expect(fresh.reissueOf).toEqual({ id: old.id, serial: old.serial });
      const oldNow = (
        await http(h).get(`/documents/issued/${old.id}`).set(bearer(s.owner)).expect(200)
      ).body as IssuedDocumentDetail;
      expect(oldNow).toMatchObject({ revokeReason: 'DAMAGED', reissuedAs: { id: fresh.id } });
      const p1 = (
        await http(h).post(`/documents/issued/${fresh.id}/print`).set(bearer(s.owner)).expect(200)
      ).body as IssuedDocumentPrint;
      expect((await register(s)).total).toBe(2);
      expect(p1.verifyUrl).toMatch(/\/v\//);
    });

    it('a reprint after the code key changed: 409 CODE_KEY_CHANGED (a second instance)', async () => {
      const card = await liveCard(a, a.students[2]!);
      const other = await createHarness({
        documentCodeKey: 'another-document-code-key-0123456789',
      });
      try {
        await http(other)
          .post(`/documents/issued/${card.id}/print`)
          .set(bearer(a.owner))
          .expect(409)
          .expect((r) => expect(r.body.code).toBe('CODE_KEY_CHANGED'));
      } finally {
        await other.close();
      }
    });
  });

  describe('the register', () => {
    it('filters by kind, year and state and finds a serial, a name or a code', async () => {
      const year = testToday(h).slice(0, 4);
      const all = await register(a, `?kind=ID_CARD&year=${year}`);
      expect(all.total).toBe(59);
      expect(all.items).toHaveLength(50);
      expect((await register(a, `?kind=ID_CARD&year=${year}&page=2`)).items).toHaveLength(9);
      const one = all.items[3]!;
      expect((await register(a, `?q=${one.serial.toLowerCase()}`)).items.map((d) => d.id)).toEqual([
        one.id,
      ]);
      expect((await register(a, `?q=${encodeURIComponent('ছাত্র 1')}`)).total).toBeGreaterThan(0);
      expect(
        (await register(a, `?q=${one.student.code}`)).items.every(
          (d) => d.student.id === one.student.id,
        ),
      ).toBe(true);
      expect((await register(a, '?kind=TC')).total).toBe(0);
    });

    it("B's document is 404 to A; a teacher gets 403", async () => {
      await issue(b, b.students).expect(200);
      const bCard = (await register(b)).items[0]!;
      await http(h).get(`/documents/issued/${bCard.id}`).set(bearer(a.owner)).expect(404);
      await http(h).post(`/documents/issued/${bCard.id}/print`).set(bearer(a.owner)).expect(404);
      await http(h)
        .post(`/documents/issued/${bCard.id}/revoke`)
        .set(bearer(a.owner))
        .send({ reason: 'LOST' })
        .expect(404);
      const teacher = await login(a.tenantId, ['TEACHER']);
      await http(h).get('/documents/issued').set(bearer(teacher)).expect(403);
      await http(h)
        .post('/documents/id-cards/issue')
        .set(bearer(teacher))
        .send({ templateId: a.template.id, studentIds: a.students.slice(0, 1) })
        .expect(403);
    });
  });

  describe('the code never in plain text (review focus 5)', () => {
    it('is in no column of any table, no audit row, no log line and no Redis key or value', async () => {
      const s = await school(1);
      const lines: string[] = [];
      const out = process.stdout.write.bind(process.stdout);
      const err = process.stderr.write.bind(process.stderr);
      process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
        lines.push(String(chunk));
        return out(chunk as string, ...(rest as []));
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
        lines.push(String(chunk));
        return err(chunk as string, ...(rest as []));
      }) as typeof process.stderr.write;
      let url: string;
      try {
        await issue(s, s.students).expect(200);
        const card = (await register(s)).items[0]!;
        url = (
          (
            await http(h)
              .post(`/documents/issued/${card.id}/print`)
              .set(bearer(s.owner))
              .expect(200)
          ).body as IssuedDocumentPrint
        ).verifyUrl;
        await http(h)
          .get(`/public/verify/${url.split('/v/')[1]}`)
          .set('X-Forwarded-For', randomIp())
          .expect(200);
      } finally {
        process.stdout.write = out;
        process.stderr.write = err;
      }
      const text = url.split('/v/')[1]!;
      const hex = Buffer.from(decodeVerifyCode(text)!).toString('hex');
      const needles = [text, text.toLowerCase(), hex];
      expect(lines.join('\n')).not.toMatch(new RegExp(needles.join('|'), 'i'));
      // Every text, jsonb and bytea column of every table, in this institute's context.
      const columns = await h.prisma.$queryRaw<{ t: string; c: string }[]>`
        SELECT c.relname AS t, a.attname AS c
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'jsonb'::regtype,
                             'bytea'::regtype, 'bpchar'::regtype)
          AND has_column_privilege('jantrik_app', c.oid, a.attname, 'SELECT')`;
      expect(columns.length).toBeGreaterThan(100);
      const found = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const hits: string[] = [];
        for (const { t, c } of columns) {
          const [r] = await tx.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT count(*) AS n FROM public."${t}" WHERE "${c}"::text ILIKE ANY ($1::text[])`,
            needles.map((n) => `%${n}%`),
          );
          if (r!.n > 0n) hits.push(`${t}.${c}`);
        }
        return hits;
      });
      expect(found).toEqual([]);
      // Redis: every key, and every string, hash and list value (jobs live in hashes).
      const redisHits: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await h.redis.scan(cursor, 'COUNT', 500);
        cursor = next;
        for (const key of keys) {
          const type = await h.redis.type(key);
          const values =
            type === 'string'
              ? [await h.redis.get(key)]
              : type === 'hash'
                ? Object.values(await h.redis.hgetall(key))
                : type === 'list'
                  ? await h.redis.lrange(key, 0, -1)
                  : [];
          if (
            [key, ...values].some((v) =>
              needles.some((n) => v?.toLowerCase().includes(n.toLowerCase())),
            )
          ) {
            redisHits.push(key);
          }
        }
      } while (cursor !== '0');
      expect(redisHits).toEqual([]);
      // The hash stored is SHA-256 of the code's bytes.
      const [row] = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.issuedDocument.findMany({ select: { verifyCodeHash: true } }),
      );
      expect(Buffer.from(row!.verifyCodeHash)).toEqual(
        DocumentCodes.hashOf(decodeVerifyCode(text)!),
      );
    });
  });
});
