import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Role } from '@jantrik/db';
import {
  WEBSITE_LIMITS,
  type UpdateWebsitePicture,
  type WebsiteGalleryView,
  type WebsitePictureView,
  type WebsiteUploadQuery,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUploads, type UploadedImage } from '../files/files.module.js';
import { Db } from '../tenancy/db.service.js';
import { RequestTransaction } from '../tenancy/request-transaction.service.js';
import { WebsitePublishingService } from './website-publishing.service.js';
import { pictureView } from './website-views.js';

/** Who edits the website (the routes' @Roles), checked again when a picture is stored. */
export const WEBSITE_ROLES = ['OWNER', 'ADMIN'] as const satisfies readonly Role[];

/**
 * The website's gallery (item 8c, P2-8c.12, P2-8c.13): WEBSITE_IMAGE files through the files
 * module, each in one gallery row with its album and caption; at most 300 a site, counted under
 * the institute's file lock. A page's image block names one of these. The pictures are read
 * through an OWNER/ADMIN route only (phase 1; public is phase 3).
 */
@Injectable()
export class WebsiteGalleryService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly transaction: RequestTransaction,
    private readonly uploads: ImageUploads,
    private readonly publishing: WebsitePublishingService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /**
   * GET /website/gallery: in order, each with its image's size, and which of them the live
   * publication names (deleting one takes it off the published site at once, P2-8c.32).
   */
  async list(): Promise<WebsiteGalleryView> {
    const [rows, published] = await Promise.all([
      this.db.tx.websiteGalleryItem.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      this.publishing.publishedPictureIds(),
    ]);
    const metas = new Map(
      (await this.files.metaMany(rows.map((r) => r.imageFileId))).map((m) => [m.id, m]),
    );
    return {
      pictures: rows.flatMap((r) => {
        const meta = metas.get(r.imageFileId);
        return meta ? [pictureView(r, meta)] : [];
      }),
      max: WEBSITE_LIMITS.pictures,
      published,
    };
  }

  private async view(id: string): Promise<WebsitePictureView> {
    const row = await this.db.tx.websiteGalleryItem.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Picture not found');
    const meta = await this.files.meta(row.imageFileId);
    if (!meta) throw new NotFoundException('Picture not found');
    return pictureView(row, meta);
  }

  /** The picture's file, for GET …/image (404 when there is no such picture). */
  async imageFileId(id: string): Promise<string | null> {
    const row = await this.db.tx.websiteGalleryItem.findUnique({
      where: { id },
      select: { imageFileId: true },
    });
    return row?.imageFileId ?? null;
  }

  /** 409 PICTURES_FULL at the cap (P2-8c.12). Under the file lock when it decides a put. */
  private async assertRoom(): Promise<number> {
    const count = await this.db.tx.websiteGalleryItem.count();
    if (count >= WEBSITE_LIMITS.pictures) {
      throw apiError(409, 'PICTURES_FULL', 'The website holds the most pictures it can', {
        max: WEBSITE_LIMITS.pictures,
      });
    }
    return count;
  }

  /**
   * POST /website/gallery, an @OwnTransaction route (docs/files.md): a short transaction refuses
   * a full gallery or a lost right before anything is decoded; the image is re-encoded holding
   * no database connection; one short transaction, under the file lock, checks the cap again,
   * stores the file and adds the picture at the end.
   */
  async upload(
    upload: UploadedImage | undefined,
    query: WebsiteUploadQuery,
  ): Promise<WebsitePictureView> {
    const roles = { roles: WEBSITE_ROLES };
    await this.transaction.run(async () => {
      await this.assertRoom();
    }, roles);
    const image = await this.uploads.prepare('WEBSITE_IMAGE', upload);
    return this.transaction.run(async () => {
      await this.files.lock();
      await this.assertRoom();
      const tx = this.db.tx;
      const last = await tx.websiteGalleryItem.aggregate({ _max: { sortOrder: true } });
      const stored = await this.uploads.store(image, null);
      const row = await tx.websiteGalleryItem.create({
        data: {
          tenantId: this.context.requireTenantId(),
          albumBn: query.albumBn,
          albumEn: query.albumEn,
          imageFileId: stored.id,
          sortOrder: Math.min((last._max.sortOrder ?? -1) + 1, 10_000),
          createdById: this.userId,
          updatedById: this.userId,
        },
      });
      await this.audit.record({
        entity: 'website_gallery_item',
        entityId: row.id,
        action: 'CREATE',
        newValues: {
          album: row.albumBn,
          fileId: stored.id,
          sizeBytes: stored.sizeBytes,
          mime: stored.mime,
        },
      });
      return pictureView(row, stored);
    }, roles);
  }

  /** PATCH /website/gallery/:id: the album, caption or place, from the copy the form opened on. */
  async update(id: string, input: UpdateWebsitePicture): Promise<WebsitePictureView> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.website_gallery_items WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.websiteGalleryItem.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Picture not found');
    if (before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this picture meanwhile: reload and try again');
    }
    const data: Prisma.WebsiteGalleryItemUpdateInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    if (input.album) {
      const en = input.album.en || null;
      if (input.album.bn !== before.albumBn || en !== before.albumEn) {
        data.albumBn = input.album.bn;
        data.albumEn = en;
        oldValues['album'] = { bn: before.albumBn, en: before.albumEn };
        newValues['album'] = { bn: input.album.bn, en };
      }
    }
    if (input.caption) {
      const bn = input.caption.bn || null;
      const en = input.caption.en || null;
      if (bn !== before.captionBn || en !== before.captionEn) {
        data.captionBn = bn;
        data.captionEn = en;
        oldValues['caption'] = { bn: before.captionBn, en: before.captionEn };
        newValues['caption'] = { bn, en };
      }
    }
    if (input.sortOrder !== undefined && input.sortOrder !== before.sortOrder) {
      data.sortOrder = input.sortOrder;
      oldValues['sortOrder'] = before.sortOrder;
      newValues['sortOrder'] = input.sortOrder;
    }
    if (Object.keys(data).length > 0) {
      await tx.websiteGalleryItem.update({
        where: { id },
        data: { ...data, updatedBy: { connect: { id: this.userId } } },
      });
      await this.audit.record({
        entity: 'website_gallery_item',
        entityId: id,
        action: 'UPDATE',
        oldValues,
        newValues,
      });
    }
    return this.view(id);
  }

  /**
   * DELETE /website/gallery/:id: the picture and its file (given back to the institute's total).
   * An image block that named it shows nothing (P2-8c.13); a person whose photo it was keeps
   * their place without a photo: cleared first, in this transaction, each change audited
   * (P2-8c.23).
   */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    await this.files.lock();
    const before = await tx.websiteGalleryItem.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Picture not found');
    const people = await tx.websitePerson.findMany({
      where: { photoItemId: id },
      select: { id: true },
    });
    if (people.length > 0) {
      await tx.websitePerson.updateMany({
        where: { photoItemId: id },
        data: { photoItemId: null, updatedById: this.userId },
      });
      for (const p of people) {
        await this.audit.record({
          entity: 'website_person',
          entityId: p.id,
          action: 'UPDATE',
          oldValues: { photoItemId: id },
          newValues: { photoItemId: null },
        });
      }
    }
    await tx.websiteGalleryItem.delete({ where: { id } });
    await this.files.delete(before.imageFileId);
    await this.audit.record({
      entity: 'website_gallery_item',
      entityId: id,
      action: 'DELETE',
      oldValues: { album: before.albumBn, caption: before.captionBn, fileId: before.imageFileId },
    });
  }
}
