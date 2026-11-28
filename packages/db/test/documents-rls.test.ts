import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type StoredFileKind } from '../src/index.js';
import { appClient, createTenant } from './helpers.js';

// Sprint 1 P8 (docs/plans/sprint-1-p8-documents.md, Task 3): document_template_presets (global,
// read-only for the app), document_templates, document_template_versions and
// document_template_assets. Tenant isolation, the composite and kind-bound foreign keys, the
// CHECKs, the one-default index and the grants (insert-only versions and assets, templates
// archived never deleted, kind and source preset fixed).

const RLS = /row-level security/;
const UNIQUE = /Unique constraint/;
const DENIED = /permission denied/;

const side = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  background: null,
  bands: null,
  elements: [],
  ...extra,
});

function fileData(tenantId: string, kind: StoredFileKind) {
  const bytes = new Uint8Array(500);
  bytes.fill(kind.length);
  return {
    tenantId,
    kind,
    mime: kind === 'STUDENT_PHOTO' ? 'image/jpeg' : 'image/png',
    bytes,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).update(kind).digest('hex'),
    width: 10,
    height: 10,
  };
}

describe('document templates (P8)', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;
  let aTemplate: string;
  let bTemplate: string;
  let aAssetFile: string;

  const template = (
    tenantId: string,
    over: Partial<{
      kind: 'ID_CARD' | 'ADMIT_CARD' | 'MARKSHEET';
      page: 'CR80' | 'A5' | 'A4';
      sheet: object | null;
      front: unknown;
      back: unknown;
      isDefault: boolean;
      archivedAt: Date | null;
      version: number;
      schemaVersion: number;
      name: string;
    }> = {},
  ) =>
    withTenant(app, tenantId, async (tx) => {
      const row = await tx.documentTemplate.create({
        data: {
          tenantId,
          kind: over.kind ?? 'ID_CARD',
          name: over.name ?? 'Card',
          locale: 'bn',
          page: over.page ?? 'CR80',
          orientation: 'LANDSCAPE',
          sheet: (over.sheet ?? undefined) as object | undefined,
          front: (over.front ?? side()) as object,
          back: (over.back ?? undefined) as object | undefined,
          schemaVersion: over.schemaVersion ?? 1,
          version: over.version ?? 1,
          isDefault: over.isDefault ?? false,
          archivedAt: over.archivedAt ?? null,
        },
        select: { id: true },
      });
      return row.id;
    });

  const version = (tenantId: string, templateId: string, v = 1) =>
    withTenant(app, tenantId, (tx) =>
      tx.documentTemplateVersion.create({
        data: {
          tenantId,
          templateId,
          version: v,
          locale: 'bn',
          page: 'CR80',
          orientation: 'LANDSCAPE',
          front: side(),
          schemaVersion: 1,
        },
        select: { version: true },
      }),
    );

  const putFile = (tenantId: string, kind: StoredFileKind) =>
    withTenant(app, tenantId, (tx) =>
      tx.storedFile.create({ data: fileData(tenantId, kind), select: { id: true } }),
    ).then((f) => f.id);

  const asset = (tenantId: string, templateId: string, fileId: string, fileKind?: StoredFileKind) =>
    withTenant(app, tenantId, (tx) =>
      tx.documentTemplateAsset.create({
        data: { tenantId, templateId, fileId, ...(fileKind ? { fileKind } : {}) },
        select: { id: true },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    aTemplate = await template(a);
    bTemplate = await template(b);
    await version(a, aTemplate);
    await version(b, bTemplate);
    aAssetFile = await putFile(a, 'DOCUMENT_ASSET');
    await asset(a, aTemplate, aAssetFile);
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  describe('isolation', () => {
    it("another institute sees none of A's templates, versions or assets", async () => {
      await withTenant(app, b, async (tx) => {
        const templates = await tx.documentTemplate.findMany({ select: { id: true } });
        expect(templates.map((t) => t.id)).toEqual([bTemplate]);
        const versions = await tx.documentTemplateVersion.findMany({
          select: { templateId: true },
        });
        expect(versions.map((v) => v.templateId)).toEqual([bTemplate]);
        expect(await tx.documentTemplateAsset.findMany({ select: { id: true } })).toEqual([]);
        expect(
          (await tx.documentTemplate.updateMany({ where: { id: aTemplate }, data: { name: 'x' } }))
            .count,
        ).toBe(0);
      });
    });

    it('no context sees nothing', async () => {
      // Each query below runs in its own transaction without any context.
      expect(await app.documentTemplate.findMany({ select: { id: true } })).toEqual([]);
      expect(await app.documentTemplateVersion.findMany({ select: { version: true } })).toEqual([]);
      expect(await app.documentTemplateAsset.findMany({ select: { id: true } })).toEqual([]);
    });

    it("B cannot write a row for A's institute", async () => {
      await expect(
        withTenant(app, b, (tx) =>
          tx.documentTemplate.create({
            data: {
              tenantId: a,
              kind: 'ID_CARD',
              name: 'x',
              locale: 'bn',
              page: 'CR80',
              orientation: 'LANDSCAPE',
              front: side(),
              schemaVersion: 1,
            },
          }),
        ),
      ).rejects.toThrow(RLS);
    });
  });

  describe('references', () => {
    it("a version or an asset cannot hang under another institute's template", async () => {
      await expect(version(a, bTemplate, 2)).rejects.toThrow(
        'document_template_versions_tenant_id_template_id_fkey',
      );
      const file = await putFile(a, 'DOCUMENT_ASSET');
      await expect(asset(a, bTemplate, file)).rejects.toThrow(
        'document_template_assets_tenant_id_template_id_fkey',
      );
    });

    it("artwork is only this institute's DOCUMENT_ASSET, used in one place", async () => {
      const FK = 'document_template_assets_tenant_id_file_id_file_kind_fkey';
      const photo = await putFile(a, 'STUDENT_PHOTO');
      await expect(asset(a, aTemplate, photo)).rejects.toThrow(FK);
      await expect(asset(a, aTemplate, photo, 'STUDENT_PHOTO')).rejects.toThrow(
        'document_template_assets_file_kind',
      );
      const bFile = await putFile(b, 'DOCUMENT_ASSET');
      await expect(asset(a, aTemplate, bFile)).rejects.toThrow(FK);
      const other = await template(a, { name: 'Other' });
      await expect(asset(a, other, aAssetFile)).rejects.toThrow(UNIQUE);
    });

    it('a file attached as artwork cannot be deleted', async () => {
      await expect(
        withTenant(app, a, (tx) => tx.storedFile.delete({ where: { id: aAssetFile } })),
      ).rejects.toThrow('document_template_assets_tenant_id_file_id_file_kind_fkey');
    });
  });

  describe('checks', () => {
    it.each<[string, Parameters<typeof template>[1], string]>([
      [
        'a front over 64 KB as stored',
        // {"s": "…"} is 9 bytes around the string: 65 528 + 9 = 65 537.
        { front: { s: 'x'.repeat(65_528) } },
        'document_templates_front',
      ],
      ['a front that is an array', { front: [side()] }, 'document_templates_front'],
      ['a back that is a string', { back: 'x' }, 'document_templates_back'],
      [
        'a sheet on an A4 template',
        { page: 'A4', sheet: { paper: 'A4' } },
        'document_templates_sheet',
      ],
      ['a sheet that is an array', { sheet: [1] }, 'document_templates_sheet'],
      [
        'a default that is archived',
        { isDefault: true, archivedAt: new Date() },
        'document_templates_default_live',
      ],
      ['version 0', { version: 0 }, 'document_templates_version'],
      ['schema version 0', { schemaVersion: 0 }, 'document_templates_schema_version'],
      ['an empty name', { name: '  ' }, 'document_templates_name'],
      ['a name of 81 characters', { name: 'x'.repeat(81) }, 'document_templates_name'],
    ])('refuses %s', async (_name, over, rule) => {
      await expect(template(a, over)).rejects.toThrow(rule);
    });

    it('accepts a front of exactly 64 KB as stored', async () => {
      await expect(template(a, { front: { s: 'x'.repeat(65_527) } })).resolves.toBeTypeOf('string');
    });

    it('refuses the same checks on a version', async () => {
      await expect(
        withTenant(app, a, (tx) =>
          tx.documentTemplateVersion.create({
            data: {
              tenantId: a,
              templateId: aTemplate,
              version: 0,
              locale: 'bn',
              page: 'CR80',
              orientation: 'LANDSCAPE',
              front: side(),
              schemaVersion: 1,
            },
          }),
        ),
      ).rejects.toThrow('document_template_versions_version');
      await expect(
        withTenant(app, a, (tx) =>
          tx.documentTemplateVersion.create({
            data: {
              tenantId: a,
              templateId: aTemplate,
              version: 9,
              locale: 'bn',
              page: 'A4',
              orientation: 'PORTRAIT',
              sheet: { paper: 'A4' },
              front: [] as unknown as object,
              schemaVersion: 1,
            },
          }),
        ),
      ).rejects.toThrow(/document_template_versions_(front|sheet)/);
    });

    it('one live default per kind; archiving a default frees the slot', async () => {
      const c = (await createTenant(app)).id;
      const first = await template(c, { isDefault: true });
      await expect(template(c, { isDefault: true })).rejects.toThrow(UNIQUE);
      // Another kind has its own default.
      await template(c, { kind: 'ADMIT_CARD', page: 'A5', isDefault: true });
      await withTenant(app, c, (tx) =>
        tx.documentTemplate.update({
          where: { id: first },
          data: { isDefault: false, archivedAt: new Date() },
        }),
      );
      await expect(template(c, { isDefault: true })).resolves.toBeTypeOf('string');
    });
  });

  describe('grants', () => {
    it('templates are archived, never deleted; kind and source preset never change', async () => {
      await expect(
        withTenant(app, a, (tx) => tx.$executeRaw`DELETE FROM document_templates`),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(app, a, (tx) => tx.$executeRaw`UPDATE document_templates SET kind = 'TC'`),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(
          app,
          a,
          (tx) => tx.$executeRaw`UPDATE document_templates SET source_preset_key = 'x-y-z'`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(
          app,
          a,
          (tx) => tx.$executeRaw`UPDATE document_templates SET tenant_id = ${b}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      // What a save changes is allowed.
      await withTenant(app, a, (tx) =>
        tx.documentTemplate.update({
          where: { id: aTemplate },
          data: { name: 'Renamed', version: { increment: 1 }, front: side() },
        }),
      );
    });

    it('versions and assets are insert-only', async () => {
      await expect(
        withTenant(
          app,
          a,
          (tx) => tx.$executeRaw`UPDATE document_template_versions SET version = 5`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(app, a, (tx) => tx.$executeRaw`DELETE FROM document_template_versions`),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(
          app,
          a,
          (tx) => tx.$executeRaw`UPDATE document_template_assets SET file_id = file_id`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        withTenant(app, a, (tx) => tx.$executeRaw`DELETE FROM document_template_assets`),
      ).rejects.toThrow(DENIED);
    });

    it('the presets are global: the app reads them and writes nothing', async () => {
      const rows = await app.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM document_template_presets`;
      expect(rows).toHaveLength(1);
      await expect(
        app.$executeRaw`UPDATE document_template_presets SET name_en = 'x'`,
      ).rejects.toThrow(DENIED);
      await expect(app.$executeRaw`DELETE FROM document_template_presets`).rejects.toThrow(DENIED);
      await expect(
        app.$executeRaw`INSERT INTO document_template_presets (id, key, kind, name_bn, name_en, locale, page, orientation, front, updated_at)
          VALUES (gen_random_uuid(), 'evil-preset', 'ID_CARD', 'x', 'x', 'bn', 'CR80', 'LANDSCAPE', '{}', now())`,
      ).rejects.toThrow(DENIED);
    });
  });
});
