import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  type AssetAccess,
  type AssetCreated,
  type AssetDetail,
  type AssetLabels,
  type AssetList,
  type AssetListNameView,
  type AssetLogEntryView,
  type AssetProblems,
  type AssetServiceDue,
  type AssetSettingsView,
  type AssetStaffOption,
  type AssetSummary,
  type AssetTagLookup,
  type IsoDate,
} from '@jantrik/shared';
import { api } from './support/admission.js';
import {
  addMember,
  createHarness,
  createTenant,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';

const bn = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);

interface School {
  tenantId: string;
  admin: string;
  teacher: string;
  /** An active STAFF member with a profile: a custodian. */
  keeperId: string;
  adminId: string;
}

/**
 * Phase 2 item 6, the asset register (docs/plans/phase2.md → P2-6, docs/assets.md): who may do
 * what, the categories and locations (no writes for staff who only read), tags (the counter,
 * typed tags, the races), edits (only what changed, STALE, the CHANGE entry), the log (days,
 * kinds, problems and their closing, the race), the list's search and filters, the CSV, labels,
 * the summary and service due, a scanned tag, and institutes kept apart.
 */
describe('asset register', () => {
  let h: Harness;
  let s: School;
  let other: School;
  let today: IsoDate;

  const admin = () => api(h, s.admin);
  const teacher = () => api(h, s.teacher);
  const audits = (entityId: string, tenantId = s.tenantId) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const create = async (body: Record<string, unknown>, who = admin()) =>
    (await who.post('/assets', body).expect(201)).body as AssetCreated;
  const detail = async (id: string, who = admin()) =>
    (await who.get(`/assets/${id}`).expect(200)).body as AssetDetail;
  const list = async (query = '', who = admin()) =>
    (await who.get(`/assets${query}`).expect(200)).body as AssetList;
  const location = async (nameBn: string, who = admin()) => {
    const all = (await who.post('/assets/locations', { nameBn }).expect(201))
      .body as AssetListNameView[];
    return all.find((l) => l.nameBn === nameBn)!;
  };

  const school = async (): Promise<School> => {
    const tenant = await createTenant(h);
    const member = async (roles: ('ADMIN' | 'TEACHER' | 'STAFF')[], name: string) => {
      const m = await addMember(h, tenant.id, { roles, name });
      return { userId: m.userId, phone: m.phone };
    };
    const a = await member(['ADMIN'], 'Office Admin');
    const t = await member(['TEACHER'], 'Science Teacher');
    const k = await member(['STAFF'], 'Store Keeper');
    return {
      tenantId: tenant.id,
      admin: (await otpLogin(h, a.phone)).accessToken,
      teacher: (await otpLogin(h, t.phone)).accessToken,
      keeperId: k.userId,
      adminId: a.userId,
    };
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await school();
    other = await school();
    today = testToday(h);
  });

  afterAll(() => h.close());

  describe('who may do what, and the lists', () => {
    it('staff who only read see the categories as they are and write nothing', async () => {
      expect((await teacher().get('/assets/access').expect(200)).body as AssetAccess).toEqual({
        manage: false,
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
      });
      expect((await admin().get('/assets/access').expect(200)).body).toMatchObject({
        manage: true,
      });
      expect((await teacher().get('/assets/categories').expect(200)).body).toEqual([]);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) => tx.assetCategory.count());
      expect(rows).toBe(0);
      // OWNER/ADMIN's first read adds the defaults once; no institute-type words.
      const cats = (await admin().get('/assets/categories').expect(200))
        .body as AssetListNameView[];
      expect(cats.map((c) => c.nameEn)).toEqual([
        'Furniture',
        'Electronics',
        'Computers and IT',
        'Lab equipment',
        'Sports',
        'Other',
      ]);
      expect((await admin().get('/assets/categories').expect(200)).body).toHaveLength(6);
      // Locations have no defaults: a read never writes.
      expect((await admin().get('/assets/locations').expect(200)).body).toEqual([]);
      expect((await teacher().get('/assets/categories').expect(200)).body).toHaveLength(6);
    });

    it('OWNER/ADMIN add, rename (only what changed, STALE), order and turn off; never delete', async () => {
      const room = await location('শ্রেণিকক্ষ ১০১');
      const dup = await admin().post('/assets/locations', { nameBn: 'শ্রেণিকক্ষ ১০১' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('DUPLICATE');
      await teacher().post('/assets/locations', { nameBn: 'অফিস' }).expect(403);
      // A rename from the copy the form opened on; a second save of that copy is STALE.
      const renamed = (
        await admin()
          .patch(`/assets/locations/${room.id}`, { nameEn: 'Room 101', updatedAt: room.updatedAt })
          .expect(200)
      ).body as AssetListNameView[];
      expect(renamed.find((l) => l.id === room.id)).toMatchObject({
        nameBn: 'শ্রেণিকক্ষ ১০১',
        nameEn: 'Room 101',
      });
      const stale = await admin().patch(`/assets/locations/${room.id}`, {
        isActive: false,
        updatedAt: room.updatedAt,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE');
      const lab = await location('বিজ্ঞানাগার');
      const ordered = (
        await admin()
          .put('/assets/locations/order', { ids: [lab.id, room.id] })
          .expect(200)
      ).body as AssetListNameView[];
      expect(ordered.map((l) => l.id)).toEqual([lab.id, room.id]);
      await admin()
        .put('/assets/locations/order', { ids: [lab.id] })
        .expect(422);
      expect((await audits(room.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
    });

    it('two adds of one name at once: one is made, the other is DUPLICATE (the list lock)', async () => {
      const [a, b] = await Promise.all([
        admin().post('/assets/locations', { nameBn: 'স্টোর রুম' }),
        admin().post('/assets/locations', { nameBn: 'স্টোর রুম' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const all = (await admin().get('/assets/locations').expect(200)).body as AssetListNameView[];
      expect(all.filter((l) => l.nameBn === 'স্টোর রুম')).toHaveLength(1);
    });

    it('the custodians are active staff with a profile, for every staff role', async () => {
      const staff = (await teacher().get('/assets/custodians').expect(200))
        .body as AssetStaffOption[];
      expect(staff.map((x) => x.userId)).toContain(s.keeperId);
    });
  });

  describe('tags and adding', () => {
    it('N alike get their own auto tags from the counter; one audit row each', async () => {
      const made = await create({ name: 'চেয়ার', count: '৩' });
      expect(made.assets.map((a) => a.tagCode)).toEqual(['A-000001', 'A-000002', 'A-000003']);
      expect((await audits(made.assets[0]!.id)).map((a) => a.action)).toEqual(['CREATE']);
      const settings = (await admin().get('/assets/settings').expect(200))
        .body as AssetSettingsView;
      expect(settings).toMatchObject({ tagPrefix: 'A', nextTagCode: 'A-000004', updatedAt: null });
      await teacher().get('/assets/settings').expect(403);
    });

    it('a typed tag (Bangla digits, lower case) is kept; taken is 409; the counter skips it', async () => {
      const typed = await create({ name: 'পুরোনো আলমারি', tagCode: 'a-০০০০০৪' });
      expect(typed.assets.map((a) => a.tagCode)).toEqual(['A-000004']);
      const again = await admin().post('/assets', { name: 'আলমারি', tagCode: 'A-000004' });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'TAG_TAKEN', id: typed.assets[0]!.id });
      const next = await create({ name: 'বেঞ্চ', count: 2 });
      expect(next.assets.map((a) => a.tagCode)).toEqual(['A-000005', 'A-000006']);
      await admin().post('/assets', { name: 'x', tagCode: 'OLD-1', count: 2 }).expect(400);
      await admin().post('/assets', { name: 'x', tagCode: 'A/1' }).expect(400);
      await admin().post('/assets', { name: 'x', count: 201 }).expect(400);
      await admin().post('/assets', { name: 'x', price: 5000 }).expect(400);
    });

    it('a new prefix numbers new assets only; the prefix is audited', async () => {
      const saved = (await admin().put('/assets/settings', { tagPrefix: 'fur' }).expect(200))
        .body as AssetSettingsView;
      expect(saved.tagPrefix).toBe('FUR');
      expect(saved.nextTagCode).toBe('FUR-000007');
      const made = await create({ name: 'টেবিল' });
      expect(made.assets[0]!.tagCode).toBe('FUR-000007');
      await admin().put('/assets/settings', { tagPrefix: 'A' }).expect(200);
      await teacher().put('/assets/settings', { tagPrefix: 'B' }).expect(403);
    });

    it('only OWNER/ADMIN add; a category or location must be on and here; a custodian active staff', async () => {
      const no = await teacher().post('/assets', { name: 'চেয়ার' });
      expect(no.status).toBe(403);
      expect(no.body.code).toBe('ASSETS_ADMIN_ONLY');
      const cats = (await admin().get('/assets/categories').expect(200))
        .body as AssetListNameView[];
      const sports = cats.find((c) => c.nameEn === 'Sports')!;
      await admin()
        .patch(`/assets/categories/${sports.id}`, { isActive: false, updatedAt: sports.updatedAt })
        .expect(200);
      const off = await admin().post('/assets', { name: 'ফুটবল', categoryId: sports.id });
      expect(off.status).toBe(422);
      expect(off.body.code).toBe('CATEGORY_OFF');
      const theirs = await location('অন্য প্রতিষ্ঠানের কক্ষ', api(h, other.admin));
      await admin().post('/assets', { name: 'x', locationId: theirs.id }).expect(404);
      const stranger = await admin().post('/assets', {
        name: 'x',
        custodianUserId: other.keeperId,
      });
      expect(stranger.status).toBe(422);
      expect(stranger.body.code).toBe('CUSTODIAN_NOT_STAFF');
      const ahead = await admin().post('/assets', { name: 'x', acquiredOn: addDays(today, 1) });
      expect(ahead.status).toBe(422);
      expect(ahead.body.code).toBe('ACQUIRED_DATE');
    });

    it('races: two batches at once never share a tag; one typed tag twice at once is made once', async () => {
      const [a, b] = await Promise.all([
        admin().post('/assets', { name: 'চেয়ার', count: 5 }),
        admin().post('/assets', { name: 'টেবিল', count: 5 }),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const tags = [
        ...(a.body as AssetCreated).assets.map((x) => x.tagCode),
        ...(b.body as AssetCreated).assets.map((x) => x.tagCode),
      ];
      expect(new Set(tags).size).toBe(10);
      const [c, d] = await Promise.all([
        admin().post('/assets', { name: 'প্রজেক্টর', tagCode: 'PRJ-1' }),
        admin().post('/assets', { name: 'প্রজেক্টর', tagCode: 'PRJ-1' }),
      ]);
      expect([c.status, d.status].sort()).toEqual([201, 409]);
      expect([c.body.code, d.body.code]).toContain('TAG_TAKEN');
    });
  });

  describe('one asset: the page, edits and the log', () => {
    let id: string;
    let room: AssetListNameView;
    let lab: AssetListNameView;

    beforeAll(async () => {
      const all = (await admin().get('/assets/locations').expect(200)).body as AssetListNameView[];
      room = all.find((l) => l.nameBn === 'শ্রেণিকক্ষ ১০১')!;
      lab = all.find((l) => l.nameBn === 'বিজ্ঞানাগার')!;
      id = (
        await create({
          name: 'মাল্টিমিডিয়া প্রজেক্টর',
          brandModel: 'Epson EB-X51',
          serialNo: 'SN-১২৩৪৫',
          locationId: room.id,
          acquiredOn: addDays(today, -400),
        })
      ).assets[0]!.id;
    });

    it('every staff role opens it; a malformed or other institute id is not found', async () => {
      const d = await detail(id, teacher());
      expect(d).toMatchObject({
        name: 'মাল্টিমিডিয়া প্রজেক্টর',
        serialNo: 'SN-12345',
        location: { id: room.id },
        condition: 'GOOD',
        status: 'IN_USE',
        log: [],
        logTotal: 0,
      });
      await admin().get('/assets/not-a-uuid').expect(400);
      await api(h, other.admin).get(`/assets/${id}`).expect(404);
      await api(h, other.admin)
        .patch(`/assets/${id}`, { name: 'x', updatedAt: d.updatedAt })
        .expect(404);
    });

    it('an edit sends what changed; the location, condition and custodian write one CHANGE entry', async () => {
      const before = await detail(id);
      const after = (
        await admin()
          .patch(`/assets/${id}`, {
            locationId: lab.id,
            condition: 'FAIR',
            custodianUserId: s.keeperId,
            updatedAt: before.updatedAt,
          })
          .expect(200)
      ).body as AssetDetail;
      expect(after).toMatchObject({
        name: before.name,
        serialNo: 'SN-12345',
        location: { id: lab.id },
        condition: 'FAIR',
        custodian: { id: s.keeperId, name: 'Store Keeper' },
      });
      expect(after.log).toHaveLength(1);
      expect(after.log[0]).toMatchObject({
        kind: 'CHANGE',
        happenedOn: today,
        note: null,
        changes: [
          { field: 'location', from: { id: room.id }, to: { id: lab.id } },
          { field: 'condition', from: 'GOOD', to: 'FAIR' },
          { field: 'custodian', from: null, to: { id: s.keeperId } },
        ],
      });
      const rows = await audits(id);
      expect(rows.map((r) => r.action)).toEqual(['CREATE', 'UPDATE']);
      expect(rows[1]!.oldValues).toEqual({
        locationId: room.id,
        condition: 'GOOD',
        custodianUserId: null,
      });
      // A detail that is not tracked changes without a CHANGE entry; the same value is no change.
      const noted = (
        await admin()
          .patch(`/assets/${id}`, {
            note: 'ছাদের সাথে লাগানো',
            condition: 'FAIR',
            updatedAt: after.updatedAt,
          })
          .expect(200)
      ).body as AssetDetail;
      expect(noted.log).toHaveLength(1);
      expect(noted.note).toBe('ছাদের সাথে লাগানো');
      // An old copy is STALE; teachers do not edit.
      const stale = await admin().patch(`/assets/${id}`, {
        status: 'LOST',
        updatedAt: after.updatedAt,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE');
      await teacher()
        .patch(`/assets/${id}`, { status: 'LOST', updatedAt: noted.updatedAt })
        .expect(403);
    });

    it('dates outside the CHECKs are a 400 naming the field, on a new asset and an edit (never a 500)', async () => {
      const refused = async (res: { status: number; body: { errors?: { path: string }[] } }) => {
        expect(res.status).toBe(400);
        return (res.body.errors ?? []).map((e) => e.path);
      };
      for (const [field, value] of [
        ['acquiredOn', '1899-12-31'],
        ['acquiredOn', '0202-01-01'],
        ['nextServiceOn', '1999-12-31'],
        ['nextServiceOn', '2101-01-01'],
        ['nextServiceOn', '2150-01-01'],
      ] as const) {
        expect(await refused(await admin().post('/assets', { name: 'x', [field]: value }))).toEqual(
          [field],
        );
        const d = await detail(id);
        expect(
          await refused(
            await admin().patch(`/assets/${id}`, { [field]: value, updatedAt: d.updatedAt }),
          ),
        ).toEqual([field]);
      }
      const edge = await create({
        name: 'পুরোনো ঘড়ি',
        acquiredOn: '1900-01-01',
        nextServiceOn: '2100-12-31',
      });
      const e = await detail(edge.assets[0]!.id);
      expect(e).toMatchObject({ acquiredOn: '1900-01-01', nextServiceOn: '2100-12-31' });
      const saved = (
        await admin()
          .patch(`/assets/${e.id}`, { nextServiceOn: '2000-01-01', updatedAt: e.updatedAt })
          .expect(200)
      ).body as AssetDetail;
      expect(saved.nextServiceOn).toBe('2000-01-01');
    });

    it('two edits from one copy at once: one saves, the other is STALE (the row lock)', async () => {
      const d = await detail(id);
      const [a, b] = await Promise.all([
        admin().patch(`/assets/${id}`, { status: 'IN_REPAIR', updatedAt: d.updatedAt }),
        admin().patch(`/assets/${id}`, { status: 'IN_STORE', updatedAt: d.updatedAt }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const after = await detail(id);
      expect(after.log.filter((e) => e.kind === 'CHANGE')).toHaveLength(2);
    });

    it('a custodian who left is refused; clearing the custodian is a CHANGE', async () => {
      const gone = await addMember(h, s.tenantId, { roles: ['STAFF'], name: 'Gone' });
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.membership.updateMany({ where: { userId: gone.userId }, data: { status: 'DISABLED' } }),
      );
      const d = await detail(id);
      const res = await admin().patch(`/assets/${id}`, {
        custodianUserId: gone.userId,
        updatedAt: d.updatedAt,
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('CUSTODIAN_NOT_STAFF');
      const cleared = (
        await admin()
          .patch(`/assets/${id}`, { custodianUserId: null, updatedAt: d.updatedAt })
          .expect(200)
      ).body as AssetDetail;
      expect(cleared.custodian).toBeNull();
      expect(cleared.log[0]!.changes).toEqual([
        { field: 'custodian', from: expect.objectContaining({ id: s.keeperId }), to: null },
      ]);
    });

    it('notes and problems from every staff role; the other kinds are OWNER/ADMIN’s; the day', async () => {
      const after = (
        await teacher()
          .post(`/assets/${id}/log`, { kind: 'PROBLEM', note: 'ছবি ঝাপসা আসে' })
          .expect(201)
      ).body as AssetDetail;
      expect(after.log[0]).toMatchObject({
        kind: 'PROBLEM',
        happenedOn: today,
        note: 'ছবি ঝাপসা আসে',
        closedAt: null,
      });
      expect(after.openProblems).toBe(1);
      await teacher()
        .post(`/assets/${id}/log`, {
          kind: 'NOTE',
          note: 'ক্লাসে ব্যবহার',
          happenedOn: bn(addDays(today, -60)),
        })
        .expect(201);
      const inspect = await teacher().post(`/assets/${id}/log`, { kind: 'SERVICE', note: 'x' });
      expect(inspect.status).toBe(403);
      expect(inspect.body.code).toBe('ASSETS_ADMIN_ONLY');
      await admin().post(`/assets/${id}/log`, { kind: 'INSPECTION', note: 'ঠিক আছে' }).expect(201);
      for (const happenedOn of [addDays(today, -61), addDays(today, 1)]) {
        const res = await admin().post(`/assets/${id}/log`, {
          kind: 'NOTE',
          note: 'x',
          happenedOn,
        });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('LOG_DATE');
      }
      await admin().post(`/assets/${id}/log`, { kind: 'CHANGE', note: 'x' }).expect(400);
      await api(h, other.admin).post(`/assets/${id}/log`, { kind: 'NOTE', note: 'x' }).expect(404);
    });

    it('problems: listed while open; OWNER/ADMIN close once with a note (RESOLVED); audited', async () => {
      const open = (await teacher().get('/assets/problems').expect(200)).body as AssetProblems;
      const row = open.rows.find((r) => r.asset.id === id)!;
      expect(row).toMatchObject({ note: 'ছবি ঝাপসা আসে', by: { name: 'Science Teacher' } });
      expect(row.asset.location).toMatchObject({ id: lab.id });
      await teacher().post(`/assets/problems/${row.id}/close`, { note: 'x' }).expect(403);
      const closed = (
        await admin()
          .post(`/assets/problems/${row.id}/close`, { note: 'লেন্স পরিষ্কার' })
          .expect(200)
      ).body as AssetDetail;
      expect(closed.openProblems).toBe(0);
      expect(closed.log[0]).toMatchObject({
        kind: 'RESOLVED',
        problemId: row.id,
        note: 'লেন্স পরিষ্কার',
      });
      expect(closed.log.find((e) => e.id === row.id)).toMatchObject({
        closedBy: { id: s.adminId },
      });
      const again = await admin().post(`/assets/problems/${row.id}/close`, { note: 'আবার' });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('PROBLEM_CLOSED');
      const note = closed.log.find((e) => e.kind === 'NOTE')!;
      const notProblem = await admin().post(`/assets/problems/${note.id}/close`, { note: 'x' });
      expect(notProblem.status).toBe(404);
      expect(notProblem.body.code).toBe('PROBLEM_NOT_FOUND');
      expect(
        ((await teacher().get('/assets/problems').expect(200)).body as AssetProblems).rows.map(
          (r) => r.id,
        ),
      ).not.toContain(row.id);
      expect((await audits(row.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
    });

    it('the open problems list is a repair queue: the oldest first', async () => {
      const fan = (await create({ name: 'সিলিং ফ্যান' })).assets[0]!.id;
      const report = async (note: string, happenedOn?: IsoDate) =>
        (
          (
            await teacher()
              .post(`/assets/${fan}/log`, { kind: 'PROBLEM', note, happenedOn })
              .expect(201)
          ).body as AssetDetail
        ).log[0]!.id;
      const first = await report('ঘোরে না');
      const earlier = await report('শব্দ করে', addDays(today, -5));
      const last = await report('বাতাস কম');
      const rows = ((await teacher().get('/assets/problems').expect(200)).body as AssetProblems)
        .rows;
      const at = (entry: string) => rows.findIndex((r) => r.id === entry);
      expect(at(earlier)).toBeGreaterThanOrEqual(0);
      expect(at(earlier)).toBeLessThan(at(first));
      expect(at(first)).toBeLessThan(at(last));
      const days = rows.map((r) => r.happenedOn);
      expect(days).toEqual([...days].sort());
    });

    it('a busy asset lists every open problem, the oldest first, beyond the newest 200 log entries', async () => {
      const busy = (await create({ name: 'জেনারেটর' })).assets[0]!.id;
      // Written over the last six hours (the rows' own clock is the database's).
      const at = (minutes: number) => new Date(Date.now() - 6 * 3_600_000 + minutes * 60_000);
      const day = dateToDb(today);
      const entry = (kind: 'PROBLEM' | 'NOTE', note: string, minutes: number) => ({
        tenantId: s.tenantId,
        assetId: busy,
        kind,
        happenedOn: day,
        byUserId: s.adminId,
        note,
        createdAt: at(minutes),
      });
      const [old] = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const first = await tx.assetLogEntry.create({
          data: entry('PROBLEM', 'তেল চুইয়ে পড়ে', 0),
          select: { id: true },
        });
        await tx.assetLogEntry.createMany({
          data: Array.from({ length: 200 }, (_, i) => entry('NOTE', `চালানো হলো ${i}`, 10 + i)),
        });
        return [first.id];
      });
      const newer = (
        (
          await teacher()
            .post(`/assets/${busy}/log`, { kind: 'PROBLEM', note: 'স্টার্ট নেয় না' })
            .expect(201)
        ).body as AssetDetail
      ).log[0]!.id;
      const d = await detail(busy, teacher());
      expect(d.logTotal).toBe(202);
      expect(d.log).toHaveLength(200);
      expect(d.log.map((e) => e.id)).not.toContain(old);
      expect(d.openProblems).toBe(2);
      const open = (d as AssetDetail & { problems?: AssetLogEntryView[] }).problems ?? [];
      expect(open.map((e) => e.id)).toEqual([old, newer]);
      expect(open[0]).toMatchObject({ kind: 'PROBLEM', note: 'তেল চুইয়ে পড়ে', closedAt: null });
    });

    it('two closes of one problem at once: one closes it, the other is PROBLEM_CLOSED', async () => {
      const d = (
        await teacher()
          .post(`/assets/${id}/log`, { kind: 'PROBLEM', note: 'তার ছেঁড়া' })
          .expect(201)
      ).body as AssetDetail;
      const problem = d.log[0]!;
      const [a, b] = await Promise.all([
        admin().post(`/assets/problems/${problem.id}/close`, { note: 'তার বদল' }),
        admin().post(`/assets/problems/${problem.id}/close`, { note: 'তার বদল' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const resolved = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.assetLogEntry.count({ where: { problemId: problem.id } }),
      );
      expect(resolved).toBe(1);
    });
  });

  describe('finding assets: the list, a scanned tag, labels, the CSV', () => {
    it('search by tag, name or serial with Bangla digits; filters; ids', async () => {
      expect(
        (await list(`?q=${encodeURIComponent('০০০০০২')}`, teacher())).items.map((a) => a.tagCode),
      ).toEqual(['A-000002']);
      expect((await list(`?q=${encodeURIComponent('sn-১২৩')}`)).items.map((a) => a.name)).toEqual([
        'মাল্টিমিডিয়া প্রজেক্টর',
      ]);
      expect(
        (await list(`?q=${encodeURIComponent('আলমারি')}`)).items.map((a) => a.tagCode),
      ).toEqual(['A-000004']);
      const chairs = await list(`?q=${encodeURIComponent('চেয়ার')}`);
      expect(chairs.total).toBe(8);
      expect(chairs.truncated).toBe(false);
      const two = chairs.items.slice(0, 2).map((a) => a.id);
      expect((await list(`?ids=${two.join(',')}`)).items.map((a) => a.id).sort()).toEqual(
        [...two].sort(),
      );
      const custodian = await list(`?custodianUserId=${s.keeperId}`);
      expect(custodian.total).toBe(0);
      const repair = await list('?status=IN_REPAIR');
      const store = await list('?status=IN_STORE');
      expect(repair.total + store.total).toBe(1);
      await admin().get('/assets?status=SOLD').expect(400);
    });

    it('a scanned tag opens the asset here; another institute’s tag is not found', async () => {
      const hit = (
        await teacher()
          .get(`/assets/tag/${encodeURIComponent('a-০০০০০৩')}`)
          .expect(200)
      ).body as AssetTagLookup;
      expect(hit.tagCode).toBe('A-000003');
      const theirs = await create({ name: 'টেবিল', tagCode: 'ONLY-THERE' }, api(h, other.admin));
      const miss = await admin().get(`/assets/tag/${theirs.assets[0]!.tagCode}`);
      expect(miss.status).toBe(404);
      expect(miss.body.code).toBe('ASSET_NOT_FOUND');
      expect((await api(h, other.admin).get('/assets/tag/only-there').expect(200)).body.id).toBe(
        theirs.assets[0]!.id,
      );
      await admin().get('/assets/tag/x%2Fy').expect(404);
    });

    it('labels: OWNER/ADMIN, the chosen assets in tag order, the institute’s name', async () => {
      const chairs = await list(`?q=${encodeURIComponent('চেয়ার')}`);
      const ids = chairs.items.slice(0, 3).map((a) => a.id);
      const labels = (
        await admin()
          .get(`/assets/labels?ids=${ids.join(',')}`)
          .expect(200)
      ).body as AssetLabels;
      expect(labels.institute).toBe('Test Institute');
      expect(labels.labels.map((l) => l.tagCode)).toEqual(['A-000001', 'A-000002', 'A-000003']);
      expect(labels.truncated).toBe(false);
      await teacher()
        .get(`/assets/labels?ids=${ids.join(',')}`)
        .expect(403);
      await admin().get('/assets/labels?ids=nope').expect(400);
    });

    it('the CSV: OWNER/ADMIN, a BOM, the words of the locale, every cell formula-safe', async () => {
      await create({ name: '=HYPERLINK("http://x")', serialNo: '+880' });
      const res = await admin().get('/assets/export.csv?locale=en').expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['x-rows-truncated']).toBeUndefined();
      const text = res.text;
      expect(text.charCodeAt(0)).toBe(0xfeff);
      expect(text).toContain('Tag,Name,Category,Location');
      expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
      expect(text).toContain("'+880");
      expect(text).toMatch(/A-000001,চেয়ার/);
      const bnText = (await admin().get('/assets/export.csv').expect(200)).text;
      expect(bnText).toContain('ট্যাগ,নাম');
      await teacher().get('/assets/export.csv').expect(403);
    });

    it('the list is cut at 500 and says so', async () => {
      const o = api(h, other.admin);
      for (let i = 0; i < 3; i += 1) await create({ name: 'বেঞ্চ', count: 200 }, o);
      const big = await list('', o);
      expect(big.total).toBe(601);
      expect(big.items).toHaveLength(500);
      expect(big.truncated).toBe(true);
    });
  });

  describe('the summary and service due', () => {
    it('counts on hand by category, location and condition; every status; service due; problems', async () => {
      const cats = (await admin().get('/assets/categories').expect(200))
        .body as AssetListNameView[];
      const furniture = cats.find((c) => c.nameEn === 'Furniture')!;
      const store = await location('গুদাম');
      const made = await create({
        name: 'ডেস্ক',
        count: 4,
        categoryId: furniture.id,
        locationId: store.id,
        condition: 'POOR',
      });
      const [a, b, c, d] = made.assets.map((x) => x.id) as [string, string, string, string];
      const set = async (assetId: string, body: Record<string, unknown>) => {
        const cur = await detail(assetId);
        await admin()
          .patch(`/assets/${assetId}`, { ...body, updatedAt: cur.updatedAt })
          .expect(200);
      };
      const before = (await teacher().get('/assets/summary').expect(200)).body as AssetSummary;
      await set(a, { nextServiceOn: addDays(today, 3) });
      await set(b, { nextServiceOn: addDays(today, -1) });
      await set(c, { nextServiceOn: addDays(today, 30) });
      await set(d, { nextServiceOn: addDays(today, -5), status: 'LOST' });
      const sum = (await teacher().get('/assets/summary').expect(200)).body as AssetSummary;
      expect(sum.serviceDue).toBe(before.serviceDue + 1);
      expect(sum.serviceOverdue).toBe(before.serviceOverdue + 1);
      expect(sum.byStatus.LOST).toBe(before.byStatus.LOST + 1);
      expect(sum.onHand).toBe(sum.total - sum.byStatus.LOST - sum.byStatus.DISPOSED);
      expect(sum.byLocation.find((r) => r.item?.id === store.id)?.count).toBe(3);
      expect(sum.byCategory.find((r) => r.item?.id === furniture.id)?.count).toBe(3);
      // The four were POOR when `before` was read; the LOST one leaves the count.
      expect(sum.byCondition.POOR).toBe(before.byCondition.POOR - 1);
      expect(sum.byLocation.at(-1)?.item).toBeNull();
      const due = (await teacher().get('/assets/service-due').expect(200)).body as AssetServiceDue;
      const ids = due.rows.map((r) => r.id);
      expect(ids).toContain(a);
      expect(ids).toContain(b);
      expect(ids).not.toContain(c);
      expect(ids).not.toContain(d);
      expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
    });
  });
});
