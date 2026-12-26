import { createHash } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  NoticeManageItem,
  WebsiteGalleryView,
  WebsitePageSummary,
  WebsitePageView,
  WebsitePictureView,
  WebsitePostView,
  WebsiteSettingsView,
  WebsiteSnapshot,
} from '@jantrik/shared';
import sharp from 'sharp';
import { api } from './support/admission.js';
import {
  addMember,
  bearer,
  createHarness,
  createStudent,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';

interface School {
  tenantId: string;
  slug: string;
  owner: string;
  admin: string;
  teacher: string;
}

const MENU = ['ABOUT', 'PEOPLE', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const;
const menu = (hidden: string[] = [], order: readonly string[] = MENU) =>
  order.map((kind) => ({ kind, inMenu: !hidden.includes(kind) }));

/** A photo-like picture (a gradient), large enough to be shrunk into 1600 px. */
const photo = (width = 2400, height = 1800) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g"><stop offset="0" stop-color="#0b6e4f"/><stop offset="1" stop-color="#f2c14e"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`,
    ),
  )
    .png()
    .toBuffer();

/**
 * Item 8c, the institute website builder, phase 1 (docs/plans/website-builder.md, docs/website.md):
 * OWNER/ADMIN only (a teacher 403), the pages made from the template on the first read, edits
 * from a copy (409 STALE), content as data (unsafe links refused), the settings and the menu,
 * public notices and "copy from a notice", the gallery's WEBSITE_IMAGE (format, size, the cap),
 * the preview's snapshot, the audit rows, and another institute's rows unseen.
 */
