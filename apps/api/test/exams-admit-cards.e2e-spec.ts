import { withTenant } from '@jantrik/db';
import type {
  AdmitCards,
  DocumentPresetItem,
  DocumentTemplateDetail,
  ExamDetail,
  InstituteProfile,
  Layout,
} from '@jantrik/shared';
import sharp from 'sharp';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';

// Sprint 1 P9b, Task 13 (docs/plans/sprint-1-p9-documents-register.md): GET /exams/:id/admit-cards
// gains the layout the cards print with (the institute's default ADMIT_CARD template at its
// current version, else the preset in its language) and the profile's fields and images. Admit
// cards are never registered (P9-F): no serial, no QR, no row in the register.

const png = () =>
  sharp({
    create: { width: 40, height: 40, channels: 4, background: { r: 20, g: 90, b: 60, alpha: 1 } },
  })
    .png()
    .toBuffer();

describe('admit cards through the document designer', () => {
  let h: Harness;
  let s: ExamsSchool;
  let exam: ExamDetail;

  const admitCards = (token = s.tokens.admin) =>
    http(h)
      .get(`/exams/${exam.id}/admit-cards`)
      .query({ sectionId: s.sections.six })
      .set(bearer(token));
  const api = (method: 'get' | 'post' | 'put', path: string, body?: object) =>
    http(h)[method](path).set(bearer(s.tokens.admin)).send(body);

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    const today = testToday(h);
    exam = (
      await api('post', '/exams', {
        academicYearId: s.yearId,
        kind: 'ANNUAL',
        nameBn: 'বার্ষিক পরীক্ষা',
        nameEn: 'Annual exam',
        startsOn: today,
        endsOn: today,
        resultMode: 'GPA',
      }).expect(201)
    ).body as ExamDetail;
    await api('put', `/exams/${exam.id}/classes`, { classLevelIds: [s.class6] }).expect(200);
    exam = (await api('post', `/exams/${exam.id}/open`).expect(200)).body as ExamDetail;
  });
  afterAll(() => h.close());

  it('without a template: the preset in the institute’s language, the profile and today', async () => {
    const presets = (await api('get', '/documents/presets?kind=ADMIT_CARD').expect(200))
      .body as DocumentPresetItem[];
    const preset = presets.find((p) => p.key === 'admit-card-bn')!;
    const a = (await admitCards().expect(200)).body as AdmitCards;
    expect(a.layout).toMatchObject({
      templateId: null,
      version: null,
      presetKey: 'admit-card-bn',
      kind: 'ADMIT_CARD',
      locale: 'bn',
      page: 'A5',
      orientation: 'LANDSCAPE',
    });
    expect(a.layout.front).toEqual(preset.front);
    expect(a.layout.sheet).toMatchObject({ paper: 'A4', cols: 1, rows: 2 });
    // The preset prints the exam's name, the seat and the routine block.
    const fields = JSON.stringify(a.layout.front);
    expect(fields).toContain('exam.name_bn');
    expect(fields).toContain('seat.place');
    expect(fields).toContain('"block":"exam_routine"');
    // The registered name stands in for a profile not filled in; no images yet.
    expect(a.common.institute.nameBn ?? a.common.institute.nameEn).toBeTruthy();
    expect(a.common.document.issueDate).toBe(testToday(h));
    expect(a.common.images).toEqual({ logo: null, signature: null, seal: null });
    expect(a.exam.academicYear).toBeTruthy();
    // Each card: who (with the id the photos are fetched by), the roster's class, the routine.
    expect(a.cards).toHaveLength(3);
    expect(a.cards[0]).toMatchObject({
      student: { id: s.students.six[0]!.id, studentCode: s.students.six[0]!.code },
      photo: null,
      section: { id: s.sections.six, name: 'ক' },
      roll: 1,
    });
    expect(a.cards[0]!.routine.length).toBeGreaterThan(0);
  });

  it('the profile’s header fields and its logo id (the office prints them)', async () => {
    await api('put', '/institute/profile', {
      nameBn: 'শাপলা উচ্চ বিদ্যালয়',
      nameEn: 'Shapla High School',
      shortName: null,
      eiin: '123456',
      addressBn: 'মিরপুর, ঢাকা',
      addressEn: 'Mirpur, Dhaka',
      phone: '01711000000',
      email: null,
      website: null,
      headTitleBn: 'প্রধান শিক্ষক',
      headTitleEn: 'Headmaster',
      headNameBn: null,
      headNameEn: null,
      establishedYear: 1990,
    }).expect(200);
    const logo = (
      await http(h)
        .put('/institute/profile/logo')
        .set(bearer(s.tokens.admin))
        .attach('file', await png(), { filename: 'logo.png', contentType: 'image/png' })
        .expect(200)
    ).body as InstituteProfile;
    const a = (await admitCards().expect(200)).body as AdmitCards;
    expect(a.common.institute).toMatchObject({
      nameBn: 'শাপলা উচ্চ বিদ্যালয়',
      addressBn: 'মিরপুর, ঢাকা',
      eiin: '123456',
      headTitleBn: 'প্রধান শিক্ষক',
    });
    expect(a.common.images.logo).toMatchObject({ fileId: logo.logo!.id });
    expect(a.common.images.logo!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a student’s photo comes as its id and hash', async () => {
    const bytes = await sharp({
      create: { width: 30, height: 40, channels: 3, background: { r: 9, g: 90, b: 60 } },
    })
      .jpeg()
      .toBuffer();
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      const file = await tx.storedFile.create({
        data: {
          tenantId: s.tenantId,
          kind: 'STUDENT_PHOTO',
          mime: 'image/jpeg',
          bytes,
          sizeBytes: bytes.length,
          sha256: 'd'.repeat(64),
          width: 30,
          height: 40,
        },
        select: { id: true },
      });
      await tx.student.update({
        where: { id: s.students.six[1]!.id },
        data: { photoFileId: file.id },
      });
    });
    const a = (await admitCards().expect(200)).body as AdmitCards;
    const card = a.cards.find((c) => c.student.id === s.students.six[1]!.id)!;
    expect(card.photo).toEqual({ fileId: card.student.photoId, sha256: 'd'.repeat(64) });
  });

  it('the institute’s default ADMIT_CARD template at its current version (a moved logo shows)', async () => {
    const t = (
      await api('post', '/documents/templates', { presetKey: 'admit-card-en' }).expect(201)
    ).body as DocumentTemplateDetail;
    const moved: Layout = {
      ...t.front,
      elements: t.front.elements.map((e) => (e.id === 'logo' ? { ...e, x: e.x + 100 } : e)),
    };
    const saved = (
      await api('put', `/documents/templates/${t.id}`, {
        expectedVersion: t.version,
        name: t.name,
        locale: t.locale,
        page: t.page,
        orientation: t.orientation,
        sheet: t.sheet,
        front: moved,
        back: null,
      }).expect(200)
    ).body as DocumentTemplateDetail;
    expect(saved.version).toBe(2);
    // Not the default yet: still the preset.
    expect(((await admitCards().expect(200)).body as AdmitCards).layout.presetKey).toBe(
      'admit-card-bn',
    );
    await api('post', `/documents/templates/${t.id}/default`).expect(200);
    const a = (await admitCards().expect(200)).body as AdmitCards;
    expect(a.layout).toMatchObject({
      templateId: t.id,
      version: 2,
      presetKey: null,
      locale: 'en',
      name: t.name,
    });
    const logo = a.layout.front.elements.find((e) => e.id === 'logo')!;
    const original = t.front.elements.find((e) => e.id === 'logo')!;
    expect(logo.x).toBe(original.x + 100);

    // Archived, it stops being the default: the preset again.
    await api('post', `/documents/templates/${t.id}/archive`).expect(200);
    expect(((await admitCards().expect(200)).body as AdmitCards).layout).toMatchObject({
      templateId: null,
      presetKey: 'admit-card-bn',
    });
  });

  it('admit cards are never registered: nothing in the register, no serial (P9-F)', async () => {
    await admitCards().expect(200);
    const rows = await withTenant(h.prisma, s.tenantId, (tx) => tx.issuedDocument.count());
    expect(rows).toBe(0);
    const a = (await admitCards().expect(200)).body as AdmitCards;
    expect(a.common.document.serial).toBeNull();
    expect(a.common.document.verifyCode).toBeNull();
    expect(JSON.stringify(a.layout.front)).not.toContain('"type":"qr"');
  });

  it('teachers and guardians still cannot print admit cards', async () => {
    await admitCards(s.tokens.teacher).expect(403);
    await admitCards(s.tokens.guardian).expect(403);
  });
});
