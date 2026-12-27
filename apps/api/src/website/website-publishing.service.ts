import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  WEBSITE_LIMITS,
  todayIn,
  wallClockToUtc,
  type WebsitePublicationEntry,
  type WebsitePublicationsPage,
  type WebsitePublicationsQuery,
  type WebsitePublishedView,
  type WebsitePublishingView,
  type WebsitePublish,
  type WebsiteUnpublish,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import {
  overPublicationCap,
  snapshotDigest,
  storedSnapshot,
  withLivePictures,
  type SnapshotDigest,
} from './website-publishing.js';
import { WebsiteService } from './website.service.js';

const BY = { select: { name: true, nameBn: true } } as const;

/** A publication row without its snapshot (which can be 4 MB). */
const ROW = {
  id: true,
  seq: true,
  action: true,
  snapshotHash: true,
  snapshotBytes: true,
  createdAt: true,
  createdBy: BY,
} as const;

type Row = Prisma.WebsitePublicationGetPayload<{ select: typeof ROW }>;

/**
 * Publishing the institute website (item 8c phase 2b, P2-8c.28 to .33): an append-only history
 * in `website_publications`, the site's state its latest row. A publish stores the draft's
 * snapshot exactly as GET /website/preview builds it; "take offline" is a row of its own. Only
 * the OWNER writes (the controller's roles, P2-8c.9); both writes send the latest number they saw
 * and run under the site's lock. Nothing here is public: phase 3 reads the latest row through
 * its own role (Tier C).
 */
