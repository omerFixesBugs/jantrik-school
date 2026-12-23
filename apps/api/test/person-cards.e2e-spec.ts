import { randomUUID } from 'node:crypto';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  CARD_IMPORT_MAX_ROWS,
  toCsv,
  type AddCardResult,
  type AttendanceSettings,
  type CardAssignList,
  type CardImportResult,
  type DevicePersonRef,
  type DeviceView,
  type PersonCards,
  type PersonCardsList,
  type PersonCardView,
} from '@jantrik/shared';
import type request from 'supertest';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { school, type School } from './support/school.js';

// RFID cards for students and staff (phase 2 item 9b-1, docs/plans/phase2.md → P2-9.2 to P2-9.5,
// P2-9.16): OWNER/ADMIN only; numbers normalised with the institute's format; one active holder
// per number; at most three active cards a person; a default device ID for someone without one;
// ending with a reason and the version read; the CSV export and upload; the audit rows.

const T0 = new Date('2026-10-21T08:00:00+06:00');
const newSerial = () => `C${randomUUID().replace(/-/g, '').slice(0, 15).toUpperCase()}`;
/** Section A rolls 1–3, then section B: their default device IDs are 1001 to 1004. */
const CODES = ['C-1001', 'C-1002', 'C-1003', 'C-1004'];

interface Fixture extends School {
  students: string[];
  /** Admin, teacher, other teacher (profiles "Staff 1" to "Staff 3"), as added. */
  staff: { id: string; phone: string }[];
}

