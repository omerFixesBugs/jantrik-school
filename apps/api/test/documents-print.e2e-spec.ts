import { createHash, randomUUID } from 'node:crypto';
import { provisionTenant, withTenant, type Role } from '@jantrik/db';
import {
  PHOTO_REQUEST_LIMIT,
  type DocumentData,
  type DocumentTemplateDetail,
  type IdCardPrintData,
} from '@jantrik/shared';
import sharp from 'sharp';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  testYear,
  yearRange,
  type Harness,
} from './support/harness.js';

// Sprint 1 P8 (Task 6, review focus 2 and 4): document data per student with only the fields the
// kind may show, ID card print data for up to 100 students, and their photos 20 a request in one
// multipart answer. Other institutes' ids are absent, never their data.

interface Fixture {
  tenantId: string;
  owner: string;
  sectionId: string;
  /** By roll, 1…n. */
  students: { id: string; photoFileId: string | null }[];
}

describe('document print data and photos', () => {
  let h: Harness;
  let a: Fixture;
  let b: Fixture;
  let template: DocumentTemplateDetail;

  const login = async (tenantId: string, roles: Role[]) =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles })).phone)).accessToken;

  /** A section of `n` students, rolls given in a shuffled order; every third one with a photo. */
  async function section(tenantId: string, n: number, name: string) {
    return withTenant(h.prisma, tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const sec = await tx.section.create({
        data: { tenantId, academicYearId: year.id, classLevelId: classLevel.id, name },
      });
      const rolls = Array.from({ length: n }, (_, i) => i + 1).sort(
        (x, y) => ((x * 7919) % 101) - ((y * 7919) % 101),
      );
      const out: { roll: number; id: string; photoFileId: string | null }[] = [];
      for (const roll of rolls) {
        let photoFileId: string | null = null;
        if (roll % 3 === 1) {
          const bytes = await sharp({
            create: { width: 30, height: 40, channels: 3, background: { r: roll, g: 90, b: 60 } },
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
            fatherNameBn: 'বাবা',
            dateOfBirth: new Date('2014-03-09'),
            bloodGroup: 'B_POSITIVE',
            gender: 'MALE',
            birthRegistrationNo: `2014${String(roll).padStart(5, '0')}${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
            presentAddress: 'ঢাকা',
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
        const g = await tx.guardian.create({
          data: { tenantId, nameEn: 'Parent', phone: randomPhone() },
        });
        await tx.studentGuardian.create({
          data: {
            tenantId,
            studentId: s.id,
            guardianId: g.id,
            relation: 'FATHER',
            isPrimary: true,
          },
        });
        out.push({ roll, id: s.id, photoFileId });
      }
      out.sort((x, y) => x.roll - y.roll);
      return {
        sectionId: sec.id,
        students: out.map(({ id, photoFileId }) => ({ id, photoFileId })),
      };
    });
  }

  const printData = (token: string, body: object) =>
    http(h).post('/documents/id-cards/print-data').set(bearer(token)).send(body);

  /** POST /documents/photos, read as the browser reads it (Response.formData()). */
  function photos(token: string, studentIds: string[]) {
    return http(h)
      .post('/documents/photos')
      .set(bearer(token))
      .send({ studentIds })
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
  }

  beforeAll(async () => {
    h = await createHarness();
    const ta = await createTenant(h, { modules: ['EXAMS'] });
    a = {
      tenantId: ta.id,
      owner: await login(ta.id, ['OWNER']),
      ...(await section(ta.id, 30, 'A')),
    };
    const tb = await createTenant(h);
    b = {
      tenantId: tb.id,
      owner: await login(tb.id, ['OWNER']),
      ...(await section(tb.id, 2, 'B')),
    };
    template = (
      await http(h)
        .post('/documents/templates')
        .set(bearer(a.owner))
        .send({ presetKey: 'id-card-landscape-bn' })
        .expect(201)
    ).body as DocumentTemplateDetail;
    await http(h)
      .put('/institute/profile')
      .set(bearer(a.owner))
      .send({
        nameBn: 'শাপলা উচ্চ বিদ্যালয়',
        nameEn: 'Shapla High School',
        shortName: null,
        eiin: '123456',
        addressBn: 'ঢাকা',
        addressEn: 'Dhaka',
        phone: '+8801711223344',
        email: null,
        website: null,
        headTitleBn: 'প্রধান শিক্ষক',
        headTitleEn: 'Headmaster',
        headNameBn: null,
        headNameEn: null,
        establishedYear: 1965,
      })
      .expect(200);
  });

  afterAll(() => h.close());

  describe('preview data', () => {
    it("one student's values: names, class, roll, labels, the profile, the guardian, the photo", async () => {
      const s = a.students[0]!; // roll 1, with a photo
      const res = await http(h)
        .get(`/documents/preview-data?kind=ID_CARD&studentId=${s.id}`)
        .set(bearer(a.owner))
        .expect(200);
      const d = res.body as DocumentData;
      expect(d.student).toMatchObject({ id: s.id, nameBn: 'ছাত্র 1', nameEn: 'Student 1' });
      expect(d.student.dateOfBirth).toBe('2014-03-09');
      expect(d.student.bloodGroup).toBe('B_POSITIVE');
      expect(d.enrolment).toMatchObject({ section: 'A', roll: 1, year: String(testYear(h)) });
      expect(d.labels.roll).toEqual({ bn: 'রোল', en: 'Roll' });
      expect(d.institute).toMatchObject({ nameBn: 'শাপলা উচ্চ বিদ্যালয়', eiin: '123456' });
      expect(d.guardian?.phone).toMatch(/^\+8801/);
      const stored = await withTenant(h.prisma, a.tenantId, (tx) =>
        tx.storedFile.findUniqueOrThrow({
          where: { id: s.photoFileId! },
          select: { sha256: true },
        }),
      );
      expect(d.images.photo).toEqual({ fileId: s.photoFileId, sha256: stored.sha256 });
      expect(d.document.validUntil).toBe(`${testYear(h)}-12-31`);
    });

    it('an ID card never gets the birth registration number or the addresses (P8-M)', async () => {
      const s = a.students[1]!;
      const card = (
        await http(h)
          .get(`/documents/preview-data?kind=ID_CARD&studentId=${s.id}`)
          .set(bearer(a.owner))
          .expect(200)
      ).body as DocumentData;
      expect(card.student).toMatchObject({
        birthRegistrationNo: null,
        presentAddress: null,
        gender: null,
        religion: null,
      });
      const tc = (
        await http(h)
          .get(`/documents/preview-data?kind=TC&studentId=${s.id}`)
          .set(bearer(a.owner))
          .expect(200)
      ).body as DocumentData;
      expect(tc.student.birthRegistrationNo).toMatch(/^\d{17}$/);
      expect(tc.student.presentAddress).toBe('ঢাকা');
      expect(tc.guardian).toBeNull();
    });

    it("a coaching centre's labels: Course and ID", async () => {
      const c = await provisionTenant(h.prisma, {
        slug: `c-${randomUUID().slice(0, 8)}`,
        name: 'আলো কোচিং',
        instituteTypeKey: 'COACHING',
        status: 'ACTIVE',
        modules: ['DOCUMENTS'],
        academicYear: yearRange(testYear(h)),
      });
      const owner = await login(c.id, ['OWNER']);
      const { students } = await section(c.id, 1, 'Batch 1');
      const d = (
        await http(h)
          .get(`/documents/preview-data?kind=ID_CARD&studentId=${students[0]!.id}`)
          .set(bearer(owner))
          .expect(200)
      ).body as DocumentData;
      expect(d.labels.class_level).toEqual({ bn: 'কোর্স', en: 'Course' });
      expect(d.labels.roll).toEqual({ bn: 'আইডি', en: 'ID' });
      // No profile saved: the registered name stands in.
      expect(d.institute.nameBn).toBe('আলো কোচিং');
    });

    it('without an enrolment this year: enrolment null; deactivated: 404', async () => {
      const [loose, gone] = await withTenant(h.prisma, a.tenantId, async (tx) => [
        await tx.student.create({
          data: { tenantId: a.tenantId, studentCode: `L-${randomUUID().slice(0, 6)}`, nameEn: 'L' },
          select: { id: true },
        }),
        await tx.student.create({
          data: {
            tenantId: a.tenantId,
            studentCode: `D-${randomUUID().slice(0, 6)}`,
            nameEn: 'D',
            deletedAt: new Date(),
          },
          select: { id: true },
        }),
      ]);
      const res = await http(h)
        .get(`/documents/preview-data?kind=ID_CARD&studentId=${loose.id}`)
        .set(bearer(a.owner))
        .expect(200);
      expect(res.body.enrolment).toBeNull();
      await http(h)
        .get(`/documents/preview-data?kind=ID_CARD&studentId=${gone.id}`)
        .set(bearer(a.owner))
        .expect(404);
      await http(h)
        .get(`/documents/preview-data?kind=ID_CARD&studentId=${b.students[0]!.id}`)
        .set(bearer(a.owner))
        .expect(404);
    });
  });

  describe('ID card print data', () => {
    it('a section of 30: 30 entries in roll order, the template at its version', async () => {
      const res = await printData(a.owner, {
        templateId: template.id,
        sectionId: a.sectionId,
      }).expect(200);
      const data = res.body as IdCardPrintData;
      expect(data.students.map((p) => p.student.id)).toEqual(a.students.map((s) => s.id));
      expect(data.students.map((p) => p.enrolment?.roll)).toEqual(
        Array.from({ length: 30 }, (_, i) => i + 1),
      );
      expect(data).toMatchObject({ total: 30, part: 1, parts: 1 });
      expect(data.template).toMatchObject({ id: template.id, version: 1, kind: 'ID_CARD' });
      expect(data.common.institute.nameEn).toBe('Shapla High School');
      // Only what a card may show.
      expect(data.students.every((p) => p.student.birthRegistrationNo === null)).toBe(true);
      expect(data.students[0]!.photo?.fileId).toBe(a.students[0]!.photoFileId);
      expect(data.students[1]!.photo).toBeNull();
    });

    it('chosen students in the order given; more than 100 is 422 TOO_MANY with the count', async () => {
      const ids = [a.students[4]!.id, a.students[2]!.id];
      const res = await printData(a.owner, { templateId: template.id, studentIds: ids }).expect(
        200,
      );
      expect((res.body as IdCardPrintData).students.map((p) => p.student.id)).toEqual(ids);
      const many = Array.from({ length: 101 }, () => randomUUID());
      const tooMany = await printData(a.owner, {
        templateId: template.id,
        studentIds: many,
      }).expect(422);
      expect(tooMany.body).toMatchObject({ code: 'TOO_MANY', count: 101, max: 100 });
    });

    it("another institute's section is 404; its students are absent", async () => {
      await printData(a.owner, { templateId: template.id, sectionId: b.sectionId }).expect(404);
      const res = await printData(a.owner, {
        templateId: template.id,
        studentIds: [b.students[0]!.id, a.students[0]!.id],
      }).expect(200);
      expect((res.body as IdCardPrintData).students.map((p) => p.student.id)).toEqual([
        a.students[0]!.id,
      ]);
      // Nor can B print with A's template.
      await printData(b.owner, { templateId: template.id, sectionId: b.sectionId }).expect(404);
    });

    // Review round 1 of #41: chosen students who left got an ID card; a section's print already
    // leaves them out.
    it('chosen students who are not active get no ID card: 422 NOT_ACTIVE with their ids', async () => {
      const [left, graduated] = await withTenant(h.prisma, a.tenantId, async (tx) => {
        const make = (status: 'TRANSFERRED' | 'GRADUATED') =>
          tx.student.create({
            data: {
              tenantId: a.tenantId,
              studentCode: `X-${randomUUID().slice(0, 8)}`,
              nameEn: status,
              status,
              leftOn: new Date(`${testYear(h)}-06-30`),
            },
            select: { id: true },
          });
        return [(await make('TRANSFERRED')).id, (await make('GRADUATED')).id];
      });
      const res = await printData(a.owner, {
        templateId: template.id,
        studentIds: [a.students[0]!.id, left, graduated],
      }).expect(422);
      expect(res.body).toMatchObject({ code: 'NOT_ACTIVE' });
      expect([...(res.body.studentIds as string[])].sort()).toEqual([left, graduated].sort());
      // Active students alone still print; other kinds keep leavers (a TC is for one).
      await printData(a.owner, { templateId: template.id, studentIds: [a.students[0]!.id] }).expect(
        200,
      );
      await http(h)
        .get(`/documents/preview-data?kind=TC&studentId=${left}`)
        .set(bearer(a.owner))
        .expect(200);
    });

    it('an admit card template is 422 KIND_MISMATCH', async () => {
      const admit = await http(h)
        .post('/documents/templates')
        .set(bearer(a.owner))
        .send({ presetKey: 'admit-card-bn' })
        .expect(201);
      const res = await printData(a.owner, {
        templateId: admit.body.id,
        sectionId: a.sectionId,
      }).expect(422);
      expect(res.body.code).toBe('KIND_MISMATCH');
    });

    it('a class of 100 is prepared in under 1 s, a bigger one in parts', async () => {
      const big = await section(a.tenantId, 130, 'Big');
      const started = performance.now();
      const first = await printData(a.owner, {
        templateId: template.id,
        sectionId: big.sectionId,
      }).expect(200);
      const ms = performance.now() - started;
      expect((first.body as IdCardPrintData).students).toHaveLength(100);
      expect(first.body).toMatchObject({ total: 130, part: 1, parts: 2 });
      expect(ms).toBeLessThan(1000);
      const second = await printData(a.owner, {
        templateId: template.id,
        sectionId: big.sectionId,
        part: 2,
      }).expect(200);
      expect((second.body as IdCardPrintData).students.map((p) => p.student.id)).toEqual(
        big.students.slice(100).map((s) => s.id),
      );
    });
  });

  describe('photos', () => {
    it(`one person asks for photos at most ${PHOTO_REQUEST_LIMIT.limit} times a minute`, async () => {
      const admin = await login(a.tenantId, ['ADMIN']);
      const one = [a.students[0]!.id];
      for (let i = 0; i < PHOTO_REQUEST_LIMIT.limit; i++) await photos(admin, one).expect(200);
      const res = await photos(admin, one).expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Another person is not held back.
      await photos(a.owner, one).expect(200);
    });

    it('20 ids: one multipart part per student with a photo, bytes as stored, no-store', async () => {
      const ids = a.students.slice(0, 20).map((s) => s.id);
      const res = await photos(a.owner, ids).expect(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const form = await new Response(res.body as Buffer, {
        headers: { 'content-type': res.headers['content-type']! },
      }).formData();
      const withPhoto = a.students.slice(0, 20).filter((s) => s.photoFileId);
      expect([...form.keys()].sort()).toEqual(withPhoto.map((s) => s.id).sort());
      for (const s of withPhoto) {
        const part = form.get(s.id) as Blob;
        expect(part.type).toBe('image/jpeg');
        const stored = await withTenant(h.prisma, a.tenantId, (tx) =>
          tx.storedFile.findUniqueOrThrow({
            where: { id: s.photoFileId! },
            select: { bytes: true },
          }),
        );
        expect(Buffer.from(await part.arrayBuffer()).equals(Buffer.from(stored.bytes))).toBe(true);
      }
    });

    it('21 ids are 422 TOO_MANY; another institute’s student is not in the answer', async () => {
      const ids = Array.from({ length: 21 }, () => randomUUID());
      const tooMany = await photos(a.owner, ids).expect(422);
      expect(JSON.parse((tooMany.body as Buffer).toString())).toMatchObject({
        code: 'TOO_MANY',
        count: 21,
      });
      const bWithPhoto = b.students.find((s) => s.photoFileId)!;
      const res = await photos(a.owner, [bWithPhoto.id, a.students[0]!.id]).expect(200);
      const form = await new Response(res.body as Buffer, {
        headers: { 'content-type': res.headers['content-type']! },
      }).formData();
      expect([...form.keys()]).toEqual([a.students[0]!.id]);
    });
  });

  describe('who', () => {
    it('a teacher gets 403 everywhere', async () => {
      const teacher = await login(a.tenantId, ['TEACHER']);
      await http(h)
        .get(`/documents/preview-data?kind=ID_CARD&studentId=${a.students[0]!.id}`)
        .set(bearer(teacher))
        .expect(403);
      await printData(teacher, { templateId: template.id, sectionId: a.sectionId }).expect(403);
      await photos(teacher, [a.students[0]!.id]).expect(403);
    });
  });
});
