import type { Prisma, WebsiteGalleryItem, WebsitePost } from '@jantrik/db';
import {
  WEBSITE_SOCIAL_NETWORKS,
  dateFromDb,
  safeHref,
  type FileRef,
  type WebsitePictureView,
  type WebsitePostView,
  type WebsiteSocialLink,
} from '@jantrik/shared';
import type { StoredFileMeta } from '../files/file-store.js';

/** A stored file as the API describes it (never its bytes). */
export function fileRef(meta: StoredFileMeta): FileRef {
  return {
    id: meta.id,
    mime: meta.mime,
    sizeBytes: meta.sizeBytes,
    width: meta.width,
    height: meta.height,
  };
}

/** The stored social links, each still a known network with an https link (never trusted). */
export function websiteSocialLinks(value: Prisma.JsonValue | undefined): WebsiteSocialLink[] {
  if (!Array.isArray(value)) return [];
  const out: WebsiteSocialLink[] = [];
  for (const raw of value) {
    const item = raw as { network?: unknown; url?: unknown } | null;
    const network = WEBSITE_SOCIAL_NETWORKS.find((n) => n === item?.network);
    const url = safeHref(item?.url);
    if (network && url?.startsWith('https://') && !out.some((s) => s.network === network)) {
      out.push({ network, url });
    }
  }
  return out;
}

export const postView = (r: WebsitePost): WebsitePostView => ({
  id: r.id,
  title: { bn: r.titleBn, en: r.titleEn ?? '' },
  body: { bn: r.bodyBn, en: r.bodyEn ?? '' },
  postedOn: dateFromDb(r.postedOn),
  pinned: r.pinned,
  noticeId: r.noticeId,
  updatedAt: r.updatedAt.toISOString(),
});

export const pictureView = (r: WebsiteGalleryItem, meta: StoredFileMeta): WebsitePictureView => ({
  id: r.id,
  album: { bn: r.albumBn, en: r.albumEn ?? '' },
  caption: { bn: r.captionBn ?? '', en: r.captionEn ?? '' },
  sortOrder: r.sortOrder,
  image: fileRef(meta),
  updatedAt: r.updatedAt.toISOString(),
});
