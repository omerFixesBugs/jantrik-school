import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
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

// Item 8c phase 2a (docs/plans/website-builder.md, P2-8c.21 to .27): the people and the own pages.
// Forced RLS in two institutes; a person's photo and staff link stay inside the institute
// (composite keys); a person keeps its staff link and writer, an own page its writer (grants);
// the CHECKs; one person per staff profile, one own page per path; the PEOPLE page kind.
describe('website RLS, phase 2a: people and own pages', () => {
  let app: PrismaClient;

  interface Side2 {
    tenantId: string;
    userId: string;
    staffProfileId: string;
    pictureId: string;
    personId: string;
    ownPageId: string;
  }
  let a: Side2;
  let b: Side2;

  const side = async (): Promise<Side2> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const profile = await tx.staffProfile.create({
        data: { tenantId, userId, name: 'Rahim', nameBn: 'রহিম', phone: randomPhone() },
      });
      const stored = await tx.storedFile.create({
        data: file(tenantId, 'WEBSITE_IMAGE', 'image/webp'),
      });
      const picture = await tx.websiteGalleryItem.create({
        data: {
          tenantId,
          albumBn: 'শিক্ষক',
          imageFileId: stored.id,
          createdById: userId,
          updatedById: userId,
        },
      });
      const person = await tx.websitePerson.create({
        data: {
          tenantId,
          group: 'TEACHER',
          nameBn: 'রহিম',
          designationBn: 'সহকারী শিক্ষক',
          photoItemId: picture.id,
          staffProfileId: profile.id,
          createdById: userId,
          updatedById: userId,
        },
      });
      const own = await tx.websiteOwnPage.create({
        data: {
          tenantId,
          path: 'fees',
          titleBn: 'বেতন',
          sortOrder: 7,
          createdById: userId,
          updatedById: userId,
        },
      });
      return {
        tenantId,
        userId,
        staffProfileId: profile.id,
        pictureId: picture.id,
        personId: person.id,
        ownPageId: own.id,
      };
    });
  };

  const person = (s: Side2, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websitePerson.create({
        data: {
          tenantId: s.tenantId,
          group: 'STAFF',
          nameBn: 'করিম',
          createdById: s.userId,
          updatedById: s.userId,
          ...over,
        } as never,
      }),
    );
  const own = (s: Side2, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websiteOwnPage.create({
        data: {
          tenantId: s.tenantId,
          path: `p${Math.floor(Math.random() * 1e9)}`,
          titleBn: 'পাতা',
          createdById: s.userId,
          updatedById: s.userId,
          ...over,
        } as never,
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and deletes none of A's people or own pages", async () => {
    expect(await app.websitePerson.findMany()).toEqual([]);
    expect(await app.websiteOwnPage.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.websitePerson.findMany({ where: { id: a.personId } })).toEqual([]);
      expect(await tx.websiteOwnPage.findMany({ where: { id: a.ownPageId } })).toEqual([]);
      expect(
        (await tx.websitePerson.updateMany({ where: { id: a.personId }, data: { nameBn: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (
          await tx.websiteOwnPage.updateMany({
            where: { id: a.ownPageId },
            data: { inMenu: true },
          })
        ).count,
      ).toBe(0);
      expect((await tx.websitePerson.deleteMany({ where: { id: a.personId } })).count).toBe(0);
      expect((await tx.websiteOwnPage.deleteMany({ where: { id: a.ownPageId } })).count).toBe(0);
    });
    const still = await withTenant(app, a.tenantId, (tx) =>
      tx.websitePerson.findUniqueOrThrow({ where: { id: a.personId } }),
    );
    expect(still.nameBn).toBe('রহিম');
    // B cannot write a row into A.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websitePerson.create({
          data: {
            tenantId: a.tenantId,
            group: 'TEACHER',
            nameBn: 'x',
            createdById: b.userId,
            updatedById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websiteOwnPage.create({
          data: {
            tenantId: a.tenantId,
            path: 'x',
            titleBn: 'x',
            createdById: b.userId,
            updatedById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
  });

  it("B's people cannot point at A's gallery picture or A's staff profile", async () => {
    await expect(person(b, { photoItemId: a.pictureId })).rejects.toThrow(FK);
    await expect(person(b, { staffProfileId: a.staffProfileId })).rejects.toThrow(FK);
    // Nor be moved onto one afterwards.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websitePerson.update({ where: { id: b.personId }, data: { photoItemId: a.pictureId } }),
      ),
    ).rejects.toThrow(FK);
    // A picture someone shows cannot be deleted until it is cleared from them (P2-8c.23).
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websiteGalleryItem.delete({ where: { id: b.pictureId } }),
      ),
    ).rejects.toThrow(FK);
  });

  it('one person per staff profile, one own page per path; the PEOPLE page kind', async () => {
    await expect(person(a, { staffProfileId: a.staffProfileId })).rejects.toThrow(UNIQUE);
    await expect(own(a, { path: 'fees' })).rejects.toThrow(UNIQUE);
    // Many people without a staff link; the same path in another institute.
    await person(a);
    await person(a);
    await expect(own(b, { path: 'admission-2027' })).resolves.toBeTruthy();
    await expect(own(a, { path: 'admission-2027' })).resolves.toBeTruthy();
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        tx.websitePage.create({
          data: {
            tenantId: a.tenantId,
            kind: 'PEOPLE',
            titleBn: 'শিক্ষক ও কর্মচারী',
            sortOrder: 2,
          },
        }),
      ),
    ).resolves.toMatchObject({ kind: 'PEOPLE' });
  });

  it('the grants: a person keeps its staff link and writer, an own page its writer; both deleted', async () => {
    const t = a.tenantId;
    const raw = (sql: string) => withTenant(app, t, (tx) => tx.$executeRawUnsafe(sql));
    await expect(raw('UPDATE website_people SET staff_profile_id = NULL')).rejects.toThrow(DENIED);
    await expect(raw(`UPDATE website_people SET created_by_id = '${a.userId}'`)).rejects.toThrow(
      DENIED,
    );
    await expect(raw('UPDATE website_people SET tenant_id = tenant_id')).rejects.toThrow(DENIED);
    await expect(raw(`UPDATE website_own_pages SET created_by_id = '${a.userId}'`)).rejects.toThrow(
      DENIED,
    );
    await expect(raw('UPDATE website_own_pages SET tenant_id = tenant_id')).rejects.toThrow(DENIED);
    // What may change does.
    await expect(
      raw(
        `UPDATE website_people SET "group" = 'COMMITTEE', name_en = 'Rahim', designation_en = 'Teacher', photo_item_id = NULL, sort_order = 3 WHERE id = '${a.personId}'`,
      ),
    ).resolves.toBe(1);
    await expect(
      raw(
        `UPDATE website_own_pages SET path = 'fees-2027', title_en = 'Fees', in_menu = true, sort_order = 8, blocks = '[{"type":"contact"}]' WHERE id = '${a.ownPageId}'`,
      ),
    ).resolves.toBe(1);
    // Both are deleted when the institute wants; the picture goes once nobody shows it.
    const extra = await person(a, { photoItemId: a.pictureId });
    await expect(raw(`DELETE FROM website_people WHERE id = '${extra.id}'`)).resolves.toBe(1);
    await expect(
      raw(`DELETE FROM website_gallery_items WHERE id = '${a.pictureId}'`),
    ).resolves.toBe(1);
    const page = await own(a);
    await expect(raw(`DELETE FROM website_own_pages WHERE id = '${page.id}'`)).resolves.toBe(1);
  });

  it('the CHECKs', async () => {
    const c = await side();
    const bad: [string, () => Promise<unknown>, RegExp][] = [
      ['an empty name', () => person(c, { nameBn: ' ' }), /website_people_name/],
      ['a name with a line break', () => person(c, { nameBn: 'এক\nদুই' }), /website_people_name/],
      ['a name too long', () => person(c, { nameBn: 'ক'.repeat(101) }), /website_people_name/],
      ['an empty English name', () => person(c, { nameEn: '' }), /website_people_name/],
      [
        'a designation with a direction override',
        () => person(c, { designationBn: 'ক\u202eখ' }),
        /website_people_designation/,
      ],
      [
        'a designation too long',
        () => person(c, { designationEn: 'a'.repeat(101) }),
        /website_people_designation/,
      ],
      ['a negative order', () => person(c, { sortOrder: -1 }), /website_people_sort_order/],
      ['a path in capitals', () => own(c, { path: 'Fees' }), /website_own_pages_path/],
      ['a path with a slash', () => own(c, { path: 'a/b' }), /website_own_pages_path/],
      ['a path starting with a hyphen', () => own(c, { path: '-fees' }), /website_own_pages_path/],
      ['a path ending with a hyphen', () => own(c, { path: 'fees-' }), /website_own_pages_path/],
      ['two hyphens in a row', () => own(c, { path: 'a--b' }), /website_own_pages_path/],
      ['a Bangla path', () => own(c, { path: 'বেতন' }), /website_own_pages_path/],
      ['an empty path', () => own(c, { path: '' }), /website_own_pages_path/],
      ['a path past 40', () => own(c, { path: 'a'.repeat(41) }), /website_own_pages_path/],
      ['an empty title', () => own(c, { titleBn: '' }), /website_own_pages_title/],
      ['a title past 60', () => own(c, { titleEn: 'a'.repeat(61) }), /website_own_pages_title/],
      ['blocks not a list', () => own(c, { blocks: {} }), /website_own_pages_blocks/],
      [
        'more than 30 blocks',
        () => own(c, { blocks: Array(31).fill({ type: 'contact' }) }),
        /website_own_pages_blocks/,
      ],
      [
        'blocks over 100 000 bytes',
        () =>
          own(c, {
            blocks: Array(12).fill({ type: 'text', text: { bn: 'ক'.repeat(3000), en: '' } }),
          }),
        /website_own_pages_blocks/,
      ],
      ['the place of home', () => own(c, { sortOrder: 0 }), /website_own_pages_sort_order/],
      ['a place past 100', () => own(c, { sortOrder: 101 }), /website_own_pages_sort_order/],
    ];
    for (const [name, write, rule] of bad) {
      await expect(write(), name).rejects.toThrow(rule);
    }
    // What the API writes is taken: a 40-character path, the longest names, a people block.
    await expect(
      own(c, {
        path: `a-${'b'.repeat(36)}-c`,
        titleBn: 'ক'.repeat(60),
        blocks: [{ type: 'people', group: null }],
      }),
    ).resolves.toBeTruthy();
    await expect(own(c, { path: '2027' })).resolves.toBeTruthy();
    await expect(
      person(c, {
        nameBn: 'ক'.repeat(100),
        nameEn: 'a'.repeat(100),
        designationBn: 'প্রধান শিক্ষক',
        sortOrder: 10_000,
      }),
    ).resolves.toBeTruthy();
  });
});

