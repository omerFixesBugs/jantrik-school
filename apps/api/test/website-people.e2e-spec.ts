import { withTenant } from '@jantrik/db';
import type {
  WebsiteOwnPagesView,
  WebsiteOwnPageView,
  WebsitePageSummary,
  WebsitePeopleView,
  WebsitePersonView,
  WebsitePictureView,
  WebsiteSettingsView,
  WebsiteSnapshot,
  WebsiteStaffOption,
} from '@jantrik/shared';
import sharp from 'sharp';
import { api } from './support/admission.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';

interface School {
  tenantId: string;
  owner: string;
  admin: string;
  teacher: string;
  adminUserId: string;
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

const FIXED = ['ABOUT', 'PEOPLE', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const;
const NOWHERE = '0193f5e0-0000-7000-8000-0000000000ff';

/**
 * Item 8c, the website builder, phase 2a (docs/plans/website-builder.md, P2-8c.21 to .27): the
 * people page's people (by hand or "add from staff": names and the payroll designation, never a
 * phone), a person's photo from the gallery (cleared when the picture goes), the institute's own
 * pages (paths, the cap, deleted; the fixed pages never), the menu across both tables in one save,
 * the preview's snapshot (version 2), OWNER/ADMIN only, audited, another institute's rows unseen.
 */
describe('website builder, phase 2a: people and own pages', () => {
  let h: Harness;
  let s: School;
  let other: School;

  const owner = () => api(h, s.owner);
  const admin = () => api(h, s.admin);
  const teacher = () => api(h, s.teacher);
  const del = (path: string, token = s.admin) => http(h).delete(path).set(bearer(token));
  const audits = (entityId: string, tenantId = s.tenantId) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const upload = async (token: string) =>
    (
      await http(h)
        .post(`/website/gallery?albumBn=${encodeURIComponent('শিক্ষক')}`)
        .set(bearer(token))
        .attach('file', await photo(), { filename: 'p.png', contentType: 'image/png' })
        .expect(201)
    ).body as WebsitePictureView;
  const people = async (who = admin()) =>
    ((await who.get('/website/people').expect(200)).body as WebsitePeopleView).people;
  const newPerson = async (body: object, who = admin()) =>
    (await who.post('/website/people', body).expect(201)).body as WebsitePersonView;
  const newPage = async (path: string, who = admin()) =>
    (
      await who
        .post('/website/own-pages', { path, title: { bn: `পাতা ${path}`, en: `Page ${path}` } })
        .expect(201)
    ).body as WebsiteOwnPageView;

  const school = async (): Promise<School> => {
    const tenant = await createTenant(h);
    const member = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[], name: string) => {
      const m = await addMember(h, tenant.id, { roles, name });
      return { token: (await otpLogin(h, m.phone)).accessToken, userId: m.userId };
    };
    const adminMember = await member(['ADMIN'], 'Office Admin');
    return {
      tenantId: tenant.id,
      owner: (await member(['OWNER'], 'Owner')).token,
      admin: adminMember.token,
      teacher: (await member(['TEACHER'], 'Teacher')).token,
      adminUserId: adminMember.userId,
    };
  };

  /** A staff member of the school, with a Bangla name and (optionally) a payroll designation. */
  const staffMember = async (
    school: School,
    opts: {
      name: string;
      nameBn: string | null;
      roles: ('TEACHER' | 'ACCOUNTANT')[];
      designation?: { bn: string; en: string | null };
      /** Left payroll on this day (YYYY-MM-DD). */
      leftOn?: string;
    },
  ) => {
    const m = await addMember(h, school.tenantId, { roles: opts.roles, name: opts.name });
    return withTenant(h.prisma, school.tenantId, async (tx) => {
      const profile = await tx.staffProfile.update({
        where: { tenantId_userId: { tenantId: school.tenantId, userId: m.userId } },
        data: { nameBn: opts.nameBn },
      });
      if (opts.designation) {
        await tx.payrollEmployee.create({
          data: {
            tenantId: school.tenantId,
            userId: m.userId,
            employeeCode: `E${Math.floor(Math.random() * 1e6)}`,
            designationBn: opts.designation.bn,
            designationEn: opts.designation.en,
            joinedOn: new Date('2020-01-01'),
            leftOn: opts.leftOn ? new Date(opts.leftOn) : null,
            status: opts.leftOn ? 'LEFT' : 'ACTIVE',
            createdById: school.adminUserId,
          },
        });
      }
      return { profileId: profile.id, userId: m.userId, phone: m.phone };
    });
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await school();
    other = await school();
  });

  afterAll(() => h.close());

  it('OWNER and ADMIN only: a teacher gets 403 everywhere', async () => {
    for (const path of ['/website/people', '/website/people/staff', '/website/own-pages']) {
      await teacher().get(path).expect(403);
    }
    await teacher().get(`/website/own-pages/${NOWHERE}`).expect(403);
    await teacher()
      .post('/website/people', { group: 'TEACHER', name: { bn: 'ক' } })
      .expect(403);
    await teacher().post(`/website/people/from-staff/${NOWHERE}`).expect(403);
    await teacher()
      .patch(`/website/people/${NOWHERE}`, { updatedAt: new Date().toISOString() })
      .expect(403);
    await del(`/website/people/${NOWHERE}`, s.teacher).expect(403);
    await teacher()
      .post('/website/own-pages', { path: 'x', title: { bn: 'ক' } })
      .expect(403);
    await teacher()
      .patch(`/website/own-pages/${NOWHERE}`, { updatedAt: new Date().toISOString() })
      .expect(403);
    await del(`/website/own-pages/${NOWHERE}`, s.teacher).expect(403);
    await owner().get('/website/people').expect(200);
    await admin().get('/website/own-pages').expect(200);
  });

  it('people: by hand at the end of their group, edited from the copy (STALE), deleted; audited', async () => {
    const a = await newPerson({
      group: 'TEACHER',
      name: { bn: 'আবদুল করিম', en: 'Abdul Karim' },
      designation: { bn: 'প্রধান শিক্ষক', en: 'Head teacher' },
    });
    const b = await newPerson({ group: 'TEACHER', name: { bn: 'সালমা বেগম' } });
    const c = await newPerson({ group: 'COMMITTEE', name: { bn: 'মো. হাসান' } });
    expect([a.sortOrder, b.sortOrder, c.sortOrder]).toEqual([0, 1, 0]);
    expect(b).toMatchObject({
      designation: { bn: '', en: '' },
      photoItemId: null,
      staffProfileId: null,
    });
    // A phone or an e-mail is no field of a person (P2-8c.3); a bad name is a 400.
    for (const bad of [
      { group: 'STAFF', name: { bn: 'ক' }, phone: '01711000000' },
      { group: 'STAFF', name: { bn: 'ক' }, email: 'a@b.org' },
      { group: 'STAFF', name: { bn: ' ' } },
      { group: 'STUDENT', name: { bn: 'ক' } },
      { group: 'STAFF', name: { bn: 'ক'.repeat(101) } },
    ]) {
      await admin().post('/website/people', bad).expect(400);
    }
    // In order: teachers by their place, then the committee.
    expect((await people()).map((p) => p.id)).toEqual([a.id, b.id, c.id]);
    const moved = (
      await admin()
        .patch(`/website/people/${b.id}`, {
          sortOrder: 0,
          designation: { bn: 'সহকারী শিক্ষক' },
          updatedAt: b.updatedAt,
        })
        .expect(200)
    ).body as WebsitePersonView;
    expect(moved).toMatchObject({ sortOrder: 0, designation: { bn: 'সহকারী শিক্ষক', en: '' } });
    const stale = await owner().patch(`/website/people/${b.id}`, {
      group: 'STAFF',
      updatedAt: b.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE');
    await admin()
      .patch(`/website/people/${a.id}`, { staffProfileId: null, updatedAt: a.updatedAt })
      .expect(400);
    await del(`/website/people/${c.id}`).expect(204);
    await del(`/website/people/${c.id}`).expect(404);
    expect((await people()).map((p) => p.id)).not.toContain(c.id);
    expect((await audits(b.id)).map((x) => x.action)).toEqual(['CREATE', 'UPDATE']);
    expect((await audits(b.id))[1]).toMatchObject({
      entity: 'website_person',
      newValues: { sortOrder: 0, designation: { bn: 'সহকারী শিক্ষক', en: null } },
    });
    expect((await audits(c.id)).map((x) => x.action)).toEqual(['CREATE', 'DELETE']);
    // Another group without a place: the end of that group.
    const d = await newPerson({ group: 'COMMITTEE', name: { bn: 'নাসরিন আক্তার' } });
    const fresh = (await people()).find((x) => x.id === a.id)!;
    const regrouped = (
      await admin()
        .patch(`/website/people/${a.id}`, { group: 'COMMITTEE', updatedAt: fresh.updatedAt })
        .expect(200)
    ).body as WebsitePersonView;
    expect(regrouped).toMatchObject({ group: 'COMMITTEE', sortOrder: d.sortOrder + 1 });
    expect((await people()).filter((x) => x.group === 'COMMITTEE').map((x) => x.id)).toEqual([
      d.id,
      a.id,
    ]);
  });

  it("a photo is one of the institute's gallery pictures; deleting the picture clears it", async () => {
    const picture = await upload(s.admin);
    const theirs = await upload(other.admin);
    const p = await newPerson({
      group: 'STAFF',
      name: { bn: 'রফিক' },
      photoItemId: picture.id,
    });
    expect(p.photoItemId).toBe(picture.id);
    for (const itemId of [theirs.id, NOWHERE]) {
      const res = await admin().post('/website/people', {
        group: 'STAFF',
        name: { bn: 'ক' },
        photoItemId: itemId,
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('PICTURE_NOT_FOUND');
      const edit = await admin().patch(`/website/people/${p.id}`, {
        photoItemId: itemId,
        updatedAt: p.updatedAt,
      });
      expect(edit.status).toBe(422);
    }
    // The picture goes; the person stays, with no photo (P2-8c.23), the change audited.
    await del(`/website/gallery/${picture.id}`).expect(204);
    const after = (await people()).find((x) => x.id === p.id)!;
    expect(after.photoItemId).toBeNull();
    expect((await audits(p.id)).at(-1)).toMatchObject({
      entity: 'website_person',
      action: 'UPDATE',
      newValues: { photoItemId: null },
    });
  });

  it('add from staff: names and the payroll designation, once; never a phone', async () => {
    const rahima = await staffMember(s, {
      name: 'Rahima Khatun',
      nameBn: 'রহিমা খাতুন',
      roles: ['TEACHER'],
      designation: { bn: 'সহকারী শিক্ষক', en: 'Assistant teacher' },
    });
    const kamal = await staffMember(s, { name: 'কামাল', nameBn: null, roles: ['ACCOUNTANT'] });
    const options = (await admin().get('/website/people/staff').expect(200))
      .body as WebsiteStaffOption[];
    expect(options.find((o) => o.staffProfileId === rahima.profileId)).toEqual({
      staffProfileId: rahima.profileId,
      name: { bn: 'রহিমা খাতুন', en: 'Rahima Khatun' },
      designation: { bn: 'সহকারী শিক্ষক', en: 'Assistant teacher' },
      personId: null,
    });
    const text = JSON.stringify(options);
    expect(text).not.toContain(rahima.phone);
    expect(text).not.toContain(rahima.phone.slice(-10));
    expect(text).not.toMatch(/phone/i);

    const added = await admin().post(`/website/people/from-staff/${rahima.profileId}`).expect(201);
    expect(added.body).toMatchObject({
      group: 'TEACHER',
      name: { bn: 'রহিমা খাতুন', en: 'Rahima Khatun' },
      designation: { bn: 'সহকারী শিক্ষক', en: 'Assistant teacher' },
      photoItemId: null,
      staffProfileId: rahima.profileId,
    });
    expect(JSON.stringify(added.body)).not.toContain(rahima.phone.slice(-10));
    const person = added.body as WebsitePersonView;
    const again = await admin().post(`/website/people/from-staff/${rahima.profileId}`);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'STAFF_ADDED', personId: person.id });
    // Someone who is not a teacher goes under STAFF; one name is the Bangla one.
    const k = (await admin().post(`/website/people/from-staff/${kamal.profileId}`).expect(201))
      .body as WebsitePersonView;
    expect(k).toMatchObject({ group: 'STAFF', name: { bn: 'কামাল', en: '' } });
    const now = (await admin().get('/website/people/staff').expect(200))
      .body as WebsiteStaffOption[];
    expect(now.find((o) => o.staffProfileId === rahima.profileId)?.personId).toBe(person.id);
    // Another institute's staff profile does not exist here.
    const stranger = await staffMember(other, {
      name: 'Other',
      nameBn: 'অন্য',
      roles: ['TEACHER'],
    });
    await admin().post(`/website/people/from-staff/${stranger.profileId}`).expect(404);
    // A staff member without an active membership is refused.
    const gone = await staffMember(s, { name: 'Gone', nameBn: 'চলে গেছেন', roles: ['TEACHER'] });
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.membership.updateMany({ where: { userId: gone.userId }, data: { status: 'DISABLED' } }),
    );
    const inactive = await admin().post(`/website/people/from-staff/${gone.profileId}`);
    expect(inactive.status).toBe(422);
    expect(inactive.body.code).toBe('STAFF_NOT_ACTIVE');
    expect(
      ((await admin().get('/website/people/staff').expect(200)).body as WebsiteStaffOption[]).map(
        (o) => o.staffProfileId,
      ),
    ).not.toContain(gone.profileId);
    // The staff profile itself is untouched; the audit row names it, never the phone.
    expect((await audits(person.id))[0]).toMatchObject({
      entity: 'website_person',
      action: 'CREATE',
      newValues: { group: 'TEACHER', staffProfileId: rahima.profileId },
    });
    expect(JSON.stringify(await audits(person.id))).not.toContain(rahima.phone.slice(-10));
    // Only a current payroll row gives a designation: one who left payroll has none; one who
    // leaves later still has it.
    const left = await staffMember(s, {
      name: 'Left',
      nameBn: 'বিদায়ী',
      roles: ['TEACHER'],
      designation: { bn: 'সাবেক শিক্ষক', en: null },
      leftOn: '2021-06-30',
    });
    const leaving = await staffMember(s, {
      name: 'Leaving',
      nameBn: 'শিগগির বিদায়',
      roles: ['TEACHER'],
      designation: { bn: 'জ্যেষ্ঠ শিক্ষক', en: null },
      leftOn: '2099-12-31',
    });
    const later = (await admin().get('/website/people/staff').expect(200))
      .body as WebsiteStaffOption[];
    expect(later.find((o) => o.staffProfileId === left.profileId)?.designation).toEqual({
      bn: '',
      en: '',
    });
    expect(later.find((o) => o.staffProfileId === leaving.profileId)?.designation).toEqual({
      bn: 'জ্যেষ্ঠ শিক্ষক',
      en: '',
    });
    const leftPerson = (
      await admin().post(`/website/people/from-staff/${left.profileId}`).expect(201)
    ).body as WebsitePersonView;
    expect(leftPerson.designation).toEqual({ bn: '', en: '' });
  });

  it('at most 200 people a site (P2-8c.24)', async () => {
    const full = await school();
    await withTenant(h.prisma, full.tenantId, (tx) =>
      tx.websitePerson.createMany({
        data: Array.from({ length: 198 }, (_, i) => ({
          tenantId: full.tenantId,
          group: 'STAFF' as const,
          nameBn: `কর্মী ${i}`,
          sortOrder: i,
          createdById: full.adminUserId,
          updatedById: full.adminUserId,
        })),
      }),
    );
    await newPerson({ group: 'TEACHER', name: { bn: 'শেষজন' } }, api(h, full.admin));
    const teacher = await staffMember(full, {
      name: 'Last',
      nameBn: 'শেষ শিক্ষক',
      roles: ['TEACHER'],
    });
    const added = (
      await api(h, full.admin).post(`/website/people/from-staff/${teacher.profileId}`).expect(201)
    ).body as WebsitePersonView;
    const over = await api(h, full.admin).post('/website/people', {
      group: 'TEACHER',
      name: { bn: 'আরও একজন' },
    });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: 'PEOPLE_FULL', max: 200 });
    // On a full site, one already on the website is still "already added", not "full".
    const again = await api(h, full.admin).post(`/website/people/from-staff/${teacher.profileId}`);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'STAFF_ADDED', personId: added.id });
    const another = await staffMember(full, {
      name: 'Next',
      nameBn: 'পরের জন',
      roles: ['TEACHER'],
    });
    const full2 = await api(h, full.admin).post(`/website/people/from-staff/${another.profileId}`);
    expect(full2.status).toBe(409);
    expect(full2.body.code).toBe('PEOPLE_FULL');
  });

  it('own pages: path rules, one per path, at most 10, deleted; the fixed pages never', async () => {
    const made = (
      await admin()
        .post('/website/own-pages', { path: ' Fees-2027 ', title: { bn: 'বেতন', en: 'Fees' } })
        .expect(201)
    ).body as WebsiteOwnPageView;
    expect(made).toMatchObject({ path: 'fees-2027', inMenu: false, blocks: [] });
    const taken = await admin().post('/website/own-pages', {
      path: 'fees-2027',
      title: { bn: 'ক' },
    });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('PATH_TAKEN');
    for (const path of ['a--b', 'বেতন', '-fees', 'fees/x', 'a'.repeat(41), '']) {
      await admin()
        .post('/website/own-pages', { path, title: { bn: 'ক' } })
        .expect(400);
    }
    // The blocks as a fixed page's: content as data, pictures from the gallery, people blocks.
    const unsafe = await admin().patch(`/website/own-pages/${made.id}`, {
      blocks: [{ type: 'link', label: { bn: 'ক' }, url: 'javascript:alert(1)' }],
      updatedAt: made.updatedAt,
    });
    expect(unsafe.status).toBe(400);
    const missing = await admin().patch(`/website/own-pages/${made.id}`, {
      blocks: [{ type: 'image', itemId: NOWHERE }],
      updatedAt: made.updatedAt,
    });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('PICTURE_NOT_FOUND');
    const blocks = [
      { type: 'heading', text: { bn: 'মাসিক বেতন', en: 'Monthly fees' } },
      { type: 'text', text: { bn: 'প্রতি মাসের ১০ তারিখের মধ্যে।\n<script>alert(1)</script>' } },
      { type: 'people', group: 'TEACHER' },
    ];
    const edited = (
      await admin()
        .patch(`/website/own-pages/${made.id}`, { blocks, updatedAt: made.updatedAt })
        .expect(200)
    ).body as WebsiteOwnPageView;
    expect(edited.blocks[1]).toEqual({
      type: 'text',
      text: { bn: 'প্রতি মাসের ১০ তারিখের মধ্যে।\n<script>alert(1)</script>', en: '' },
    });
    const stale = await owner().patch(`/website/own-pages/${made.id}`, {
      title: { bn: 'পুরনো' },
      updatedAt: made.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE');
    const second = await newPage('library');
    const clash = await admin().patch(`/website/own-pages/${second.id}`, {
      path: 'fees-2027',
      updatedAt: second.updatedAt,
    });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('PATH_TAKEN');
    expect(
      ((await admin().get(`/website/own-pages/${made.id}`).expect(200)).body as WebsiteOwnPageView)
        .blocks,
    ).toHaveLength(3);
    // A fixed page cannot be deleted: there is no such route, and its id is no own page.
    await del('/website/pages/ABOUT').expect(404);
    const about = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.websitePage.findFirst({ where: { kind: 'ABOUT' }, select: { id: true } }),
    );
    if (about) await del(`/website/own-pages/${about.id}`).expect(404);
    // At most 10 (P2-8c.24).
    for (let i = 3; i <= 10; i++) await newPage(`page-${i}`);
    const over = await admin().post('/website/own-pages', { path: 'page-11', title: { bn: 'ক' } });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: 'OWN_PAGES_FULL', max: 10 });
    const list = (await admin().get('/website/own-pages').expect(200)).body as WebsiteOwnPagesView;
    expect(list).toMatchObject({ max: 10 });
    expect(list.pages).toHaveLength(10);
    // A deleted page makes room; each write audited.
    const last = list.pages.at(-1)!;
    await del(`/website/own-pages/${last.id}`).expect(204);
    await admin().get(`/website/own-pages/${last.id}`).expect(404);
    expect((await audits(last.id)).map((x) => x.action)).toEqual(['CREATE', 'DELETE']);
    expect((await audits(made.id)).map((x) => x.action)).toEqual(['CREATE', 'UPDATE']);
    expect((await audits(made.id))[1]).toMatchObject({
      entity: 'website_own_page',
      newValues: { path: 'fees-2027', blocks: { heading: 1, text: 1, people: 1 } },
    });
  });

  it('the menu orders fixed and own pages together, in one save', async () => {
    const settings = (await admin().get('/website/settings').expect(200))
      .body as WebsiteSettingsView;
    const own = ((await admin().get('/website/own-pages').expect(200)).body as WebsiteOwnPagesView)
      .pages;
    const fees = own.find((p) => p.path === 'fees-2027')!;
    // A new own page is at the menu's end, out of it.
    expect(settings.menu.map((m) => m.kind)).toEqual([...FIXED, ...own.map(() => 'OWN')]);
    expect(settings.menu.find((m) => m.ownPageId === fees.id)).toEqual({
      kind: 'OWN',
      ownPageId: fees.id,
      inMenu: false,
    });
    const fixed = FIXED.map((kind) => ({ kind, inMenu: true }));
    const rest = own
      .filter((p) => p.id !== fees.id)
      .map((p) => ({ kind: 'OWN', ownPageId: p.id, inMenu: false }));
    const body = {
      template: settings.template,
      menu: [
        fixed[0],
        { kind: 'OWN', ownPageId: fees.id, inMenu: true },
        ...fixed.slice(1),
        ...rest,
      ],
      updatedAt: settings.updatedAt,
    };
    // A menu without every own page (one added or deleted meanwhile) is STALE.
    const short = await admin().put('/website/settings', { ...body, menu: body.menu.slice(0, -1) });
    expect(short.status).toBe(409);
    expect(short.body.code).toBe('STALE');
    const unknown = await admin().put('/website/settings', {
      ...body,
      menu: [...body.menu.slice(0, -1), { kind: 'OWN', ownPageId: NOWHERE, inMenu: false }],
    });
    expect(unknown.status).toBe(409);
    const saved = (await admin().put('/website/settings', body).expect(200))
      .body as WebsiteSettingsView;
    expect(saved.menu.slice(0, 3)).toEqual([
      { kind: 'ABOUT', ownPageId: null, inMenu: true },
      { kind: 'OWN', ownPageId: fees.id, inMenu: true },
      { kind: 'PEOPLE', ownPageId: null, inMenu: true },
    ]);
    const rows = await withTenant(h.prisma, s.tenantId, async (tx) => ({
      fees: await tx.websiteOwnPage.findUniqueOrThrow({ where: { id: fees.id } }),
      people: await tx.websitePage.findFirstOrThrow({ where: { kind: 'PEOPLE' } }),
      settings: await tx.websiteSettings.findFirstOrThrow(),
    }));
    expect(rows.fees).toMatchObject({ sortOrder: 2, inMenu: true });
    expect(rows.people.sortOrder).toBe(3);
    const entry = (await audits(rows.settings.id)).at(-1)!;
    expect((entry.newValues as { menu: string[] }).menu.slice(0, 3)).toEqual([
      'ABOUT',
      'p/fees-2027',
      'PEOPLE',
    ]);
  });

  it('the preview: the people (no phones) and the own pages (snapshot version 2)', async () => {
    const snap = (await admin().get('/website/preview').expect(200)).body as WebsiteSnapshot;
    expect(snap.version).toBe(2);
    expect(snap.menu.slice(0, 4)).toEqual(['', 'about', 'p/fees-2027', 'people']);
    const fees = snap.pages.find((p) => p.path === 'p/fees-2027')!;
    expect(fees).toMatchObject({ kind: 'OWN', inMenu: true, title: { bn: 'বেতন', en: 'Fees' } });
    expect(fees.id).toMatch(/^[0-9a-f-]{36}$/);
    // A hidden own page still opens by its path: it is among the pages, not in the menu.
    const library = snap.pages.find((p) => p.path === 'p/library')!;
    expect(library).toMatchObject({ kind: 'OWN', inMenu: false });
    expect(snap.menu).not.toContain('p/library');
    expect(snap.pages.find((p) => p.kind === 'PEOPLE')!.blocks).toContainEqual({
      type: 'people',
      group: 'TEACHER',
    });
    // The people by group, names and designations only.
    const groups = snap.people.map((p) => p.group);
    expect(groups).toEqual([...groups].sort((a, b) => order(a) - order(b)));
    const rahima = snap.people.find((p) => p.name.bn === 'রহিমা খাতুন')!;
    expect(rahima).toEqual({
      id: rahima.id,
      group: 'TEACHER',
      name: { bn: 'রহিমা খাতুন', en: 'Rahima Khatun' },
      designation: { bn: 'সহকারী শিক্ষক', en: 'Assistant teacher' },
      pictureId: null,
    });
    const text = JSON.stringify(snap.people);
    expect(text).not.toMatch(/phone|email|staffProfile/i);
    const phones = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.staffProfile.findMany({ select: { phone: true } }),
    );
    for (const { phone } of phones) expect(JSON.stringify(snap)).not.toContain(phone.slice(-10));
  });

  it('a site made before 2a gets the people page at the end of its menu, shown (P2-8c.25)', async () => {
    const old = await school();
    // Phase 1's six pages, as a site saved them: the gallery out of the menu, one title edited.
    const phase1 = ['HOME', 'ABOUT', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const;
    await withTenant(h.prisma, old.tenantId, (tx) =>
      tx.websitePage.createMany({
        data: phase1.map((kind, i) => ({
          tenantId: old.tenantId,
          kind,
          titleBn: kind === 'ABOUT' ? 'আমাদের ইতিহাস' : `পাতা ${i}`,
          blocks: [],
          sortOrder: i,
          inMenu: kind !== 'GALLERY',
        })),
      }),
    );
    const pages = (await api(h, old.admin).get('/website/pages').expect(200))
      .body as WebsitePageSummary[];
    expect(pages.map((p) => p.kind)).toEqual([...phase1, 'PEOPLE']);
    expect(pages.at(-1)).toMatchObject({
      kind: 'PEOPLE',
      sortOrder: 6,
      inMenu: true,
      edited: false,
    });
    expect(pages.find((p) => p.kind === 'ABOUT')?.title.bn).toBe('আমাদের ইতিহাস');
    expect(pages.find((p) => p.kind === 'GALLERY')?.inMenu).toBe(false);
    const settings = (await api(h, old.owner).get('/website/settings').expect(200))
      .body as WebsiteSettingsView;
    expect(settings.menu).toEqual([
      { kind: 'ABOUT', ownPageId: null, inMenu: true },
      { kind: 'ADMISSION', ownPageId: null, inMenu: true },
      { kind: 'NOTICES', ownPageId: null, inMenu: true },
      { kind: 'GALLERY', ownPageId: null, inMenu: false },
      { kind: 'CONTACT', ownPageId: null, inMenu: true },
      { kind: 'PEOPLE', ownPageId: null, inMenu: true },
    ]);
    // Made once: a second read adds nothing.
    const again = (await api(h, old.admin).get('/website/pages').expect(200))
      .body as WebsitePageSummary[];
    expect(again).toHaveLength(7);
  });

  it("another institute's people and own pages are invisible", async () => {
    const mine = (await people())[0]!;
    const page = ((await admin().get('/website/own-pages').expect(200)).body as WebsiteOwnPagesView)
      .pages[0]!;
    const them = api(h, other.admin);
    await them
      .patch(`/website/people/${mine.id}`, { name: { bn: 'x' }, updatedAt: mine.updatedAt })
      .expect(404);
    await del(`/website/people/${mine.id}`, other.admin).expect(404);
    await them.get(`/website/own-pages/${page.id}`).expect(404);
    await them
      .patch(`/website/own-pages/${page.id}`, { title: { bn: 'x' }, updatedAt: page.updatedAt })
      .expect(404);
    await del(`/website/own-pages/${page.id}`, other.admin).expect(404);
    expect(await people(them)).toEqual([]);
    expect(
      ((await them.get('/website/own-pages').expect(200)).body as WebsiteOwnPagesView).pages,
    ).toEqual([]);
    const snap = (await them.get('/website/preview').expect(200)).body as WebsiteSnapshot;
    expect(snap.people).toEqual([]);
    expect(snap.pages.filter((p) => p.kind === 'OWN')).toEqual([]);
    // Their own page may use a path this institute uses.
    await newPage('fees-2027', them);
  });
});

const order = (g: string) => ['TEACHER', 'STAFF', 'COMMITTEE'].indexOf(g);
