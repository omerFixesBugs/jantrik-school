import { Injectable } from '@nestjs/common';
import type { DocumentKind } from '@jantrik/db';
import type { DocumentLayout, Layout, Sheet } from '@jantrik/shared';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';

/** A report card is one A4 portrait page: a marksheet's bands are laid out on that page only. */
export const isMarksheetPage = (t: { page: string; orientation: string }): boolean =>
  t.page === 'A4' && t.orientation === 'PORTRAIT';

/**
 * The layout an exam paper prints with (sprint 1 P9b, Tasks 13 and 14): the institute's default
 * template of the kind at its current version (a live one: archiving clears the default), or, for
 * an admit card without a template of its own, the preset in the institute's language. The exams
 * module reads documents' templates only through this (CLAUDE.md rule 4).
 */
@Injectable()
export class DocumentLayouts {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
  ) {}

  /** The kind's default template at its current version, or null. */
  async defaultTemplate(kind: DocumentKind): Promise<DocumentLayout | null> {
    const row = await this.db.tx.documentTemplate.findFirst({
      where: { kind, isDefault: true, archivedAt: null },
      orderBy: { id: 'asc' },
    });
    if (!row) return null;
    return {
      templateId: row.id,
      version: row.version,
      presetKey: null,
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

  /**
   * A report card's header, footer and watermark (S29): the default MARKSHEET template, when it is
   * laid out on A4 portrait (the report card's page); null prints today's header.
   */
  async marksheetLayout(): Promise<DocumentLayout | null> {
    const own = await this.defaultTemplate('MARKSHEET');
    return own && isMarksheetPage(own) ? own : null;
  }

  /**
   * An admit card's layout: the default ADMIT_CARD template, else the preset for the institute's
   * type (or every type) in its own language first, the type's default next (P9-V: the preset
   * reproduces today's card).
   */
  async admitCardLayout(): Promise<DocumentLayout> {
    const own = await this.defaultTemplate('ADMIT_CARD');
    if (own) return own;
    const tenant = await this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.context.requireTenantId() },
      select: { defaultLocale: true, instituteType: { select: { key: true } } },
    });
    const presets = await this.db.tx.documentTemplatePreset.findMany({
      where: {
        kind: 'ADMIT_CARD',
        OR: [{ instituteTypeKey: null }, { instituteTypeKey: tenant.instituteType.key }],
      },
      orderBy: [{ sortOrder: 'asc' }],
    });
    const rank = (p: (typeof presets)[number]) =>
      (p.locale === tenant.defaultLocale ? 0 : 2) + (p.isDefault ? 0 : 1);
    const preset = [...presets].sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder)[0];
    if (!preset) throw new Error('No admit card preset: load the templates (seed-templates)');
    return {
      templateId: null,
      version: null,
      presetKey: preset.key,
      kind: preset.kind,
      name: preset.locale === 'bn' ? preset.nameBn : preset.nameEn,
      locale: preset.locale,
      page: preset.page,
      orientation: preset.orientation,
      sheet: preset.sheet as unknown as Sheet | null,
      front: preset.front as unknown as Layout,
      back: preset.back as unknown as Layout | null,
    };
  }
}
