import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  WEBSITE_LIMITS,
  dateToDb,
  noticeCopyRefusal,
  todayAt,
  type CreateWebsitePost,
  type IsoDate,
  type UpdateWebsitePost,
  type WebsitePostView,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { NoticesService } from '../notices/notices.service.js';
import { Db } from '../tenancy/db.service.js';
import { postView } from './website-views.js';
import { WebsiteService } from './website.service.js';

/** Characters the website's text never holds (the CHECKs): controls and direction overrides. */
// eslint-disable-next-line no-control-regex
const CONTROLS_IN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
// eslint-disable-next-line no-control-regex
const CONTROLS_IN_LINE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

/** Why a notice stays off the website (P2-8c.17), in the API's English. */
const REFUSAL_TEXT = {
  NOTICE_WITHDRAWN: 'A withdrawn notice cannot go on the website',
  NOTICE_NOT_PUBLISHED: 'Only a published notice can go on the website',
  NOTICE_NOT_FOR_ALL: 'Only a notice for everyone or all guardians can go on the website',
} as const;

/** The first `max` characters (whole code points). */
const cut = (v: string, max: number) => [...v].slice(0, max).join('').trim();

/**
 * Public notices, "posts" (item 8c, docs/website.md): written here or copied from a notice (text
 * only, P2-8c.17). OWNER/ADMIN only; at most 500 a site (P2-8c.19); edits from the copy the form
 * opened on (409 STALE); every write audited. Never public in phase 1.
 */
