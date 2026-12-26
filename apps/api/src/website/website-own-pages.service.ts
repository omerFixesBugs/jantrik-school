import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, WebsiteOwnPage } from '@jantrik/db';
import {
  WEBSITE_LIMITS,
  canonicalJson,
  type CreateWebsiteOwnPage,
  type UpdateWebsiteOwnPage,
  type WebsiteOwnPagesView,
  type WebsiteOwnPageView,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { ownPageSummary } from './website-views.js';
import { WebsiteService, blockCounts, storedBlocks } from './website.service.js';

const ownPageView = (r: WebsiteOwnPage): WebsiteOwnPageView => ({
  ...ownPageSummary(r),
  blocks: storedBlocks(r.blocks),
});

/** A path already used by another own page of the site (P2-8c.26). */
const pathTaken = () => apiError(409, 'PATH_TAKEN', 'Another page of the website has this address');

/**
 * The institute's own pages (item 8c phase 2a, docs/website.md, P2-8c.21, P2-8c.24, P2-8c.26):
 * at most 10, each at /p/<path> with the same blocks as a fixed page; deleted when the institute
 * wants (a fixed page never is). A new page joins the end of the menu, out of it until the
 * settings show it (P2-8c.25). OWNER/ADMIN only; writes under the site's lock; edits from the
 * copy the form opened on (409 STALE); every write audited. Nothing is public.
 */
@Injectable()
export class WebsiteOwnPagesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly site: WebsiteService,
  ) {}

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** GET /website/own-pages: in menu order. */
  async list(): Promise<WebsiteOwnPagesView> {
    const rows = await this.db.tx.websiteOwnPage.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { pages: rows.map(ownPageSummary), max: WEBSITE_LIMITS.ownPages };
  }

  /** GET /website/own-pages/:id. */
  async one(id: string): Promise<WebsiteOwnPageView> {
    const row = await this.db.tx.websiteOwnPage.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Page not found');
    return ownPageView(row);
  }

  /** 409 PATH_TAKEN when another own page has the path (the unique key says so too). */
  private async assertPathFree(path: string, except: string | null): Promise<void> {
    const other = await this.db.tx.websiteOwnPage.findFirst({
      where: { path, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (other) throw pathTaken();
  }

  /** POST /website/own-pages: a page with no blocks yet, at the menu's end, out of the menu. */
  async create(input: CreateWebsiteOwnPage): Promise<WebsiteOwnPageView> {
    await this.site.lockSite();
    const tx = this.db.tx;
    if ((await tx.websiteOwnPage.count()) >= WEBSITE_LIMITS.ownPages) {
      throw apiError(409, 'OWN_PAGES_FULL', 'The website holds the most pages of its own it can', {
        max: WEBSITE_LIMITS.ownPages,
      });
    }
    await this.assertPathFree(input.path, null);
    // The fixed pages first (made from the template on the first read), so it goes after them.
    await this.site.ensurePages();
    const row = await tx.websiteOwnPage.create({
      data: {
        tenantId: this.context.requireTenantId(),
        path: input.path,
        titleBn: input.title.bn,
        titleEn: input.title.en || null,
        blocks: [],
        sortOrder: Math.min(await this.site.menuEnd(), 100),
        inMenu: false,
        createdById: this.userId,
        updatedById: this.userId,
      },
    });
    await this.audit.record({
      entity: 'website_own_page',
      entityId: row.id,
      action: 'CREATE',
      newValues: { path: row.path, title: row.titleBn },
    });
    return ownPageView(row);
  }

  /** PATCH /website/own-pages/:id: the path, the name or the blocks, from the form's copy. */
  async update(id: string, input: UpdateWebsiteOwnPage): Promise<WebsiteOwnPageView> {
    await this.site.lockSite();
    const tx = this.db.tx;
    const before = await tx.websiteOwnPage.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Page not found');
    if (before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this page meanwhile: reload and try again');
    }
    const data: Prisma.WebsiteOwnPageUncheckedUpdateInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    if (input.path !== undefined && input.path !== before.path) {
      await this.assertPathFree(input.path, id);
      data.path = input.path;
      oldValues['path'] = before.path;
      newValues['path'] = input.path;
    }
    if (input.title) {
      const titleEn = input.title.en || null;
      if (input.title.bn !== before.titleBn || titleEn !== before.titleEn) {
        data.titleBn = input.title.bn;
        data.titleEn = titleEn;
        oldValues['title'] = { bn: before.titleBn, en: before.titleEn };
        newValues['title'] = { bn: input.title.bn, en: titleEn };
      }
    }
    const oldBlocks = storedBlocks(before.blocks);
    // jsonb reads back with its own key order: compare key-sorted.
    if (input.blocks && canonicalJson(input.blocks) !== canonicalJson(oldBlocks)) {
      await this.site.checkPictures(input.blocks);
      data.blocks = input.blocks as unknown as Prisma.InputJsonValue;
      oldValues['blocks'] = blockCounts(oldBlocks);
      newValues['blocks'] = blockCounts(input.blocks);
    }
    if (Object.keys(data).length === 0) return ownPageView(before);
    const after = await tx.websiteOwnPage.update({
      where: { id },
      data: { ...data, updatedById: this.userId },
    });
    await this.audit.record({
      entity: 'website_own_page',
      entityId: id,
      action: 'UPDATE',
      oldValues: { path: before.path, ...oldValues },
      newValues: { path: after.path, ...newValues },
    });
    return ownPageView(after);
  }

  /** DELETE /website/own-pages/:id: the page and its place in the menu (P2-8c.21). */
  async remove(id: string): Promise<void> {
    await this.site.lockSite();
    const tx = this.db.tx;
    const before = await tx.websiteOwnPage.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Page not found');
    await tx.websiteOwnPage.delete({ where: { id } });
    await this.audit.record({
      entity: 'website_own_page',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        path: before.path,
        title: before.titleBn,
        blocks: blockCounts(storedBlocks(before.blocks)),
      },
    });
  }
}
