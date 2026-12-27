import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WebsiteOwnPage, WebsitePage, WebsitePageKind } from '@jantrik/db';
import {
  WEBSITE_PAGE_KINDS,
  WEBSITE_PAGE_PATHS,
  WEBSITE_PERSON_GROUPS,
  WEBSITE_SNAPSHOT_VERSION,
  WEBSITE_TEMPLATE_TOKENS,
  canonicalJson,
  websiteBlockSchema,
  websiteOwnPageSitePath,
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
  type WebsiteSnapshotPage,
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

type FixedMenuKind = Exclude<WebsitePageKind, 'HOME'>;

/**
 * A page after home in the menu's order (P2-8c.25): a fixed page or an own page, by place; on the
 * same place a fixed page first (in the kinds' order), then own pages by age, then by id (two
 * made in the same millisecond keep one order).
 */
type MenuItem<O extends OwnMenuRow = OwnMenuRow> =
  | { kind: FixedMenuKind; own: null; page: WebsitePage; sortOrder: number; inMenu: boolean }
  | { kind: 'OWN'; own: O; page: null; sortOrder: number; inMenu: boolean };

/** What the menu needs of an own page (the settings never load the blocks). */
type OwnMenuRow = Pick<WebsiteOwnPage, 'id' | 'path' | 'sortOrder' | 'inMenu' | 'createdAt'>;
const OWN_MENU_SELECT = {
  id: true,
  path: true,
  sortOrder: true,
  inMenu: true,
  createdAt: true,
} as const;

function menuItems<O extends OwnMenuRow>(
  pages: readonly WebsitePage[],
  own: readonly O[],
): MenuItem<O>[] {
  const items: MenuItem<O>[] = [
    ...pages
      .filter((p) => p.kind !== 'HOME')
      .map((p) => ({
        kind: p.kind as FixedMenuKind,
        own: null,
        page: p,
        sortOrder: p.sortOrder,
        inMenu: p.inMenu,
      })),
    ...own.map((o) => ({
      kind: 'OWN' as const,
      own: o,
      page: null,
      sortOrder: o.sortOrder,
      inMenu: o.inMenu,
    })),
  ];
  const rank = (i: MenuItem) =>
    i.own ? WEBSITE_PAGE_KINDS.length : WEBSITE_PAGE_KINDS.indexOf(i.kind);
  return items.sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      rank(a) - rank(b) ||
      (a.own && b.own
        ? a.own.createdAt.getTime() - b.own.createdAt.getTime() ||
          (a.own.id < b.own.id ? -1 : a.own.id > b.own.id ? 1 : 0)
        : 0),
  );
}