@Injectable()
export class WebsitePostsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly site: WebsiteService,
    private readonly notices: NoticesService,
  ) {}

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** GET /website/posts: pinned first, then the newest. */
  async list(): Promise<WebsitePostView[]> {
    const rows = await this.db.tx.websitePost.findMany({
      orderBy: [{ pinned: 'desc' }, { postedOn: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(postView);
  }

  async one(id: string): Promise<WebsitePostView> {
    const row = await this.db.tx.websitePost.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Post not found');
    return postView(row);
  }

  /** The site holds at most WEBSITE_LIMITS.posts (under the site's lock). */
  private async assertRoom(): Promise<void> {
    await this.site.lockSite();
    if ((await this.db.tx.websitePost.count()) >= WEBSITE_LIMITS.posts) {
      throw apiError(409, 'POSTS_FULL', 'The website holds the most notices it can; delete one', {
        max: WEBSITE_LIMITS.posts,
      });
    }
  }

  /** POST /website/posts. */
  async create(input: CreateWebsitePost): Promise<WebsitePostView> {
    await this.assertRoom();
    const row = await this.db.tx.websitePost.create({
      data: {
        tenantId: this.context.requireTenantId(),
        titleBn: input.title.bn,
        titleEn: input.title.en || null,
        bodyBn: input.body.bn,
        bodyEn: input.body.en || null,
        postedOn: dateToDb(input.postedOn as IsoDate),
        pinned: input.pinned,
        createdById: this.userId,
        updatedById: this.userId,
      },
    });
    await this.audit.record({
      entity: 'website_post',
      entityId: row.id,
      action: 'CREATE',
      newValues: { title: row.titleBn, postedOn: input.postedOn, pinned: row.pinned },
    });
    return postView(row);
  }

  /**
   * POST /website/posts/from-notice/:noticeId: a notice that is out (published, its time come,
   * never withdrawn) and addressed to everyone or all guardians with no class narrowing it, copied
   * as text (its title and body become the Bangla side; P2-8c.17). Anything else stays inside
   * the app: 422 NOTICE_WITHDRAWN, NOTICE_NOT_PUBLISHED or NOTICE_NOT_FOR_ALL. One post per
   * notice; later edits of either never reach the other.
   */
  async fromNotice(noticeId: string): Promise<WebsitePostView> {
    const notice = await this.notices.manageOne(noticeId);
    const refusal = noticeCopyRefusal(notice);
    if (refusal) throw apiError(422, refusal, REFUSAL_TEXT[refusal]);
    await this.assertRoom();
    const tx = this.db.tx;
    const copied = await tx.websitePost.findFirst({ where: { noticeId }, select: { id: true } });
    if (copied) {
      throw apiError(409, 'NOTICE_COPIED', 'This notice is already on the website', {
        postId: copied.id,
      });
    }
    const title = cut(
      notice.title.replace(CONTROLS_IN_LINE, ' ').replace(/\s+/g, ' '),
      WEBSITE_LIMITS.postTitle,
    );
    const body = cut(
      notice.body.replace(/\r\n?/g, '\n').replace(CONTROLS_IN_TEXT, ''),
      WEBSITE_LIMITS.postBody,
    );
    if (!title || !body) {
      throw apiError(422, 'NOTICE_EMPTY', 'The notice has no text to copy');
    }
    const tenant = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = todayAt(tenant.timezone, this.clock.now());
    const row = await tx.websitePost.create({
      data: {
        tenantId: this.context.requireTenantId(),
        titleBn: title,
        bodyBn: body,
        postedOn: dateToDb(today),
        pinned: false,
        noticeId,
        createdById: this.userId,
        updatedById: this.userId,
      },
    });
    await this.audit.record({
      entity: 'website_post',
      entityId: row.id,
      action: 'CREATE',
      newValues: { title: row.titleBn, postedOn: today, pinned: false, noticeId },
    });
    return postView(row);
  }

  /** PATCH /website/posts/:id: only what changed, from the copy the form opened on. */
  async update(id: string, input: UpdateWebsitePost): Promise<WebsitePostView> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.website_posts WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.websitePost.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Post not found');
    if (before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this notice meanwhile: reload and try again');
    }
    const data: Prisma.WebsitePostUpdateInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    const set = (
      key: string,
      was: Prisma.InputJsonValue | null,
      now: Prisma.InputJsonValue | null,
    ) => {
      oldValues[key] = was;
      newValues[key] = now;
    };
    if (input.title) {
      const en = input.title.en || null;
      if (input.title.bn !== before.titleBn || en !== before.titleEn) {
        data.titleBn = input.title.bn;
        data.titleEn = en;
        set('title', { bn: before.titleBn, en: before.titleEn }, { bn: input.title.bn, en });
      }
    }
    if (input.body) {
      const en = input.body.en || null;
      if (input.body.bn !== before.bodyBn || en !== before.bodyEn) {
        data.bodyBn = input.body.bn;
        data.bodyEn = en;
        // The body's length only: the audit keeps who changed it, not a second copy of the text.
        set('body', [...before.bodyBn].length, [...input.body.bn].length);
      }
    }
    if (input.postedOn !== undefined) {
      const was = before.postedOn.toISOString().slice(0, 10);
      if (was !== input.postedOn) {
        data.postedOn = dateToDb(input.postedOn as IsoDate);
        set('postedOn', was, input.postedOn);
      }
    }
    if (input.pinned !== undefined && input.pinned !== before.pinned) {
      data.pinned = input.pinned;
      set('pinned', before.pinned, input.pinned);
    }
    if (Object.keys(data).length === 0) return postView(before);
    const after = await tx.websitePost.update({
      where: { id },
      data: { ...data, updatedBy: { connect: { id: this.userId } } },
    });
    await this.audit.record({
      entity: 'website_post',
      entityId: id,
      action: 'UPDATE',
      oldValues,
      newValues,
    });
    return postView(after);
  }

  /** DELETE /website/posts/:id: the post only (a notice it came from stays as it is). */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.website_posts WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.websitePost.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Post not found');
    await tx.websitePost.delete({ where: { id } });
    await this.audit.record({
      entity: 'website_post',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        title: before.titleBn,
        postedOn: before.postedOn.toISOString().slice(0, 10),
        noticeId: before.noticeId,
      },
    });
  }
}
