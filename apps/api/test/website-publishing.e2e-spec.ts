import { withTenant } from '@jantrik/db';
import type {
  WebsiteGalleryView,
  WebsitePageView,
  WebsitePictureView,
  WebsitePublicationsPage,
  WebsitePublishedView,
  WebsitePublishingView,
  WebsiteSnapshot,
} from '@jantrik/shared';
import sharp from 'sharp';
import type { Response } from 'supertest';
import { api } from './support/admission.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  createStudent,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';

interface School {
  tenantId: string;
  owner: string;
  admin: string;
  teacher: string;
  ownerUserId: string;
}

/** A small photo-like picture. */
const photo = () =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#0b6e4f"/></svg>`,
    ),
  )
    .png()
    .toBuffer();

const DAY = 24 * 60 * 60 * 1000;

/**
 * Item 8c, the website builder, phase 2b (docs/plans/website-builder.md, P2-8c.28 to .33):
 * publishing. Only the OWNER publishes or takes the site offline (an ADMIN reads the state); the
 * latest number the owner saw (STALE); nothing to publish when the draft is what is published;
 * `draftChanged`; offline, then the same content again; NOT_PUBLISHED; the snapshot has no phones
 * or student data; the daily cap by the institute's day; audit rows; another institute's rows
 * unseen. Nothing here is public: there is no route without a login.
 */
