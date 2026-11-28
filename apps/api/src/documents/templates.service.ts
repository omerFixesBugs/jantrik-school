import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type DocumentKind } from '@jantrik/db';
import {
  LAYOUT_VERSION,
  TEMPLATE_WRITE_LIMITS,
  blankLayout,
  canonicalJson,
  defaultSheet,
  isExamDocumentKind,
  layoutAssetIds,
  pageSize,
  parseLayout,
  parseSheet,
  sheetFits,
  type CreateTemplateInput,
  type DocumentPresetItem,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type DocumentTemplateVersionDetail,
  type DocumentTemplateVersionPage,
  type Layout,
  type LayoutIssue,
  type SaveTemplateInput,
  type Sheet,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;
const nullableJson = (v: unknown) =>
  v === null || v === undefined ? Prisma.DbNull : (v as Prisma.InputJsonValue);

const itemSelect = {
  id: true,
  kind: true,
  name: true,
  locale: true,
  page: true,
  orientation: true,
  isDefault: true,
  version: true,
  archivedAt: true,
  sourcePresetKey: true,
  updatedAt: true,
} satisfies Prisma.DocumentTemplateSelect;

type ItemRow = Prisma.DocumentTemplateGetPayload<{ select: typeof itemSelect }>;

function item(row: ItemRow): DocumentTemplateItem {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    locale: row.locale,
    page: row.page,
    orientation: row.orientation,
    isDefault: row.isDefault,
    version: row.version,
    archived: row.archivedAt !== null,
    sourcePresetKey: row.sourcePresetKey,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The locked row a change decides on. */
interface LockedTemplate {
  id: string;
  kind: DocumentKind;
  version: number;
  archived_at: Date | null;
  is_default: boolean;
}

/**
 * The institute's document templates (sprint 1 P8, docs/documents.md). A template is data: every
 * save is validated with layoutSchema for its kind and page, bumps `version` under the row's
 * lock (a stale save is 409 TEMPLATE_CHANGED) and writes an immutable version row. Archived,
 * never deleted. Admit cards and marksheets also need EXAMS (422 MODULE_DISABLED). Presets are
 * offered for the institute's own type, read from its tenant row (never from the client).
 */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly limiter: RateLimiter,
  ) {}

  /** One person's creates and saves, in a window (P8-x12); more is 429 with Retry-After. */
  private throttle(action: keyof typeof TEMPLATE_WRITE_LIMITS): Promise<void> {
    const { limit, windowSec } = TEMPLATE_WRITE_LIMITS[action];
    return this.limiter.consume({
      key: `document-template-${action}:${this.context.requirePrincipal().userId}`,
      limit,
      windowSec,
    });
  }

  // ── The institute ─────────────────────────────────────────────────────────────────────────

  private async tenant() {
    return this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.context.requireTenantId() },
      select: { defaultLocale: true, instituteType: { select: { key: true } } },
    });
  }

  async examsEnabled(): Promise<boolean> {
    const row = await this.db.tx.tenantModule.findFirst({
      where: { moduleKey: 'EXAMS', enabled: true },
      select: { id: true },
    });
    return row !== null;
  }

  /** Admit cards and marksheets belong to the exams module too. */
  async requireKind(kind: DocumentKind): Promise<void> {
    if (isExamDocumentKind(kind) && !(await this.examsEnabled())) {
      throw apiError(422, 'MODULE_DISABLED', 'Turn on the exams module for this document', {
        module: 'EXAMS',
      });
    }
  }

  private async hiddenKinds(): Promise<DocumentKind[]> {
    return (await this.examsEnabled()) ? [] : ['ADMIT_CARD', 'MARKSHEET'];
  }

  // ── Presets ───────────────────────────────────────────────────────────────────────────────

  /** The presets for the institute's type and for every type (P8-F), its language's first. */
  async presets(kind?: DocumentKind): Promise<DocumentPresetItem[]> {
    const tenant = await this.tenant();
    const hidden = await this.hiddenKinds();
    const rows = await this.db.tx.documentTemplatePreset.findMany({
      where: {
        OR: [{ instituteTypeKey: null }, { instituteTypeKey: tenant.instituteType.key }],
        kind: kind ?? { notIn: hidden },
      },
      orderBy: [{ sortOrder: 'asc' }],
    });
    return rows
      .filter((r) => !hidden.includes(r.kind))
      .sort(
        (a, b) =>
          Number(b.locale === tenant.defaultLocale) - Number(a.locale === tenant.defaultLocale) ||
          a.sortOrder - b.sortOrder,
      )
      .map((r) => ({
        key: r.key,
        kind: r.kind,
        nameBn: r.nameBn,
        nameEn: r.nameEn,
        locale: r.locale,
        page: r.page,
        orientation: r.orientation,
        sheet: r.sheet as unknown as Sheet | null,
        front: r.front as unknown as Layout,
        back: r.back as unknown as Layout | null,
        isDefault: r.isDefault,
      }));
  }

  // ── Reading ───────────────────────────────────────────────────────────────────────────────

  async list(query: { kind?: DocumentKind; archived: boolean }): Promise<DocumentTemplateItem[]> {
    const hidden = await this.hiddenKinds();
    const rows = await this.db.tx.documentTemplate.findMany({
      where: {
        kind: query.kind ?? { notIn: hidden },
        archivedAt: query.archived ? { not: null } : null,
      },
      select: itemSelect,
      orderBy: [{ kind: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.filter((r) => !hidden.includes(r.kind)).map(item);
  }

  async detail(id: string): Promise<DocumentTemplateDetail> {
    const row = await this.db.tx.documentTemplate.findFirst({
      where: { id },
      select: {
        ...itemSelect,
        sheet: true,
        front: true,
        back: true,
        schemaVersion: true,
        assets: { select: { id: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such template');
    return {
      ...item(row),
      sheet: row.sheet as unknown as Sheet | null,
      front: row.front as unknown as Layout,
      back: row.back as unknown as Layout | null,
      schemaVersion: row.schemaVersion,
      assets: row.assets,
    };
  }

  /** Who saved which version, newest first, a page at a time. */
  async versions(
    id: string,
    query: { page: number; pageSize: number },
  ): Promise<DocumentTemplateVersionPage> {
    await this.detailExists(id);
    const total = await this.db.tx.documentTemplateVersion.count({ where: { templateId: id } });
    const rows = await this.db.tx.documentTemplateVersion.findMany({
      where: { templateId: id },
      select: { version: true, createdAt: true, createdById: true },
      orderBy: { version: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    const ids = [...new Set(rows.flatMap((r) => (r.createdById ? [r.createdById] : [])))];
    const names = await staffNames(this.db.tx, ids);
    return {
      items: rows.map((r) => ({
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        createdBy: r.createdById ? staffRef(names, r.createdById) : null,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }

  async version(id: string, version: number): Promise<DocumentTemplateVersionDetail> {
    if (version < 1 || version > 2_147_483_647) throw apiError(404, 'NOT_FOUND', 'No such version');
    const row = await this.db.tx.documentTemplateVersion.findFirst({
      where: { templateId: id, version },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such version');
    return {
      version: row.version,
      locale: row.locale,
      page: row.page,
      orientation: row.orientation,
      sheet: row.sheet as unknown as Sheet | null,
      front: row.front as unknown as Layout,
      back: row.back as unknown as Layout | null,
      schemaVersion: row.schemaVersion,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async detailExists(id: string): Promise<void> {
    const row = await this.db.tx.documentTemplate.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such template');
  }

  // ── Creating ──────────────────────────────────────────────────────────────────────────────

  /** A copy of a preset or of a template, or a blank one; version 1 written with it. */
  async create(input: CreateTemplateInput): Promise<DocumentTemplateDetail> {
    await this.throttle('create');
    const tenantId = this.context.requireTenantId();
    const userId = this.context.requirePrincipal().userId;
    const tenant = await this.tenant();
    let row: {
      kind: DocumentKind;
      name: string;
      locale: 'bn' | 'en';
      page: 'CR80' | 'A5' | 'A4';
      orientation: 'PORTRAIT' | 'LANDSCAPE';
      sheet: unknown;
      front: unknown;
      back: unknown;
      sourcePresetKey: string | null;
    };
    let source: Prisma.InputJsonValue;
    let copyOf: string | null = null;

    if (input.presetKey !== undefined) {
      // Only a preset offered to this institute's type (or to every type).
      const preset = await this.db.tx.documentTemplatePreset.findFirst({
        where: {
          key: input.presetKey,
          OR: [{ instituteTypeKey: null }, { instituteTypeKey: tenant.instituteType.key }],
        },
      });
      if (!preset) throw apiError(404, 'NOT_FOUND', 'No such preset');
      row = {
        kind: preset.kind,
        name: tenant.defaultLocale === 'bn' ? preset.nameBn : preset.nameEn,
        locale: preset.locale,
        page: preset.page,
        orientation: preset.orientation,
        sheet: preset.sheet,
        front: preset.front,
        back: preset.back,
        sourcePresetKey: preset.key,
      };
      source = { preset: preset.key };
    } else if (input.copyOf !== undefined) {
      const from = await this.db.tx.documentTemplate.findFirst({ where: { id: input.copyOf } });
      if (!from) throw apiError(404, 'NOT_FOUND', 'No such template');
      row = {
        kind: from.kind,
        name: input.name!,
        locale: from.locale,
        page: from.page,
        orientation: from.orientation,
        sheet: from.sheet,
        front: from.front,
        back: from.back,
        sourcePresetKey: from.sourcePresetKey,
      };
      copyOf = from.id;
      source = { copyOf: from.id, version: from.version };
    } else {
      const { kind, page, orientation, name } = input as Required<CreateTemplateInput>;
      const size = pageSize(page, orientation);
      row = {
        kind,
        name,
        locale: input.locale ?? tenant.defaultLocale,
        page,
        orientation,
        sheet: defaultSheet(page, orientation),
        front: blankLayout(kind, size.h),
        back: kind === 'ID_CARD' ? blankLayout(kind, size.h) : null,
        sourcePresetKey: null,
      };
      source = { blank: true };
    }
    await this.requireKind(row.kind);

    const created = await this.db.tx.documentTemplate.create({
      data: {
        tenantId,
        kind: row.kind,
        name: row.name,
        locale: row.locale,
        page: row.page,
        orientation: row.orientation,
        sheet: nullableJson(row.sheet),
        front: json(row.front),
        back: nullableJson(row.back),
        schemaVersion: LAYOUT_VERSION,
        version: 1,
        sourcePresetKey: row.sourcePresetKey,
        createdById: userId,
        updatedById: userId,
      },
      select: { id: true },
    });

    // A copied template's artwork is copied into new files (a file is used in one place), and
    // the copy's layout names the new assets.
    if (copyOf) {
      const map = await this.copyAssets(copyOf, created.id);
      if (map.size > 0) {
        row.front = renameAssets(row.front as Layout, map);
        row.back = row.back ? renameAssets(row.back as Layout, map) : null;
        await this.db.tx.documentTemplate.update({
          where: { id: created.id },
          data: { front: json(row.front), back: nullableJson(row.back) },
          select: { id: true },
        });
      }
    }

    await this.writeVersion(created.id, 1, row);
    await this.audit.record({
      entity: 'document_template',
      entityId: created.id,
      action: 'CREATE',
      newValues: { kind: row.kind, name: row.name, version: 1, source },
    });
    return this.detail(created.id);
  }

  private async copyAssets(fromId: string, toId: string): Promise<Map<string, string>> {
    const tenantId = this.context.requireTenantId();
    const userId = this.context.requirePrincipal().userId;
    const assets = await this.db.tx.documentTemplateAsset.findMany({
      where: { templateId: fromId },
      select: { id: true, fileId: true },
      orderBy: { createdAt: 'asc' },
    });
    const map = new Map<string, string>();
    for (const a of assets) {
      const file = await this.files.get(a.fileId);
      if (!file) continue;
      const stored = await this.files.put({
        kind: 'DOCUMENT_ASSET',
        mime: file.mime,
        bytes: file.bytes,
        width: file.width,
        height: file.height,
      });
      const copy = await this.db.tx.documentTemplateAsset.create({
        data: { tenantId, templateId: toId, fileId: stored.id, createdById: userId },
        select: { id: true },
      });
      map.set(a.id, copy.id);
    }
    return map;
  }

  private writeVersion(
    templateId: string,
    version: number,
    row: {
      locale: 'bn' | 'en';
      page: 'CR80' | 'A5' | 'A4';
      orientation: 'PORTRAIT' | 'LANDSCAPE';
      sheet: unknown;
      front: unknown;
      back: unknown;
    },
  ) {
    return this.db.tx.documentTemplateVersion.create({
      data: {
        tenantId: this.context.requireTenantId(),
        templateId,
        version,
        locale: row.locale,
        page: row.page,
        orientation: row.orientation,
        sheet: nullableJson(row.sheet),
        front: json(row.front),
        back: nullableJson(row.back),
        schemaVersion: LAYOUT_VERSION,
        createdById: this.context.requirePrincipal().userId,
      },
      select: { version: true },
    });
  }

  // ── Changing ──────────────────────────────────────────────────────────────────────────────

  /** The template's row, locked until the transaction ends; 404 when this institute has none. */
  private async lock(id: string): Promise<LockedTemplate> {
    const [row] = await this.db.tx.$queryRaw<LockedTemplate[]>`
      SELECT id, kind, version, archived_at, is_default
      FROM public.document_templates WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such template');
    return row;
  }

  private async lockLive(id: string): Promise<LockedTemplate> {
    const row = await this.lock(id);
    if (row.archived_at) throw apiError(409, 'TEMPLATE_ARCHIVED', 'Restore the template first');
    await this.requireKind(row.kind);
    return row;
  }

  /**
   * Saves the whole template: the row locked, the version compared (409 TEMPLATE_CHANGED when
   * someone saved meanwhile), every side and the sheet validated (422 LAYOUT_INVALID with paths,
   * nothing written), then the template and its next version row; the audit keeps the version
   * numbers only, never the layout.
   */
  async save(id: string, input: SaveTemplateInput): Promise<DocumentTemplateDetail> {
    await this.throttle('save');
    const locked = await this.lockLive(id);
    if (locked.version !== input.expectedVersion) {
      throw apiError(409, 'TEMPLATE_CHANGED', 'Someone saved this template meanwhile', {
        currentVersion: locked.version,
      });
    }
    const issues: LayoutIssue[] = [];
    const front = parseLayout(locked.kind, input.page, input.orientation, input.front, ['front']);
    if (!front.ok) issues.push(...front.issues);
    let back: Layout | null = null;
    if (input.back !== null && input.back !== undefined) {
      const parsed = parseLayout(locked.kind, input.page, input.orientation, input.back, ['back']);
      if (parsed.ok) back = parsed.value;
      else issues.push(...parsed.issues);
    }
    let sheet: Sheet | null = null;
    if (input.sheet !== null && input.sheet !== undefined) {
      const parsed = parseSheet(input.sheet);
      if (!parsed.ok) issues.push(...parsed.issues);
      else if (!sheetFits(input.page, input.orientation, parsed.value)) {
        issues.push({ path: 'sheet', code: 'sheet_does_not_fit' });
      } else sheet = parsed.value;
    }
    if (front.ok) {
      // Artwork only from this template's own assets (P8-C).
      const own = new Set(
        (
          await this.db.tx.documentTemplateAsset.findMany({
            where: { templateId: id },
            select: { id: true },
          })
        ).map((a) => a.id),
      );
      for (const [name, layout] of [
        ['front', front.value],
        ['back', back],
      ] as const) {
        layout?.elements.forEach((e, i) => {
          if (e.type === 'image' && typeof e.source === 'object' && !own.has(e.source.asset)) {
            issues.push({ path: `${name}.elements.${i}.source.asset`, code: 'unknown_asset' });
          }
        });
      }
    }
    if (issues.length > 0 || !front.ok) {
      throw apiError(422, 'LAYOUT_INVALID', 'The template has errors', { issues });
    }

    // Nothing changed: nothing is written (no version, no version row, no audit), so saving the
    // same template again and again does not grow its history (review round 1 of #41).
    const current = await this.db.tx.documentTemplate.findFirstOrThrow({
      where: { id },
      select: {
        name: true,
        locale: true,
        page: true,
        orientation: true,
        sheet: true,
        front: true,
        back: true,
      },
    });
    const same =
      canonicalJson(current) ===
      canonicalJson({
        name: input.name,
        locale: input.locale,
        page: input.page,
        orientation: input.orientation,
        sheet,
        front: front.value,
        back,
      });
    if (same) return this.detail(id);

    const next = locked.version + 1;
    const data = {
      locale: input.locale,
      page: input.page,
      orientation: input.orientation,
      sheet,
      front: front.value,
      back,
    };
    await this.db.tx.documentTemplate.update({
      where: { id },
      data: {
        ...data,
        name: input.name,
        sheet: nullableJson(sheet),
        front: json(front.value),
        back: nullableJson(back),
        schemaVersion: LAYOUT_VERSION,
        version: next,
        updatedById: this.context.requirePrincipal().userId,
      },
      select: { id: true },
    });
    await this.writeVersion(id, next, data);
    await this.audit.record({
      entity: 'document_template',
      entityId: id,
      action: 'UPDATE',
      oldValues: { version: locked.version },
      newValues: { fromVersion: locked.version, toVersion: next },
    });
    return this.detail(id);
  }

  /**
   * Makes the template its kind's default. The kind's lock (an advisory lock on the institute and
   * the kind, held to the end of the transaction) is taken before any row's, so two at once take
   * turns: the second waits, then finds the first's new default and clears it. (Locking the
   * template's own row first and then every row of the kind deadlocked two at once: review round
   * 1 of #41.)
   */
  async makeDefault(id: string): Promise<DocumentTemplateDetail> {
    const target = await this.db.tx.documentTemplate.findFirst({
      where: { id },
      select: { kind: true },
    });
    if (!target) throw apiError(404, 'NOT_FOUND', 'No such template');
    // The kind never changes (no UPDATE grant), so the lock read here still holds for the row.
    const key = `document-default:${this.context.requireTenantId()}:${target.kind}`;
    await this.db.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const locked = await this.lockLive(id);
    if (!locked.is_default) {
      const previous = await this.db.tx.documentTemplate.findFirst({
        where: { kind: locked.kind, isDefault: true },
        select: { id: true },
      });
      if (previous) {
        await this.db.tx.documentTemplate.update({
          where: { id: previous.id },
          data: { isDefault: false, updatedById: this.context.requirePrincipal().userId },
          select: { id: true },
        });
      }
      await this.db.tx.documentTemplate.update({
        where: { id },
        data: { isDefault: true, updatedById: this.context.requirePrincipal().userId },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'document_template',
        entityId: id,
        action: 'UPDATE',
        oldValues: { isDefault: false, previousDefault: previous?.id ?? null },
        newValues: { isDefault: true },
      });
    }
    return this.detail(id);
  }

  /** Archives a template; a default stops being one, so the kind may have none. */
  async archive(id: string): Promise<DocumentTemplateDetail> {
    const locked = await this.lock(id);
    if (!locked.archived_at) {
      await this.db.tx.documentTemplate.update({
        where: { id },
        data: {
          archivedAt: new Date(),
          isDefault: false,
          updatedById: this.context.requirePrincipal().userId,
        },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'document_template',
        entityId: id,
        action: 'UPDATE',
        oldValues: { archived: false, isDefault: locked.is_default },
        newValues: { archived: true, isDefault: false },
      });
    }
    return this.detail(id);
  }

  async restore(id: string): Promise<DocumentTemplateDetail> {
    const locked = await this.lock(id);
    await this.requireKind(locked.kind);
    if (locked.archived_at) {
      await this.db.tx.documentTemplate.update({
        where: { id },
        data: { archivedAt: null, updatedById: this.context.requirePrincipal().userId },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'document_template',
        entityId: id,
        action: 'UPDATE',
        oldValues: { archived: true },
        newValues: { archived: false },
      });
    }
    return this.detail(id);
  }

  // ── For printing ──────────────────────────────────────────────────────────────────────────

  /** A live template of the kind with its current layout (404; 422 KIND_MISMATCH). */
  async forPrint(id: string, kind: DocumentKind) {
    const row = await this.db.tx.documentTemplate.findFirst({ where: { id } });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such template');
    if (row.kind !== kind) {
      throw apiError(422, 'KIND_MISMATCH', 'This template prints another kind of document', {
        kind: row.kind,
      });
    }
    if (row.archivedAt) throw apiError(409, 'TEMPLATE_ARCHIVED', 'Restore the template first');
    await this.requireKind(row.kind);
    return {
      id: row.id,
      version: row.version,
      kind: row.kind,
      name: row.name,
      locale: row.locale,
      page: row.page,
      orientation: row.orientation,
      sheet: row.sheet as unknown as Sheet | null,
      front: row.front as unknown as Layout,
      back: row.back as unknown as Layout | null,
    };
  }
}

/** The layout with each `{ asset }` renamed (a copied template's new artwork). */
function renameAssets(layout: Layout, map: Map<string, string>): Layout {
  if (layoutAssetIds(layout).length === 0) return layout;
  return {
    ...layout,
    elements: layout.elements.map((e) =>
      e.type === 'image' && typeof e.source === 'object' && map.has(e.source.asset)
        ? { ...e, source: { asset: map.get(e.source.asset)! } }
        : e,
    ),
  };
}
