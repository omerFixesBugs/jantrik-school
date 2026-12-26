import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WebsitePage, WebsitePageKind } from '@jantrik/db';
import {
  WEBSITE_PAGE_KINDS,
  WEBSITE_PAGE_PATHS,
  WEBSITE_SNAPSHOT_VERSION,
  WEBSITE_TEMPLATE_TOKENS,
  canonicalJson,
  websiteBlockSchema,
  websiteStarterPages,
  type BiText,
  type LabelKey,
  type UpdateWebsitePage,
  type WebsiteBlock,
  type WebsiteMenuEntry,
  type WebsitePageSummary,
  type WebsitePageView,
  type WebsiteSettingsSave,
  type WebsiteSettingsView,
  type WebsiteSnapshot,
  type WebsiteSocialLink,
  type WebsiteTemplate,
} from '@jantrik/shared';
import { AppearanceService } from '../appearance/appearance.module.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { InstituteProfileService } from '../institute/institute-profile.module.js';
import { Db } from '../tenancy/db.service.js';
import { fileRef, websiteSocialLinks } from './website-views.js';

type MenuKind = WebsiteMenuEntry['kind'];

/** A stored page's blocks: each one the schema still takes (a stored value is never trusted). */
export function storedBlocks(value: Prisma.JsonValue): WebsiteBlock[] {
  if (!Array.isArray(value)) return [];
  const out: WebsiteBlock[] = [];
  for (const raw of value) {
    const parsed = websiteBlockSchema.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

const bi = (bn: string | null, en: string | null): BiText => ({ bn: bn ?? '', en: en ?? '' });

const pageSummary = (r: WebsitePage): WebsitePageSummary => ({
  kind: r.kind,
  title: bi(r.titleBn, r.titleEn),
  inMenu: r.inMenu,
  sortOrder: r.sortOrder,
  edited: r.updatedById !== null,
  updatedAt: r.updatedAt.toISOString(),
});

const pageView = (r: WebsitePage): WebsitePageView => ({
  ...pageSummary(r),
  blocks: storedBlocks(r.blocks),
});

/** What an audit entry says of a page's blocks: how many of each type (never their text). */
const blockCounts = (blocks: readonly { type: string }[]) =>
  blocks.reduce<Record<string, number>>(
    (acc, b) => ({ ...acc, [b.type]: (acc[b.type] ?? 0) + 1 }),
    {},
  );

/**
 * The institute website's settings, pages and preview (item 8c, docs/website.md). OWNER/ADMIN
 * only (the controller's roles); nothing here is public (phase 1). Pages are made from the
 * template on the first read (P2-8c.16); edits send the copy's `updatedAt` (409 STALE); every
 * write is audited. One write at a time per institute (`lockSite`).
 */
@Injectable()
export class WebsiteService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly profile: InstituteProfileService,
    private readonly appearance: AppearanceService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** The website's writes of one institute, one at a time (settings, pages, posts' cap). */
  async lockSite(): Promise<void> {
    const key = `website:${this.tenantId}`;
    await this.db.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  // ─────────────────────────── Labels and pages ───────────────────────────

  /** The institute's words for the template's tokens (its own, else its type's). */
  private async labels(): Promise<Partial<Record<LabelKey, BiText>>> {
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { instituteTypeId: true } });
    const keys = Object.keys(WEBSITE_TEMPLATE_TOKENS);
    const [own, defaults] = await Promise.all([
      tx.tenantLabel.findMany({ where: { key: { in: keys } } }),
      tx.templateLabel.findMany({
        where: { instituteTypeId: tenant.instituteTypeId, key: { in: keys } },
      }),
    ]);
    const out: Partial<Record<LabelKey, BiText>> = {};
    for (const key of keys) {
      const row = own.find((x) => x.key === key) ?? defaults.find((x) => x.key === key);
      if (row) out[key as LabelKey] = { bn: row.valueBn, en: row.valueEn };
    }
    return out;
  }

  private async template(): Promise<WebsiteTemplate> {
    const row = await this.db.tx.websiteSettings.findFirst({ select: { template: true } });
    return row?.template ?? 'CLASSIC';
  }

  /**
   * Every fixed page, in menu order, made from the template the first time (P2-8c.16). A
   * read-only (archived) institute writes nothing: its missing pages are the template's, unsaved.
   */
  async ensurePages(): Promise<WebsitePage[]> {
    const tx = this.db.tx;
    const order = { orderBy: [{ sortOrder: 'asc' as const }, { kind: 'asc' as const }] };
    let rows = await tx.websitePage.findMany(order);
    if (rows.length >= WEBSITE_PAGE_KINDS.length) return rows;
    const have = new Set(rows.map((r) => r.kind));
    const missing = websiteStarterPages(await this.template(), await this.labels()).filter(
      (p) => !have.has(p.kind),
    );
    const data = missing.map((p) => ({
      tenantId: this.tenantId,
      kind: p.kind,
      titleBn: p.title.bn,
      titleEn: p.title.en || null,
      blocks: p.blocks as unknown as Prisma.InputJsonValue,
      sortOrder: p.sortOrder,
      inMenu: p.inMenu,
    }));
    const tenant = await tx.tenant.findFirstOrThrow({ select: { status: true } });
    if (tenant.status === 'ARCHIVED') {
      const now = new Date(0);
      const virtual = data.map(
        (d) =>
          ({
            ...d,
            id: '',
            updatedById: null,
            createdAt: now,
            updatedAt: now,
          }) as WebsitePage,
      );
      return [...rows, ...virtual].sort((a, b) => a.sortOrder - b.sortOrder);
    }
    await tx.websitePage.createMany({ data, skipDuplicates: true });
    rows = await tx.websitePage.findMany(order);
    return rows;
  }

  /** GET /website/pages. */
  async pages(): Promise<WebsitePageSummary[]> {
    return (await this.ensurePages()).map(pageSummary);
  }

  /** GET /website/pages/:kind. */
  async page(kind: WebsitePageKind): Promise<WebsitePageView> {
    const row = (await this.ensurePages()).find((r) => r.kind === kind)!;
    return pageView(row);
  }

  /** PATCH /website/pages/:kind: the title or the blocks, from the copy the editor opened on. */
  async updatePage(kind: WebsitePageKind, input: UpdateWebsitePage): Promise<WebsitePageView> {
    await this.lockSite();
    const before = (await this.ensurePages()).find((r) => r.kind === kind)!;
    if (before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this page meanwhile: reload and try again');
    }
    const data: Prisma.WebsitePageUpdateInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    const oldBlocks = storedBlocks(before.blocks);
    if (input.title) {
      const titleEn = input.title.en || null;
      if (input.title.bn !== before.titleBn || titleEn !== before.titleEn) {
        data.titleBn = input.title.bn;
        data.titleEn = titleEn;
        oldValues['title'] = { bn: before.titleBn, en: before.titleEn };
        newValues['title'] = { bn: input.title.bn, en: titleEn };
      }
    }
    // jsonb reads back with its own key order: compare key-sorted.
    if (input.blocks && canonicalJson(input.blocks) !== canonicalJson(oldBlocks)) {
      await this.checkPictures(input.blocks);
      data.blocks = input.blocks as unknown as Prisma.InputJsonValue;
      oldValues['blocks'] = blockCounts(oldBlocks);
      newValues['blocks'] = blockCounts(input.blocks);
    }
    if (Object.keys(data).length === 0) return pageView(before);
    const after = await this.db.tx.websitePage.update({
      where: { id: before.id },
      data: { ...data, updatedBy: { connect: { id: this.userId } } },
    });
    await this.audit.record({
      entity: 'website_page',
      entityId: before.id,
      action: 'UPDATE',
      oldValues: { kind, ...oldValues },
      newValues: { kind, ...newValues },
    });
    return pageView(after);
  }

  /** An image block names one of the institute's gallery pictures (P2-8c.13). */
  private async checkPictures(blocks: readonly WebsiteBlock[]): Promise<void> {
    const ids = [...new Set(blocks.flatMap((b) => (b.type === 'image' ? [b.itemId] : [])))];
    if (ids.length === 0) return;
    const found = await this.db.tx.websiteGalleryItem.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    const known = new Set(found.map((f) => f.id));
    const missing = ids.find((id) => !known.has(id));
    if (missing) {
      throw apiError(422, 'PICTURE_NOT_FOUND', 'Choose a picture from the gallery', {
        itemId: missing,
      });
    }
  }

  // ─────────────────────────── Settings ───────────────────────────

  /** GET /website/settings: the defaults until the first save. */
  async settings(): Promise<WebsiteSettingsView> {
    const tx = this.db.tx;
    const [row, pages, profile, tenant] = await Promise.all([
      tx.websiteSettings.findFirst(),
      this.ensurePages(),
      this.profile.get(),
      tx.tenant.findFirstOrThrow({ select: { slug: true } }),
    ]);
    return {
      template: row?.template ?? 'CLASSIC',
      themePreset: row?.themePreset ?? null,
      addressBn: row?.contactAddressBn ?? null,
      addressEn: row?.contactAddressEn ?? null,
      phone: row?.contactPhone ?? null,
      email: row?.contactEmail ?? null,
      mapUrl: row?.mapUrl ?? null,
      social: websiteSocialLinks(row?.socialLinks),
      searchDescriptionBn: row?.searchDescriptionBn ?? null,
      searchDescriptionEn: row?.searchDescriptionEn ?? null,
      menu: pages
        .filter((p) => p.kind !== 'HOME')
        .map((p) => ({ kind: p.kind as MenuKind, inMenu: p.inMenu })),
      profile: {
        nameBn: profile.nameBn ?? profile.registeredName,
        nameEn: profile.nameEn,
        addressBn: profile.addressBn,
        addressEn: profile.addressEn,
        phone: profile.phone,
        email: profile.email,
      },
      slug: tenant.slug,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  /**
   * PUT /website/settings: the whole form from the copy it opened on (null: never saved). The
   * menu's order and visibility are the pages' (P2-8c.14); a new template re-makes the pages
   * nobody has edited yet (P2-8c.16).
   */
  async saveSettings(input: WebsiteSettingsSave): Promise<WebsiteSettingsView> {
    await this.lockSite();
    const tx = this.db.tx;
    const before = await tx.websiteSettings.findFirst();
    const stale = before
      ? input.updatedAt === null ||
        before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()
      : input.updatedAt !== null;
    if (stale) {
      throw apiError(409, 'STALE', 'Someone changed the settings meanwhile: reload and try again');
    }
    const fields = {
      template: input.template,
      themePreset: input.themePreset,
      contactAddressBn: input.addressBn,
      contactAddressEn: input.addressEn,
      contactPhone: input.phone,
      contactEmail: input.email,
      mapUrl: input.mapUrl,
      socialLinks: input.social as unknown as Prisma.InputJsonValue,
      searchDescriptionBn: input.searchDescriptionBn,
      searchDescriptionEn: input.searchDescriptionEn,
    };
    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      const was = before ? (before as Record<string, unknown>)[key] : undefined;
      if (!before || canonicalJson(was ?? null) !== canonicalJson(value ?? null)) {
        if (before) oldValues[key] = was ?? null;
        newValues[key] = value ?? null;
      }
    }

    const pages = await this.ensurePages();
    const menuBefore = pages
      .filter((p) => p.kind !== 'HOME')
      .map((p) => `${p.kind}${p.inMenu ? '' : ':hidden'}`);
    const menuAfter = input.menu.map((m) => `${m.kind}${m.inMenu ? '' : ':hidden'}`);
    const menuChanged = menuBefore.join() !== menuAfter.join();

    // The settings row is the form's copy: any change, the menu's too, moves its `updated_at`,
    // so a second person saving from an older copy is 409 STALE rather than undoing this.
    const row = before
      ? Object.keys(newValues).length > 0 || menuChanged
        ? await tx.websiteSettings.update({
            where: { id: before.id },
            data: { ...fields, updatedById: this.userId },
          })
        : before
      : await tx.websiteSettings.create({
          data: { tenantId: this.tenantId, ...fields, updatedById: this.userId },
        });

    // Before the first save the pages were made from the default template.
    const templateChanged = (before?.template ?? 'CLASSIC') !== input.template;
    if (templateChanged) {
      const starters = websiteStarterPages(input.template, await this.labels());
      for (const page of pages.filter((p) => p.updatedById === null)) {
        const starter = starters.find((s) => s.kind === page.kind)!;
        await tx.websitePage.update({
          where: { id: page.id },
          data: {
            titleBn: starter.title.bn,
            titleEn: starter.title.en || null,
            blocks: starter.blocks as unknown as Prisma.InputJsonValue,
          },
        });
      }
    }
    if (menuChanged) {
      for (const [i, entry] of input.menu.entries()) {
        const page = pages.find((p) => p.kind === entry.kind)!;
        if (page.sortOrder !== i + 1 || page.inMenu !== entry.inMenu) {
          await tx.websitePage.update({
            where: { id: page.id },
            data: { sortOrder: i + 1, inMenu: entry.inMenu },
          });
        }
      }
      oldValues['menu'] = menuBefore;
      newValues['menu'] = menuAfter;
    }
    if (Object.keys(newValues).length > 0) {
      await this.audit.record({
        entity: 'website_settings',
        entityId: row.id,
        action: before ? 'UPDATE' : 'CREATE',
        ...(before ? { oldValues: oldValues as Prisma.InputJsonValue } : {}),
        newValues: newValues as Prisma.InputJsonValue,
      });
    }
    return this.settings();
  }

  // ─────────────────────────── The preview ───────────────────────────

  /**
   * GET /website/preview: the whole draft as one snapshot, the shape the public part will read
   * (phase 3). Only the institute's own texts, its profile's contact details and logo, its public
   * notices and pictures: no student data (P2-8c.3).
   */
  async preview(): Promise<WebsiteSnapshot> {
    const tx = this.db.tx;
    const pages = await this.ensurePages();
    const [row, profile, appearance, tenant, posts, items] = await Promise.all([
      tx.websiteSettings.findFirst(),
      this.profile.get(),
      this.appearance.get(),
      tx.tenant.findFirstOrThrow({ select: { slug: true } }),
      tx.websitePost.findMany({
        orderBy: [{ pinned: 'desc' }, { postedOn: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          titleBn: true,
          titleEn: true,
          bodyBn: true,
          bodyEn: true,
          postedOn: true,
          pinned: true,
        },
      }),
      tx.websiteGalleryItem.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          imageFileId: true,
          albumBn: true,
          albumEn: true,
          captionBn: true,
          captionEn: true,
        },
      }),
    ]);
    const metas = new Map(
      (await this.files.metaMany(items.map((i) => i.imageFileId))).map((m) => [m.id, m]),
    );
    const address =
      row?.contactAddressBn || row?.contactAddressEn
        ? bi(row.contactAddressBn, row.contactAddressEn)
        : profile.addressBn || profile.addressEn
          ? bi(profile.addressBn, profile.addressEn)
          : null;
    const description =
      row?.searchDescriptionBn || row?.searchDescriptionEn
        ? bi(row.searchDescriptionBn, row.searchDescriptionEn)
        : null;
    const social: WebsiteSocialLink[] = websiteSocialLinks(row?.socialLinks);
    return {
      version: WEBSITE_SNAPSHOT_VERSION,
      template: row?.template ?? 'CLASSIC',
      theme: row?.themePreset
        ? { preset: row.themePreset, accent: null }
        : { preset: appearance.preset, accent: appearance.accent },
      institute: {
        slug: tenant.slug,
        name: bi(profile.nameBn ?? profile.registeredName, profile.nameEn),
        logo: profile.logo,
      },
      contact: {
        address,
        phone: row?.contactPhone ?? profile.phone,
        email: row?.contactEmail ?? profile.email,
        mapUrl: row?.mapUrl ?? null,
        social,
      },
      description,
      menu: ['HOME', ...pages.filter((p) => p.kind !== 'HOME' && p.inMenu).map((p) => p.kind)],
      pages: pages.map((p) => ({
        kind: p.kind,
        path: WEBSITE_PAGE_PATHS[p.kind],
        title: bi(p.titleBn, p.titleEn),
        inMenu: p.inMenu,
        blocks: storedBlocks(p.blocks),
      })),
      posts: posts.map((p) => ({
        id: p.id,
        title: bi(p.titleBn, p.titleEn),
        body: bi(p.bodyBn, p.bodyEn),
        postedOn: p.postedOn.toISOString().slice(0, 10),
        pinned: p.pinned,
      })),
      pictures: items.flatMap((i) => {
        const meta = metas.get(i.imageFileId);
        if (!meta) return [];
        const image = fileRef(meta);
        return [
          {
            id: i.id,
            fileId: image.id,
            album: bi(i.albumBn, i.albumEn),
            caption: bi(i.captionBn, i.captionEn),
            width: image.width,
            height: image.height,
          },
        ];
      }),
      admissionPath: `/apply/${tenant.slug}`,
    };
  }
}