describe('person cards API', () => {
  const clock = new FakeClock(T0);
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => clock.set(T0));

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(h.prisma, tenantId, fn);
  const get = (token: string, path: string, query: Record<string, string> = {}) =>
    http(h).get(path).query(query).set(bearer(token));
  const post = (token: string, path: string, body: object = {}) =>
    http(h).post(path).set(bearer(token)).send(body);
  const addCard = (token: string, body: object) => post(token, '/attendance/cards', body);
  const added = async (token: string, body: object) =>
    (await addCard(token, body).expect(201)).body as AddCardResult;
  const personCards = async (token: string, query: Record<string, string>) =>
    (await get(token, '/attendance/cards/person', query).expect(200)).body as PersonCards;
  const list = async (token: string, query: Record<string, string> = {}) =>
    (await get(token, '/attendance/cards', query).expect(200)).body as PersonCardsList;
  const assignList = async (token: string, query: Record<string, string> = {}) =>
    (await get(token, '/attendance/cards/assign-list', query).expect(200)).body as CardAssignList;
  const end = (token: string, card: PersonCardView, reason = 'LOST', updatedAt = card.updatedAt) =>
    post(token, `/attendance/cards/${card.id}/end`, { reason, updatedAt });
  const upload = (token: string, csv: string | Buffer, apply: boolean, name = 'cards.csv') =>
    http(h)
      .post(`/attendance/cards/import/${apply ? 'apply' : 'preview'}`)
      .set(bearer(token))
      .attach('file', Buffer.isBuffer(csv) ? csv : Buffer.from(csv), name);
  const imported = async (token: string, csv: string, apply: boolean) =>
    (await upload(token, csv, apply).expect(200)).body as CardImportResult;
  /** The raw body of a text download (BOM included). */
  const text = async (res: request.Test) =>
    (
      await res
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
        })
        .expect(200)
    ).body as string;
  const audits = (tenantId: string, entity: string) =>
    inTenant(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { entityId: true, action: true, oldValues: true, newValues: true },
      }),
    );
  const deviceIds = (tenantId: string) =>
    inTenant(tenantId, async (tx) =>
      Object.fromEntries(
        (await tx.devicePerson.findMany()).map((r) => [
          r.studentId ?? r.staffUserId,
          r.deviceUserId,
        ]),
      ),
    );
  /**
   * Hold the institute's device-people lock in a transaction of our own until `release()`, as a
   * long write would (the pattern of devices-attendance.e2e-spec.ts's punch lock).
   */
  const holdRosterLock = async (tenantId: string) => {
    let release!: () => void;
    const kept = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    const done = withTenant(
      h.prisma,
      tenantId,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('device-people:' || app_current_tenant_id()::text, 0))`;
        taken();
        await kept;
      },
      { timeout: 30_000 },
    );
    await lockTaken;
    // Should a request never come, let go after 15 s; the test then fails on what it sees.
    const failsafe = setTimeout(release, 15_000);
    return {
      release: () => {
        clearTimeout(failsafe);
        release();
      },
      done,
    };
  };
  /** How many transactions wait for the institute's device-people lock, once `n` do (or after 10 s). */
  const lockWaiters = async (tenantId: string, n: number) => {
    const count = () =>
      inTenant(tenantId, async (tx) => {
        const [r] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n
          FROM pg_locks l,
            (SELECT hashtextextended('device-people:' || app_current_tenant_id()::text, 0) AS k) x
          WHERE l.locktype = 'advisory' AND NOT l.granted
            AND l.classid = ((x.k >> 32) & 4294967295)::oid
            AND l.objid = (x.k & 4294967295)::oid
            AND l.objsubid = 1`;
        return r!.n;
      });
    const until = Date.now() + 10_000;
    let seen = await count();
    while (seen < n && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = await count();
    }
    return seen;
  };
  const putSettings = async (token: string, change: Partial<AttendanceSettings>) => {
    const current = (await get(token, '/attendance/settings').expect(200)).body as object;
    return http(h)
      .put('/attendance/settings')
      .set(bearer(token))
      .send({ ...current, ...change });
  };
  const addDevice = async (token: string) =>
    (
      await post(token, '/attendance/devices', {
        serialNo: newSerial(),
        name: 'Gate',
        direction: 'IN',
      }).expect(201)
    ).body as DeviceView;

  const fixture = async (): Promise<Fixture> => {
    const s = await school(h, { settings: { absentSmsEnabled: false } });
    const students = [...s.a, ...s.b].map((x) => x.id);
    return inTenant(s.tenantId, async (tx) => {
      for (const [i, id] of students.entries()) {
        await tx.student.update({ where: { id }, data: { studentCode: CODES[i]! } });
      }
      const profiles = await tx.staffProfile.findMany({
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      });
      for (const [i, p] of profiles.entries()) {
        await tx.staffProfile.update({ where: { id: p.id }, data: { name: `Staff ${i + 1}` } });
      }
      return { ...s, students, staff: profiles.map((p) => ({ id: p.userId, phone: p.phone })) };
    });
  };
  const studentRef = (f: Fixture, i: number): DevicePersonRef => ({
    kind: 'STUDENT',
    id: f.students[i]!,
    name: `Student ${[1, 2, 3, 1][i]}`,
    nameBn: `ছাত্র ${[1, 2, 3, 1][i]}`,
    studentCode: CODES[i]!,
  });
  const login = async (
    tenantId: string,
    roles: ('OWNER' | 'ADMIN' | 'TEACHER' | 'STAFF' | 'ACCOUNTANT' | 'GUARDIAN')[],
  ) => {
    const m = await addMember(h, tenantId, { roles });
    return { userId: m.userId, phone: m.phone, token: (await otpLogin(h, m.phone)).accessToken };
  };

  let f: Fixture;
  beforeAll(async () => {
    f = await fixture();
  });

  describe('who may', () => {
    it('OWNER and ADMIN only: TEACHER, STAFF, ACCOUNTANT and GUARDIAN get 403; the module off is 403', async () => {
      const owner = await login(f.tenantId, ['OWNER']);
      await get(owner.token, '/attendance/cards').expect(200);
      const guardian = await login(f.tenantId, ['GUARDIAN']);
      const others = [
        f.teacher,
        (await login(f.tenantId, ['STAFF'])).token,
        (await login(f.tenantId, ['ACCOUNTANT'])).token,
        guardian.token,
      ];
      const card = { studentId: f.students[0], cardNo: '5550001' };
      for (const token of others) {
        await get(token, '/attendance/cards').expect(403);
        await get(token, '/attendance/cards/person', { studentId: f.students[0]! }).expect(403);
        await get(token, '/attendance/cards.csv').expect(403);
        await get(token, '/attendance/cards/assign-list', { staff: 'true' }).expect(403);
        await addCard(token, card).expect(403);
        await post(token, `/attendance/cards/${randomUUID()}/end`, {
          reason: 'LOST',
          updatedAt: new Date().toISOString(),
        }).expect(403);
        await upload(token, 'student_code,card_no\nC-1001,5550001\n', false).expect(403);
        await upload(token, 'student_code,card_no\nC-1001,5550001\n', true).expect(403);
      }
      // Nothing was written by any of them.
      expect((await list(f.admin, { q: '5550001', status: 'ALL' })).total).toBe(0);

      const t = await createTenant(h); // ATTENDANCE not enabled
      const admin = await login(t.id, ['ADMIN']);
      await get(admin.token, '/attendance/cards').expect(403);
      await addCard(admin.token, card).expect(403);
    });

    it("another institute's student or card is not found", async () => {
      const other = await fixture();
      const theirs = await added(other.admin, { studentId: other.students[0], cardNo: '7770001' });
      await addCard(f.admin, { studentId: other.students[0], cardNo: '7770002' }).expect(404);
      await get(f.admin, '/attendance/cards/person', { studentId: other.students[0]! }).expect(404);
      await get(f.admin, '/attendance/cards/person', { staffUserId: other.staff[0]!.id }).expect(
        404,
      );
      await end(f.admin, theirs.card).expect(404);
      // Their staff member is no staff member here.
      await addCard(f.admin, { staffUserId: other.staff[1]!.id, cardNo: '7770003' })
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('NOT_STAFF'));
      // Nor are their cards listed or searchable here; the same number is free here.
      expect((await list(f.admin, { q: '7770001', status: 'ALL' })).total).toBe(0);
      await added(f.admin, { studentId: f.students[3], cardNo: '7770001' });
      // A malformed id: 400 (the page shows "not found").
      await post(f.admin, '/attendance/cards/not-a-uuid/end', {
        reason: 'LOST',
        updatedAt: new Date().toISOString(),
      }).expect(400);
      await get(f.admin, '/attendance/cards/person', { studentId: 'x' }).expect(400);
      await get(f.admin, '/attendance/cards/person', {}).expect(400);
    });
  });

  describe('adding', () => {
    it('normalises the number, gives the default device ID (sent to the devices) and audits', async () => {
      const g = await fixture();
      const device = await addDevice(g.admin);
      const r = await added(g.admin, {
        studentId: g.students[0],
        cardNo: ' ০০২৭৮৫-৭১৩৫৫৭ ',
        note: ' নীল ফিতা ',
      });
      expect(r).toMatchObject({ deviceUserId: '1001', deviceIdGiven: true, queued: 1 });
      expect(r.card).toMatchObject({
        cardNo: '2785713557',
        note: 'নীল ফিতা',
        holder: studentRef(g, 0),
        section: { name: 'A' },
        endedAt: null,
        endReason: null,
        createdBy: { name: 'Staff 1' },
      });
      expect(await deviceIds(g.tenantId)).toEqual({ [g.students[0]!]: '1001' });
      const commands = await inTenant(g.tenantId, (tx) =>
        tx.deviceCommand.findMany({
          where: { deviceId: device.id },
          select: { kind: true, deviceUserId: true },
        }),
      );
      expect(commands).toEqual([{ kind: 'USER_UPSERT', deviceUserId: '1001' }]);
      expect(await audits(g.tenantId, 'person_card')).toEqual([
        {
          entityId: r.card.id,
          action: 'CREATE',
          oldValues: null,
          newValues: { studentId: g.students[0], cardNo: '2785713557', note: 'নীল ফিতা' },
        },
      ]);
      expect((await audits(g.tenantId, 'device_people_batch')).map((a) => a.newValues)).toEqual([
        { source: 'DEFAULTS', changes: [{ studentId: g.students[0], from: null, to: '1001' }] },
      ]);
      // A second card: the ID stays, nothing more is sent.
      const second = await added(g.admin, { studentId: g.students[0], cardNo: '2785713558' });
      expect(second).toMatchObject({ deviceUserId: '1001', deviceIdGiven: false, queued: 0 });
      const mine = await personCards(g.admin, { studentId: g.students[0]! });
      expect(mine).toMatchObject({
        person: studentRef(g, 0),
        deviceUserId: '1001',
        canHold: true,
        cardFormat: 'DECIMAL',
        maxActive: 3,
        ended: [],
      });
      expect(mine.active.map((c) => c.cardNo)).toEqual(['2785713557', '2785713558']);
    });

    it('refuses what is not a card number (CARD_FORMAT); a HEX institute reads hex', async () => {
      const g = await fixture();
      for (const cardNo of ['078,22016', '12', '', 'A60C1B15', '1'.repeat(21)]) {
        await addCard(g.admin, { studentId: g.students[0], cardNo })
          .expect(422)
          .expect((r) => expect(r.body.code, cardNo).toBe('CARD_FORMAT'));
      }
      await putSettings(g.admin, { kioskCardFormat: 'HEX' }).then((r) =>
        expect(r.status).toBe(200),
      );
      const r = await added(g.admin, { studentId: g.students[0], cardNo: 'a6:0c:1b:15' });
      expect(r.card.cardNo).toBe(String(0xa60c1b15));
      expect((await personCards(g.admin, { studentId: g.students[0]! })).cardFormat).toBe('HEX');
      // Nothing was stored for the refused ones.
      expect((await list(g.admin, { status: 'ALL' })).total).toBe(1);
    });

    it('a number has one active holder (CARD_TAKEN names them); another institute may use it', async () => {
      const g = await fixture();
      await added(g.admin, { studentId: g.students[0], cardNo: '4440001' });
      await addCard(g.admin, { studentId: g.students[1], cardNo: '004440001' })
        .expect(409)
        .expect((r) => {
          expect(r.body.code).toBe('CARD_TAKEN');
          expect(r.body.holder).toEqual(studentRef(g, 0));
        });
      // The same person again: taken too, by themselves.
      await addCard(g.admin, { studentId: g.students[0], cardNo: '4440001' })
        .expect(409)
        .expect((r) => expect(r.body.holder.id).toBe(g.students[0]));
      const other = await fixture();
      await added(other.admin, { studentId: other.students[0], cardNo: '4440001' });
    });

    it('at most three active cards a person (CARD_LIMIT); ending one frees a place', async () => {
      const g = await fixture();
      const cards: PersonCardView[] = [];
      for (const n of [1, 2, 3]) {
        cards.push((await added(g.admin, { studentId: g.students[1], cardNo: `333000${n}` })).card);
      }
      await addCard(g.admin, { studentId: g.students[1], cardNo: '3330004' })
        .expect(409)
        .expect((r) => expect(r.body).toMatchObject({ code: 'CARD_LIMIT', max: 3 }));
      await end(g.admin, cards[0]!, 'REPLACED').expect(200);
      await added(g.admin, { studentId: g.students[1], cardNo: '3330004' });
    });

    it('DEVICE_ID_NEEDED when the default ID is not free; someone with an ID keeps it', async () => {
      const g = await fixture();
      // The teacher takes 1003, the third student's default.
      await http(h)
        .put('/attendance/device-people')
        .set(bearer(g.admin))
        .send({ staffUserId: g.staff[1]!.id, deviceUserId: '1003' })
        .expect(200);
      await addCard(g.admin, { studentId: g.students[2], cardNo: '6660001' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DEVICE_ID_NEEDED'));
      expect((await list(g.admin, { status: 'ALL' })).total).toBe(0);
      // With an ID set by hand, the card goes in.
      await http(h)
        .put('/attendance/device-people')
        .set(bearer(g.admin))
        .send({ studentId: g.students[2], deviceUserId: '7003' })
        .expect(200);
      const r = await added(g.admin, { studentId: g.students[2], cardNo: '6660001' });
      expect(r).toMatchObject({ deviceUserId: '7003', deviceIdGiven: false });
      // The teacher keeps 1003; staff get the staff default when they have none.
      const t = await added(g.admin, { staffUserId: g.staff[1]!.id, cardNo: '6660002' });
      expect(t).toMatchObject({ deviceUserId: '1003', deviceIdGiven: false });
      // The staff defaults go in the order staff were added: the admin's would be 9001.
      const o = await added(g.admin, { staffUserId: g.staff[2]!.id, cardNo: '6660003' });
      expect(o).toMatchObject({ deviceUserId: '9002', deviceIdGiven: true });
      expect(o.card.holder).toEqual({
        kind: 'STAFF',
        id: g.staff[2]!.id,
        name: 'Staff 3',
        nameBn: null,
      });
    });

    it("a student outside this year's roster without a device ID cannot hold one (NOT_IN_ROSTER); a deleted one neither", async () => {
      const g = await fixture();
      await inTenant(g.tenantId, (tx) =>
        tx.student.update({ where: { id: g.students[2] }, data: { status: 'INACTIVE' } }),
      );
      expect(await personCards(g.admin, { studentId: g.students[2]! })).toMatchObject({
        canHold: false,
        cannotHold: 'NOT_IN_ROSTER',
        deviceUserId: null,
      });
      await addCard(g.admin, { studentId: g.students[2], cardNo: '5550101' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('NOT_IN_ROSTER'));
      const preview = await imported(g.admin, 'student_code,card_no\nC-1003,5550101\n', false);
      expect(preview.rows[0]).toMatchObject({ status: 'ERROR', error: 'NOT_IN_ROSTER' });
      // With a device ID (one set ahead, say), they may hold a card.
      await http(h)
        .put('/attendance/device-people')
        .set(bearer(g.admin))
        .send({ studentId: g.students[2], deviceUserId: '7103' })
        .expect(200);
      expect(await personCards(g.admin, { studentId: g.students[2]! })).toMatchObject({
        canHold: true,
        cannotHold: null,
      });
      await added(g.admin, { studentId: g.students[2], cardNo: '5550101' });
      // On the roster, someone without an ID can (the default is given): no reason.
      expect(await personCards(g.admin, { studentId: g.students[0]! })).toMatchObject({
        canHold: true,
        cannotHold: null,
        deviceUserId: null,
      });
      await inTenant(g.tenantId, (tx) =>
        tx.student.update({ where: { id: g.students[1] }, data: { deletedAt: new Date() } }),
      );
      expect(await personCards(g.admin, { studentId: g.students[1]! })).toMatchObject({
        canHold: false,
        cannotHold: 'DELETED',
      });
    });

    it('staff: an active staff role and a profile; former staff keep their cards, read-only', async () => {
      const g = await fixture();
      const member = await login(g.tenantId, ['STAFF']);
      const r = await added(g.admin, { staffUserId: member.userId, cardNo: '8880001' });
      await inTenant(g.tenantId, (tx) =>
        tx.membership.updateMany({
          where: { userId: member.userId },
          data: { status: 'DISABLED' },
        }),
      );
      await addCard(g.admin, { staffUserId: member.userId, cardNo: '8880002' })
        .expect(422)
        .expect((x) => expect(x.body.code).toBe('NOT_STAFF'));
      const theirs = await personCards(g.admin, { staffUserId: member.userId });
      expect(theirs).toMatchObject({ canHold: false, cannotHold: 'NOT_STAFF' });
      expect(theirs.active.map((c) => c.id)).toEqual([r.card.id]);
      // A guardian is no staff member.
      const guardian = await login(g.tenantId, ['GUARDIAN']);
      await addCard(g.admin, { staffUserId: guardian.userId, cardNo: '8880003' }).expect(422);
    });

    it('one number at once: one wins and the other is CARD_TAKEN (the lock, and the partial unique index under it)', async () => {
      const g = await fixture();
      const second = await login(g.tenantId, ['ADMIN']);
      const [x, y] = await Promise.all([
        addCard(g.admin, { studentId: g.students[0], cardNo: '9990001' }),
        addCard(second.token, { studentId: g.students[1], cardNo: '9990001' }),
      ]);
      expect([x.status, y.status].sort()).toEqual([201, 409]);
      expect([x, y].find((r) => r.status === 409)!.body.code).toBe('CARD_TAKEN');
    });

    it('the lock: two adds for someone with two cards, held at the lock, give one 201 and one CARD_LIMIT', async () => {
      const g = await fixture();
      const second = await login(g.tenantId, ['ADMIN']);
      await added(g.admin, { studentId: g.students[3], cardNo: '9990011' });
      await added(g.admin, { studentId: g.students[3], cardNo: '9990012' });
      const lock = await holdRosterLock(g.tenantId);
      const p = addCard(g.admin, { studentId: g.students[3], cardNo: '9990013' }).then((r) => r);
      const q = addCard(second.token, { studentId: g.students[3], cardNo: '9990014' }).then(
        (r) => r,
      );
      // Both wait for the lock before either counts the cards.
      const waiting = await lockWaiters(g.tenantId, 2);
      lock.release();
      await lock.done;
      const [x, y] = await Promise.all([p, q]);
      expect([x.status, y.status].sort()).toEqual([201, 409]);
      expect([x, y].find((r) => r.status === 409)!.body).toMatchObject({ code: 'CARD_LIMIT' });
      expect((await personCards(g.admin, { studentId: g.students[3]! })).active).toHaveLength(3);
      expect(waiting).toBe(2);
      // The default device ID was given once.
      expect((await deviceIds(g.tenantId))[g.students[3]!]).toBe('1004');
    });

    it('the lock: a CSV apply and an add for the same person, held at the lock, leave three cards', async () => {
      const g = await fixture();
      const second = await login(g.tenantId, ['ADMIN']);
      await added(g.admin, { studentId: g.students[3], cardNo: '9990021' });
      await added(g.admin, { studentId: g.students[3], cardNo: '9990022' });
      const lock = await holdRosterLock(g.tenantId);
      const a = upload(g.admin, 'student_code,card_no\nC-1004,9990023\n', true).then((r) => r);
      const b = addCard(second.token, { studentId: g.students[3], cardNo: '9990024' }).then(
        (r) => r,
      );
      const waiting = await lockWaiters(g.tenantId, 2);
      lock.release();
      await lock.done;
      const [fromCsv, single] = await Promise.all([a, b]);
      expect(fromCsv.status).toBe(200);
      const row = (fromCsv.body as CardImportResult).rows[0]!;
      if (single.status === 201) {
        expect(row).toMatchObject({ status: 'ERROR', error: 'CARD_LIMIT' });
      } else {
        expect(single.status).toBe(409);
        expect(single.body.code).toBe('CARD_LIMIT');
        expect(row.status).toBe('OK');
      }
      expect((await personCards(g.admin, { studentId: g.students[3]! })).active).toHaveLength(3);
      expect(waiting).toBe(2);
    });
  });

  describe('ending', () => {
    it('a reason and the version read: STALE with an older copy, CARD_ENDED twice; the number is free again', async () => {
      const g = await fixture();
      const { card } = await added(g.admin, { studentId: g.students[0], cardNo: '1230001' });
      await end(g.admin, card, 'GONE').expect(400);
      await post(g.admin, `/attendance/cards/${card.id}/end`, { reason: 'LOST' }).expect(400);
      await end(g.admin, card, 'LOST', new Date(Date.parse(card.updatedAt) - 1000).toISOString())
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('STALE'));
      const done = (await end(g.admin, card, 'LOST').expect(200)).body as PersonCardView;
      expect(done).toMatchObject({ id: card.id, endReason: 'LOST', endedBy: { name: 'Staff 1' } });
      expect(done.endedAt).not.toBeNull();
      await end(g.admin, done, 'LOST')
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('CARD_ENDED'));
      await end(g.admin, card, 'LOST').expect(409);
      // The number goes to someone else; the ended row stays with its holder.
      await added(g.admin, { studentId: g.students[1], cardNo: '1230001' });
      const theirs = await personCards(g.admin, { studentId: g.students[0]! });
      expect(theirs.active).toEqual([]);
      expect(theirs.ended.map((c) => [c.cardNo, c.endReason])).toEqual([['1230001', 'LOST']]);
      expect((await audits(g.tenantId, 'person_card')).map((a) => [a.action, a.newValues])).toEqual(
        [
          ['CREATE', { studentId: g.students[0], cardNo: '1230001', note: null }],
          [
            'UPDATE',
            {
              studentId: g.students[0],
              cardNo: '1230001',
              endedAt: done.endedAt,
              endReason: 'LOST',
            },
          ],
          ['CREATE', { studentId: g.students[1], cardNo: '1230001', note: null }],
        ],
      );
    });
  });

  describe('the assign list (tap to assign on the kiosk)', () => {
    it("a section's active students in roll order, or the staff, with their device IDs and active cards", async () => {
      const g = await fixture();
      // Student 2 holds a card (and so got the default ID); an ended card is left out.
      const held = await added(g.admin, { studentId: g.students[1], cardNo: '6600001' });
      const ended = await added(g.admin, { studentId: g.students[1], cardNo: '6600002' });
      await end(g.admin, ended.card).expect(200);

      const none = await assignList(g.admin);
      expect(none.people).toEqual([]);
      expect(none.sections.map((s) => s.name)).toEqual(['A', 'B']);
      expect(none.sections[0]!.classLevel.nameEn).toBeTruthy();
      expect([none.cardFormat, none.maxActive]).toEqual(['DECIMAL', 3]);

      const row = (p: CardAssignList['people'][number]) => [
        p.person.studentCode,
        p.roll,
        p.deviceUserId,
        p.cards.map((c) => c.cardNo),
      ];
      const a = await assignList(g.admin, { sectionId: g.sectionA });
      expect(a.people.map(row)).toEqual([
        ['C-1001', 1, null, []],
        ['C-1002', 2, held.deviceUserId, ['6600001']],
        ['C-1003', 3, null, []],
      ]);
      expect(a.people[1]!.person).toEqual(studentRef(g, 1));
      expect(a.people[1]!.cards).toEqual([
        { id: held.card.id, cardNo: '6600001', updatedAt: held.card.updatedAt },
      ]);
      expect(a.people[1]!.roles).toEqual([]);
      expect((await assignList(g.admin, { sectionId: g.sectionB })).people.map(row)).toEqual([
        ['C-1004', 1, null, []],
      ]);

      // A student who is no longer active, or deleted, leaves the list.
      await inTenant(g.tenantId, async (tx) => {
        await tx.student.update({ where: { id: g.students[0]! }, data: { status: 'INACTIVE' } });
        await tx.student.update({
          where: { id: g.students[2]! },
          data: { deletedAt: new Date() },
        });
      });
      expect(
        (await assignList(g.admin, { sectionId: g.sectionA })).people.map((p) => p.person.id),
      ).toEqual([g.students[1]]);

      // The staff with an active staff role, in profile order, with their roles.
      const staff = await assignList(g.admin, { staff: 'true' });
      expect(staff.people.map((p) => [p.person.kind, p.person.id, p.roll, p.cards])).toEqual(
        g.staff.map((m) => ['STAFF', m.id, null, []]),
      );
      expect(staff.people[0]!.roles).toEqual(['ADMIN']);
      expect(staff.people[1]!.roles).toEqual(['TEACHER']);
      expect(staff.people[0]!.person.name).toBe('Staff 1');
    });

    it("another institute's section, or none of this year's active ones, is 404; bad queries 400", async () => {
      const other = await fixture();
      await get(f.admin, '/attendance/cards/assign-list', { sectionId: other.sectionA }).expect(
        404,
      );
      await inTenant(f.tenantId, (tx) =>
        tx.section.update({ where: { id: f.sectionB }, data: { isActive: false } }),
      );
      try {
        await get(f.admin, '/attendance/cards/assign-list', { sectionId: f.sectionB }).expect(404);
        expect((await assignList(f.admin)).sections.map((s) => s.id)).toEqual([f.sectionA]);
      } finally {
        await inTenant(f.tenantId, (tx) =>
          tx.section.update({ where: { id: f.sectionB }, data: { isActive: true } }),
        );
      }
      await get(f.admin, '/attendance/cards/assign-list', { sectionId: 'x' }).expect(400);
      await get(f.admin, '/attendance/cards/assign-list', {
        sectionId: f.sectionA,
        staff: 'true',
      }).expect(400);
      await get(f.admin, '/attendance/cards/assign-list', { staff: 'yes' }).expect(400);
    });
  });

  describe('the list', () => {
    it('finds a number, a name or a code; filters by state and kind; pages of 50', async () => {
      const g = await fixture();
      const a = await added(g.admin, { studentId: g.students[0], cardNo: '0012345678' });
      const b = await added(g.admin, { studentId: g.students[1], cardNo: '87654321' });
      const s = await added(g.admin, { staffUserId: g.staff[1]!.id, cardNo: '55511' });
      await end(g.admin, b.card, 'RETURNED').expect(200);
      const ids = (l: PersonCardsList) => l.cards.map((c) => c.id);
      expect(ids(await list(g.admin))).toEqual([s.card.id, a.card.id]);
      expect(ids(await list(g.admin, { status: 'ENDED' }))).toEqual([b.card.id]);
      expect((await list(g.admin, { status: 'ALL' })).total).toBe(3);
      expect(ids(await list(g.admin, { kind: 'STAFF' }))).toEqual([s.card.id]);
      expect(ids(await list(g.admin, { kind: 'STUDENT', status: 'ALL' })).sort()).toEqual(
        [a.card.id, b.card.id].sort(),
      );
      // Digits anywhere, Bangla digits, padding; a name; a code; the staff name.
      expect(ids(await list(g.admin, { q: '৩৪৫৬' }))).toEqual([a.card.id]);
      expect(ids(await list(g.admin, { q: '0012345678' }))).toEqual([a.card.id]);
      expect(ids(await list(g.admin, { q: 'student 1' }))).toEqual([a.card.id]);
      expect(ids(await list(g.admin, { q: 'c-1002', status: 'ALL' }))).toEqual([b.card.id]);
      expect(ids(await list(g.admin, { q: 'staff 2' }))).toEqual([s.card.id]);
      expect(ids(await list(g.admin, { q: 'nobody' }))).toEqual([]);
      const page = await list(g.admin, { page: '2' });
      expect(page).toMatchObject({ cards: [], total: 2, page: 2, pageSize: 50 });
      await get(g.admin, '/attendance/cards', { status: 'LIVE' }).expect(400);
      await get(g.admin, '/attendance/cards', { page: '0' }).expect(400);
    });
  });

  describe('the CSV', () => {
    it('exports everyone with their active cards (a row each, or an empty one): BOM, ASCII digits', async () => {
      const g = await fixture();
      await added(g.admin, { studentId: g.students[0], cardNo: '2000001' });
      await added(g.admin, { studentId: g.students[0], cardNo: '2000002' });
      const ended = await added(g.admin, { studentId: g.students[1], cardNo: '2000003' });
      await end(g.admin, ended.card).expect(200);
      await added(g.admin, { staffUserId: g.staff[0]!.id, cardNo: '2000004' });
      const res = get(g.admin, '/attendance/cards.csv', { locale: 'en' });
      const body = await text(res);
      expect(body.startsWith('\uFEFF')).toBe(true);
      const rows = body
        .slice(1)
        .trim()
        .split('\r\n')
        .map((l) => l.split(','));
      expect(rows[0]).toEqual([
        'student_code',
        'staff_phone',
        'card_no',
        'name',
        'class',
        'section',
        'role',
        'since',
      ]);
      const byCode = rows.slice(1).map((r) => [r[0] || r[1], r[2], r[3]]);
      const phone0 = g.staff[0]!.phone.replace(/^\+88/, '');
      expect(byCode).toEqual([
        ['C-1001', '2000001', 'Student 1'],
        ['C-1001', '2000002', 'Student 1'],
        ['C-1002', '', 'Student 2'],
        ['C-1003', '', 'Student 3'],
        ['C-1004', '', 'Student 1'],
        [phone0, '2000004', 'Staff 1'],
        [g.staff[1]!.phone.replace(/^\+88/, ''), '', 'Staff 2'],
        [g.staff[2]!.phone.replace(/^\+88/, ''), '', 'Staff 3'],
      ]);
      expect(rows[1]![7]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const bn = await text(get(g.admin, '/attendance/cards.csv', { locale: 'bn' }));
      expect(bn).toContain('ছাত্র 1');
      expect(bn).toContain(',2000001,');
    });

    it('previews with an error per row, then applies only the OK rows under the lock, giving default IDs', async () => {
      const g = await fixture();
      await added(g.admin, { studentId: g.students[1], cardNo: '3000001' });
      await added(g.admin, { studentId: g.students[1], cardNo: '3000002' });
      const csv = toCsv([
        ['student_code', 'staff_phone', 'card_no'],
        ['c-1001', '', '০০৩০০০০১০'], // OK: normalised, default ID 1001
        ['C-1002', '', '3000001'], // UNCHANGED: theirs already
        ['C-1003', '', '3000002'], // CARD_TAKEN by C-1002
        ['C-9999', '', '3000020'], // UNKNOWN_STUDENT
        ['', '', '3000021'], // NO_PERSON_KEY
        ['C-1003', g.staff[1]!.phone, '3000022'], // BOTH_KEYS
        ['C-1004', '', '078,22016'], // CARD_FORMAT
        ['C-1004', '', '3000030'], // DUPLICATE_CARD
        ['', g.staff[1]!.phone.replace(/^\+88/, ''), '3000030'], // DUPLICATE_CARD
        ['', '', ''],
        ['C-1003', '', ''], // UNCHANGED: nothing to add
        ['', g.staff[2]!.phone.replace(/^\+88/, ''), '3000040'], // OK, the third staff default
      ]);
      const preview = await imported(g.admin, csv, false);
      expect(preview.applied).toBe(false);
      expect(
        preview.rows.map((r) => [
          r.row,
          r.status,
          r.error ?? null,
          r.cardNo,
          r.newDeviceId ?? null,
        ]),
      ).toEqual([
        [2, 'OK', null, '3000010', '1001'],
        [3, 'UNCHANGED', null, '3000001', null],
        [4, 'ERROR', 'CARD_TAKEN', '3000002', null],
        [5, 'ERROR', 'UNKNOWN_STUDENT', '3000020', null],
        [6, 'ERROR', 'NO_PERSON_KEY', '3000021', null],
        [7, 'ERROR', 'BOTH_KEYS', '3000022', null],
        [8, 'ERROR', 'CARD_FORMAT', null, null],
        [9, 'ERROR', 'DUPLICATE_CARD', '3000030', null],
        [10, 'ERROR', 'DUPLICATE_CARD', '3000030', null],
        [12, 'UNCHANGED', null, null, null],
        [13, 'OK', null, '3000040', '9003'],
      ]);
      expect(preview.rows[2]!.holder).toEqual(studentRef(g, 1));
      expect(preview.counts).toEqual({ ok: 2, unchanged: 2, error: 7 });
      // The preview wrote nothing.
      expect((await list(g.admin)).total).toBe(2);
      expect(await deviceIds(g.tenantId)).toEqual({ [g.students[1]!]: '1002' });

      const applied = await imported(g.admin, csv, true);
      expect(applied).toMatchObject({ applied: true, deviceIdsGiven: 2, queued: 0 });
      expect(applied.counts).toEqual(preview.counts);
      expect((await list(g.admin)).cards.map((c) => c.cardNo).sort()).toEqual([
        '3000001',
        '3000002',
        '3000010',
        '3000040',
      ]);
      expect(await deviceIds(g.tenantId)).toEqual({
        [g.students[0]!]: '1001',
        [g.students[1]!]: '1002',
        [g.staff[2]!.id]: '9003',
      });
      expect((await audits(g.tenantId, 'person_cards_batch')).map((a) => a.newValues)).toEqual([
        {
          source: 'IMPORT',
          cards: [
            { studentId: g.students[0], cardNo: '3000010' },
            { staffUserId: g.staff[2]!.id, cardNo: '3000040' },
          ],
          deviceIdsGiven: 2,
        },
      ]);
      // The same file again changes nothing: those rows are UNCHANGED now.
      const again = await imported(g.admin, csv, true);
      expect(again.counts.ok).toBe(0);
      expect(await audits(g.tenantId, 'person_cards_batch')).toHaveLength(1);
    });

    it.each(['DECIMAL', 'HEX'] as const)(
      'a downloaded file uploads unchanged (%s): every row UNCHANGED, nothing added',
      async (format) => {
        const g = await fixture();
        if (format === 'HEX') {
          await putSettings(g.admin, { kioskCardFormat: 'HEX' }).then((r) =>
            expect(r.status).toBe(200),
          );
        }
        // Typed as this institute's readers type them: both are stored as 11211469.
        const typed = format === 'HEX' ? '00AB12CD' : '0011211469';
        await added(g.admin, { studentId: g.students[0], cardNo: typed });
        await added(g.admin, { studentId: g.students[0], cardNo: '2000002' });
        await added(g.admin, { staffUserId: g.staff[0]!.id, cardNo: '2000004' });
        // Outside the roster but still named by the file: an inactive student.
        await added(g.admin, { studentId: g.students[3], cardNo: '2000005' });
        // Who can no longer hold a card: a deleted student, a former staff member.
        await added(g.admin, { studentId: g.students[2], cardNo: '2000006' });
        const member = await login(g.tenantId, ['STAFF']);
        await added(g.admin, { staffUserId: member.userId, cardNo: '2000007' });
        await inTenant(g.tenantId, async (tx) => {
          await tx.student.update({
            where: { id: g.students[3] },
            data: { status: 'INACTIVE' },
          });
          await tx.student.update({
            where: { id: g.students[2] },
            data: { deletedAt: new Date() },
          });
          await tx.membership.updateMany({
            where: { userId: member.userId },
            data: { status: 'DISABLED' },
          });
        });
        const cards = async () =>
          (await list(g.admin)).cards.map((c) => [c.holder.id, c.cardNo]).sort();
        const before = await cards();
        expect(before).toHaveLength(6);

        const csv = await text(get(g.admin, '/attendance/cards.csv', { locale: 'en' }));
        const cells = csv
          .slice(1)
          .trim()
          .split('\r\n')
          .map((l) => l.split(',')[2]);
        // The card column says the format, so the file cannot be read in the other one.
        expect(cells[0]).toBe(format === 'HEX' ? 'card_no_hex' : 'card_no');
        expect(cells).toContain(format === 'HEX' ? 'AB12CD' : '11211469');
        // The deleted student and the former staff member are left out (see docs/devices.md).
        expect(csv).not.toContain('C-1003');
        expect(csv).not.toContain(member.phone.replace(/^\+88/, ''));

        const preview = await imported(g.admin, csv, false);
        expect(preview.rows.filter((r) => r.status !== 'UNCHANGED')).toEqual([]);
        const applied = await imported(g.admin, csv, true);
        expect(applied.counts).toEqual({ ok: 0, unchanged: preview.rows.length, error: 0 });
        expect(await cards()).toEqual(before);
        expect(await audits(g.tenantId, 'person_cards_batch')).toHaveLength(0);
      },
    );

    it.each([
      ['DECIMAL', 'HEX'],
      ['HEX', 'DECIMAL'],
    ] as const)(
      'a file downloaded under %s, uploaded after the switch to %s, is refused whole (CARD_FORMAT_MISMATCH)',
      async (from, to) => {
        const g = await fixture();
        // Typed under DECIMAL (the default): stored as 11211469 whatever the format becomes.
        await added(g.admin, { studentId: g.students[0], cardNo: '11211469' });
        await putSettings(g.admin, { kioskCardFormat: from }).then((r) =>
          expect(r.status).toBe(200),
        );
        const csv = await text(get(g.admin, '/attendance/cards.csv', { locale: 'en' }));
        // Read as the other format, every number would be a new, wrong card.
        expect(csv).toContain(from === 'HEX' ? ',AB12CD,' : ',11211469,');
        await putSettings(g.admin, { kioskCardFormat: to }).then((r) => expect(r.status).toBe(200));
        for (const apply of [false, true]) {
          await upload(g.admin, csv, apply)
            .expect(422)
            .expect((r) =>
              expect(r.body).toMatchObject({
                code: 'CARD_FORMAT_MISMATCH',
                fileFormat: from,
                format: to,
              }),
            );
        }
        expect((await list(g.admin)).cards.map((c) => c.cardNo)).toEqual(['11211469']);
        expect(await audits(g.tenantId, 'person_cards_batch')).toHaveLength(0);
        // A new download uploads unchanged.
        const fresh = await text(get(g.admin, '/attendance/cards.csv', { locale: 'en' }));
        expect((await imported(g.admin, fresh, false)).counts.ok).toBe(0);
      },
    );

    it('caps and refusals: rows, size, type, columns', async () => {
      const g = await fixture();
      const many = [
        'student_code,card_no',
        ...Array.from({ length: CARD_IMPORT_MAX_ROWS + 1 }, (_, i) => `C-1001,${100000 + i}`),
      ].join('\n');
      await upload(g.admin, many, false)
        .expect(422)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'TOO_MANY_ROWS', max: CARD_IMPORT_MAX_ROWS }),
        );
      await upload(g.admin, Buffer.alloc(1024 * 1024 + 1, 'a'), false).expect(413);
      await upload(g.admin, 'student_code,card_no\nC-1001,123\n', false, 'cards.xlsx')
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('FILE_TYPE'));
      await upload(g.admin, 'student_code,number\nC-1001,123\n', false)
        .expect(422)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'MISSING_COLUMNS',
            column: 'card_no',
            missing: ['staff_phone', 'card_no'],
          }),
        );
      await upload(g.admin, 'student_code,card_no\n', false)
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('NO_DATA_ROWS'));
      await http(h)
        .post('/attendance/cards/import/preview')
        .set(bearer(g.admin))
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('FILE_MISSING'));
    });
  });

  describe('the settings', () => {
    it('read and write the kiosk fields within the CHECKs; left out, they stay', async () => {
      const g = await fixture();
      const before = (await get(g.admin, '/attendance/settings').expect(200))
        .body as AttendanceSettings;
      expect(before).toMatchObject({
        kioskRepeatMinutes: 5,
        kioskOutFrom: '12:00',
        kioskCardFormat: 'DECIMAL',
      });
      expect(
        (
          await putSettings(g.admin, {
            kioskRepeatMinutes: 60,
            kioskOutFrom: '13:30',
            kioskCardFormat: 'HEX',
          })
        ).status,
      ).toBe(200);
      for (const bad of [
        { kioskRepeatMinutes: 0 },
        { kioskRepeatMinutes: 61 },
        { kioskOutFrom: '25:00' },
        { kioskCardFormat: 'OCTAL' },
      ]) {
        expect(
          (await putSettings(g.admin, bad as Partial<AttendanceSettings>)).status,
          JSON.stringify(bad),
        ).toBe(400);
      }
      // A client that does not know the fields leaves them as they are.
      const {
        kioskRepeatMinutes: _r,
        kioskOutFrom: _o,
        kioskCardFormat: _c,
        ...rest
      } = (await get(g.admin, '/attendance/settings').expect(200)).body as AttendanceSettings;
      await http(h).put('/attendance/settings').set(bearer(g.admin)).send(rest).expect(200);
      expect((await get(g.admin, '/attendance/settings').expect(200)).body).toMatchObject({
        kioskRepeatMinutes: 60,
        kioskOutFrom: '13:30',
        kioskCardFormat: 'HEX',
      });
      // A teacher reads them (as the other settings) but cannot change them.
      await get(g.teacher, '/attendance/settings').expect(200);
    });
  });
});