describe('website builder, phase 2b: publishing', () => {
  let h: Harness;
  let clock: FakeClock;
  let s: School;
  let other: School;

  const owner = (school = s) => api(h, school.owner);
  const admin = (school = s) => api(h, school.admin);
  const teacher = () => api(h, s.teacher);
  const state = async (school = s) =>
    (await admin(school).get('/website/publishing').expect(200)).body as WebsitePublishingView;
  /** POST publish with the draft's hash as GET publishing gives it now, unless one is given. */
  const publish = async (expectedSeq: number, school = s, expectedDraftHash?: string) =>
    owner(school).post('/website/publish', {
      expectedSeq,
      expectedDraftHash: expectedDraftHash ?? (await state(school)).draftHash,
    });
  /** A 201, with the body on failure. */
  const created = async (res: Promise<Response>) => {
    const r = await res;
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r;
  };
  const unpublish = (expectedSeq: number, school = s) =>
    owner(school).post('/website/unpublish', { expectedSeq });
  const rows = (school = s) =>
    withTenant(h.prisma, school.tenantId, (tx) =>
      tx.websitePublication.findMany({ orderBy: { seq: 'asc' } }),
    );
  /** A change a visitor would see: the about page's English title. */
  const editAbout = async (en: string, school = s) => {
    const about = (await admin(school).get('/website/pages/ABOUT').expect(200))
      .body as WebsitePageView;
    await admin(school)
      .patch('/website/pages/ABOUT', {
        title: { bn: about.title.bn, en },
        updatedAt: about.updatedAt,
      })
      .expect(200);
  };

  const school = async (): Promise<School> => {
    const tenant = await createTenant(h);
    const member = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[], name: string) => {
      const m = await addMember(h, tenant.id, { roles, name });
      return { token: (await otpLogin(h, m.phone)).accessToken, userId: m.userId };
    };
    const ownerMember = await member(['OWNER'], 'Owner Rahman');
    return {
      tenantId: tenant.id,
      owner: ownerMember.token,
      ownerUserId: ownerMember.userId,
      admin: (await member(['ADMIN'], 'Office Admin')).token,
      teacher: (await member(['TEACHER'], 'Teacher')).token,
    };
  };

  beforeAll(async () => {
    // The real time, movable: the daily cap is by the institute's calendar day.
    clock = new FakeClock(new Date());
    h = await createHarness({ clock });
    s = await school();
    other = await school();
  });

  afterAll(() => h.close());

  it('roles: a teacher gets 403 everywhere, an ADMIN reads but neither publishes nor takes offline', async () => {
    for (const path of [
      '/website/publishing',
      '/website/publications',
      '/website/publications/latest',
    ]) {
      await teacher().get(path).expect(403);
    }
    await teacher().post('/website/publish', { expectedSeq: 0 }).expect(403);
    await teacher().post('/website/unpublish', { expectedSeq: 0 }).expect(403);
    // P2-8c.9: only the OWNER publishes.
    await admin().post('/website/publish', { expectedSeq: 0 }).expect(403);
    await admin().post('/website/unpublish', { expectedSeq: 0 }).expect(403);
    await admin().get('/website/publishing').expect(200);
    await admin().get('/website/publications').expect(200);
    await owner().get('/website/publishing').expect(200);
    // Nothing was written by the refused calls.
    expect(await rows()).toEqual([]);
    // No route answers without a login.
    await http(h).get('/website/publishing').expect(401);
    await http(h).post('/website/publish').send({ expectedSeq: 0 }).expect(401);
  });

  it('never published: the state in numbers; the latest publication is 404', async () => {
    const view = await state();
    expect(view).toMatchObject({
      state: 'NEVER',
      latestSeq: 0,
      published: null,
      offline: null,
      draftChanged: true,
      maxBytes: 4_000_000,
      today: 0,
      maxPerDay: 30,
    });
    expect(view.draftBytes).toBeGreaterThan(1000);
    expect(view.draftBytes).toBeLessThan(view.maxBytes);
    await admin().get('/website/publications/latest').expect(404);
    expect(
      ((await admin().get('/website/publications').expect(200)).body as WebsitePublicationsPage)
        .total,
    ).toBe(0);
  });

  it('publishes the draft exactly as the preview builds it; STALE; nothing to publish', async () => {
    // A number other than the latest (0) is STALE, and writes nothing.
    const stale = await publish(1);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'STALE', latestSeq: 0 });
    const hash = (await state()).draftHash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of [
      {},
      { expectedSeq: 0 },
      { expectedSeq: -1, expectedDraftHash: hash },
      { expectedSeq: 1.5, expectedDraftHash: hash },
      { expectedSeq: '0', expectedDraftHash: hash },
      { expectedSeq: 0, expectedDraftHash: hash.toUpperCase() },
      { expectedSeq: 0, expectedDraftHash: hash.slice(1) },
      { expectedSeq: 0, expectedDraftHash: hash, extra: 1 },
    ]) {
      await owner().post('/website/publish', bad).expect(400);
    }
    await owner()
      .post('/website/unpublish', { expectedSeq: 0, expectedDraftHash: hash })
      .expect(400);
    expect(await rows()).toEqual([]);

    const preview = (await admin().get('/website/preview').expect(200)).body as WebsiteSnapshot;
    const res = await created(publish(0));
    const view = res.body as WebsitePublishingView;
    expect(view).toMatchObject({
      state: 'PUBLISHED',
      latestSeq: 1,
      offline: null,
      draftChanged: false,
      today: 1,
      published: { seq: 1, by: { name: 'Owner Rahman' } },
    });
    expect(view.published!.bytes).toBe(view.draftBytes);

    const [row] = await rows();
    expect(row).toMatchObject({
      seq: 1,
      action: 'PUBLISH',
      createdById: s.ownerUserId,
      snapshotBytes: view.draftBytes,
    });
    expect(row!.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.snapshot).toEqual(preview);
    const latest = (await admin().get('/website/publications/latest').expect(200))
      .body as WebsitePublishedView;
    expect(latest).toMatchObject({ seq: 1, offline: false });
    expect(latest.snapshot).toEqual(preview);

    // The same draft again: nothing to publish, no row.
    const again = await publish(1);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'NOTHING_TO_PUBLISH' });
    expect(await rows()).toHaveLength(1);
  });

  it('draftChanged turns on after an edit and off after publishing it', async () => {
    const seen = await state();
    expect(seen.draftChanged).toBe(false);
    await editAbout('About our school');
    const changed = await state();
    expect(changed).toMatchObject({ state: 'PUBLISHED', latestSeq: 1, draftChanged: true });
    expect(changed.draftHash).not.toBe(seen.draftHash);
    // The owner's page still shows the draft before the ADMIN's edit: publishing it is STALE (an
    // edit is never published unseen), with the draft's hash now, and writes nothing.
    const unseen = await publish(1, s, seen.draftHash);
    expect(unseen.status).toBe(409);
    expect(unseen.body).toMatchObject({
      code: 'STALE',
      latestSeq: 1,
      draftHash: changed.draftHash,
    });
    expect(await rows()).toHaveLength(1);
    // What is published is still the old version.
    const before = (await admin().get('/website/publications/latest').expect(200))
      .body as WebsitePublishedView;
    expect(before.snapshot.pages.find((p) => p.kind === 'ABOUT')!.title.en).not.toBe(
      'About our school',
    );
    await created(publish(1));
    const after = await state();
    expect(after).toMatchObject({ latestSeq: 2, draftChanged: false, published: { seq: 2 } });
    const latest = (await admin().get('/website/publications/latest').expect(200))
      .body as WebsitePublishedView;
    expect(latest.snapshot.pages.find((p) => p.kind === 'ABOUT')!.title.en).toBe(
      'About our school',
    );
    // An edit undone is no change: the draft is the published version again.
    await editAbout('About us');
    expect((await state()).draftChanged).toBe(true);
    await editAbout('About our school');
    expect((await state()).draftChanged).toBe(false);
  });

  it('take offline, NOT_PUBLISHED, then the same content again puts the site back', async () => {
    const stale = await unpublish(1);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'STALE', latestSeq: 2 });

    const off = (await unpublish(2).expect(201)).body as WebsitePublishingView;
    expect(off).toMatchObject({
      state: 'OFFLINE',
      latestSeq: 3,
      // The last publish is still known (and still what a publish compares with).
      published: { seq: 2 },
      offline: { seq: 3, by: { name: 'Owner Rahman' } },
      draftChanged: false,
    });
    const offRow = (await rows()).at(-1)!;
    expect(offRow).toMatchObject({
      seq: 3,
      action: 'OFFLINE',
      snapshot: null,
      snapshotHash: null,
      snapshotBytes: null,
    });
    // The preview can still show the last published version, marked offline.
    const latest = (await admin().get('/website/publications/latest').expect(200))
      .body as WebsitePublishedView;
    expect(latest).toMatchObject({ seq: 2, offline: true });

    const twice = await unpublish(3);
    expect(twice.status).toBe(409);
    expect(twice.body).toMatchObject({ code: 'NOT_PUBLISHED' });

    // After OFFLINE the unchanged draft may be published again: the site is back.
    const back = (await created(publish(3))).body as WebsitePublishingView;
    expect(back).toMatchObject({
      state: 'PUBLISHED',
      latestSeq: 4,
      offline: null,
      published: { seq: 4 },
      draftChanged: false,
    });
    const all = await rows();
    expect(all.map((r) => [r.seq, r.action])).toEqual([
      [1, 'PUBLISH'],
      [2, 'PUBLISH'],
      [3, 'OFFLINE'],
      [4, 'PUBLISH'],
    ]);
    expect(all[3]!.snapshotHash).toBe(all[1]!.snapshotHash);
  });

  it('the history: newest first, by page, who and when, never a snapshot', async () => {
    const page = (await admin().get('/website/publications?pageSize=2').expect(200))
      .body as WebsitePublicationsPage;
    expect(page).toMatchObject({ page: 1, pageSize: 2, total: 4 });
    expect(page.items.map((i) => [i.seq, i.action])).toEqual([
      [4, 'PUBLISH'],
      [3, 'OFFLINE'],
    ]);
    expect(page.items[0]).toMatchObject({ by: { name: 'Owner Rahman' } });
    expect(page.items[0]!.bytes).toBeGreaterThan(1000);
    expect(page.items[1]!.bytes).toBeNull();
    for (const item of page.items) {
      expect(Object.keys(item).sort()).toEqual(['action', 'at', 'by', 'bytes', 'seq']);
    }
    const second = (await admin().get('/website/publications?page=2&pageSize=2').expect(200))
      .body as WebsitePublicationsPage;
    expect(second.items.map((i) => i.seq)).toEqual([2, 1]);
    await admin().get('/website/publications?pageSize=51').expect(400);
  });

  it('pictures: the gallery names the published ones; one deleted is gone from the published site at once', async () => {
    const upload = async () =>
      (
        await http(h)
          .post(`/website/gallery?albumBn=${encodeURIComponent('ক্রীড়া')}`)
          .set(bearer(s.admin))
          .attach('file', await photo(), { filename: 'p.png', contentType: 'image/png' })
          .expect(201)
      ).body as WebsitePictureView;
    const kept = await upload();
    const gone = await upload();
    const gallery = async () =>
      (await admin().get('/website/gallery').expect(200)).body as WebsiteGalleryView;
    // Not published yet: the live publication (seq 4) has neither.
    expect((await gallery()).published).toEqual([]);
    const view = await state();
    expect(view.draftChanged).toBe(true);
    await created(publish(view.latestSeq));
    expect((await gallery()).published.sort()).toEqual([kept.id, gone.id].sort());

    await http(h).delete(`/website/gallery/${gone.id}`).set(bearer(s.admin)).expect(204);
    const latest = (await admin().get('/website/publications/latest').expect(200))
      .body as WebsitePublishedView;
    expect(latest.snapshot.pictures.map((p) => p.id)).toEqual([kept.id]);
    // The stored publication itself is never changed (append-only): it still names both.
    const stored = (await rows()).at(-1)!.snapshot as unknown as WebsiteSnapshot;
    expect(stored.pictures.map((p) => p.id).sort()).toEqual([kept.id, gone.id].sort());
    expect((await gallery()).published).toContain(gone.id);

    // Offline: no picture is live.
    await unpublish((await state()).latestSeq).expect(201);
    expect((await gallery()).published).toEqual([]);
  });

  it('the snapshot has no phones and no student data', async () => {
    const staffPhone = randomPhone();
    const staff = await addMember(h, s.tenantId, {
      roles: ['TEACHER'],
      name: 'Rahima Khatun',
      phone: staffPhone,
    });
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.staffProfile.update({
        where: { tenantId_userId: { tenantId: s.tenantId, userId: staff.userId } },
        data: { nameBn: 'রহিমা খাতুন' },
      }),
    );
    const profileId = (
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.staffProfile.findUniqueOrThrow({
          where: { tenantId_userId: { tenantId: s.tenantId, userId: staff.userId } },
        }),
      )
    ).id;
    await admin().post(`/website/people/from-staff/${profileId}`).expect(201);
    const student = await createStudent(h, s.tenantId, 'PUB-STUDENT-7');
    const guardianPhone = randomPhone();
    await addMember(h, s.tenantId, { roles: ['GUARDIAN'], name: 'Guardian', phone: guardianPhone });

    await created(publish((await state()).latestSeq));
    const row = (await rows()).at(-1)!;
    const text = JSON.stringify(row.snapshot);
    const snap = row.snapshot as unknown as WebsiteSnapshot;
    expect(snap.people.map((p) => p.name.bn)).toContain('রহিমা খাতুন');
    for (const phone of [staffPhone, guardianPhone]) {
      expect(text).not.toContain(phone.slice(-10));
    }
    expect(text).not.toContain(student.studentCode);
    expect(text).not.toContain(student.id);
    expect(text).not.toContain(staff.userId);
    // No key of a person, a student or a guardian anywhere; a phone or an e-mail only as the
    // institute's own contact (P2-8c.3).
    const paths: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (Array.isArray(value)) value.forEach((v) => walk(v, `${path}[]`));
      else if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
          paths.push(path ? `${path}.${k}` : k);
          walk(v, path ? `${path}.${k}` : k);
        }
      }
    };
    walk(row.snapshot, '');
    expect(paths.filter((p) => /staff|student|guardian|user|roll|birth/i.test(p))).toEqual([]);
    expect(paths.filter((p) => /phone|mobile|mail/i.test(p)).sort()).toEqual([
      'contact.email',
      'contact.phone',
    ]);
    for (const person of snap.people) {
      expect(Object.keys(person).sort()).toEqual([
        'designation',
        'group',
        'id',
        'name',
        'pictureId',
      ]);
    }
  });

  it('every publish and take-offline is audited: its number and size, never the snapshot', async () => {
    const all = await rows();
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'website_publication' },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audits.map((a) => a.entityId)).toEqual(all.map((r) => r.id));
    expect(audits.every((a) => a.action === 'CREATE')).toBe(true);
    const first = audits[0]!;
    expect(first.newValues).toEqual({
      seq: 1,
      action: 'PUBLISH',
      bytes: all[0]!.snapshotBytes,
      hash: all[0]!.snapshotHash,
    });
    expect(audits[2]!.newValues).toEqual({ seq: 3, action: 'OFFLINE' });
    expect(JSON.stringify(audits)).not.toContain('About our school');
  });

  it('another institute sees none of it, and publishes its own from 1', async () => {
    const theirs = await state(other);
    expect(theirs).toMatchObject({ state: 'NEVER', latestSeq: 0, published: null });
    await admin(other).get('/website/publications/latest').expect(404);
    expect(
      (
        (await admin(other).get('/website/publications').expect(200))
          .body as WebsitePublicationsPage
      ).items,
    ).toEqual([]);
    // Its numbers are its own.
    const stale = await publish(5, other);
    expect(stale.body).toMatchObject({ code: 'STALE', latestSeq: 0 });
    await created(publish(0, other));
    expect((await state(other)).latestSeq).toBe(1);
    expect((await state()).latestSeq).toBeGreaterThan(1);
  });

  it('the daily cap: 30 publishes and take-offlines a day, by the institute’s day', async () => {
    const c = await school();
    let seq = 0;
    // 15 times published and taken offline: 30 rows today.
    for (let i = 0; i < 15; i++) {
      await created(publish(seq++, c));
      await unpublish(seq++, c).expect(201);
    }
    expect(await state(c)).toMatchObject({ today: 30, maxPerDay: 30, state: 'OFFLINE' });
    const full = await publish(seq, c);
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ code: 'PUBLISHES_TODAY_FULL', max: 30 });
    expect(await rows(c)).toHaveLength(30);
    // The next day (in Dhaka) has room again.
    clock.advance(DAY);
    expect((await state(c)).today).toBe(0);
    await created(publish(seq++, c));
    const view = await state(c);
    expect(view).toMatchObject({ today: 1, state: 'PUBLISHED', latestSeq: 31 });
  });

  it('a site over 4 MB is refused with its size (SITE_TOO_BIG)', async () => {
    const c = await school();
    const body = 'ক'.repeat(5000);
    await withTenant(h.prisma, c.tenantId, (tx) =>
      tx.websitePost.createMany({
        data: Array.from({ length: 280 }, (_, i) => ({
          tenantId: c.tenantId,
          titleBn: `নোটিশ ${i}`,
          bodyBn: body,
          postedOn: new Date('2026-12-01'),
          createdById: c.ownerUserId,
          updatedById: c.ownerUserId,
        })),
      }),
    );
    const view = await state(c);
    expect(view.draftBytes).toBeGreaterThan(view.maxBytes);
    const res = await publish(0, c);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'SITE_TOO_BIG', maxBytes: 4_000_000 });
    expect(res.body.bytes).toBe(view.draftBytes);
    expect(await rows(c)).toEqual([]);
  });
});