describe('website builder', () => {
  let h: Harness;
  let s: School;
  let other: School;

  const owner = () => api(h, s.owner);
  const admin = () => api(h, s.admin);
  const teacher = () => api(h, s.teacher);
  const audits = (entityId: string, tenantId = s.tenantId) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const upload = (token: string, image: Buffer, album = 'ক্যাম্পাস') =>
    http(h)
      .post(`/website/gallery?albumBn=${encodeURIComponent(album)}`)
      .set(bearer(token))
      .attach('file', image, { filename: 'photo.png', contentType: 'image/png' });
  const page = async (kind: string, who = admin()) =>
    (await who.get(`/website/pages/${kind}`).expect(200)).body as WebsitePageView;

  const school = async (): Promise<School> => {
    const tenant = await createTenant(h);
    const member = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[], name: string) =>
      (await otpLogin(h, (await addMember(h, tenant.id, { roles, name })).phone)).accessToken;
    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      owner: await member(['OWNER'], 'Owner'),
      admin: await member(['ADMIN'], 'Office Admin'),
      teacher: await member(['TEACHER'], 'Teacher'),
    };
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await school();
    other = await school();
  });

  afterAll(() => h.close());

  it('OWNER and ADMIN only: a teacher gets 403 everywhere', async () => {
    for (const [method, path] of [
      ['get', '/website/settings'],
      ['get', '/website/pages'],
      ['get', '/website/pages/HOME'],
      ['get', '/website/posts'],
      ['get', '/website/gallery'],
      ['get', '/website/preview'],
    ] as const) {
      await teacher()[method](path).expect(403);
    }
    await teacher().put('/website/settings', { template: 'CLASSIC' }).expect(403);
    await teacher()
      .patch('/website/pages/ABOUT', { updatedAt: new Date().toISOString() })
      .expect(403);
    await teacher().post('/website/posts', {}).expect(403);
    await upload(s.teacher, await photo(200, 150)).expect(403);
    // Nothing was made by the teacher's reads.
    expect(await withTenant(h.prisma, s.tenantId, (tx) => tx.websitePage.count())).toBe(0);
    await owner().get('/website/settings').expect(200);
    await admin().get('/website/preview').expect(200);
  });

  it('the pages are made from the template on the first read, with the institute’s words', async () => {
    const pages = (await admin().get('/website/pages').expect(200)).body as WebsitePageSummary[];
    expect(pages.map((p) => p.kind)).toEqual([
      'HOME',
      'ABOUT',
      'PEOPLE',
      'ADMISSION',
      'NOTICES',
      'GALLERY',
      'CONTACT',
    ]);
    expect(pages.every((p) => p.inMenu && !p.edited)).toBe(true);
    expect((await admin().get('/website/pages').expect(200)).body).toEqual(pages);
    const admission = await page('ADMISSION');
    expect(JSON.stringify(admission.blocks)).toContain('শ্রেণি অনুযায়ী');
    expect(JSON.stringify(admission.blocks)).not.toMatch(/\{[a-z_]+\}/);
    const rows = await withTenant(h.prisma, s.tenantId, (tx) => tx.websitePage.findMany());
    expect(rows).toHaveLength(7);
    expect(await audits(rows[0]!.id)).toEqual([]);
  });

  it('a page edit: from the copy (STALE), content as data, audited', async () => {
    const about = await page('ABOUT');
    const blocks = [
      { type: 'heading', text: { bn: 'আমাদের ইতিহাস', en: 'Our history' } },
      { type: 'text', text: { bn: '১৯৭২ সালে প্রতিষ্ঠিত।\n<script>alert(1)</script>', en: '' } },
      { type: 'link', label: { bn: 'ফেসবুক' }, url: 'https://facebook.com/school' },
    ];
    for (const [bad, field] of [
      [{ type: 'link', label: { bn: 'ক' }, url: 'javascript:alert(1)' }, 'url'],
      [{ type: 'link', label: { bn: 'ক' }, url: 'data:text/html,hi' }, 'url'],
      [{ type: 'html', html: '<b>x</b>' }, 'type'],
    ] as const) {
      const res = await admin().patch('/website/pages/ABOUT', {
        blocks: [bad],
        updatedAt: about.updatedAt,
      });
      expect(res.status, field).toBe(400);
    }
    // A page past its byte budget (under the 100 KB body limit, P8-x6) is a 400 that says so.
    const big = Array.from({ length: 28 }, () => ({
      type: 'text',
      text: { bn: 'ক'.repeat(1100), en: '' },
    }));
    const tooBig = await admin().patch('/website/pages/ABOUT', {
      blocks: big,
      updatedAt: about.updatedAt,
    });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.errors).toContainEqual(
      expect.objectContaining({ path: 'blocks', message: 'page_too_big' }),
    );
    const unknownPicture = await admin().patch('/website/pages/ABOUT', {
      blocks: [{ type: 'image', itemId: '0193f5e0-0000-7000-8000-000000000001' }],
      updatedAt: about.updatedAt,
    });
    expect(unknownPicture.status).toBe(422);
    expect(unknownPicture.body.code).toBe('PICTURE_NOT_FOUND');

    const saved = (
      await admin()
        .patch('/website/pages/ABOUT', { blocks, updatedAt: about.updatedAt })
        .expect(200)
    ).body as WebsitePageView;
    expect(saved.edited).toBe(true);
    expect(saved.blocks[1]).toEqual({
      type: 'text',
      text: { bn: '১৯৭২ সালে প্রতিষ্ঠিত।\n<script>alert(1)</script>', en: '' },
    });
    expect(saved.blocks[2]).toMatchObject({ url: 'https://facebook.com/school' });
    // The same copy again is STALE; nothing changed.
    const stale = await owner().patch('/website/pages/ABOUT', {
      title: { bn: 'অন্য নাম' },
      updatedAt: about.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE');
    expect((await page('ABOUT')).title.bn).toBe(about.title.bn);
    const row = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.websitePage.findFirstOrThrow({ where: { kind: 'ABOUT' } }),
    );
    const entries = await audits(row.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      entity: 'website_page',
      action: 'UPDATE',
      newValues: { kind: 'ABOUT', blocks: { heading: 1, text: 1, link: 1 } },
    });
  });

  it('settings: first save, STALE, the menu, a template change keeps edited pages', async () => {
    const first = (await admin().get('/website/settings').expect(200)).body as WebsiteSettingsView;
    expect(first).toMatchObject({ template: 'CLASSIC', updatedAt: null, slug: s.slug });
    const body = {
      template: 'MODERN',
      themePreset: null,
      addressBn: 'প্রধান সড়ক, ঢাকা',
      phone: '০১৭১১০০০০০০',
      mapUrl: 'https://maps.app.goo.gl/abc',
      social: [{ network: 'FACEBOOK', url: 'https://facebook.com/school' }],
      searchDescriptionBn: 'একটি আদর্শ বিদ্যালয়',
      menu: menu(['GALLERY'], ['NOTICES', 'ABOUT', 'PEOPLE', 'ADMISSION', 'GALLERY', 'CONTACT']),
      updatedAt: null,
    };
    for (const bad of [
      { mapUrl: 'javascript:alert(1)' },
      { social: [{ network: 'FACEBOOK', url: 'data:text/html,x' }] },
      { menu: menu().slice(1) },
    ]) {
      await admin()
        .put('/website/settings', { ...body, ...bad })
        .expect(400);
    }
    const saved = (await admin().put('/website/settings', body).expect(200))
      .body as WebsiteSettingsView;
    expect(saved).toMatchObject({
      template: 'MODERN',
      phone: '01711000000',
      menu: [
        { kind: 'NOTICES', ownPageId: null, inMenu: true },
        { kind: 'ABOUT', ownPageId: null, inMenu: true },
        { kind: 'PEOPLE', ownPageId: null, inMenu: true },
        { kind: 'ADMISSION', ownPageId: null, inMenu: true },
        { kind: 'GALLERY', ownPageId: null, inMenu: false },
        { kind: 'CONTACT', ownPageId: null, inMenu: true },
      ],
    });
    // A second "first save" is STALE.
    const stale = await owner().put('/website/settings', { ...body, template: 'CLASSIC' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE');
    // The template changed the pages nobody edited, never the edited ABOUT.
    expect(JSON.stringify((await page('HOME')).blocks)).toContain('শেখার আনন্দময় পরিবেশ');
    expect((await page('ABOUT')).blocks[0]).toMatchObject({ text: { bn: 'আমাদের ইতিহাস' } });
    const row = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.websiteSettings.findFirstOrThrow(),
    );
    const entries = await audits(row.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ entity: 'website_settings', action: 'CREATE' });
    expect(entries[0]!.newValues).toMatchObject({
      template: 'MODERN',
      menu: ['NOTICES', 'ABOUT', 'PEOPLE', 'ADMISSION', 'GALLERY:hidden', 'CONTACT'],
    });
    // Back to the defaults' order and the classic look, from the saved copy.
    const back = (
      await owner()
        .put('/website/settings', {
          ...body,
          template: 'CLASSIC',
          menu: menu(),
          updatedAt: saved.updatedAt,
        })
        .expect(200)
    ).body as WebsiteSettingsView;
    expect(await audits(row.id)).toHaveLength(2);
    // A save that changes only the menu moves the copy's time too: a second person saving from
    // the older copy is STALE, never quietly undoing the menu.
    const menuOnly = (
      await admin()
        .put('/website/settings', {
          ...body,
          template: 'CLASSIC',
          menu: menu(['CONTACT']),
          updatedAt: back.updatedAt,
        })
        .expect(200)
    ).body as WebsiteSettingsView;
    expect(menuOnly.updatedAt).not.toBe(back.updatedAt);
    expect(menuOnly.menu.find((m) => m.kind === 'CONTACT')).toEqual({
      kind: 'CONTACT',
      ownPageId: null,
      inMenu: false,
    });
    const fromOld = await owner().put('/website/settings', {
      ...body,
      template: 'CLASSIC',
      menu: menu(),
      updatedAt: back.updatedAt,
    });
    expect(fromOld.status).toBe(409);
    expect(fromOld.body.code).toBe('STALE');
    const entries3 = await audits(row.id);
    expect(entries3).toHaveLength(3);
    expect(entries3[2]!.newValues).toEqual({
      menu: ['ABOUT', 'PEOPLE', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT:hidden'],
    });
  });

  it('public notices: written, edited from the copy, deleted; each audited', async () => {
    const today = testToday(h);
    const made = (
      await admin()
        .post('/website/posts', {
          title: { bn: 'বার্ষিক ক্রীড়া', en: 'Sports day' },
          body: { bn: 'আগামী সপ্তাহে বার্ষিক ক্রীড়া।' },
          postedOn: today,
          pinned: true,
        })
        .expect(201)
    ).body as WebsitePostView;
    expect(made).toMatchObject({ title: { en: 'Sports day' }, body: { en: '' }, noticeId: null });
    await admin()
      .post('/website/posts', { title: { bn: '' }, body: { bn: 'x' }, postedOn: today })
      .expect(400);
    // A day outside the CHECK's 2000–2100 is a 400, never a database error.
    for (const postedOn of ['1999-12-31', '2101-01-01']) {
      await admin()
        .post('/website/posts', { title: { bn: 'ক' }, body: { bn: 'খ' }, postedOn })
        .expect(400);
      await admin()
        .patch(`/website/posts/${made.id}`, { postedOn, updatedAt: made.updatedAt })
        .expect(400);
    }
    // An edit of the title alone keeps the pin (a field not sent is left as it is).
    const retitled = (
      await admin()
        .patch(`/website/posts/${made.id}`, {
          title: { bn: 'বার্ষিক ক্রীড়া প্রতিযোগিতা', en: 'Sports day' },
          updatedAt: made.updatedAt,
        })
        .expect(200)
    ).body as WebsitePostView;
    expect(retitled).toMatchObject({ pinned: true, title: { bn: 'বার্ষিক ক্রীড়া প্রতিযোগিতা' } });
    const edited = (
      await owner()
        .patch(`/website/posts/${made.id}`, { pinned: false, updatedAt: retitled.updatedAt })
        .expect(200)
    ).body as WebsitePostView;
    expect(edited.pinned).toBe(false);
    const stale = await admin().patch(`/website/posts/${made.id}`, {
      title: { bn: 'পুরনো' },
      updatedAt: made.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE');
    const gone = (
      await admin()
        .post('/website/posts', { title: { bn: 'ভুল' }, body: { bn: 'ভুল' }, postedOn: today })
        .expect(201)
    ).body as WebsitePostView;
    await http(h).delete(`/website/posts/${gone.id}`).set(bearer(s.admin)).expect(204);
    await admin().get(`/website/posts/${gone.id}`).expect(404);
    expect((await audits(made.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect((await audits(gone.id)).map((a) => a.action)).toEqual(['CREATE', 'DELETE']);
    expect((await audits(made.id))[1]!.newValues).toEqual({
      title: { bn: 'বার্ষিক ক্রীড়া প্রতিযোগিতা', en: 'Sports day' },
    });
    expect((await audits(made.id))[2]!.newValues).toEqual({ pinned: false });
  });

  it('copy from a notice: its text only, today, once; only one that is out, for everyone', async () => {
    const notice = (
      await admin()
        .post('/notices', {
          title: 'পরীক্ষার সময়সূচি',
          body: 'বার্ষিক পরীক্ষা ১০ ডিসেম্বর শুরু।\nসবাইকে সময়মতো আসতে হবে।',
          audience: 'GUARDIANS',
        })
        .expect(201)
    ).body as NoticeManageItem;
    // A draft stays inside the app (P2-8c.17).
    const draft = await admin().post(`/website/posts/from-notice/${notice.id}`);
    expect(draft.status).toBe(422);
    expect(draft.body.code).toBe('NOTICE_NOT_PUBLISHED');
    await admin().post(`/notices/${notice.id}/publish`, {}).expect(200);
    const copied = (await admin().post(`/website/posts/from-notice/${notice.id}`).expect(201))
      .body as WebsitePostView;
    expect(copied).toMatchObject({
      title: { bn: 'পরীক্ষার সময়সূচি', en: '' },
      body: { bn: 'বার্ষিক পরীক্ষা ১০ ডিসেম্বর শুরু।\nসবাইকে সময়মতো আসতে হবে।', en: '' },
      postedOn: testToday(h),
      pinned: false,
      noticeId: notice.id,
    });
    const again = await admin().post(`/website/posts/from-notice/${notice.id}`);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'NOTICE_COPIED', postId: copied.id });
    // The notice itself is untouched.
    const still = (await admin().get(`/notices/manage/${notice.id}`).expect(200))
      .body as NoticeManageItem;
    expect(still.title).toBe(notice.title);
    // A withdrawn notice is refused.
    const withdrawn = (
      await admin()
        .post('/notices', { title: 'ভুল', body: 'ভুল নোটিশ', audience: 'ALL' })
        .expect(201)
    ).body as NoticeManageItem;
    await admin().post(`/notices/${withdrawn.id}/publish`, {}).expect(200);
    await admin().post(`/notices/${withdrawn.id}/withdraw`, { reason: 'ভুল' }).expect(200);
    const refused = await admin().post(`/website/posts/from-notice/${withdrawn.id}`);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('NOTICE_WITHDRAWN');
    // A staff-only notice, published, stays inside the app too.
    const staffOnly = (
      await admin()
        .post('/notices', { title: 'শিক্ষকদের সভা', body: 'বিকেল ৩টায়', audience: 'STAFF' })
        .expect(201)
    ).body as NoticeManageItem;
    await admin().post(`/notices/${staffOnly.id}/publish`, {}).expect(200);
    const narrow = await admin().post(`/website/posts/from-notice/${staffOnly.id}`);
    expect(narrow.status).toBe(422);
    expect(narrow.body.code).toBe('NOTICE_NOT_FOR_ALL');
    expect(
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.websitePost.count({ where: { noticeId: { in: [staffOnly.id, withdrawn.id] } } }),
      ),
    ).toBe(0);
    // Another institute's notice does not exist here; a teacher may not copy.
    const theirs = (
      await api(h, other.admin)
        .post('/notices', { title: 'অন্য', body: 'অন্য প্রতিষ্ঠান', audience: 'ALL' })
        .expect(201)
    ).body as NoticeManageItem;
    await admin().post(`/website/posts/from-notice/${theirs.id}`).expect(404);
    await teacher().post(`/website/posts/from-notice/${notice.id}`).expect(403);
    expect((await audits(copied.id))[0]).toMatchObject({
      entity: 'website_post',
      action: 'CREATE',
      newValues: { noticeId: notice.id },
    });
  });

  it('a picture is a WEBSITE_IMAGE: WebP within 1600 px and 250 KB, read by OWNER/ADMIN only', async () => {
    const res = await upload(s.admin, await photo()).expect(201);
    const picture = res.body as WebsitePictureView;
    expect(picture).toMatchObject({
      album: { bn: 'ক্যাম্পাস', en: '' },
      image: { mime: 'image/webp', width: 1600, height: 1200 },
    });
    expect(picture.image.sizeBytes).toBeLessThanOrEqual(256_000);
    const file = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.storedFile.findUniqueOrThrow({
        where: { id: picture.image.id },
        select: { kind: true, mime: true, width: true },
      }),
    );
    expect(file).toEqual({ kind: 'WEBSITE_IMAGE', mime: 'image/webp', width: 1600 });
    const image = await http(h)
      .get(`/website/gallery/${picture.id}/image`)
      .set(bearer(s.owner))
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(image.headers['content-type']).toMatch(/^image\/webp/);
    expect(image.headers['cache-control']).toBe('private, no-cache');
    await http(h).get(`/website/gallery/${picture.id}/image`).set(bearer(s.teacher)).expect(403);
    await http(h).get(`/website/gallery/${picture.id}/image`).expect(401);
    // Not an image at all.
    const bad = await http(h)
      .post('/website/gallery?albumBn=x')
      .set(bearer(s.admin))
      .attach('file', Buffer.from('<svg/>'), { filename: 'x.svg', contentType: 'image/svg+xml' });
    expect(bad.status).toBe(422);
    // An album is required.
    await http(h)
      .post('/website/gallery')
      .set(bearer(s.admin))
      .attach('file', await photo(100, 80), { filename: 'p.png', contentType: 'image/png' })
      .expect(400);
    // Caption and album edits from the copy; then the picture goes with its file.
    const edited = (
      await admin()
        .patch(`/website/gallery/${picture.id}`, {
          caption: { bn: 'আমাদের মাঠ', en: 'Our field' },
          updatedAt: picture.updatedAt,
        })
        .expect(200)
    ).body as WebsitePictureView;
    expect(edited.caption).toEqual({ bn: 'আমাদের মাঠ', en: 'Our field' });
    const stale = await admin().patch(`/website/gallery/${picture.id}`, {
      sortOrder: 5,
      updatedAt: picture.updatedAt,
    });
    expect(stale.status).toBe(409);
    await http(h).delete(`/website/gallery/${picture.id}`).set(bearer(s.admin)).expect(204);
    expect(
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.storedFile.count({ where: { id: picture.image.id } }),
      ),
    ).toBe(0);
    expect((await audits(picture.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE', 'DELETE']);
  });

  it('at most 300 pictures a site (P2-8c.12)', async () => {
    const full = await school();
    // 299 pictures written directly (tiny stand-in files: the database does not decode them).
    await withTenant(h.prisma, full.tenantId, async (tx) => {
      const userId = (await tx.membership.findFirstOrThrow({ where: { role: 'ADMIN' } })).userId;
      for (let i = 0; i < 299; i++) {
        const bytes = Buffer.from(`picture-${i}`);
        const f = await tx.storedFile.create({
          data: {
            tenantId: full.tenantId,
            kind: 'WEBSITE_IMAGE',
            mime: 'image/webp',
            bytes,
            sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            width: 10,
            height: 10,
          },
          select: { id: true },
        });
        await tx.websiteGalleryItem.create({
          data: {
            tenantId: full.tenantId,
            albumBn: 'পুরনো',
            imageFileId: f.id,
            sortOrder: i,
            createdById: userId,
            updatedById: userId,
          },
        });
      }
    });
    await upload(full.admin, await photo(300, 200)).expect(201);
    const over = await upload(full.admin, await photo(300, 200));
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: 'PICTURES_FULL', max: 300 });
    const gallery = (await api(h, full.admin).get('/website/gallery').expect(200))
      .body as WebsiteGalleryView;
    expect(gallery).toMatchObject({ max: 300 });
    expect(gallery.pictures).toHaveLength(300);
  });

  it('the preview: the whole draft as one snapshot, with no student data', async () => {
    const student = await createStudent(h, s.tenantId, 'SNAP-STUDENT-1');
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.instituteProfile.upsert({
        where: { tenantId: s.tenantId },
        create: {
          tenantId: s.tenantId,
          nameBn: 'শাপলা উচ্চ বিদ্যালয়',
          nameEn: 'Shapla High School',
          email: 'office@shapla.edu.bd',
          phone: '+8801700000000',
        },
        update: {},
      }),
    );
    const picture = (await upload(s.admin, await photo(800, 600), 'অনুষ্ঠান').expect(201))
      .body as WebsitePictureView;
    const home = await page('HOME');
    await admin()
      .patch('/website/pages/HOME', {
        blocks: [...home.blocks, { type: 'image', itemId: picture.id }],
        updatedAt: home.updatedAt,
      })
      .expect(200);
    const snap = (await admin().get('/website/preview').expect(200)).body as WebsiteSnapshot;
    expect(snap).toMatchObject({
      version: 2,
      template: 'CLASSIC',
      institute: {
        slug: s.slug,
        name: { bn: 'শাপলা উচ্চ বিদ্যালয়', en: 'Shapla High School' },
        logo: null,
      },
      contact: {
        address: { bn: 'প্রধান সড়ক, ঢাকা', en: '' },
        // The override wins over the profile's phone; the profile's e-mail shows.
        phone: '01711000000',
        email: 'office@shapla.edu.bd',
        mapUrl: 'https://maps.app.goo.gl/abc',
        social: [{ network: 'FACEBOOK', url: 'https://facebook.com/school' }],
      },
      description: { bn: 'একটি আদর্শ বিদ্যালয়', en: '' },
      // CONTACT left the menu in the settings test; its page stays in the snapshot.
      menu: ['', 'about', 'people', 'admission', 'notices', 'gallery'],
      admissionPath: `/apply/${s.slug}`,
    });
    expect(snap.theme.preset).toBe('SCHOOL');
    expect(snap.pages.map((p) => [p.kind, p.path])).toEqual([
      ['HOME', ''],
      ['ABOUT', 'about'],
      ['PEOPLE', 'people'],
      ['ADMISSION', 'admission'],
      ['NOTICES', 'notices'],
      ['GALLERY', 'gallery'],
      ['CONTACT', 'contact'],
    ]);
    expect(snap.posts.map((p) => p.title.bn)).toEqual(
      expect.arrayContaining(['বার্ষিক ক্রীড়া প্রতিযোগিতা', 'পরীক্ষার সময়সূচি']),
    );
    expect(snap.pictures).toEqual([
      expect.objectContaining({
        id: picture.id,
        fileId: picture.image.id,
        album: { bn: 'অনুষ্ঠান', en: '' },
      }),
    ]);
    expect(snap.pages[0]!.blocks.at(-1)).toEqual({ type: 'image', itemId: picture.id });
    const text = JSON.stringify(snap);
    expect(text).not.toContain(student.id);
    expect(text).not.toContain('SNAP-STUDENT-1');
    // A deleted picture leaves its block in the page and out of the pictures (P2-8c.13).
    await http(h).delete(`/website/gallery/${picture.id}`).set(bearer(s.admin)).expect(204);
    const after = (await admin().get('/website/preview').expect(200)).body as WebsiteSnapshot;
    expect(after.pictures).toEqual([]);
  });

  it("another institute's rows are invisible", async () => {
    const mine = (
      await admin()
        .post('/website/posts', {
          title: { bn: 'আমার' },
          body: { bn: 'আমার' },
          postedOn: testToday(h),
        })
        .expect(201)
    ).body as WebsitePostView;
    const pic = (await upload(s.admin, await photo(200, 150)).expect(201))
      .body as WebsitePictureView;
    const them = api(h, other.admin);
    await them.get(`/website/posts/${mine.id}`).expect(404);
    await them
      .patch(`/website/posts/${mine.id}`, { pinned: true, updatedAt: mine.updatedAt })
      .expect(404);
    await http(h).delete(`/website/posts/${mine.id}`).set(bearer(other.admin)).expect(404);
    await http(h).get(`/website/gallery/${pic.id}/image`).set(bearer(other.admin)).expect(404);
    await them
      .patch(`/website/gallery/${pic.id}`, { sortOrder: 1, updatedAt: pic.updatedAt })
      .expect(404);
    await http(h).delete(`/website/gallery/${pic.id}`).set(bearer(other.admin)).expect(404);
    // An image block cannot name another institute's picture.
    const theirHome = await page('HOME', them);
    const res = await them.patch('/website/pages/HOME', {
      blocks: [{ type: 'image', itemId: pic.id }],
      updatedAt: theirHome.updatedAt,
    });
    expect(res.status).toBe(422);
    const snap = (await them.get('/website/preview').expect(200)).body as WebsiteSnapshot;
    expect(snap.posts.map((p) => p.id)).not.toContain(mine.id);
    expect(snap.pictures).toEqual([]);
    expect((await them.get('/website/posts').expect(200)).body).toEqual([]);
    expect(
      ((await them.get('/website/gallery').expect(200)).body as WebsiteGalleryView).pictures,
    ).toEqual([]);
  });
});