@Injectable()
export class WebsitePublishingService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly site: WebsiteService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** The latest row (the site's state), or null: never published. */
  private latest(): Promise<Row | null> {
    return this.db.tx.websitePublication.findFirst({ orderBy: { seq: 'desc' }, select: ROW });
  }

  /** The latest PUBLISH row (what visitors get while the site is published), or null. */
  private latestPublish(): Promise<Row | null> {
    return this.db.tx.websitePublication.findFirst({
      where: { action: 'PUBLISH' },
      orderBy: { seq: 'desc' },
      select: ROW,
    });
  }

  /**
   * Rows written today, the institute's own calendar day (P2-8c.30). Numbers grow with time
   * (each row is written under the site's lock, at the clock's time), so the latest rows up to
   * the cap are enough to count.
   */
  private async today(): Promise<number> {
    const tx = this.db.tx;
    const { timezone } = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const start = wallClockToUtc(`${todayIn(timezone, this.clock.now())} 00:00:00`, timezone);
    const recent = await tx.websitePublication.findMany({
      orderBy: { seq: 'desc' },
      take: WEBSITE_LIMITS.publicationsPerDay,
      select: { createdAt: true },
    });
    return recent.filter((r) => r.createdAt.getTime() >= start.getTime()).length;
  }

  /** GET /website/publishing: the state, the latest publish and offline, the draft against it. */
  async view(): Promise<WebsitePublishingView> {
    return this.viewWith(snapshotDigest(await this.site.preview()));
  }

  private async viewWith(draft: SnapshotDigest): Promise<WebsitePublishingView> {
    const [latest, published, today] = await Promise.all([
      this.latest(),
      this.latestPublish(),
      this.today(),
    ]);
    return {
      state: !latest ? 'NEVER' : latest.action === 'PUBLISH' ? 'PUBLISHED' : 'OFFLINE',
      latestSeq: latest?.seq ?? 0,
      published: published && {
        seq: published.seq,
        at: published.createdAt.toISOString(),
        by: published.createdBy,
        bytes: published.snapshotBytes ?? 0,
      },
      offline:
        latest?.action === 'OFFLINE'
          ? { seq: latest.seq, at: latest.createdAt.toISOString(), by: latest.createdBy }
          : null,
      draftChanged: published?.snapshotHash !== draft.hash,
      draftHash: draft.hash,
      draftBytes: draft.bytes,
      maxBytes: WEBSITE_LIMITS.publicationBytes,
      today,
      maxPerDay: WEBSITE_LIMITS.publicationsPerDay,
    };
  }

  /** Under the site's lock: the latest row, 409 STALE when it is not the one the owner saw. */
  private async lockedLatest(expectedSeq: number): Promise<Row | null> {
    await this.site.lockSite();
    const latest = await this.latest();
    if ((latest?.seq ?? 0) !== expectedSeq) {
      throw apiError(
        409,
        'STALE',
        'The website was published or taken offline meanwhile: reload and try again',
        { latestSeq: latest?.seq ?? 0 },
      );
    }
    return latest;
  }

  /** 409 PUBLISHES_TODAY_FULL at the daily cap (P2-8c.30). */
  private async assertTodayRoom(): Promise<void> {
    if ((await this.today()) >= WEBSITE_LIMITS.publicationsPerDay) {
      throw apiError(
        409,
        'PUBLISHES_TODAY_FULL',
        'The website was published or taken offline as often as it can be today: try tomorrow',
        { max: WEBSITE_LIMITS.publicationsPerDay },
      );
    }
  }

  private async record(row: { id: string; seq: number }, values: Prisma.InputJsonObject) {
    await this.audit.record({
      entity: 'website_publication',
      entityId: row.id,
      action: 'CREATE',
      newValues: { seq: row.seq, ...values },
    });
  }

  /**
   * POST /website/publish: the draft's snapshot, built by the preview's own function, as a new
   * PUBLISH row. 409 STALE also when the draft is not the one the owner saw (its hash: an ADMIN's
   * later edit is never published unseen); 409 NOTHING_TO_PUBLISH when it is what is published
   * already (after OFFLINE the same content may be published again: that puts the site back); 422
   * SITE_TOO_BIG over 4 MB.
   */
  async publish(input: WebsitePublish): Promise<WebsitePublishingView> {
    const latest = await this.lockedLatest(input.expectedSeq);
    const snapshot = await this.site.preview();
    const digest = snapshotDigest(snapshot);
    if (digest.hash !== input.expectedDraftHash) {
      throw apiError(
        409,
        'STALE',
        'The website was edited meanwhile: check the preview again and publish',
        { latestSeq: latest?.seq ?? 0, draftHash: digest.hash },
      );
    }
    if (latest?.action === 'PUBLISH' && latest.snapshotHash === digest.hash) {
      throw apiError(409, 'NOTHING_TO_PUBLISH', 'The draft is the published version already');
    }
    if (overPublicationCap(digest.bytes)) {
      throw apiError(
        422,
        'SITE_TOO_BIG',
        'The website is too big to publish: delete old website notices or shorten long pages',
        { bytes: digest.bytes, maxBytes: WEBSITE_LIMITS.publicationBytes },
      );
    }
    await this.assertTodayRoom();
    const row = await this.db.tx.websitePublication.create({
      data: {
        tenantId: this.tenantId,
        seq: (latest?.seq ?? 0) + 1,
        action: 'PUBLISH',
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        snapshotHash: digest.hash,
        snapshotBytes: digest.bytes,
        createdById: this.userId,
        createdAt: this.clock.now(),
      },
      select: { id: true, seq: true },
    });
    await this.record(row, { action: 'PUBLISH', bytes: digest.bytes, hash: digest.hash });
    return this.viewWith(digest);
  }

  /** POST /website/unpublish: an OFFLINE row, only while the site is published (409 NOT_PUBLISHED). */
  async unpublish(input: WebsiteUnpublish): Promise<WebsitePublishingView> {
    const latest = await this.lockedLatest(input.expectedSeq);
    if (latest?.action !== 'PUBLISH') {
      throw apiError(409, 'NOT_PUBLISHED', 'The website is not published');
    }
    await this.assertTodayRoom();
    const row = await this.db.tx.websitePublication.create({
      data: {
        tenantId: this.tenantId,
        seq: latest.seq + 1,
        action: 'OFFLINE',
        createdById: this.userId,
        createdAt: this.clock.now(),
      },
      select: { id: true, seq: true },
    });
    await this.record(row, { action: 'OFFLINE' });
    return this.view();
  }

  /** GET /website/publications: newest first, never a snapshot. */
  async list(query: WebsitePublicationsQuery): Promise<WebsitePublicationsPage> {
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.websitePublication.findMany({
        orderBy: { seq: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: ROW,
      }),
      tx.websitePublication.count(),
    ]);
    const items: WebsitePublicationEntry[] = rows.map((r) => ({
      seq: r.seq,
      action: r.action,
      at: r.createdAt.toISOString(),
      by: r.createdBy,
      bytes: r.snapshotBytes,
    }));
    return { items, page: query.page, pageSize: query.pageSize, total };
  }

  /**
   * GET /website/publications/latest: the latest PUBLISH's snapshot, for the preview's published
   * view; its pictures as the gallery has them now (P2-8c.32). 404 when never published.
   */
  async latestPublished(): Promise<WebsitePublishedView> {
    const tx = this.db.tx;
    const [row, latest, gallery] = await Promise.all([
      // The whole row (one): a select naming the snapshot column would read, to the MD-31 scan
      // (read-committed.test.ts), like asking for the export's read-only snapshot.
      tx.websitePublication.findFirst({ where: { action: 'PUBLISH' }, orderBy: { seq: 'desc' } }),
      this.latest(),
      tx.websiteGalleryItem.findMany({ select: { id: true } }),
    ]);
    const snapshot = row && storedSnapshot(row.snapshot);
    if (!row || !snapshot) throw new NotFoundException('The website has not been published yet');
    return {
      seq: row.seq,
      at: row.createdAt.toISOString(),
      offline: latest?.action === 'OFFLINE',
      snapshot: withLivePictures(snapshot, new Set(gallery.map((g) => g.id))),
    };
  }

  /**
   * The gallery pictures the live publication names (P2-8c.32), read in the database so the
   * snapshot itself never leaves it: empty while never published or offline.
   */
  async publishedPictureIds(): Promise<string[]> {
    const rows = await this.db.tx.$queryRaw<{ action: string; ids: unknown }[]>`
      SELECT action::text AS action, jsonb_path_query_array(snapshot, '$.pictures[*].id') AS ids
      FROM public.website_publications ORDER BY seq DESC LIMIT 1`;
    const row = rows[0];
    if (row?.action !== 'PUBLISH' || !Array.isArray(row.ids)) return [];
    return row.ids.filter((id): id is string => typeof id === 'string');
  }
}
