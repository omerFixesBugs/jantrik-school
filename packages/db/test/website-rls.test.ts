import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Item 8c, the institute website, phase 1 (docs/plans/website-builder.md): forced RLS on the four
// website tables in two institutes; every composite key stays inside the institute (the notice a
// post was copied from, the gallery's WEBSITE_IMAGE file); the grants (pages and settings never
// deleted, a post's notice and writer and a picture's file never changed); the CHECKs; one page per
// kind, one post per notice, one place per file. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  noticeId: string;
  fileId: string;
  pageId: string;
  postId: string;
  pictureId: string;
}

/** A stored file of a kind (the bytes are not an image: the database does not decode). */
function file(tenantId: string, kind: 'WEBSITE_IMAGE' | 'LOGO', mime: string, size = 500) {
  const bytes = new Uint8Array(size).fill(9);
  return {
    tenantId,
    kind,
    mime,
    bytes,
    sizeBytes: size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    width: 1600,
    height: 1200,
  };
}

describe('website RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const notice = await tx.notice.create({
        data: {
          tenantId,
          title: 'ছুটি',
          body: 'আগামীকাল ছুটি',
          audience: 'ALL',
          createdById: userId,
        },
      });
      const stored = await tx.storedFile.create({
        data: file(tenantId, 'WEBSITE_IMAGE', 'image/webp'),
      });
      const page = await tx.websitePage.create({
        data: { tenantId, kind: 'ABOUT', titleBn: 'আমাদের কথা', sortOrder: 1 },
      });
      const post = await tx.websitePost.create({
        data: {
          tenantId,
          titleBn: 'ছুটি',
          bodyBn: 'আগামীকাল ছুটি',
          postedOn: new Date('2026-12-24'),
          noticeId: notice.id,
          createdById: userId,
          updatedById: userId,
        },
      });
      const picture = await tx.websiteGalleryItem.create({
        data: {
          tenantId,
          albumBn: 'বার্ষিক ক্রীড়া',
          imageFileId: stored.id,
          createdById: userId,
          updatedById: userId,
        },
      });
      return {
        tenantId,
        userId,
        noticeId: notice.id,
        fileId: stored.id,
        pageId: page.id,
        postId: post.id,
        pictureId: picture.id,
      };
    });
  };

  const post = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websitePost.create({
        data: {
          tenantId: s.tenantId,
          titleBn: 'নোটিশ',
          bodyBn: 'লেখা',
          postedOn: new Date('2026-12-24'),
          createdById: s.userId,
          updatedById: s.userId,
          ...over,
        } as never,
      }),
    );
  const page = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websitePage.create({
        data: { tenantId: s.tenantId, kind: 'CONTACT', titleBn: 'যোগাযোগ', sortOrder: 5, ...over },
      }),
    );
  const picture = (s: Side, fileId: string, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websiteGalleryItem.create({
        data: {
          tenantId: s.tenantId,
          albumBn: 'ক্যাম্পাস',
          imageFileId: fileId,
          createdById: s.userId,
          updatedById: s.userId,
          ...over,
        } as never,
      }),
    );
  const settings = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websiteSettings.create({ data: { tenantId: s.tenantId, ...over } as never }),
    );
  const newFile = (s: Side, kind: 'WEBSITE_IMAGE' | 'LOGO' = 'WEBSITE_IMAGE') =>
    withTenant(app, s.tenantId, (tx) =>
      tx.storedFile.create({
        data: file(s.tenantId, kind, kind === 'LOGO' ? 'image/png' : 'image/jpeg'),
        select: { id: true },
      }),
    ).then((f) => f.id);

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and deletes none of A's rows", async () => {
    const aSettings = await settings(a);
    expect(await app.websiteSettings.findMany()).toEqual([]);
    expect(await app.websitePage.findMany()).toEqual([]);
    expect(await app.websitePost.findMany()).toEqual([]);
    expect(await app.websiteGalleryItem.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.websiteSettings.findMany({ where: { id: aSettings.id } })).toEqual([]);
      expect(await tx.websitePage.findMany({ where: { id: a.pageId } })).toEqual([]);
      expect(await tx.websitePost.findMany({ where: { id: a.postId } })).toEqual([]);
      expect(await tx.websiteGalleryItem.findMany({ where: { id: a.pictureId } })).toEqual([]);
      // B has no settings row of its own: an update without a filter reaches none of A's.
      expect(
        (await tx.websiteSettings.updateMany({ data: { mapUrl: 'https://evil.example' } })).count,
      ).toBe(0);
      expect(
        (await tx.websitePage.updateMany({ where: { id: a.pageId }, data: { titleBn: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (await tx.websitePost.updateMany({ where: { id: a.postId }, data: { pinned: true } }))
          .count,
      ).toBe(0);
      expect(
        (
          await tx.websiteGalleryItem.updateMany({
            where: { id: a.pictureId },
            data: { captionBn: 'x' },
          })
        ).count,
      ).toBe(0);
      expect((await tx.websitePost.deleteMany({ where: { id: a.postId } })).count).toBe(0);
      expect((await tx.websiteGalleryItem.deleteMany({ where: { id: a.pictureId } })).count).toBe(
        0,
      );
    });
    const still = await withTenant(app, a.tenantId, (tx) =>
      tx.websiteSettings.findUniqueOrThrow({ where: { id: aSettings.id } }),
    );
    expect(still.mapUrl).toBeNull();
    // B cannot write a row into A.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websiteSettings.create({ data: { tenantId: a.tenantId } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websitePage.create({
          data: { tenantId: a.tenantId, kind: 'GALLERY', titleBn: 'ছবি', sortOrder: 4 },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websitePost.create({
          data: {
            tenantId: a.tenantId,
            titleBn: 'x',
            bodyBn: 'x',
            postedOn: new Date('2026-12-24'),
            createdById: b.userId,
            updatedById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websiteGalleryItem.create({
          data: {
            tenantId: a.tenantId,
            albumBn: 'x',
            imageFileId: a.fileId,
            createdById: b.userId,
            updatedById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
  });

  it("B's rows cannot point at A's notice or A's picture file, nor at a file of another kind", async () => {
    await expect(post(b, { noticeId: a.noticeId })).rejects.toThrow(FK);
    await expect(picture(b, a.fileId)).rejects.toThrow(FK);
    // A logo is not a website picture: the kind is part of the key, and the kind column is fixed.
    const logo = await newFile(b, 'LOGO');
    await expect(picture(b, logo)).rejects.toThrow(FK);
    await expect(picture(b, logo, { imageFileKind: 'LOGO' })).rejects.toThrow(CHECK);
    // A file in use cannot be deleted.
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.storedFile.delete({ where: { id: b.fileId } })),
    ).rejects.toThrow(FK);
  });

  it('one page per kind, one post per notice, one place per file', async () => {
    await expect(page(a, { kind: 'ABOUT', sortOrder: 2 })).rejects.toThrow(UNIQUE);
    await expect(post(a, { noticeId: a.noticeId })).rejects.toThrow(UNIQUE);
    await expect(picture(a, a.fileId)).rejects.toThrow(UNIQUE);
    // Many posts without a notice.
    await post(a);
    await post(a);
    // Each institute has its own pages of the same kind.
    await expect(page(b, { kind: 'NOTICES', sortOrder: 3 })).resolves.toBeTruthy();
  });

  it('the grants: no page or settings deleted; a post keeps its notice and writer; a picture its file', async () => {
    const t = a.tenantId;
    const raw = (sql: string) => withTenant(app, t, (tx) => tx.$executeRawUnsafe(sql));
    await expect(raw(`DELETE FROM website_pages WHERE id = '${a.pageId}'`)).rejects.toThrow(DENIED);
    await expect(raw('DELETE FROM website_settings')).rejects.toThrow(DENIED);
    await expect(raw("UPDATE website_pages SET kind = 'HOME'")).rejects.toThrow(DENIED);
    await expect(raw('UPDATE website_posts SET notice_id = NULL')).rejects.toThrow(DENIED);
    await expect(raw(`UPDATE website_posts SET created_by_id = '${a.userId}'`)).rejects.toThrow(
      DENIED,
    );
    await expect(
      raw(`UPDATE website_gallery_items SET image_file_id = image_file_id`),
    ).rejects.toThrow(DENIED);
    await expect(raw('UPDATE website_settings SET tenant_id = tenant_id')).rejects.toThrow(DENIED);
    // What may change does.
    await expect(
      raw("UPDATE website_pages SET title_en = 'About us', in_menu = false"),
    ).resolves.toBe(1);
    await expect(
      raw("UPDATE website_posts SET body_en = 'Closed', pinned = true"),
    ).resolves.toBeGreaterThan(0);
    await expect(raw("UPDATE website_gallery_items SET caption_bn = 'মাঠে'")).resolves.toBe(1);
    await expect(raw("UPDATE website_settings SET template = 'MODERN'")).resolves.toBe(1);
    // A post and a picture are deleted (the picture before its file).
    const extra = await post(a, { titleBn: 'মুছে ফেলার' });
    await expect(raw(`DELETE FROM website_posts WHERE id = '${extra.id}'`)).resolves.toBe(1);
    const fileId = await newFile(a);
    const pic = await picture(a, fileId);
    await expect(raw(`DELETE FROM website_gallery_items WHERE id = '${pic.id}'`)).resolves.toBe(1);
    await expect(raw(`DELETE FROM stored_files WHERE id = '${fileId}'`)).resolves.toBe(1);
  });

  it('the CHECKs', async () => {
    const c = await side();
    const bad: [string, () => Promise<unknown>, RegExp][] = [
      ['an empty page title', () => page(c, { titleBn: ' ' }), /website_pages_title_bn/],
      [
        'a page title with a line break',
        () => page(c, { titleBn: 'এক\nদুই' }),
        /website_pages_title_bn/,
      ],
      [
        'blocks that are not a list',
        () => page(c, { blocks: { type: 'text' } }),
        /website_pages_blocks/,
      ],
      [
        'more than 30 blocks',
        () => page(c, { blocks: Array(31).fill({ type: 'contact' }) }),
        /website_pages_blocks/,
      ],
      ['home not first', () => page(c, { kind: 'HOME', sortOrder: 2 }), /website_pages_home/],
      [
        'home out of the menu',
        () => page(c, { kind: 'HOME', sortOrder: 0, inMenu: false }),
        /website_pages_home/,
      ],
      ['a sort order past 20', () => page(c, { sortOrder: 21 }), /website_pages_sort_order/],
      ['an empty post title', () => post(c, { titleBn: '' }), /website_posts_title/],
      ['a direction override', () => post(c, { bodyBn: 'ক\u202eখ' }), /website_posts_body/],
      ['a body too long', () => post(c, { bodyBn: 'ক'.repeat(5001) }), /website_posts_body/],
      [
        'a day out of range',
        () => post(c, { postedOn: new Date('1999-12-31') }),
        /website_posts_posted_on/,
      ],
      [
        'a javascript: map',
        () => settings(c, { mapUrl: 'javascript:alert(1)' }),
        /website_settings_map_url/,
      ],
      [
        'a data: map',
        () => settings(c, { mapUrl: 'data:text/html,x' }),
        /website_settings_map_url/,
      ],
      [
        'six social links',
        () => settings(c, { socialLinks: Array(6).fill({}) }),
        /website_settings_social_links/,
      ],
      [
        'social links not a list',
        () => settings(c, { socialLinks: {} }),
        /website_settings_social_links/,
      ],
      [
        'a phone with letters',
        () => settings(c, { contactPhone: 'call us' }),
        /website_settings_contact_phone/,
      ],
      [
        'an e-mail without @',
        () => settings(c, { contactEmail: 'office' }),
        /website_settings_contact_email/,
      ],
      [
        'an e-mail with a zero-width space',
        () => settings(c, { contactEmail: 'office\u200b@school.org' }),
        /website_settings_contact_email/,
      ],
      [
        'an e-mail with U+0085',
        () => settings(c, { contactEmail: 'office\u0085@school.org' }),
        /website_settings_contact_email/,
      ],
      [
        'an e-mail with a no-break space',
        () => settings(c, { contactEmail: 'office\u00a0@school.org' }),
        /website_settings_contact_email/,
      ],
      [
        'blocks over 100 000 bytes',
        () =>
          page(c, {
            blocks: Array(12).fill({ type: 'text', text: { bn: 'ক'.repeat(3000), en: '' } }),
          }),
        /website_pages_blocks/,
      ],
      [
        'an empty address',
        () => settings(c, { contactAddressBn: ' ' }),
        /website_settings_contact_address/,
      ],
    ];
    for (const [name, write, rule] of bad) {
      await expect(write(), name).rejects.toThrow(rule);
    }
    const fileId = await newFile(c);
    await expect(picture(c, fileId, { albumBn: '' })).rejects.toThrow(
      /website_gallery_items_album/,
    );
    await expect(picture(c, fileId, { captionEn: ' ' })).rejects.toThrow(
      /website_gallery_items_caption/,
    );
    await expect(picture(c, fileId, { sortOrder: -1 })).rejects.toThrow(
      /website_gallery_items_sort_order/,
    );
    // What the API writes is taken.
    await expect(
      settings(c, {
        template: 'MODERN',
        themePreset: 'MADRASA',
        mapUrl: 'https://maps.app.goo.gl/abc',
        contactPhone: '+8801711000000',
        contactEmail: 'office@school.edu.bd',
        contactAddressBn: 'প্রধান সড়ক\nঢাকা',
        socialLinks: [{ network: 'FACEBOOK', url: 'https://facebook.com/school' }],
      }),
    ).resolves.toBeTruthy();
    await expect(
      page(c, {
        kind: 'HOME',
        sortOrder: 0,
        blocks: [{ type: 'text', text: { bn: '<script>alert(1)</script>', en: '' } }],
      }),
    ).resolves.toBeTruthy();
    // A page at the schema's byte budget (WEBSITE_LIMITS.pageBytes, 90 000 bytes of JSON) with
    // the most separators jsonb's text can add (30 lists of 20 items) still fits the CHECK.
    const item = { bn: 'ক'.repeat(40), en: 'a'.repeat(8) };
    const lists = Array.from({ length: 30 }, () => ({ type: 'list', items: Array(20).fill(item) }));
    const bytes = Buffer.byteLength(JSON.stringify(lists));
    expect(bytes).toBeGreaterThan(85_000);
    expect(bytes).toBeLessThanOrEqual(90_000);
    await expect(page(c, { kind: 'GALLERY', sortOrder: 4, blocks: lists })).resolves.toBeTruthy();
    // An e-mail the schema takes (plain letters, Bangla too) the CHECK takes.
    const d = await side();
    await expect(settings(d, { contactEmail: 'অফিস@বিদ্যালয়.বাংলা' })).resolves.toBeTruthy();
  });
});
