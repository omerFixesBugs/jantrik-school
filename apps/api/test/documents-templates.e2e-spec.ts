import { createHash, randomUUID } from 'node:crypto';
import { provisionTenant, withTenant, type Role } from '@jantrik/db';
import { TEMPLATE_WRITE_LIMITS, type DocumentTemplateDetail, type Layout } from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  testYear,
  yearRange,
  type Harness,
} from './support/harness.js';

// Sprint 1 P8 (docs/plans/sprint-1-p8-documents.md, Task 5): presets per institute type, copies
// with version 1, saves with a stale-save check and immutable versions, validation with paths,
// default and archive, the exams module for admit cards, roles, other institutes, audit.

const EVERY_TYPE = [
  'admit-card-bn',
  'admit-card-en',
  'id-card-landscape-bn',
  'id-card-landscape-en',
  'id-card-portrait-bn',
  'id-card-portrait-en',
  'marksheet-header-bn',
  'marksheet-header-en',
];

describe('document templates', () => {
  let h: Harness;
  let school: { tenantId: string; owner: string; admin: string };
  let coaching: { tenantId: string; owner: string };
  let noExams: { tenantId: string; owner: string };

  const login = async (tenantId: string, roles: Role[]) =>
    (await otpLogin(h, (await addMember(h, tenantId, { roles })).phone)).accessToken;

  const create = (token: string, body: object) =>
    http(h).post('/documents/templates').set(bearer(token)).send(body);
  const copyPreset = async (token: string, presetKey = 'id-card-landscape-bn') => {
    const res = await create(token, { presetKey }).expect(201);
    return res.body as DocumentTemplateDetail;
  };
  const saveBody = (t: DocumentTemplateDetail, over: Record<string, unknown> = {}) => ({
    expectedVersion: t.version,
    name: t.name,
    locale: t.locale,
    page: t.page,
    orientation: t.orientation,
    sheet: t.sheet,
    front: t.front,
    back: t.back,
    ...over,
  });
  const save = (token: string, t: DocumentTemplateDetail, over: Record<string, unknown> = {}) =>
    http(h).put(`/documents/templates/${t.id}`).set(bearer(token)).send(saveBody(t, over));
  const audits = (tenantId: string, entityId: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'document_template', entityId },
        orderBy: { createdAt: 'asc' },
        select: { action: true, oldValues: true, newValues: true },
      }),
    );

  beforeAll(async () => {
    h = await createHarness();
    const s = await createTenant(h, { modules: ['EXAMS'] });
    school = {
      tenantId: s.id,
      owner: await login(s.id, ['OWNER']),
      admin: await login(s.id, ['ADMIN']),
    };
    const c = await provisionTenant(h.prisma, {
      slug: `c-${randomUUID().slice(0, 8)}`,
      name: 'আলো কোচিং',
      instituteTypeKey: 'COACHING',
      status: 'ACTIVE',
      modules: ['EXAMS', 'DOCUMENTS'],
      academicYear: yearRange(testYear(h)),
    });
    coaching = { tenantId: c.id, owner: await login(c.id, ['OWNER']) };
    const n = await createTenant(h);
    noExams = { tenantId: n.id, owner: await login(n.id, ['OWNER']) };
  });

  afterAll(() => h.close());

  describe('presets', () => {
    it('a Bangla-version school is offered the ten for its type and every type', async () => {
      const res = await http(h).get('/documents/presets').set(bearer(school.owner)).expect(200);
      const keys = (res.body as { key: string }[]).map((p) => p.key).sort();
      expect(keys).toEqual([...EVERY_TYPE, 'tc-bn', 'testimonial-bn'].sort());
      // Its language's first, each with a layout to preview.
      expect((res.body as { locale: string }[])[0]!.locale).toBe('bn');
      expect((res.body as { front: Layout }[])[0]!.front.v).toBe(1);
    });

    it('a coaching centre is offered the eight every-type presets', async () => {
      const res = await http(h).get('/documents/presets').set(bearer(coaching.owner)).expect(200);
      expect((res.body as { key: string }[]).map((p) => p.key).sort()).toEqual(EVERY_TYPE);
    });

    it('without the exams module: no admit card or marksheet presets', async () => {
      const res = await http(h).get('/documents/presets').set(bearer(noExams.owner)).expect(200);
      expect((res.body as { kind: string }[]).map((p) => p.kind).sort()).toEqual(
        ['ID_CARD', 'ID_CARD', 'ID_CARD', 'ID_CARD', 'TC', 'TESTIMONIAL'].sort(),
      );
      const kind = await http(h)
        .get('/documents/presets?kind=ID_CARD')
        .set(bearer(noExams.owner))
        .expect(200);
      expect((kind.body as unknown[]).length).toBe(4);
    });
  });

  describe('copies', () => {
    it('copying a preset writes version 1 and its version row, with the preset key', async () => {
      const t = await copyPreset(school.owner);
      expect(t).toMatchObject({
        kind: 'ID_CARD',
        version: 1,
        sourcePresetKey: 'id-card-landscape-bn',
        page: 'CR80',
        orientation: 'LANDSCAPE',
        archived: false,
        isDefault: false,
      });
      expect(t.back).not.toBeNull();
      const versions = await withTenant(h.prisma, school.tenantId, (tx) =>
        tx.documentTemplateVersion.findMany({ where: { templateId: t.id } }),
      );
      expect(versions.map((v) => v.version)).toEqual([1]);
      expect(versions[0]!.front).toEqual(t.front);
      const [audit] = await audits(school.tenantId, t.id);
      expect(audit).toMatchObject({
        action: 'CREATE',
        newValues: { kind: 'ID_CARD', version: 1, source: { preset: 'id-card-landscape-bn' } },
      });
    });

    it('a preset of another type is not offered: 404, by key or not', async () => {
      await create(coaching.owner, { presetKey: 'tc-bn' }).expect(404);
      await create(coaching.owner, { presetKey: 'no-such-preset' }).expect(404);
    });

    it('copies a template and starts a blank one', async () => {
      const t = await copyPreset(school.owner);
      const copy = await create(school.owner, { copyOf: t.id, name: 'কপি' }).expect(201);
      expect(copy.body).toMatchObject({ name: 'কপি', version: 1, kind: 'ID_CARD' });
      expect((copy.body as DocumentTemplateDetail).front).toEqual(t.front);
      const blank = await create(school.owner, {
        kind: 'ID_CARD',
        page: 'CR80',
        orientation: 'PORTRAIT',
        name: 'Blank',
      }).expect(201);
      expect(blank.body).toMatchObject({
        locale: 'bn',
        sheet: { cols: 3, rows: 3 },
        front: { v: 1, elements: [] },
      });
    });

    it("another institute's template cannot be copied or read", async () => {
      const t = await copyPreset(school.owner);
      await create(coaching.owner, { copyOf: t.id, name: 'x' }).expect(404);
      await http(h).get(`/documents/templates/${t.id}`).set(bearer(coaching.owner)).expect(404);
      await save(coaching.owner, t).expect(404);
      await http(h)
        .post(`/documents/templates/${t.id}/default`)
        .set(bearer(coaching.owner))
        .expect(404);
      await http(h)
        .get(`/documents/templates/${t.id}/versions/1`)
        .set(bearer(coaching.owner))
        .expect(404);
    });
  });

  describe('saving', () => {
    it('saves version 2 with a version row equal to the template; a stale save is 409', async () => {
      const t = await copyPreset(school.owner);
      const front: Layout = {
        ...t.front,
        elements: t.front.elements.map((e) => (e.id === 'name' ? { ...e, size: 110 } : e)),
      };
      const res = await save(school.admin, t, { front, name: 'Card 2026' }).expect(200);
      const saved = res.body as DocumentTemplateDetail;
      expect(saved).toMatchObject({ version: 2, name: 'Card 2026' });
      const v2 = await http(h)
        .get(`/documents/templates/${t.id}/versions/2`)
        .set(bearer(school.owner))
        .expect(200);
      expect(v2.body).toMatchObject({
        version: 2,
        front: saved.front,
        back: saved.back,
        sheet: saved.sheet,
        page: saved.page,
        locale: saved.locale,
      });
      const list = await http(h)
        .get(`/documents/templates/${t.id}/versions`)
        .set(bearer(school.owner))
        .expect(200);
      expect((list.body.items as { version: number }[]).map((v) => v.version)).toEqual([2, 1]);
      expect((list.body.items as { createdBy: { name: string } }[])[0]!.createdBy.name).toBe(
        'Test User',
      );

      const stale = await save(school.owner, t).expect(409);
      expect(stale.body).toMatchObject({ code: 'TEMPLATE_CHANGED', currentVersion: 2 });

      const [, update] = await audits(school.tenantId, t.id);
      expect(update).toEqual({
        action: 'UPDATE',
        oldValues: { version: 1 },
        newValues: { fromVersion: 1, toVersion: 2 },
      });
    });

    it('two saves at once: one 200, one 409', async () => {
      const t = await copyPreset(school.owner);
      // Two different changes (an unchanged save writes nothing, so it could not conflict).
      const results = await Promise.all([
        save(school.owner, t, { name: 'Owner’s card' }),
        save(school.admin, t, { name: 'Admin’s card' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const current = await http(h)
        .get(`/documents/templates/${t.id}`)
        .set(bearer(school.owner))
        .expect(200);
      expect(current.body.version).toBe(2);
    });

    it('an invalid layout is 422 LAYOUT_INVALID with paths, and nothing is written', async () => {
      const t = await copyPreset(school.owner);
      const front = {
        ...t.front,
        elements: [
          ...t.front.elements,
          { ...t.front.elements.find((e) => e.type === 'text')!, id: 'x1', color: 'red;x:y' },
          { ...t.front.elements.find((e) => e.type === 'text')!, id: 'x2', style: 'a' },
        ],
      };
      const res = await save(school.owner, t, {
        front,
        back: { v: 1, background: null, bands: null, elements: [], html: '<b>' },
        sheet: { ...t.sheet, rows: 6, cols: 3 },
      }).expect(422);
      expect(res.body.code).toBe('LAYOUT_INVALID');
      const n = t.front.elements.length;
      expect(res.body.issues).toEqual(
        expect.arrayContaining([
          { path: `front.elements.${n}.color`, code: 'invalid_format' },
          { path: `front.elements.${n + 1}`, code: 'unrecognized_keys' },
          { path: 'back', code: 'unrecognized_keys' },
          { path: 'sheet', code: 'sheet_does_not_fit' },
        ]),
      );
      const row = await withTenant(h.prisma, school.tenantId, (tx) =>
        tx.documentTemplate.findUniqueOrThrow({ where: { id: t.id } }),
      );
      expect(row.version).toBe(1);
      expect(
        await withTenant(h.prisma, school.tenantId, (tx) =>
          tx.documentTemplateVersion.count({ where: { templateId: t.id } }),
        ),
      ).toBe(1);
    });

    // Review round 1 of #41: these were a 500 (PostgreSQL refuses a NUL or a lone surrogate).
    it('controls, lone surrogates and bidi overrides are 422 or 400, never a 500', async () => {
      const t = await copyPreset(school.owner);
      const at = t.front.elements.findIndex((e) => e.id === 'title');
      for (const s of ['a\u0000b', 'a\ud800b', 'a\u202eb', 'a\u0007b']) {
        const front = {
          ...t.front,
          elements: t.front.elements.map((e) =>
            e.id === 'title' ? { ...e, content: [{ s }] } : e,
          ),
        };
        const res = await save(school.owner, t, { front }).expect(422);
        expect(res.body.code).toBe('LAYOUT_INVALID');
        expect(res.body.issues).toContainEqual({
          path: `front.elements.${at}.content.0.s`,
          code: 'invalid_characters',
        });
      }
      const badName = await save(school.owner, t, { name: 'Card\u0000' }).expect(400);
      expect(badName.body.errors).toContainEqual(expect.objectContaining({ path: 'name' }));
      await create(school.owner, { copyOf: t.id, name: 'x\ud800' }).expect(400);
      await create(school.owner, {
        kind: 'ID_CARD',
        page: 'CR80',
        orientation: 'LANDSCAPE',
        name: '\u202eCard',
      }).expect(400);
      const row = await withTenant(h.prisma, school.tenantId, (tx) =>
        tx.documentTemplate.findUniqueOrThrow({ where: { id: t.id }, select: { version: true } }),
      );
      expect(row.version).toBe(1);
    });

    it('a save that leaves out the back or the sheet is refused, never a dropped side', async () => {
      const t = await copyPreset(school.owner);
      const { back: _back, ...noBack } = saveBody(t);
      await http(h)
        .put(`/documents/templates/${t.id}`)
        .set(bearer(school.owner))
        .send(noBack)
        .expect(400);
      const { sheet: _sheet, ...noSheet } = saveBody(t);
      await http(h)
        .put(`/documents/templates/${t.id}`)
        .set(bearer(school.owner))
        .send(noSheet)
        .expect(400);
      const row = await withTenant(h.prisma, school.tenantId, (tx) =>
        tx.documentTemplate.findUniqueOrThrow({ where: { id: t.id }, select: { back: true } }),
      );
      expect(row.back).not.toBeNull();
    });

    it('text that looks like markup is saved as plain text', async () => {
      const t = await copyPreset(school.owner);
      const markup = '<img src=x onerror=alert(1)>';
      const front = {
        ...t.front,
        elements: t.front.elements.map((e) =>
          e.id === 'title' ? { ...e, content: [{ s: markup }] } : e,
        ),
      };
      const res = await save(school.owner, t, { front }).expect(200);
      const title = (res.body as DocumentTemplateDetail).front.elements.find(
        (e) => e.id === 'title',
      );
      expect(title && title.type === 'text' && title.content).toEqual([{ s: markup }]);
    });

    it('artwork of another template is refused (422 unknown_asset)', async () => {
      const a = await copyPreset(school.owner);
      const b = await copyPreset(school.owner);
      const assetId = await withTenant(h.prisma, school.tenantId, async (tx) => {
        const bytes = Buffer.alloc(300, 9);
        const file = await tx.storedFile.create({
          data: {
            tenantId: school.tenantId,
            kind: 'DOCUMENT_ASSET',
            mime: 'image/png',
            bytes,
            sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).update(b.id).digest('hex'),
            width: 10,
            height: 10,
          },
          select: { id: true },
        });
        const asset = await tx.documentTemplateAsset.create({
          data: { tenantId: school.tenantId, templateId: b.id, fileId: file.id },
          select: { id: true },
        });
        return asset.id;
      });
      const art = {
        id: 'art',
        type: 'image',
        x: 700,
        y: 150,
        w: 100,
        h: 100,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        source: { asset: assetId },
        fit: 'contain',
        border: null,
        radius: 0,
      };
      const res = await save(school.owner, a, {
        front: { ...a.front, elements: [...a.front.elements, art] },
      }).expect(422);
      expect(res.body.issues).toEqual([
        { path: `front.elements.${a.front.elements.length}.source.asset`, code: 'unknown_asset' },
      ]);
      // On its own template it is fine.
      await save(school.owner, b, {
        front: { ...b.front, elements: [...b.front.elements, art] },
      }).expect(200);
      // A copy of B gets its own copy of the artwork, and its layout names the new asset.
      const copy = await create(school.owner, { copyOf: b.id, name: 'B copy' }).expect(201);
      const detail = copy.body as DocumentTemplateDetail;
      expect(detail.assets).toHaveLength(1);
      expect(detail.assets[0]!.id).not.toBe(assetId);
      const img = detail.front.elements.find((e) => e.id === 'art');
      expect(img && img.type === 'image' && img.source).toEqual({ asset: detail.assets[0]!.id });
    });
  });

  describe('default and archive', () => {
    it('setting B as default clears A; archiving a default leaves the kind without one', async () => {
      const tenant = await createTenant(h, { modules: ['EXAMS'] });
      const owner = await login(tenant.id, ['OWNER']);
      const a = await copyPreset(owner);
      const b = await copyPreset(owner);
      await http(h).post(`/documents/templates/${a.id}/default`).set(bearer(owner)).expect(200);
      const res = await http(h)
        .post(`/documents/templates/${b.id}/default`)
        .set(bearer(owner))
        .expect(200);
      expect(res.body.isDefault).toBe(true);
      const list = await http(h).get('/documents/templates').set(bearer(owner)).expect(200);
      expect(
        (list.body as { id: string; isDefault: boolean }[]).filter((t) => t.isDefault),
      ).toEqual([expect.objectContaining({ id: b.id })]);

      await http(h).post(`/documents/templates/${b.id}/archive`).set(bearer(owner)).expect(200);
      const live = await http(h).get('/documents/templates').set(bearer(owner)).expect(200);
      expect((live.body as { isDefault: boolean }[]).some((t) => t.isDefault)).toBe(false);
      expect((live.body as { id: string }[]).map((t) => t.id)).not.toContain(b.id);
      const archived = await http(h)
        .get('/documents/templates?archived=true')
        .set(bearer(owner))
        .expect(200);
      expect((archived.body as { id: string }[]).map((t) => t.id)).toEqual([b.id]);

      // An archived template is neither saved nor made default until restored.
      const archivedB = (
        await http(h).get(`/documents/templates/${b.id}`).set(bearer(owner)).expect(200)
      ).body as DocumentTemplateDetail;
      expect((await save(owner, archivedB).expect(409)).body.code).toBe('TEMPLATE_ARCHIVED');
      await http(h).post(`/documents/templates/${b.id}/default`).set(bearer(owner)).expect(409);
      await http(h).post(`/documents/templates/${b.id}/restore`).set(bearer(owner)).expect(200);
      await save(owner, archivedB, { name: 'Restored card' }).expect(200);

      const trail = (await audits(tenant.id, b.id)).map((r) => r.action);
      expect(trail).toEqual(['CREATE', 'UPDATE', 'UPDATE', 'UPDATE', 'UPDATE']);
      const values = (await audits(tenant.id, b.id)).map((r) => r.newValues);
      expect(values).toEqual([
        expect.objectContaining({ version: 1 }),
        { isDefault: true },
        { archived: true, isDefault: false },
        { archived: false },
        { fromVersion: 1, toVersion: 2 },
      ]);
    });
    // Review round 1 of #41: each request locked its own row, then every row of the kind, so two
    // at once deadlocked (one 409 BUSY). Now the kind's lock comes first and they take turns.
    it('two templates of one kind made default at once: both 200, one default after', async () => {
      const tenant = await createTenant(h, { modules: ['EXAMS'] });
      const owner = await login(tenant.id, ['OWNER']);
      const admin = await login(tenant.id, ['ADMIN']);
      // A default to clear, as in real use.
      const first = await copyPreset(owner);
      await http(h).post(`/documents/templates/${first.id}/default`).set(bearer(owner)).expect(200);
      for (let round = 0; round < 4; round++) {
        const a = await copyPreset(owner);
        const b = await copyPreset(owner);
        const results = await Promise.all([
          http(h).post(`/documents/templates/${a.id}/default`).set(bearer(owner)),
          http(h).post(`/documents/templates/${b.id}/default`).set(bearer(admin)),
        ]);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        const list = await http(h).get('/documents/templates').set(bearer(owner)).expect(200);
        const defaults = (list.body as { id: string; isDefault: boolean }[]).filter(
          (t) => t.isDefault,
        );
        expect(defaults).toHaveLength(1);
        expect([a.id, b.id]).toContain(defaults[0]!.id);
      }
    });
  });

  // Review round 1 of #41: every save wrote a new version even when nothing changed, and nothing
  // bounded how fast one person could create or save.
  describe('bounded growth', () => {
    it('an unchanged save writes nothing: the same version, no version row, no audit', async () => {
      const t = await copyPreset(school.owner);
      for (let i = 0; i < 5; i++) {
        const res = await save(school.owner, t).expect(200);
        expect(res.body.version).toBe(1);
      }
      const rows = await withTenant(h.prisma, school.tenantId, (tx) =>
        tx.documentTemplateVersion.count({ where: { templateId: t.id } }),
      );
      expect(rows).toBe(1);
      expect((await audits(school.tenantId, t.id)).map((a) => a.action)).toEqual(['CREATE']);
      // A real change still saves.
      const renamed = await save(school.owner, t, { name: `${t.name} 2` }).expect(200);
      expect(renamed.body.version).toBe(2);
    });

    it('the versions list comes in pages, newest first', async () => {
      const t = await copyPreset(school.owner);
      const v2 = (await save(school.owner, t, { name: 'v2' }).expect(200)).body;
      await save(school.owner, v2, { name: 'v3' }).expect(200);
      const first = await http(h)
        .get(`/documents/templates/${t.id}/versions?pageSize=2`)
        .set(bearer(school.owner))
        .expect(200);
      expect(first.body).toMatchObject({ page: 1, pageSize: 2, total: 3 });
      expect((first.body.items as { version: number }[]).map((v) => v.version)).toEqual([3, 2]);
      const second = await http(h)
        .get(`/documents/templates/${t.id}/versions?page=2&pageSize=2`)
        .set(bearer(school.owner))
        .expect(200);
      expect((second.body.items as { version: number }[]).map((v) => v.version)).toEqual([1]);
      await http(h)
        .get(`/documents/templates/${t.id}/versions?pageSize=101`)
        .set(bearer(school.owner))
        .expect(400);
    });

    // The budgets are per person and per 10 minutes (30 creates, 120 saves), and the shared
    // school.owner already spends about 20 creates in this file: each throttle test uses people
    // of its own, so no other test's spending brings it near a limit (review round 2 of #41).
    it(`one person creates at most ${TEMPLATE_WRITE_LIMITS.create.limit} templates in 10 minutes`, async () => {
      const token = await login(school.tenantId, ['ADMIN']);
      const other = await login(school.tenantId, ['ADMIN']);
      const blank = { kind: 'ID_CARD', page: 'CR80', orientation: 'LANDSCAPE', name: 'Blank' };
      for (let i = 0; i < TEMPLATE_WRITE_LIMITS.create.limit; i++) {
        await create(token, blank).expect(201);
      }
      const res = await create(token, blank).expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Another person is not held back.
      await create(other, blank).expect(201);
    });

    it(`one person saves at most ${TEMPLATE_WRITE_LIMITS.save.limit} times in 10 minutes`, async () => {
      const token = await login(school.tenantId, ['ADMIN']);
      const other = await login(school.tenantId, ['ADMIN']);
      const t = await copyPreset(other);
      for (let i = 0; i < TEMPLATE_WRITE_LIMITS.save.limit; i++) {
        await save(token, t).expect(200);
      }
      await save(token, t).expect(429);
      // Another person is not held back.
      await save(other, t).expect(200);
    });
  });

  describe('the exams module', () => {
    it('admit cards and marksheets need EXAMS: 422 MODULE_DISABLED', async () => {
      const res = await create(noExams.owner, {
        kind: 'ADMIT_CARD',
        page: 'A5',
        orientation: 'LANDSCAPE',
        name: 'Admit',
      }).expect(422);
      expect(res.body).toMatchObject({ code: 'MODULE_DISABLED', module: 'EXAMS' });
      await create(noExams.owner, { presetKey: 'admit-card-bn' }).expect(422);
      await create(school.owner, { presetKey: 'admit-card-bn' }).expect(201);
      await create(school.owner, { presetKey: 'marksheet-header-en' }).expect(201);
    });
  });

  describe('who', () => {
    it('teachers, accountants and guardians get 403', async () => {
      for (const role of ['TEACHER', 'ACCOUNTANT', 'GUARDIAN'] as const) {
        const token = await login(school.tenantId, [role]);
        await http(h).get('/documents/templates').set(bearer(token)).expect(403);
        await http(h).get('/documents/presets').set(bearer(token)).expect(403);
        await create(token, { presetKey: 'id-card-landscape-bn' }).expect(403);
      }
    });
  });
});