// Item 8c phase 2b (docs/plans/website-builder.md, P2-8c.28 to .33): the publish history. Forced
// RLS in two institutes; append-only (no UPDATE or DELETE for the app); a PUBLISH holds the
// snapshot, its hash and size, an OFFLINE none of them; one row per number per institute.
describe('website RLS, phase 2b: publications', () => {
  let app: PrismaClient;

  interface Side3 {
    tenantId: string;
    userId: string;
    publishId: string;
  }
  let a: Side3;
  let b: Side3;

  const HASH = 'a'.repeat(64);
  const SNAPSHOT = { version: 2, pages: [], posts: [] };

  const publication = (s: Pick<Side3, 'tenantId' | 'userId'>, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.websitePublication.create({
        data: {
          tenantId: s.tenantId,
          seq: 1,
          action: 'PUBLISH',
          snapshot: SNAPSHOT,
          snapshotHash: HASH,
          snapshotBytes: 120,
          createdById: s.userId,
          ...over,
        } as never,
      }),
    );

  const side = async (): Promise<Side3> => {
    const tenantId = (await createTenant(app)).id;
    const userId = await withTenant(app, tenantId, async (tx) => {
      const id = await findOrCreateUser(tx, randomPhone(), 'Owner');
      await tx.membership.create({ data: { tenantId, userId: id, role: 'OWNER' } });
      return id;
    });
    const row = await publication({ tenantId, userId });
    return { tenantId, userId, publishId: row.id };
  };

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees none of A's publications and cannot write one into A", async () => {
    expect(await app.websitePublication.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.websitePublication.findMany({ where: { id: a.publishId } })).toEqual([]);
      expect((await tx.websitePublication.findMany()).map((r) => r.id)).toEqual([b.publishId]);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.websitePublication.create({
          data: {
            tenantId: a.tenantId,
            seq: 2,
            action: 'OFFLINE',
            createdById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(RLS);
    // A's history is untouched: still its one row.
    const rows = await withTenant(app, a.tenantId, (tx) => tx.websitePublication.findMany());
    expect(rows.map((r) => [r.seq, r.action])).toEqual([[1, 'PUBLISH']]);
  });

  it('append-only: the app can neither change nor delete a publication, its own included', async () => {
    const raw = (sql: string) => withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql));
    for (const sql of [
      `UPDATE website_publications SET action = 'OFFLINE' WHERE id = '${a.publishId}'`,
      `UPDATE website_publications SET snapshot = '{}' WHERE id = '${a.publishId}'`,
      `UPDATE website_publications SET seq = 9 WHERE id = '${a.publishId}'`,
      `UPDATE website_publications SET created_at = now()`,
      `DELETE FROM website_publications WHERE id = '${a.publishId}'`,
      'DELETE FROM website_publications',
    ]) {
      await expect(raw(sql), sql).rejects.toThrow(DENIED);
    }
    // Another institute's row is not even reachable (and the grant refuses first anyway).
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM website_publications WHERE id = '${a.publishId}'`),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('one row per number in an institute; the same number in another', async () => {
    await expect(
      publication(a, {
        seq: 1,
        action: 'OFFLINE',
        snapshot: undefined,
        snapshotHash: null,
        snapshotBytes: null,
      }),
    ).rejects.toThrow(UNIQUE);
    // B's numbers are its own: its seq 2 does not meet A's.
    await expect(
      publication(b, {
        seq: 2,
        action: 'OFFLINE',
        snapshot: undefined,
        snapshotHash: null,
        snapshotBytes: null,
      }),
    ).resolves.toMatchObject({ seq: 2, action: 'OFFLINE', snapshot: null });
    await expect(publication(a, { seq: 2 })).resolves.toMatchObject({ seq: 2 });
    // The latest row by number, as phase 3 will read it.
    const latest = await withTenant(app, b.tenantId, (tx) =>
      tx.websitePublication.findFirst({ orderBy: { seq: 'desc' } }),
    );
    expect(latest).toMatchObject({ seq: 2, action: 'OFFLINE' });
  });

  it('the CHECKs', async () => {
    const c = await side();
    let seq = 10;
    const offline = {
      action: 'OFFLINE',
      snapshot: undefined,
      snapshotHash: null,
      snapshotBytes: null,
    };
    const bad: [string, Record<string, unknown>, RegExp][] = [
      ['a number below 1', { seq: 0 }, /website_publications_seq/],
      ['a publish without its snapshot', { snapshot: undefined }, /website_publications_snapshot/],
      [
        // Prisma.JsonNull writes the jsonb value null (SQL NOT NULL): the CHECK's jsonb_typeof.
        'a publish whose snapshot is JSON null',
        { snapshot: Prisma.JsonNull },
        /website_publications_snapshot/,
      ],
      ['a publish without its hash', { snapshotHash: null }, /website_publications_snapshot/],
      ['a publish without its size', { snapshotBytes: null }, /website_publications_snapshot/],
      [
        'an offline with a snapshot',
        { ...offline, snapshot: SNAPSHOT },
        /website_publications_snapshot/,
      ],
      [
        'an offline with a hash',
        { ...offline, snapshotHash: HASH },
        /website_publications_snapshot/,
      ],
      [
        'an offline with a size',
        { ...offline, snapshotBytes: 10 },
        /website_publications_snapshot/,
      ],
      ['a snapshot that is a list', { snapshot: [] }, /website_publications_snapshot/],
      [
        'a hash in capitals',
        { snapshotHash: 'A'.repeat(64) },
        /website_publications_snapshot_hash/,
      ],
      ['a short hash', { snapshotHash: 'a'.repeat(63) }, /website_publications_snapshot_hash/],
      ['a hash not hex', { snapshotHash: 'g'.repeat(64) }, /website_publications_snapshot_hash/],
      ['a size over the cap', { snapshotBytes: 4_000_001 }, /website_publications_snapshot_bytes/],
      ['a size of nothing', { snapshotBytes: 0 }, /website_publications_snapshot_bytes/],
    ];
    for (const [name, over, rule] of bad) {
      await expect(publication(c, { seq: seq++, ...over }), name).rejects.toThrow(rule);
    }
    // What the API writes is taken: a publish at the cap, and an offline with nothing.
    await expect(publication(c, { seq: seq++, snapshotBytes: 4_000_000 })).resolves.toBeTruthy();
    await expect(publication(c, { seq: seq++, ...offline })).resolves.toBeTruthy();
  });
});
