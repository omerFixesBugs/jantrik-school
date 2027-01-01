import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
  dateToDb,
  type BazarBuyer,
  type BazarDayView,
  type BazarEntryView,
  type BazarMonthView,
  type CreateBazarEntryInput,
} from '@jantrik/shared';
import sharp from 'sharp';
import { ImageUploads } from '../src/files/files.module.js';
import { api, boardingSchool, day, type BoardingSchool } from './support/boarding.js';
import { feesSchool } from './support/fees.js';
import { addMember, bearer, createHarness, http, type Harness } from './support/harness.js';

/**
 * The boarding bazar ledger (build program item 8, docs/plans/bazar-ledger.md): entries, voids,
 * memo photos, the day and the month, through the API. The database's own rules are tested as
 * jantrik_app in packages/db (bazar-rls).
 */
describe('bazar ledger', () => {
  let h: Harness;
  let s: BoardingSchool;
  let owner: ReturnType<typeof api>;
  let admin: ReturnType<typeof api>;
  let accountant: ReturnType<typeof api>;
  let kashem: string;

  const entry = (over: Partial<CreateBazarEntryInput> = {}): CreateBazarEntryInput => ({
    clientRequestId: randomUUID(),
    spentOn: s.today,
    category: 'BAZAR',
    items: 'চাল ২৫ কেজি, ডাল ৫ কেজি',
    amountPaisa: 450_000,
    method: 'CASH',
    buyerName: 'রহিম',
    shopName: 'মায়ের দোকান',
    ...over,
  });
  const record = async (
    who: ReturnType<typeof api>,
    over: Partial<CreateBazarEntryInput> = {},
  ): Promise<BazarEntryView> =>
    (await who.post('/boarding/bazar/entries', entry(over)).expect(201)).body as BazarEntryView;
  const jpeg = (w = 800, hgt = 600, background = '#c8b27a') =>
    sharp({ create: { width: w, height: hgt, channels: 3, background } })
      .jpeg()
      .toBuffer();
  const upload = (token: string, entryId: string, file: Buffer, requestId = randomUUID()) =>
    http(h)
      .post(`/boarding/bazar/entries/${entryId}/photos?requestId=${requestId}`)
      .set(bearer(token))
      .attach('file', file, { filename: 'memo.jpg', contentType: 'image/jpeg' });
  const audit = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'bazar_entry', entityId },
        orderBy: { createdAt: 'asc' },
      }),
    );
  /**
   * An entry written as a fixture: recorded on another day (`recordedOn`, by default the day it
   * was spent), or dated before the window; `createdAt` apart from the day recorded.
   */
  const fixture = (data: {
    spentOn: string;
    recordedById: string;
    recordedOn?: string;
    createdAt?: Date;
  }) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.bazarEntry.create({
        data: {
          tenantId: s.tenantId,
          spentOn: dateToDb(data.spentOn),
          recordedOn: dateToDb(data.recordedOn ?? data.spentOn),
          category: 'FUEL',
          items: 'লাকড়ি',
          amountPaisa: 30_000,
          method: 'CASH',
          buyerName: 'করিম',
          recordedById: data.recordedById,
          clientRequestId: randomUUID(),
          ...(data.createdAt ? { createdAt: data.createdAt } : {}),
        },
        select: { id: true },
      }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await boardingSchool(h);
    owner = api(h, s.tokens.owner);
    admin = api(h, s.tokens.admin);
    accountant = api(h, s.tokens.accountant);
    kashem = (await addMember(h, s.tenantId, { roles: ['STAFF'], name: 'Kashem' })).userId;
  });

  afterAll(async () => {
    await h.close();
  });

  describe('who may', () => {
    it('teachers and guardians have no route; the module off is 403', async () => {
      const id = randomUUID();
      for (const token of [s.tokens.teacher, s.tokens.guardian]) {
        const who = api(h, token);
        await who.get('/boarding/bazar/day').expect(403);
        await who.get('/boarding/bazar/month').expect(403);
        await who.get('/boarding/bazar/month/csv').expect(403);
        await who.get('/boarding/bazar/buyers').expect(403);
        await who.get(`/boarding/bazar/entries/${id}`).expect(403);
        await who.post('/boarding/bazar/entries', entry()).expect(403);
        await who.post(`/boarding/bazar/entries/${id}/void`, { reason: 'ভুল হয়েছে' }).expect(403);
        await upload(token, id, await jpeg()).expect(403);
        await who.get(`/boarding/bazar/entries/${id}/photos/${randomUUID()}`).expect(403);
      }
      const off = await feesSchool(h, { modules: ['FEES'] });
      await api(h, off.tokens.owner).get('/boarding/bazar/day').expect(403);
      await api(h, off.tokens.owner).post('/boarding/bazar/entries', entry()).expect(403);
    });

    it('owner, admin and accountant record, and each reads every entry', async () => {
      const a = await record(owner, { items: 'মাছ' });
      const b = await record(admin, { items: 'সবজি' });
      const c = await record(accountant, { items: 'তেল' });
      for (const who of [owner, admin, accountant]) {
        const view = (await who.get(`/boarding/bazar/day?date=${s.today}`).expect(200))
          .body as BazarDayView;
        expect(view.entries.map((e) => e.id)).toEqual(expect.arrayContaining([a.id, b.id, c.id]));
        await who.get(`/boarding/bazar/entries/${c.id}`).expect(200);
      }
    });

    it("another institute sees none of this one's entries or photos", async () => {
      const mine = await record(admin);
      const photo = (await upload(s.tokens.admin, mine.id, await jpeg()).expect(201))
        .body as BazarEntryView;
      const other = await boardingSchool(h);
      const them = api(h, other.tokens.admin);
      await them.get(`/boarding/bazar/entries/${mine.id}`).expect(404);
      await them.post(`/boarding/bazar/entries/${mine.id}/void`, { reason: 'অন্যের' }).expect(404);
      await upload(other.tokens.admin, mine.id, await jpeg()).expect(404);
      await them
        .get(`/boarding/bazar/entries/${mine.id}/photos/${photo.photos[0]!.id}`)
        .expect(404);
      const day = (await them.get(`/boarding/bazar/day?date=${s.today}`).expect(200))
        .body as BazarDayView;
      expect(day.entries).toEqual([]);
      // Its staff are not buyers here.
      await admin
        .post(
          '/boarding/bazar/entries',
          entry({ buyerName: null, buyerUserId: other.userIds.admin }),
        )
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('BUYER_NOT_STAFF'));
    });
  });

  describe('recording', () => {
    it('an entry: what was bought, for how much, by whom; audited', async () => {
      const e = await record(admin, {
        category: 'FUEL',
        items: '  গ্যাস সিলিন্ডার ১টি  ',
        amountPaisa: 145_050,
        method: 'BKASH',
        reference: 'bk-1234',
        buyerName: null,
        buyerUserId: kashem,
        shopName: null,
        note: 'মাসের প্রথম সিলিন্ডার',
      });
      expect(e).toMatchObject({
        spentOn: s.today,
        category: 'FUEL',
        items: 'গ্যাস সিলিন্ডার ১টি',
        amountPaisa: 145_050,
        method: 'BKASH',
        reference: 'BK-1234',
        buyer: { userId: kashem, name: 'Kashem' },
        shopName: null,
        note: 'মাসের প্রথম সিলিন্ডার',
        status: 'ACTIVE',
        void: null,
        recordedBy: { id: s.userIds.admin },
        recordedOn: s.today,
        photos: [],
        canChange: true,
      });
      expect(e.replayed).toBeUndefined();
      const logs = await audit(e.id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        action: 'CREATE',
        actorUserId: s.userIds.admin,
        newValues: {
          amountPaisa: 145_050,
          category: 'FUEL',
          buyerUserId: kashem,
          note: 'মাসের প্রথম সিলিন্ডার',
        },
      });
    });

    it('a retry with the same request id returns the same entry; a changed one is refused', async () => {
      const body = entry({ amountPaisa: 77_700 });
      const first = (await admin.post('/boarding/bazar/entries', body).expect(201))
        .body as BazarEntryView;
      const again = (await admin.post('/boarding/bazar/entries', body).expect(201))
        .body as BazarEntryView;
      expect(again).toMatchObject({ id: first.id, replayed: true });
      // Upper-case id: the same request.
      await admin
        .post('/boarding/bazar/entries', {
          ...body,
          clientRequestId: body.clientRequestId.toUpperCase(),
        })
        .expect(201)
        .expect((r) => expect(r.body.id).toBe(first.id));
      for (const changed of [
        { ...body, amountPaisa: 77_701 },
        { ...body, items: 'অন্য কিছু' },
      ]) {
        await admin
          .post('/boarding/bazar/entries', changed)
          .expect(422)
          .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      }
      // Someone else reusing it is refused too.
      await owner
        .post('/boarding/bazar/entries', body)
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      // Two at once: one entry.
      const twin = entry({ amountPaisa: 12_300 });
      const [x, y] = await Promise.all([
        admin.post('/boarding/bazar/entries', twin),
        admin.post('/boarding/bazar/entries', twin),
      ]);
      expect([x.status, y.status]).toEqual([201, 201]);
      expect(x.body.id).toBe(y.body.id);
      expect(await audit(x.body.id as string)).toHaveLength(1);
    });

    it('the date: never after today, never before the 1st of last month (BZ-3)', async () => {
      const from = `${addMonths(s.today.slice(0, 7), -1)}-01`;
      await admin
        .post('/boarding/bazar/entries', entry({ spentOn: addDays(s.today, 1) }))
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('FUTURE_DATE'));
      await admin
        .post('/boarding/bazar/entries', entry({ spentOn: addDays(from, -1) }))
        .expect(422)
        .expect((r) => expect(r.body).toMatchObject({ code: 'TOO_OLD', from }));
      // The 1st of last month itself is accepted: the month's test below records on it.
      await admin.post('/boarding/bazar/entries', entry({ spentOn: '2026-02-30' })).expect(400);
    });

    it('the buyer: a staff member here or a typed name, exactly one (BZ-8)', async () => {
      const guardian = (await addMember(h, s.tenantId, { roles: ['GUARDIAN'] })).userId;
      const disabled = (await addMember(h, s.tenantId, { roles: ['STAFF'], name: 'Gone' })).userId;
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.membership.updateMany({ where: { userId: disabled }, data: { status: 'DISABLED' } }),
      );
      for (const userId of [guardian, disabled, randomUUID()]) {
        await admin
          .post('/boarding/bazar/entries', entry({ buyerName: null, buyerUserId: userId }))
          .expect(422)
          .expect((r) => expect(r.body.code).toBe('BUYER_NOT_STAFF'));
      }
      await admin
        .post('/boarding/bazar/entries', entry({ buyerUserId: kashem, buyerName: 'রহিম' }))
        .expect(400);
      await admin.post('/boarding/bazar/entries', entry({ buyerName: null })).expect(400);
      await admin.post('/boarding/bazar/entries', entry({ buyerName: '   ' })).expect(400);

      const buyers = (await accountant.get('/boarding/bazar/buyers').expect(200))
        .body as BazarBuyer[];
      const ids = buyers.map((b) => b.userId);
      expect(ids).toEqual(
        expect.arrayContaining([kashem, s.userIds.admin, s.userIds.accountant, s.userIds.teacher]),
      );
      expect(ids).not.toContain(guardian);
      expect(ids).not.toContain(disabled);
      expect(buyers.find((b) => b.userId === kashem)).toEqual({
        userId: kashem,
        name: 'Kashem',
        nameBn: null,
      });
    });

    it('refuses bad amounts, a reference for cash, hidden characters and unknown kinds', async () => {
      for (const bad of [
        { amountPaisa: 0 },
        { amountPaisa: -100 },
        { amountPaisa: 100_000_001 },
        { amountPaisa: 10.5 },
        { method: 'CASH' as const, reference: 'ABC-1' },
        { method: 'BANK' as const, reference: 'a' },
        { items: '' },
        { items: 'চাল‮লাড' },
        { items: 'x'.repeat(501) },
        { shopName: 'দোকান\u0007' },
        { note: 'ন'.repeat(301) },
        { category: 'SALARY' as never },
        { method: 'CHEQUE' as never },
        { clientRequestId: 'not-a-uuid' },
      ]) {
        await admin.post('/boarding/bazar/entries', entry(bad)).expect(400);
      }
      await record(admin, { amountPaisa: 100_000_000, method: 'NAGAD', reference: 'NG-77' });
    });
  });

  describe('voiding (BZ-9)', () => {
    it('an admin voids with a reason: kept, marked, out of the totals, audited, once', async () => {
      const date =
        addDays(s.today, -1) >= `${s.today.slice(0, 7)}-01` ? addDays(s.today, -1) : s.today;
      const before = (await admin.get(`/boarding/bazar/day?date=${date}`).expect(200))
        .body as BazarDayView;
      const e = await record(admin, { spentOn: date, amountPaisa: 99_999 });
      const voided = (
        await admin
          .post(`/boarding/bazar/entries/${e.id}/void`, { reason: '  দুবার লেখা হয়েছে  ' })
          .expect(200)
      ).body as BazarEntryView;
      expect(voided).toMatchObject({
        id: e.id,
        status: 'VOID',
        amountPaisa: 99_999,
        void: { reason: 'দুবার লেখা হয়েছে', by: { id: s.userIds.admin } },
        canChange: false,
      });
      const after = (await admin.get(`/boarding/bazar/day?date=${date}`).expect(200))
        .body as BazarDayView;
      expect(after.totals.totalPaisa).toBe(before.totals.totalPaisa);
      expect(after.totals.voidCount).toBe(before.totals.voidCount + 1);
      expect(after.entries.find((x) => x.id === e.id)?.status).toBe('VOID');
      await admin
        .post(`/boarding/bazar/entries/${e.id}/void`, { reason: 'আবার' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ALREADY_VOID'));
      const logs = await audit(e.id);
      expect(logs.map((l) => l.action)).toEqual(['CREATE', 'UPDATE']);
      expect(logs[1]).toMatchObject({
        oldValues: { status: 'ACTIVE' },
        newValues: { status: 'VOID', reason: 'দুবার লেখা হয়েছে', amountPaisa: 99_999 },
      });
    });

    it('a reason is 3–500 characters, plain text', async () => {
      const e = await record(admin);
      for (const reason of ['', 'না', 'x'.repeat(501), 'ভুল‏', undefined]) {
        await admin.post(`/boarding/bazar/entries/${e.id}/void`, { reason }).expect(400);
      }
      await admin
        .post(`/boarding/bazar/entries/${randomUUID()}/void`, { reason: 'নেই' })
        .expect(404);
    });

    it('an accountant voids only their own entry, only on the day they recorded it', async () => {
      const own = await record(accountant);
      const adminsEntry = await record(admin);
      await accountant
        .post(`/boarding/bazar/entries/${adminsEntry.id}/void`, { reason: 'ভুল খাত' })
        .expect(403)
        .expect((r) => expect(r.body.code).toBe('NOT_OWN_ENTRY'));
      const yesterday = await fixture({
        spentOn: addDays(s.today, -1),
        recordedById: s.userIds.accountant,
      });
      const listed = (await accountant.get(`/boarding/bazar/entries/${yesterday.id}`).expect(200))
        .body as BazarEntryView;
      expect(listed.canChange).toBe(false);
      await accountant
        .post(`/boarding/bazar/entries/${yesterday.id}/void`, { reason: 'ভুল খাত' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ENTRY_CLOSED'));
      // An admin still may (inside the window).
      await admin
        .post(`/boarding/bazar/entries/${yesterday.id}/void`, { reason: 'ভুল খাত' })
        .expect(200);
      expect(own.canChange).toBe(true);
      expect(
        (
          (await accountant.get(`/boarding/bazar/entries/${adminsEntry.id}`).expect(200))
            .body as BazarEntryView
        ).canChange,
      ).toBe(false);
      await accountant
        .post(`/boarding/bazar/entries/${own.id}/void`, { reason: 'ভুল খাত' })
        .expect(200);
    });

    it("the day recorded is the API's today, kept on the entry (BZ-16), not the row's clock", async () => {
      // Recorded today by the API's calendar though its row was written 36 hours ago (a server
      // whose clock or test day differs from the database's): still the accountant's today.
      const own = await fixture({
        spentOn: s.today,
        recordedById: s.userIds.accountant,
        recordedOn: s.today,
        createdAt: new Date(Date.now() - 36 * 3600_000),
      });
      const view = (await accountant.get(`/boarding/bazar/entries/${own.id}`).expect(200))
        .body as BazarEntryView;
      expect(view).toMatchObject({ recordedOn: s.today, canChange: true });
      await accountant
        .post(`/boarding/bazar/entries/${own.id}/void`, { reason: 'ভুল খাত' })
        .expect(200);
    });

    it('nobody voids an entry dated before the window', async () => {
      const old = await fixture({
        spentOn: `${addMonths(s.today.slice(0, 7), -2)}-15`,
        recordedById: s.userIds.owner,
      });
      for (const who of [owner, admin]) {
        await who
          .post(`/boarding/bazar/entries/${old.id}/void`, { reason: 'পুরনো ভুল' })
          .expect(409)
          .expect((r) => expect(r.body.code).toBe('ENTRY_CLOSED'));
      }
    });
  });

  describe('memo photos (BZ-10)', () => {
    it('stored as a JPEG in a 1600 px box, at most 256 KB, its metadata dropped; served with an ETag', async () => {
      const e = await record(admin);
      const big = await sharp({
        create: { width: 3000, height: 4000, channels: 3, background: '#e0d6c0' },
      })
        .withMetadata({ exif: { IFD0: { Copyright: 'GPS 23.81,90.41' } } })
        .jpeg({ quality: 95 })
        .toBuffer();
      const view = (await upload(s.tokens.admin, e.id, big).expect(201)).body as BazarEntryView;
      expect(view.photos).toHaveLength(1);
      expect(view.photos[0]).toMatchObject({ position: 1, width: 1200, height: 1600 });
      expect(view.photos[0]!.sizeBytes).toBeLessThanOrEqual(256 * 1024);

      for (const token of [s.tokens.owner, s.tokens.accountant]) {
        const got = await http(h)
          .get(`/boarding/bazar/entries/${e.id}/photos/${view.photos[0]!.id}`)
          .set(bearer(token))
          .buffer(true)
          .expect(200);
        expect(got.headers['content-type']).toBe('image/jpeg');
        expect(got.headers['cache-control']).toBe('private, no-cache');
        const meta = await sharp(got.body as Buffer).metadata();
        expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1200, 1600]);
        expect(meta.exif).toBeUndefined();
        await http(h)
          .get(`/boarding/bazar/entries/${e.id}/photos/${view.photos[0]!.id}`)
          .set(bearer(token))
          .set('If-None-Match', got.headers['etag']!)
          .expect(304);
      }
      // Another entry's id with this photo: 404.
      const other = await record(admin);
      await admin
        .get(`/boarding/bazar/entries/${other.id}/photos/${view.photos[0]!.id}`)
        .expect(404);

      const logs = await audit(e.id);
      expect(logs.at(-1)).toMatchObject({
        action: 'UPDATE',
        newValues: { photoAdded: { photoId: view.photos[0]!.id, position: 1 } },
      });
    });

    it('a retry with the same request id stores nothing twice; at most four photos', async () => {
      const e = await record(admin);
      const requestId = randomUUID();
      const first = (await upload(s.tokens.admin, e.id, await jpeg(), requestId).expect(201))
        .body as BazarEntryView;
      const again = (await upload(s.tokens.admin, e.id, await jpeg(), requestId).expect(201))
        .body as BazarEntryView;
      expect(again.replayed).toBe(true);
      expect(again.photos.map((p) => p.id)).toEqual(first.photos.map((p) => p.id));
      // The same id for another entry: refused.
      const other = await record(admin);
      await upload(s.tokens.admin, other.id, await jpeg(), requestId)
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
      // Two different photos at once: both kept, in positions 2 and 3.
      const both = await Promise.all([
        upload(s.tokens.admin, e.id, await jpeg(700, 500, '#aa8855')),
        upload(s.tokens.admin, e.id, await jpeg(500, 700, '#5588aa')),
      ]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      await upload(s.tokens.admin, e.id, await jpeg(400, 400, '#333333')).expect(201);
      const full = (await admin.get(`/boarding/bazar/entries/${e.id}`).expect(200))
        .body as BazarEntryView;
      expect(full.photos.map((p) => p.position)).toEqual([1, 2, 3, 4]);
      await upload(s.tokens.admin, e.id, await jpeg())
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('TOO_MANY_PHOTOS'));
    });

    it('hostile or misplaced uploads are refused and store nothing', async () => {
      const files = () =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.storedFile.count({ where: { kind: 'BAZAR_MEMO' } }),
        );
      const e = await record(admin);
      const before = await files();
      const tooBig = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff]),
        Buffer.alloc(6 * 1024 * 1024),
      ]);
      await upload(s.tokens.admin, e.id, tooBig).expect(413);
      await upload(s.tokens.admin, e.id, Buffer.from('not an image at all'))
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('IMAGE_INVALID'));
      await http(h)
        .post(`/boarding/bazar/entries/${e.id}/photos?requestId=${randomUUID()}`)
        .set(bearer(s.tokens.admin))
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('FILE_REQUIRED'));
      await http(h)
        .post(`/boarding/bazar/entries/${e.id}/photos`)
        .set(bearer(s.tokens.admin))
        .attach('file', await jpeg(), { filename: 'memo.jpg', contentType: 'image/jpeg' })
        .expect(400);
      await upload(s.tokens.admin, randomUUID(), await jpeg()).expect(404);
      await admin
        .post(`/boarding/bazar/entries/${e.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(200);
      await upload(s.tokens.admin, e.id, await jpeg())
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ALREADY_VOID'));
      expect(await files()).toBe(before);
    });

    it("an accountant adds a photo to their own entry that day, not to another's", async () => {
      const own = await record(accountant);
      await upload(s.tokens.accountant, own.id, await jpeg()).expect(201);
      const adminsEntry = await record(admin);
      await upload(s.tokens.accountant, adminsEntry.id, await jpeg())
        .expect(403)
        .expect((r) => expect(r.body.code).toBe('NOT_OWN_ENTRY'));
    });

    it('an accountant adds no photo to their own entry on a later day', async () => {
      const yesterday = await fixture({
        spentOn: addDays(s.today, -1),
        recordedById: s.userIds.accountant,
      });
      await upload(s.tokens.accountant, yesterday.id, await jpeg())
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ENTRY_CLOSED'));
      // An admin still may (inside the window).
      await upload(s.tokens.admin, yesterday.id, await jpeg()).expect(201);
    });

    it('nobody adds a photo to an entry dated before the window', async () => {
      const old = await fixture({
        spentOn: `${addMonths(s.today.slice(0, 7), -2)}-15`,
        recordedById: s.userIds.owner,
      });
      for (const token of [s.tokens.owner, s.tokens.admin]) {
        await upload(token, old.id, await jpeg())
          .expect(409)
          .expect((r) => expect(r.body.code).toBe('ENTRY_CLOSED'));
      }
    });

    it("a void between the upload's check and its store: refused, nothing kept", async () => {
      const e = await record(admin);
      const files = () =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.storedFile.count({ where: { kind: 'BAZAR_MEMO' } }),
        );
      const before = await files();
      // The image is decoded between the two transactions (holding no connection): the owner
      // voids the entry right then.
      const uploads = h.app.get(ImageUploads);
      const prepare = uploads.prepare.bind(uploads);
      let voided = false;
      vi.spyOn(uploads, 'prepare').mockImplementation(async (kind, file) => {
        const image = await prepare(kind, file);
        if (!voided) {
          voided = true;
          await owner
            .post(`/boarding/bazar/entries/${e.id}/void`, { reason: 'মাঝপথে বাতিল' })
            .expect(200);
        }
        return image;
      });
      try {
        await upload(s.tokens.admin, e.id, await jpeg())
          .expect(409)
          .expect((r) => expect(r.body.code).toBe('ALREADY_VOID'));
      } finally {
        vi.restoreAllMocks();
      }
      expect(voided).toBe(true);
      expect(await files()).toBe(before);
      const after = (await admin.get(`/boarding/bazar/entries/${e.id}`).expect(200))
        .body as BazarEntryView;
      expect(after).toMatchObject({ status: 'VOID', photos: [] });
      expect((await audit(e.id)).map((l) => l.action)).toEqual(['CREATE', 'UPDATE']);
    });
  });

  describe('the month (BZ-12, BZ-13)', () => {
    it('totals by day and by category, voided entries left out but counted', async () => {
      const p = addMonths(s.today.slice(0, 7), -1);
      const last = addDays(`${s.today.slice(0, 7)}-01`, -1);
      // On the 1st of a month, the entries other tests date yesterday fall in last month: the
      // figures below are this test's own, on top of what the month held before it.
      const before = (await accountant.get(`/boarding/bazar/month?month=${p}`).expect(200))
        .body as BazarMonthView;
      const had = (category: string) =>
        before.totals.byCategory.find((c) => c.category === category) ?? {
          totalPaisa: 0,
          count: 0,
        };
      const hadOn = (date: string) =>
        before.days.find((d) => d.date === date) ?? { totalPaisa: 0, count: 0 };
      const plus = (base: { totalPaisa: number; count: number }, paisa: number, count: number) => ({
        totalPaisa: base.totalPaisa + paisa,
        count: base.count + count,
      });
      const taka = (paisa: number) => (paisa / 100).toFixed(2);
      const total = before.totals.totalPaisa + 630_375;
      const count = before.totals.count + 5;
      const made = [
        await record(admin, { spentOn: day(p, 1), category: 'BAZAR', amountPaisa: 450_000 }),
        await record(admin, { spentOn: day(p, 1), category: 'FUEL', amountPaisa: 120_050 }),
        await record(admin, { spentOn: day(p, 1), category: 'BAZAR', amountPaisa: 99_999 }),
        await record(accountant, { spentOn: day(p, 2), category: 'STAFF', amountPaisa: 50_000 }),
        await record(admin, { spentOn: last, category: 'BAZAR', amountPaisa: 325 }),
        await record(owner, { spentOn: last, category: 'OTHER', amountPaisa: 10_000 }),
      ];
      await admin
        .post(`/boarding/bazar/entries/${made[2]!.id}/void`, { reason: 'দুবার লেখা' })
        .expect(200);
      const m = (await accountant.get(`/boarding/bazar/month?month=${p}`).expect(200))
        .body as BazarMonthView;
      expect(m.month).toBe(p);
      expect(m.totals).toMatchObject({
        totalPaisa: total,
        count,
        voidCount: before.totals.voidCount + 1,
      });
      expect(m.totals.byCategory).toEqual([
        { category: 'BAZAR', ...plus(had('BAZAR'), 450_325, 2) },
        { category: 'FUEL', ...plus(had('FUEL'), 120_050, 1) },
        { category: 'STAFF', ...plus(had('STAFF'), 50_000, 1) },
        { category: 'UTENSILS', ...plus(had('UTENSILS'), 0, 0) },
        { category: 'OTHER', ...plus(had('OTHER'), 10_000, 1) },
      ]);
      expect(m.days).toHaveLength(Number(last.slice(8)));
      expect(m.days[0]).toEqual({ date: day(p, 1), ...plus(hadOn(day(p, 1)), 570_050, 2) });
      expect(m.days[1]).toEqual({ date: day(p, 2), ...plus(hadOn(day(p, 2)), 50_000, 1) });
      expect(m.days.at(-1)).toEqual({ date: last, ...plus(hadOn(last), 10_325, 2) });
      expect(m.entries).toHaveLength(before.entries.length + 6);
      expect(m.entries.map((e) => e.spentOn)).toEqual([...m.entries.map((e) => e.spentOn)].sort());
      expect(m.header.name).toBe('Test Institute');
      expect(m.meals).toBeNull();

      const csv = await http(h)
        .get(`/boarding/bazar/month/csv?month=${p}`)
        .set(bearer(s.tokens.accountant))
        .buffer(true)
        .expect(200);
      expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(csv.headers['content-disposition']).toBe(`attachment; filename="bazar-${p}.csv"`);
      const text = csv.text;
      expect(text.startsWith('﻿')).toBe(true);
      expect(text).toContain(`\r\nমোট,${taka(total)},${count}\r\n`);
      expect(text).toContain('দুবার লেখা');
      const bazar = plus(had('BAZAR'), 450_325, 2);
      expect(text).toContain(`বাজার,${taka(bazar.totalPaisa)},${bazar.count}`);
      const en = await http(h)
        .get(`/boarding/bazar/month/csv?month=${p}&locale=en`)
        .set(bearer(s.tokens.owner))
        .buffer(true)
        .expect(200);
      expect(en.text).toContain(`\r\nTotal,${taka(total)},${count}\r\n`);
      const fuel = plus(had('FUEL'), 120_050, 1);
      expect(en.text).toContain(`Fuel,${taka(fuel.totalPaisa)},${fuel.count}`);
      await admin.get('/boarding/bazar/month?month=2026-13').expect(400);
    });

    it('every text cell of the CSV is formula-safe (the house rule: a leading apostrophe)', async () => {
      const e = await record(admin, {
        items: '=HYPERLINK("http://x.example","দেখুন")',
        shopName: '+8801711000001',
        note: '-2+3',
        buyerName: '@SUM(A1)',
      });
      await admin.post(`/boarding/bazar/entries/${e.id}/void`, { reason: '=1+1 ভুল' }).expect(200);
      const csv = await http(h)
        .get(`/boarding/bazar/month/csv?month=${s.today.slice(0, 7)}&locale=en`)
        .set(bearer(s.tokens.owner))
        .buffer(true)
        .expect(200);
      const text = csv.text;
      expect(text).toContain(`"'=HYPERLINK(""http://x.example"",""দেখুন"")"`);
      expect(text).toContain(",'+8801711000001,");
      expect(text).toContain(",'-2+3,");
      expect(text).toContain(",'@SUM(A1),");
      expect(text).toContain(",'=1+1 ভুল,");
      // No cell starts a formula.
      for (const line of text.split('\r\n')) {
        for (const cell of line.split(',')) expect(cell).not.toMatch(/^[=+\-@]/);
      }
    });

    it("the month's kitchen count up to today: planned meals, information only (BZ-13)", async () => {
      for (const studentId of [s.boarders[0]!, s.boarders[1]!]) {
        await admin
          .post(`/boarding/meal-plans/${s.fullBoard}/members`, { studentId, fromDate: s.today })
          .expect(201);
      }
      await admin
        .post('/boarding/absences', { studentId: s.boarders[0], date: s.today, meal: 'LUNCH' })
        .expect(201);
      const m = (await accountant.get('/boarding/bazar/month').expect(200)).body as BazarMonthView;
      expect(m.month).toBe(s.today.slice(0, 7));
      expect(m.meals).toEqual({ count: 5, through: s.today });
    });
  });
});