/** A menu item as the settings show it, and as the audit names it (an own page by its path). */
const menuEntry = (i: MenuItem): WebsiteMenuEntry => ({
  kind: i.kind,
  ownPageId: i.own?.id ?? null,
  inMenu: i.inMenu,
});
const menuLabel = (i: { kind: string; path: string | null; inMenu: boolean }) =>
  `${i.path ? websiteOwnPageSitePath(i.path) : i.kind}${i.inMenu ? '' : ':hidden'}`;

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
export const blockCounts = (blocks: readonly { type: string }[]) =>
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

  /** The place after the menu's last page, fixed or own (P2-8c.25). */
  async menuEnd(): Promise<number> {
    const tx = this.db.tx;
    const [fixed, own] = await Promise.all([
      tx.websitePage.aggregate({ _max: { sortOrder: true } }),
      tx.websiteOwnPage.aggregate({ _max: { sortOrder: true } }),
    ]);
    return Math.max(fixed._max.sortOrder ?? 0, own._max.sortOrder ?? 0) + 1;
  }

  /**
   * Every fixed page, in menu order, made from the template the first time (P2-8c.16). A page
   * kind added later (PEOPLE, phase 2a) joins the end of an existing site's menu (P2-8c.25). A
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
    // website_pages_sort_order allows 0–20: the menu after home has at most 16 places.
    let next = rows.length === 0 ? null : await this.menuEnd();
    const data = missing.map((p) => ({
      tenantId: this.tenantId,
      kind: p.kind,
      titleBn: p.title.bn,
      titleEn: p.title.en || null,
      blocks: p.blocks as unknown as Prisma.InputJsonValue,
      sortOrder: next === null ? p.sortOrder : Math.min(next++, 20),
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
  async checkPictures(blocks: readonly WebsiteBlock[]): Promise<void> {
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

  /** The institute's own pages for the menu (phase 2a), any order (menuItems orders them). */
  private ownPages(): Promise<OwnMenuRow[]> {
    return this.db.tx.websiteOwnPage.findMany({ select: OWN_MENU_SELECT });
  }

  /** GET /website/settings: the defaults until the first save. */
  async settings(): Promise<WebsiteSettingsView> {
    const tx = this.db.tx;
    const [row, pages, own, profile, tenant] = await Promise.all([
      tx.websiteSettings.findFirst(),
      this.ensurePages(),
      this.ownPages(),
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
      menu: menuItems(pages, own).map(menuEntry),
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
   * menu's order and visibility are the pages', fixed and own, written to both tables in this one
   * call (P2-8c.14, P2-8c.25); a menu that does not name every own page once is 409 STALE (one was
   * added or deleted meanwhile). A new template re-makes the pages nobody has edited yet
   * (P2-8c.16).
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
    const own = await this.ownPages();
    const asked = input.menu.flatMap((m) => (m.ownPageId ? [m.ownPageId] : []));
    if (asked.length !== own.length || !own.every((o) => asked.includes(o.id))) {
      throw apiError(409, 'STALE', 'The website’s pages changed meanwhile: reload and try again');
    }
    const items = menuItems(pages, own);
    const menuBefore = items.map((i) =>
      menuLabel({ kind: i.kind, path: i.own?.path ?? null, inMenu: i.inMenu }),
    );
    const menuAfter = input.menu.map((m) =>
      menuLabel({
        kind: m.kind,
        path: own.find((o) => o.id === m.ownPageId)?.path ?? null,
        inMenu: m.inMenu,
      }),
    );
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
      // Home is 0; the others take 1, 2, … in the order sent (at most 16 places).
      for (const [i, entry] of input.menu.entries()) {
        const place = i + 1;
        if (entry.ownPageId) {
          const page = own.find((o) => o.id === entry.ownPageId)!;
          if (page.sortOrder !== place || page.inMenu !== entry.inMenu) {
            await tx.websiteOwnPage.update({
              where: { id: page.id },
              data: { sortOrder: place, inMenu: entry.inMenu },
            });
          }
          continue;
        }
        const page = pages.find((p) => p.kind === entry.kind)!;
        if (page.sortOrder !== place || page.inMenu !== entry.inMenu) {
          await tx.websitePage.update({
            where: { id: page.id },
            data: { sortOrder: place, inMenu: entry.inMenu },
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
    const [row, profile, appearance, tenant, posts, items, own, people] = await Promise.all([
      tx.websiteSettings.findFirst(),
      this.profile.get(),
      this.appearance.get(),
      tx.tenant.findFirstOrThrow({ select: { slug: true } }),
      tx.websitePost.findMany({
        // Every order here ends with the id: the snapshot's hash must not move between two reads
        // of the same draft (a false "changes not yet published", P2-8c.29).
        orderBy: [{ pinned: 'desc' }, { postedOn: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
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
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          imageFileId: true,
          albumBn: true,
          albumEn: true,
          captionBn: true,
          captionEn: true,
        },
      }),
      tx.websiteOwnPage.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      // Names, designations and a picture only: there is no phone or e-mail column (P2-8c.3).
      tx.websitePerson.findMany({
        orderBy: [{ group: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          group: true,
          nameBn: true,
          nameEn: true,
          designationBn: true,
          designationEn: true,
          photoItemId: true,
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
    const pictures = items.flatMap((i) => {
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
    });
    const shown = new Set(pictures.map((p) => p.id));
    const home = pages.find((p) => p.kind === 'HOME');
    const snapshotPages: WebsiteSnapshotPage[] = [
      ...(home
        ? [
            {
              kind: home.kind,
              id: null,
              path: WEBSITE_PAGE_PATHS.HOME,
              title: bi(home.titleBn, home.titleEn),
              inMenu: true,
              blocks: storedBlocks(home.blocks),
            },
          ]
        : []),
      ...menuItems(pages, own).map((i) =>
        i.own
          ? {
              kind: 'OWN' as const,
              id: i.own.id,
              path: websiteOwnPageSitePath(i.own.path),
              title: bi(i.own.titleBn, i.own.titleEn),
              inMenu: i.own.inMenu,
              blocks: storedBlocks(i.own.blocks),
            }
          : {
              kind: i.page.kind,
              id: null,
              path: WEBSITE_PAGE_PATHS[i.page.kind],
              title: bi(i.page.titleBn, i.page.titleEn),
              inMenu: i.page.inMenu,
              blocks: storedBlocks(i.page.blocks),
            },
      ),
    ];
    const groupOrder = (g: string) => WEBSITE_PERSON_GROUPS.indexOf(g as never);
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
      menu: snapshotPages.filter((p) => p.inMenu).map((p) => p.path),
      pages: snapshotPages,
      posts: posts.map((p) => ({
        id: p.id,
        title: bi(p.titleBn, p.titleEn),
        body: bi(p.bodyBn, p.bodyEn),
        postedOn: p.postedOn.toISOString().slice(0, 10),
        pinned: p.pinned,
      })),
      pictures,
      // By group (the snapshot's order: TEACHER, STAFF, COMMITTEE), each in its place.
      people: [...people]
        .sort((a, b) => groupOrder(a.group) - groupOrder(b.group))
        .map((p) => ({
          id: p.id,
          group: p.group,
          name: bi(p.nameBn, p.nameEn),
          designation: bi(p.designationBn, p.designationEn),
          pictureId: p.photoItemId && shown.has(p.photoItemId) ? p.photoItemId : null,
        })),
      admissionPath: `/apply/${tenant.slug}`,
    };
  }
}
