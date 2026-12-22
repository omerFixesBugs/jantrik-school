import { getQueueToken } from '@nestjs/bullmq';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  KIOSK_PAUSE_SEC,
  KIOSK_TAPS_PER_MIN,
  KIOSK_UNKNOWN_LIMIT,
  KIOSK_UNKNOWN_WINDOW_SEC,
  dateToDb,
  entrySmsText,
  type AttendanceSettings,
  type AttendanceSheet,
  type AttendanceTodayReport,
  type DeviceAlert,
  type DeviceList,
  type DeviceView,
  type KioskConfig,
  type KioskTapsInput,
  type KioskTapsResult,
  type KioskView,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import sharp from 'sharp';
import {
  DEVICES_QUEUE,
  DEVICES_TENANTS_KEY,
  processPunchesJobId,
} from '../src/devices/devices.constants.js';
import { DevicesProcessor } from '../src/devices/devices.processor.js';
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
import { dhaka } from './support/punches.js';
import { school, type School } from './support/school.js';

// The card kiosk's API (phase 2 item 9b-2a, docs/devices.md → Card kiosk): a device of kind KIOSK,
// its config, heartbeat and taps (normalised number → active card → the holder's device ID →
// repeat → direction → kiosk_store_punches → the existing process-punches job), the photo ticket,
// the limits and the cutoff's "can punch" with a kiosk. OWNER, ADMIN and STAFF only. The API runs
// the devices worker itself; one FakeClock. 2026-10-21 is a Wednesday; a section starts at 08:00
// and its register is due at 09:00.

const DAY = '2026-10-21';
const at = (time: string) => dhaka(DAY, time);
const iso = (time: string) => at(time).toISOString();
const INSTITUTE = 'Test Institute';
/** Section A rolls 1–3, then section B's student: their cards (device IDs 101–103 and 201). */
const CARDS = ['3510000101', '3510000102', '3510000103', '3510000201'];
/** A teacher's card (device ID 9001). */
const STAFF_CARD = '3510009001';

interface Setup extends School {
  kiosk: DeviceView;
  /** A STAFF session: the kiosk's operator. */
  operator: { userId: string; token: string };
  /** A TEACHER with device ID 9001 and STAFF_CARD. */
  staffMember: string;
}

describe('card kiosk API', () => {
  const clock = new FakeClock(at('07:00:00'));
  let h: Harness;
  let queue: Queue;
  let processor: DevicesProcessor;

  beforeAll(async () => {
    h = await createHarness({ clock });
    queue = h.app.get<Queue>(getQueueToken(DEVICES_QUEUE));
    processor = h.app.get(DevicesProcessor);
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => clock.set(at('07:00:00')));

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(h.prisma, tenantId, fn);
  const get = (token: string, path: string) => http(h).get(path).set(bearer(token));
  const post = (token: string, path: string, body: object = {}) =>
    http(h).post(path).set(bearer(token)).send(body);
  const patch = (token: string, path: string, body: object) =>
    http(h).patch(path).set(bearer(token)).send(body);

  const login = async (
    tenantId: string,
    roles: ('OWNER' | 'ADMIN' | 'TEACHER' | 'STAFF' | 'ACCOUNTANT' | 'GUARDIAN')[],
  ) => {
    const m = await addMember(h, tenantId, { roles });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const addKiosk = async (token: string, body: object = {}) =>
    (
      await post(token, '/attendance/devices', {
        kind: 'KIOSK',
        name: 'Office kiosk',
        direction: 'IN',
        ...body,
      }).expect(201)
    ).body as DeviceView;
  const tap = (token: string, kioskId: string, taps: KioskTapsInput['taps']) =>
    post(token, `/attendance/kiosk/${kioskId}/taps`, { taps });
  const tapped = async (token: string, kioskId: string, taps: KioskTapsInput['taps']) =>
    (await tap(token, kioskId, taps).expect(200)).body as KioskTapsResult;
  /** One live tap of a card at the clock's time, on the setup's kiosk unless another is given. */
  const one = async (s: Setup, cardNo: string, kioskId = s.kiosk.id) =>
    (await tapped(s.operator.token, kioskId, [{ id: 't', cardNo }])).taps[0]!;

  const punches = (tenantId: string) =>
    inTenant(tenantId, (tx) =>
      tx.devicePunch.findMany({
        orderBy: [{ punchedAt: 'asc' }, { id: 'asc' }],
        select: {
          deviceId: true,
          deviceUserId: true,
          punchedAt: true,
          receivedAt: true,
          direction: true,
          verifyType: true,
          importId: true,
          flags: true,
          outcome: true,
        },
      }),
    );
  const smsLogs = (tenantId: string) =>
    inTenant(tenantId, (tx) =>
      tx.smsLog.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    );
  /** Every punch of the institute processed and its job gone (the API's own worker runs it). */
  const settled = (tenantId: string) =>
    vi.waitFor(
      async () => {
        const left = await inTenant(tenantId, (tx) =>
          tx.devicePunch.count({ where: { processedAt: null } }),
        );
        if (left > 0) throw new Error('punches not processed yet');
        if (await queue.getJob(processPunchesJobId(tenantId))) throw new Error('job not done');
      },
      { timeout: 10_000, interval: 100 },
    );
  const sheet = async (s: School, sectionId = s.sectionA) =>
    (
      await http(h)
        .get('/attendance/sessions')
        .query({ sectionId, date: DAY })
        .set(bearer(s.admin))
        .expect(200)
    ).body as AttendanceSheet;
  const deviceToday = async (s: School, sectionId = s.sectionA) =>
    (
      (await get(s.admin, '/attendance/reports/today').expect(200)).body as AttendanceTodayReport
    ).sections.find((x) => x.section.id === sectionId)!.device;

  /**
   * A school (entry SMS on, absent SMS off) with a kiosk added through the API, device IDs 101–103
   * for section A and 201 for B, a card for each, a teacher with ID 9001 and a card, and a STAFF
   * operator.
   */
  const setup = async (
    settings: Partial<AttendanceSettings> = {},
    kiosk: object = {},
  ): Promise<Setup> => {
    const s = await school(h, {
      settings: { absentSmsEnabled: false, entrySmsEnabled: true, ...settings },
    });
    const added = await addKiosk(s.admin, kiosk);
    const staffMember = (await addMember(h, s.tenantId, { roles: ['TEACHER'], name: 'Rahima' }))
      .userId;
    await inTenant(s.tenantId, (tx) =>
      tx.devicePerson.createMany({
        data: [
          ...s.a.map((st, i) => ({
            tenantId: s.tenantId,
            deviceUserId: String(101 + i),
            studentId: st.id,
          })),
          { tenantId: s.tenantId, deviceUserId: '201', studentId: s.b[0]!.id },
          { tenantId: s.tenantId, deviceUserId: '9001', staffUserId: staffMember },
        ],
      }),
    );
    for (const [i, st] of [...s.a, ...s.b].entries()) {
      await post(s.admin, '/attendance/cards', { studentId: st.id, cardNo: CARDS[i] }).expect(201);
    }
    await post(s.admin, '/attendance/cards', {
      staffUserId: staffMember,
      cardNo: STAFF_CARD,
    }).expect(201);
    return { ...s, kiosk: added, operator: await login(s.tenantId, ['STAFF']), staffMember };
  };

  describe('a kiosk device', () => {
    it('is added without a serial number, listed with its kind and audited; a serial is refused', async () => {
      const g = await school(h, { settings: { absentSmsEnabled: false } });
      const kiosk = await addKiosk(g.admin, {
        name: 'Gate kiosk',
        gate: 'Main',
        direction: 'BOTH',
      });
      expect(kiosk).toMatchObject({
        kind: 'KIOSK',
        serialNo: null,
        name: 'Gate kiosk',
        gate: 'Main',
        direction: 'BOTH',
        isActive: true,
        state: 'NEVER_CONNECTED',
      });
      const list = (await get(g.admin, '/attendance/devices').expect(200)).body as DeviceList;
      expect(list.devices.map((d) => [d.name, d.kind])).toEqual([['Gate kiosk', 'KIOSK']]);
      const audit = await inTenant(g.tenantId, (tx) =>
        tx.auditLog.findFirstOrThrow({
          where: { entity: 'attendance_device', entityId: kiosk.id },
        }),
      );
      expect(audit).toMatchObject({
        action: 'CREATE',
        newValues: { kind: 'KIOSK', serialNo: null, name: 'Gate kiosk' },
      });

      // With a serial number: refused, nothing added.
      const refused = await post(g.admin, '/attendance/devices', {
        kind: 'KIOSK',
        serialNo: 'KIOSK123456',
        name: 'Second',
        direction: 'IN',
      }).expect(400);
      expect(refused.body.errors).toEqual([
        { path: 'serialNo', message: 'A card kiosk has no serial number' },
      ]);
      // Nor a brand (its row keeps the column's default, unused).
      const branded = await post(g.admin, '/attendance/devices', {
        kind: 'KIOSK',
        brand: 'ZKTECO',
        name: 'Second',
        direction: 'IN',
      }).expect(400);
      expect(branded.body.errors).toEqual([
        { path: 'brand', message: 'A card kiosk has no brand' },
      ]);
      // Nor can one be given later; name, gate, direction and on/off change as for any device.
      const path = `/attendance/devices/${kiosk.id}`;
      expect((await patch(g.admin, path, { serialNo: 'KIOSK123456' }).expect(422)).body.code).toBe(
        'KIOSK_NO_SERIAL',
      );
      expect(
        (await patch(g.admin, path, { name: 'Office', direction: 'IN' }).expect(200)).body,
      ).toMatchObject({ kind: 'KIOSK', name: 'Office', direction: 'IN', serialNo: null });
      expect(
        ((await get(g.admin, '/attendance/devices').expect(200)).body as DeviceList).devices,
      ).toHaveLength(1);
      // No commands and no log file: a kiosk's punches are its taps.
      expect(
        (await post(g.admin, `/attendance/devices/${kiosk.id}/sync`).expect(409)).body.code,
      ).toBe('NO_ADMS');
      await http(h)
        .post('/attendance/device-imports/preview')
        .query({ deviceId: kiosk.id })
        .set(bearer(g.admin))
        .attach('file', Buffer.from(`101\t${DAY} 07:50:00\t1\t0\t1\t0\n`), 'attlog.dat')
        .expect(404);
      // A terminal still needs its serial number, or null for file import.
      await post(g.admin, '/attendance/devices', { name: 'Gate', direction: 'IN' }).expect(400);
      expect(
        (
          await post(g.admin, '/attendance/devices', {
            serialNo: null,
            name: 'File gate',
            direction: 'IN',
          }).expect(201)
        ).body,
      ).toMatchObject({ kind: 'TERMINAL', serialNo: null });
    });

    it('gets no commands and no OFFLINE alert (a terminal does)', async () => {
      const g = await school(h, { settings: { absentSmsEnabled: false } });
      const kiosk = await addKiosk(g.admin);
      // A new ID goes to every active device that takes commands: none here.
      const set = await http(h)
        .put('/attendance/device-people')
        .set(bearer(g.admin))
        .send({ studentId: g.a[0]!.id, deviceUserId: '555' })
        .expect(200);
      expect(set.body).toMatchObject({ queued: 0 });
      const terminal = (
        await post(g.admin, '/attendance/devices', {
          serialNo: `K${Date.now()}`,
          name: 'Gate',
          direction: 'IN',
        }).expect(201)
      ).body as DeviceView;
      expect(
        await inTenant(g.tenantId, (tx) =>
          tx.deviceCommand.count({ where: { deviceId: kiosk.id } }),
        ),
      ).toBe(0);
      // An hour later on a working day, neither has called: only the terminal is OFFLINE.
      clock.set(at('08:00:00'));
      const alerts = (await get(g.admin, '/attendance/devices/alerts').expect(200))
        .body as DeviceAlert[];
      expect(alerts.map((a) => [a.kind, a.deviceId])).toEqual([['OFFLINE', terminal.id]]);
    });
  });

  describe('alerts', () => {
    it("taps over the per-minute cap are held or dropped, as a device's: HELD and FLOOD", async () => {
      const s = await setup({ deviceMaxPunchesPerMinute: 10 });
      // 47 more staff with device IDs and cards: 52 people in all.
      const extra: string[] = [];
      for (let i = 0; i < 47; i++) {
        extra.push((await addMember(h, s.tenantId, { roles: ['TEACHER'] })).userId);
      }
      const extraCard = (i: number) => String(3510009100 + i);
      await inTenant(s.tenantId, async (tx) => {
        await tx.devicePerson.createMany({
          data: extra.map((u, i) => ({
            tenantId: s.tenantId,
            deviceUserId: String(9100 + i),
            staffUserId: u,
          })),
        });
        await tx.personCard.createMany({
          data: extra.map((u, i) => ({
            tenantId: s.tenantId,
            staffUserId: u,
            cardNo: extraCard(i),
            createdById: s.staffMember,
          })),
        });
      });
      const cards = [...CARDS, STAFF_CARD, ...extra.map((_, i) => extraCard(i))];
      const taps = (from: number, to: number) =>
        cards.slice(from, to).map((cardNo, i) => ({ id: `t${from + i}`, cardNo }));
      // 50 in one minute with a cap of 10: all stored, the last 40 held (BURST)...
      clock.set(at('07:50:00'));
      const first = await tapped(s.operator.token, s.kiosk.id, taps(0, 50));
      expect(first.taps.every((t) => t.outcome === 'IN')).toBe(true);
      // ... and from five times the cap on, dropped.
      clock.set(at('07:50:10'));
      const second = await tapped(s.operator.token, s.kiosk.id, taps(50, 52));
      expect(second.taps.map((t) => [t.outcome, t.reason])).toEqual([
        ['REFUSED', 'DROPPED'],
        ['REFUSED', 'DROPPED'],
      ]);
      const stored = await punches(s.tenantId);
      expect(stored).toHaveLength(50);
      expect(stored.filter((p) => (p.flags as string[]).includes('BURST'))).toHaveLength(40);
      const alerts = (await get(s.admin, '/attendance/devices/alerts').expect(200))
        .body as DeviceAlert[];
      expect(alerts).toEqual([
        expect.objectContaining({ kind: 'FLOOD', deviceId: s.kiosk.id, dropped: 2 }),
        expect.objectContaining({ kind: 'HELD', deviceId: s.kiosk.id, count: 40 }),
      ]);
    });
  });

  describe('who may', () => {
    let s: Setup;
    beforeAll(async () => {
      s = await setup();
    });

    it('OWNER, ADMIN and STAFF; TEACHER, ACCOUNTANT and GUARDIAN get 403; the module off is 403', async () => {
      // Each request is made only when it is awaited (supertest closes its server after each).
      const routes = (token: string) => [
        () => get(token, '/attendance/kiosks'),
        () => get(token, `/attendance/kiosk/${s.kiosk.id}/config`),
        () => post(token, `/attendance/kiosk/${s.kiosk.id}/seen`),
        () => tap(token, s.kiosk.id, [{ id: 'x', cardNo: '12' }]),
      ];
      for (const token of [(await login(s.tenantId, ['OWNER'])).token, s.admin, s.operator.token]) {
        for (const r of routes(token)) await r().expect(200);
      }
      const refused = [
        s.teacher,
        (await login(s.tenantId, ['ACCOUNTANT'])).token,
        (await login(s.tenantId, ['GUARDIAN'])).token,
      ];
      for (const token of refused) {
        for (const r of routes(token)) await r().expect(403);
        await get(token, `/attendance/kiosk/${s.kiosk.id}/photo/${'A'.repeat(43)}`).expect(403);
      }
      // A refused tap stored nothing.
      expect(await punches(s.tenantId)).toEqual([]);
      // STAFF still cannot manage devices or cards.
      await get(s.operator.token, '/attendance/devices').expect(403);
      await post(s.operator.token, '/attendance/devices', {
        kind: 'KIOSK',
        name: 'x',
        direction: 'IN',
      }).expect(403);
      await get(s.operator.token, '/attendance/cards').expect(403);

      const off = await createTenant(h); // ATTENDANCE not enabled
      const staff = await login(off.id, ['STAFF']);
      await get(staff.token, '/attendance/kiosks').expect(403);
      await tap(staff.token, s.kiosk.id, [{ id: 'x', cardNo: CARDS[0]! }]).expect(403);
    });

    it("another institute's kiosk is not found; a card only it gave out is unknown here", async () => {
      const other = await setup();
      await get(s.operator.token, `/attendance/kiosk/${other.kiosk.id}/config`).expect(404);
      await post(s.operator.token, `/attendance/kiosk/${other.kiosk.id}/seen`).expect(404);
      await tap(s.operator.token, other.kiosk.id, [{ id: 'x', cardNo: CARDS[0]! }]).expect(404);
      const kiosks = (await get(s.operator.token, '/attendance/kiosks').expect(200))
        .body as KioskView[];
      expect(kiosks.map((k) => k.id)).toEqual([s.kiosk.id]);
      await post(other.admin, '/attendance/cards', {
        studentId: other.a[0]!.id,
        cardNo: '8880001',
      }).expect(201);
      clock.set(at('07:30:00'));
      expect(await one(s, '8880001')).toEqual({
        id: 't',
        outcome: 'UNKNOWN_CARD',
        at: iso('07:30:00'),
      });
      // The same number in both institutes: each kiosk finds its own holder.
      expect((await one(s, CARDS[3]!)).person).toMatchObject({ kind: 'STUDENT', section: 'B' });
      expect(await punches(other.tenantId)).toEqual([]);
      expect((await punches(s.tenantId)).map((p) => p.deviceUserId)).toEqual(['201']);
    });
  });

  describe('the kiosks, the config and the heartbeat', () => {
    it('lists active kiosks; the config has the settings, the clock and the words', async () => {
      const s = await setup({ kioskRepeatMinutes: 7, kioskOutFrom: '13:30' });
      const off = await addKiosk(s.admin, { name: 'Old kiosk' });
      await patch(s.admin, `/attendance/devices/${off.id}`, { isActive: false }).expect(200);
      await post(s.admin, '/attendance/devices', {
        serialNo: null,
        name: 'File gate',
        direction: 'IN',
      }).expect(201);
      expect((await get(s.operator.token, '/attendance/kiosks').expect(200)).body).toEqual([
        { id: s.kiosk.id, name: 'Office kiosk', gate: null, direction: 'IN', lastSeenAt: null },
      ]);
      await get(s.operator.token, `/attendance/kiosk/${off.id}/config`).expect(404);
      clock.set(at('07:15:30'));
      const config = (
        await get(s.operator.token, `/attendance/kiosk/${s.kiosk.id}/config`).expect(200)
      ).body as KioskConfig;
      expect(config).toEqual({
        kiosk: {
          id: s.kiosk.id,
          name: 'Office kiosk',
          gate: null,
          direction: 'IN',
          lastSeenAt: null,
        },
        repeatMinutes: 7,
        outFrom: '13:30',
        cardFormat: 'DECIMAL',
        serverTime: iso('07:15:30'),
        labels: {
          class_level: { bn: 'শ্রেণি', en: 'Class' },
          section: { bn: 'শাখা', en: 'Section' },
          roll: { bn: 'রোল', en: 'Roll' },
        },
      });
    });

    it('the heartbeat marks the kiosk seen and lists the institute for the minute tick', async () => {
      const s = await setup();
      await h.redis.zrem(DEVICES_TENANTS_KEY, s.tenantId);
      clock.set(at('07:20:00'));
      expect(
        (await post(s.operator.token, `/attendance/kiosk/${s.kiosk.id}/seen`).expect(200)).body,
      ).toEqual({ serverTime: iso('07:20:00'), cardFormat: 'DECIMAL' });
      const [kiosk] = (await get(s.operator.token, '/attendance/kiosks').expect(200))
        .body as KioskView[];
      expect(kiosk!.lastSeenAt).toBe(iso('07:20:00'));
      expect(await h.redis.zscore(DEVICES_TENANTS_KEY, s.tenantId)).not.toBeNull();
      const devices = (await get(s.admin, '/attendance/devices').expect(200)).body as DeviceList;
      expect(devices.devices[0]).toMatchObject({ kind: 'KIOSK', state: 'ONLINE' });
    });
  });

  describe('taps', () => {
    it('a tap to IN: the kiosk’s card punch, processed to an arrival and an entry SMS', async () => {
      const s = await setup();
      clock.set(at('07:50:03'));
      // As a reader typed it: Bangla digits and padding are normalised.
      const answer = await one(s, '০০৩৫১০০০০১০১');
      expect(answer).toEqual({
        id: 't',
        outcome: 'IN',
        at: iso('07:50:03'),
        person: {
          kind: 'STUDENT',
          name: 'Student 1',
          nameBn: 'ছাত্র 1',
          classLevel: expect.objectContaining({ nameBn: expect.any(String) }),
          section: 'A',
          roll: 1,
          photo: null,
        },
      });
      expect(await punches(s.tenantId)).toEqual([
        {
          deviceId: s.kiosk.id,
          deviceUserId: '101',
          punchedAt: at('07:50:03'),
          receivedAt: at('07:50:03'),
          direction: 'IN',
          verifyType: 4,
          importId: null,
          flags: [],
          outcome: null,
        },
      ]);
      // The existing process-punches job (no queue of its own): an arrival and the entry SMS.
      await settled(s.tenantId);
      expect((await punches(s.tenantId))[0]!.outcome).toBe('APPLIED');
      expect((await sheet(s)).students[0]).toMatchObject({
        id: s.a[0]!.id,
        arrival: { at: iso('07:50:03'), status: 'PRESENT' },
      });
      const logs = await smsLogs(s.tenantId);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        purpose: 'ATTENDANCE_ENTRY',
        phone: s.a[0]!.phone,
        body: entrySmsText({ student: 'ছাত্র 1', at: at('07:50:03'), institute: INSTITUTE }),
        dedupeKey: `entry:${s.a[0]!.id}:${DAY}`,
      });
      await vi.waitFor(() => expect(h.sms.sentTo(s.a[0]!.phone)).toEqual([logs[0]!.body]), {
        timeout: 5_000,
      });
    });

    it('a staff member’s tap shows their roles; the kiosk was seen with it', async () => {
      const s = await setup();
      clock.set(at('07:40:00'));
      expect(await one(s, STAFF_CARD)).toMatchObject({
        outcome: 'IN',
        person: { kind: 'STAFF', name: 'Rahima', nameBn: null, roles: ['TEACHER'] },
      });
      const [kiosk] = (await get(s.operator.token, '/attendance/kiosks').expect(200))
        .body as KioskView[];
      expect(kiosk!.lastSeenAt).toBe(iso('07:40:00'));
      expect((await punches(s.tenantId)).map((p) => p.deviceUserId)).toEqual(['9001']);
    });

    it('repeat: the same person and direction within the repeat minutes, on any kiosk, is not stored', async () => {
      const s = await setup();
      const other = await addKiosk(s.admin, { name: 'Back gate kiosk' });
      clock.set(at('07:45:00'));
      expect((await one(s, CARDS[1]!)).outcome).toBe('IN');
      clock.set(at('07:48:00'));
      // On another kiosk within 5 minutes: already recorded at 07:45.
      expect(await one(s, CARDS[1]!, other.id)).toMatchObject({
        outcome: 'REPEAT',
        at: iso('07:45:00'),
        person: { kind: 'STUDENT', name: 'Student 2' },
      });
      // A double read in one request: the first is stored, the second repeats it.
      clock.set(at('07:55:00'));
      const both = await tapped(s.operator.token, s.kiosk.id, [
        { id: 'a', cardNo: CARDS[1]! },
        { id: 'b', cardNo: CARDS[1]! },
      ]);
      expect(both.taps.map((t) => [t.id, t.outcome, t.at])).toEqual([
        ['a', 'IN', iso('07:55:00')],
        ['b', 'REPEAT', iso('07:55:00')],
      ]);
      expect((await punches(s.tenantId)).map((p) => [p.deviceId, p.punchedAt])).toEqual([
        [s.kiosk.id, at('07:45:00')],
        [s.kiosk.id, at('07:55:00')],
      ]);
    });

    it('a BOTH kiosk records IN before kiosk_out_from and OUT from it on', async () => {
      const s = await setup({ kioskOutFrom: '13:30' }, { direction: 'BOTH' });
      clock.set(at('13:29:59'));
      expect((await one(s, CARDS[2]!)).outcome).toBe('IN');
      clock.set(at('13:30:00'));
      expect((await one(s, CARDS[2]!)).outcome).toBe('OUT');
      // The OUT repeats within 5 minutes as well.
      clock.set(at('13:32:00'));
      expect(await one(s, CARDS[2]!)).toMatchObject({ outcome: 'REPEAT', at: iso('13:30:00') });
      expect((await punches(s.tenantId)).map((p) => p.direction)).toEqual(['IN', 'OUT']);
    });

    it("a queued tap's direction is by the time it was made, not the time it is sent", async () => {
      const s = await setup({}, { direction: 'BOTH' });
      // kiosk_out_from 12:00 (the default); sent at 12:10, one made before it and one after.
      clock.set(at('12:10:00'));
      const res = await tapped(s.operator.token, s.kiosk.id, [
        { id: 'before', cardNo: CARDS[0]!, at: '2026-10-21T11:55:00+06:00' },
        { id: 'after', cardNo: CARDS[1]!, at: '2026-10-21T12:05:00+06:00' },
      ]);
      expect(res.taps.map((t) => [t.id, t.outcome, t.at])).toEqual([
        ['before', 'IN', iso('11:55:00')],
        ['after', 'OUT', iso('12:05:00')],
      ]);
      expect((await punches(s.tenantId)).map((p) => [p.deviceUserId, p.direction])).toEqual([
        ['101', 'IN'],
        ['102', 'OUT'],
      ]);
    });

    it('a retried tap (the same card and `at`) is one punch: the retry is a repeat, even past kiosk_out_from', async () => {
      const s = await setup({}, { direction: 'BOTH' });
      // The page sends every tap with its read time; its answer was lost, so it sends it again.
      clock.set(at('07:50:10'));
      const tapA = { id: 'a', cardNo: CARDS[0]!, at: iso('07:50:05') };
      expect((await tapped(s.operator.token, s.kiosk.id, [tapA])).taps[0]).toMatchObject({
        outcome: 'IN',
        at: iso('07:50:05'),
      });
      clock.set(at('07:51:00'));
      expect((await tapped(s.operator.token, s.kiosk.id, [tapA])).taps[0]).toMatchObject({
        outcome: 'REPEAT',
        at: iso('07:50:05'),
        person: expect.objectContaining({ name: 'Student 1' }),
      });
      // Read a second before kiosk_out_from (12:00) and retried after it: still that IN.
      clock.set(at('12:00:20'));
      const tapB = { id: 'b', cardNo: CARDS[1]!, at: iso('11:59:59') };
      expect((await tapped(s.operator.token, s.kiosk.id, [tapB])).taps[0]).toMatchObject({
        outcome: 'IN',
        at: iso('11:59:59'),
      });
      clock.set(at('12:01:30'));
      expect((await tapped(s.operator.token, s.kiosk.id, [tapB])).taps[0]).toMatchObject({
        outcome: 'REPEAT',
        at: iso('11:59:59'),
      });
      expect(
        (await punches(s.tenantId)).map((p) => [p.deviceUserId, p.direction, p.punchedAt]),
      ).toEqual([
        ['101', 'IN', at('07:50:05')],
        ['102', 'IN', at('11:59:59')],
      ]);
    });

    it('unknown, not active (student and staff), no device ID, not a number: nothing stored', async () => {
      const s = await setup();
      await inTenant(s.tenantId, async (tx) => {
        await tx.student.update({ where: { id: s.a[0]!.id }, data: { status: 'INACTIVE' } });
        await tx.membership.updateMany({
          where: { userId: s.staffMember },
          data: { status: 'DISABLED' },
        });
      });
      await http(h)
        .put('/attendance/device-people')
        .set(bearer(s.admin))
        .send({ studentId: s.a[1]!.id, deviceUserId: null })
        .expect(200);
      clock.set(at('07:50:00'));
      const res = await tapped(s.operator.token, s.kiosk.id, [
        { id: 'unknown', cardNo: '999999' },
        { id: 'inactive', cardNo: CARDS[0]! },
        { id: 'staff', cardNo: STAFF_CARD },
        { id: 'noId', cardNo: CARDS[1]! },
        { id: 'format', cardNo: '078,22016' },
        { id: 'ok', cardNo: CARDS[2]! },
      ]);
      expect(res.serverTime).toBe(iso('07:50:00'));
      expect(res.taps).toEqual([
        { id: 'unknown', outcome: 'UNKNOWN_CARD', at: iso('07:50:00') },
        {
          id: 'inactive',
          outcome: 'NOT_ACTIVE',
          at: iso('07:50:00'),
          person: expect.objectContaining({ kind: 'STUDENT', name: 'Student 1', photo: null }),
        },
        {
          id: 'staff',
          outcome: 'NOT_ACTIVE',
          at: iso('07:50:00'),
          person: { kind: 'STAFF', name: 'Rahima', nameBn: null, roles: [] },
        },
        {
          id: 'noId',
          outcome: 'REFUSED',
          reason: 'NO_DEVICE_ID',
          at: iso('07:50:00'),
          person: expect.objectContaining({ name: 'Student 2' }),
        },
        { id: 'format', outcome: 'REFUSED', reason: 'CARD_FORMAT', at: iso('07:50:00') },
        expect.objectContaining({ id: 'ok', outcome: 'IN' }),
      ]);
      expect((await punches(s.tenantId)).map((p) => p.deviceUserId)).toEqual(['103']);
    });

    it('a HEX institute: the stored decimal with format DECIMAL and the hex as read find the same card', async () => {
      const s = await setup({ kioskCardFormat: 'HEX' });
      // The cards were added as a hex reader types them: stored in decimal.
      const stored = BigInt(`0x${CARDS[0]}`).toString(10);
      const card = await inTenant(s.tenantId, (tx) =>
        tx.personCard.findFirstOrThrow({ where: { studentId: s.a[0]!.id, endedAt: null } }),
      );
      expect(card.cardNo).toBe(stored);
      clock.set(at('07:50:00'));
      // The page sends the number it stored, saying it is decimal: the right holder.
      const [page] = (
        await tapped(s.operator.token, s.kiosk.id, [
          { id: 'page', cardNo: stored, format: 'DECIMAL' },
        ])
      ).taps;
      expect(page).toMatchObject({
        outcome: 'IN',
        person: { kind: 'STUDENT', name: 'Student 1' },
      });
      clock.set(at('07:51:00'));
      // The raw read without a format is read as the institute's (HEX): the same holder.
      const [raw] = (await tapped(s.operator.token, s.kiosk.id, [{ id: 'raw', cardNo: CARDS[0]! }]))
        .taps;
      expect(raw).toMatchObject({
        outcome: 'REPEAT',
        at: iso('07:50:00'),
        person: { kind: 'STUDENT', name: 'Student 1' },
      });
      // The decimal without its format would be read as hex: another number, nobody's.
      expect((await one(s, stored)).outcome).toBe('UNKNOWN_CARD');
      // A format of the tap's own outside the two is refused whole.
      await tap(s.operator.token, s.kiosk.id, [
        { id: 'bad', cardNo: stored, format: 'OCTAL' as 'HEX' },
      ]).expect(400);
      expect((await punches(s.tenantId)).map((p) => p.deviceUserId)).toEqual(['101']);
      // The heartbeat says the format, so a page left open reads with the institute's of now.
      expect(
        (await post(s.operator.token, `/attendance/kiosk/${s.kiosk.id}/seen`).expect(200)).body,
      ).toMatchObject({ cardFormat: 'HEX' });
    });

    it('a queued tap 15 minutes late is stored and makes an arrival, but sends no entry SMS', async () => {
      const s = await setup();
      clock.set(at('08:05:00'));
      const res = await tapped(s.operator.token, s.kiosk.id, [
        { id: 'q1', cardNo: CARDS[0]!, at: '2026-10-21T07:50:00.400+06:00' },
        // Live: within the real-time window, so its entry SMS goes.
        { id: 'live', cardNo: CARDS[1]! },
      ]);
      expect(res.taps.map((t) => [t.id, t.outcome, t.at])).toEqual([
        ['q1', 'IN', iso('07:50:00')],
        ['live', 'IN', iso('08:05:00')],
      ]);
      await settled(s.tenantId);
      const students = (await sheet(s)).students;
      expect(students[0]).toMatchObject({ arrival: { at: iso('07:50:00'), status: 'PRESENT' } });
      expect(students[1]).toMatchObject({ arrival: { at: iso('08:05:00'), status: 'PRESENT' } });
      // `sendsSms`: received more than 10 minutes after it was made, so no entry SMS for it.
      expect((await punches(s.tenantId)).map((p) => [p.deviceUserId, p.receivedAt])).toEqual([
        ['101', at('08:05:00')],
        ['102', at('08:05:00')],
      ]);
      expect((await smsLogs(s.tenantId)).map((l) => l.relatedId)).toEqual([s.a[1]!.id]);
    });

    it('`at` up to 12 hours back, or a minute ahead as now: other taps are refused one by one', async () => {
      const s = await setup();
      clock.set(at('10:00:00'));
      const res = await tapped(s.operator.token, s.kiosk.id, [
        { id: 'future', cardNo: CARDS[3]!, at: '2026-10-21T10:01:01+06:00' },
        { id: 'old', cardNo: CARDS[1]!, at: '2026-10-20T21:59:59+06:00' },
        { id: 'edge', cardNo: CARDS[2]!, at: '2026-10-20T22:00:00+06:00' },
        // A browser clock a little fast: taken as the server's now.
        { id: 'ahead', cardNo: CARDS[0]!, at: '2026-10-21T10:00:59+06:00' },
      ]);
      expect(res.taps).toEqual([
        { id: 'future', outcome: 'REFUSED', reason: 'FUTURE', at: iso('10:01:01') },
        {
          id: 'old',
          outcome: 'REFUSED',
          reason: 'TOO_OLD',
          at: dhaka('2026-10-20', '21:59:59').toISOString(),
        },
        expect.objectContaining({
          id: 'edge',
          outcome: 'IN',
          at: dhaka('2026-10-20', '22:00:00').toISOString(),
        }),
        expect.objectContaining({ id: 'ahead', outcome: 'IN', at: iso('10:00:00') }),
      ]);
      expect((await punches(s.tenantId)).map((p) => [p.deviceUserId, p.punchedAt])).toEqual([
        ['103', dhaka('2026-10-20', '22:00:00')],
        ['101', at('10:00:00')],
      ]);
      // A malformed request is refused whole.
      await tap(s.operator.token, s.kiosk.id, []).expect(400);
      await tap(s.operator.token, s.kiosk.id, [{ id: 'x', cardNo: '1', at: 'now' }]).expect(400);
      await tap(
        s.operator.token,
        s.kiosk.id,
        Array.from({ length: 51 }, (_, i) => ({ id: `t${i}`, cardNo: '123' })),
      ).expect(400);
    });
  });

  describe('the photo ticket', () => {
    it('a tapped student’s photo for 120 seconds, for that user, institute and kiosk only', async () => {
      const s = await setup();
      const png = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 20, g: 120, b: 60 } },
      })
        .png()
        .toBuffer();
      await http(h)
        .put(`/students/${s.a[0]!.id}/photo`)
        .set(bearer(s.admin))
        .attach('file', png, 'p.png')
        .expect(200);
      clock.set(at('07:50:00'));
      const answer = await one(s, CARDS[0]!);
      const ticket = answer.person?.kind === 'STUDENT' ? answer.person.photo : null;
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const photo = (token: string, kioskId = s.kiosk.id, t = ticket!) =>
        get(token, `/attendance/kiosk/${kioskId}/photo/${t}`);
      const res = await photo(s.operator.token).expect(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, no-cache');
      // STAFF cannot read the student's photo itself.
      await get(s.operator.token, `/students/${s.a[0]!.id}/photo`).expect(403);
      // Another user here, another kiosk here, another institute's user: not found.
      await photo(s.admin).expect(404);
      const other = await addKiosk(s.admin, { name: 'Back' });
      await photo(s.operator.token, other.id).expect(404);
      const elsewhere = await setup();
      await photo(elsewhere.operator.token).expect(404);
      await photo(elsewhere.operator.token, elsewhere.kiosk.id).expect(404);
      // Not a ticket, or one that never was.
      await photo(s.operator.token, s.kiosk.id, 'x').expect(404);
      await photo(s.operator.token, s.kiosk.id, 'A'.repeat(43)).expect(404);
      // A student without a photo gets none; a repeat shows the photo again.
      expect((await one(s, CARDS[1]!)).person).toMatchObject({ photo: null });
      clock.set(at('07:51:00'));
      const repeat = await one(s, CARDS[0]!);
      expect(repeat.outcome).toBe('REPEAT');
      expect(repeat.person).toMatchObject({ photo: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
      // Expired (its 120 seconds are Redis's): not found.
      expect(await h.redis.ttl(`kiosk:photo:${ticket}`)).toBeGreaterThan(110);
      await h.redis.pexpire(`kiosk:photo:${ticket}`, 1);
      await new Promise((r) => setTimeout(r, 20));
      await photo(s.operator.token).expect(404);
    });
  });

  describe('limits', () => {
    it(`${KIOSK_TAPS_PER_MIN} requests a minute per kiosk: then 429 with Retry-After`, async () => {
      const s = await setup();
      const other = await addKiosk(s.admin, { name: 'Back' });
      // The kiosk's counter as if it had answered its minute's share already.
      await h.redis.set(
        `rl:kiosk-taps:${s.tenantId}:${s.kiosk.id}`,
        String(KIOSK_TAPS_PER_MIN),
        'EX',
        60,
      );
      const res = await tap(s.operator.token, s.kiosk.id, [{ id: 'x', cardNo: CARDS[0]! }]).expect(
        429,
      );
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(await punches(s.tenantId)).toEqual([]);
      // Another kiosk has its own share.
      expect((await one(s, CARDS[0]!, other.id)).outcome).toBe('IN');
    });

    it('the kiosk id in upper case is the same kiosk: the same pause and minute budget', async () => {
      const s = await setup();
      const upper = s.kiosk.id.toUpperCase();
      const unknown = [{ id: 'x', cardNo: '9999999' }];
      const pauseKey = `rl:kiosk-pause:${s.tenantId}:${s.kiosk.id}`;
      const tapsKey = `rl:kiosk-taps:${s.tenantId}:${s.kiosk.id}`;
      // Paused (as too many unknown cards leave it): refused under any spelling of its id.
      await h.redis.set(pauseKey, '1', 'EX', KIOSK_PAUSE_SEC);
      const paused = await tap(s.operator.token, upper, unknown).expect(429);
      expect(paused.body.code).toBe('KIOSK_SLOW_DOWN');
      await h.redis.del(pauseKey);
      // Its minute's share spent: the same.
      await h.redis.set(tapsKey, String(KIOSK_TAPS_PER_MIN), 'EX', 60);
      await tap(s.operator.token, upper, unknown).expect(429);
      await h.redis.del(tapsKey);
      // A tap through the upper-case id spends the kiosk's own budgets; no key has that spelling.
      expect((await tapped(s.operator.token, upper, unknown)).taps[0]!.outcome).toBe(
        'UNKNOWN_CARD',
      );
      expect(await h.redis.get(tapsKey)).toBe('1');
      expect(await h.redis.get(`rl:kiosk-unknown:${s.tenantId}:${s.kiosk.id}`)).toBe('1');
      expect(await h.redis.keys(`*${upper}*`)).toEqual([]);
      // The other routes take it too.
      expect(
        (
          (await get(s.operator.token, `/attendance/kiosk/${upper}/config`).expect(200))
            .body as KioskConfig
        ).kiosk.id,
      ).toBe(s.kiosk.id);
      await post(s.operator.token, `/attendance/kiosk/${upper}/seen`).expect(200);
    });

    /** `n` unknown numbers from `from` on, as one request's taps. */
    const guesses = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `g${i}`, cardNo: String(900000 + from + i) }));
    const pauseOf = (s: Setup, kioskId = s.kiosk.id) => `rl:kiosk-pause:${s.tenantId}:${kioskId}`;
    const userPauseOf = (s: Setup, userId = s.operator.userId) =>
      `rl:kiosk-pause-user:${s.tenantId}:${userId}`;

    it(`${KIOSK_UNKNOWN_LIMIT} unknown cards in 10 minutes pause that kiosk (429 KIOSK_SLOW_DOWN)`, async () => {
      const s = await setup();
      const other = await addKiosk(s.admin, { name: 'Back' });
      const second = await login(s.tenantId, ['STAFF']);
      clock.set(at('07:50:00'));
      // 29 unknown: still answered.
      const first = await tapped(s.operator.token, s.kiosk.id, guesses(29, 0));
      expect(new Set(first.taps.map((t) => t.outcome))).toEqual(new Set(['UNKNOWN_CARD']));
      // The 30th is answered too; then the kiosk pauses, known cards included.
      expect((await one(s, '900029')).outcome).toBe('UNKNOWN_CARD');
      const paused = await tap(s.operator.token, s.kiosk.id, [
        { id: 'k', cardNo: CARDS[0]! },
      ]).expect(429);
      expect(paused.body.code).toBe('KIOSK_SLOW_DOWN');
      const wait = Number(paused.headers['retry-after']);
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(KIOSK_PAUSE_SEC);
      // Another kiosk is not paused, but this operator is (the same 30 across the institute's
      // kiosks): another operator taps there.
      await tap(s.operator.token, other.id, [{ id: 'k', cardNo: CARDS[0]! }]).expect(429);
      expect(
        (await tapped(second.token, other.id, [{ id: 'k', cardNo: CARDS[0]! }])).taps[0]!.outcome,
      ).toBe('IN');
      // Once the pauses are over (Redis's clock), known cards go through; while the 10 minutes
      // still hold 30 unknown cards, a request with an unknown one is refused whole and pauses
      // the kiosk again.
      await h.redis.del(pauseOf(s), userPauseOf(s));
      expect((await one(s, CARDS[1]!)).outcome).toBe('IN');
      const again = await tap(s.operator.token, s.kiosk.id, [
        { id: 'k', cardNo: CARDS[2]! },
        { id: 'u', cardNo: '900100' },
      ]).expect(429);
      expect(again.body.code).toBe('KIOSK_SLOW_DOWN');
      expect(Number(again.headers['retry-after'])).toBe(KIOSK_PAUSE_SEC);
      await tap(s.operator.token, s.kiosk.id, [{ id: 'k', cardNo: CARDS[2]! }]).expect(429);
      // Both at 07:50:00, so sorted by person; CARDS[2]'s tap was never stored.
      expect((await punches(s.tenantId)).map((p) => p.deviceUserId).sort()).toEqual(['101', '102']);
    });

    it('a request with more unknown cards than the window has room for is refused whole', async () => {
      const s = await setup();
      clock.set(at('07:50:00'));
      // 50 guesses at once: none answered, the window spent, the kiosk paused.
      const refused = await tap(s.operator.token, s.kiosk.id, guesses(50, 0)).expect(429);
      expect(refused.body).toMatchObject({ code: 'KIOSK_SLOW_DOWN' });
      expect(refused.body.taps).toBeUndefined();
      expect(await h.redis.get(`rl:kiosk-unknown:${s.tenantId}:${s.kiosk.id}`)).toBe(
        String(KIOSK_UNKNOWN_LIMIT),
      );
      expect(await h.redis.ttl(pauseOf(s))).toBeGreaterThan(0);
      // With a known card among them: that one is not stored either, and nobody is named.
      await h.redis.del(pauseOf(s), userPauseOf(s));
      const mixed = await tap(s.operator.token, s.kiosk.id, [
        { id: 'k', cardNo: CARDS[0]! },
        ...guesses(KIOSK_UNKNOWN_LIMIT + 1, 100),
      ]).expect(429);
      expect(JSON.stringify(mixed.body)).not.toContain('Student');
      expect(await punches(s.tenantId)).toEqual([]);
    });

    it(`requests at the same time never answer more than ${KIOSK_UNKNOWN_LIMIT} unknown cards`, async () => {
      const s = await setup();
      clock.set(at('07:50:00'));
      // Three requests of 20 at once: the first answered whole, the other two refused whole.
      const results = await Promise.all(
        [0, 100, 200].map((from) =>
          tap(s.operator.token, s.kiosk.id, guesses(20, from)).then((r) => r),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 429, 429]);
      const answered = results.flatMap((r) =>
        r.status === 200 ? (r.body as KioskTapsResult).taps : [],
      );
      expect(answered.filter((t) => t.outcome === 'UNKNOWN_CARD')).toHaveLength(20);
      // The refused one spent the rest of the window.
      expect(await h.redis.get(`rl:kiosk-unknown:${s.tenantId}:${s.kiosk.id}`)).toBe(
        String(KIOSK_UNKNOWN_LIMIT),
      );
    });

    it('a refused request spends the rest of its window: then only known cards pass', async () => {
      const s = await setup();
      const back = (await addKiosk(s.admin, { name: 'Back' })).id;
      const other = await login(s.tenantId, ['STAFF']);
      const kioskWindow = `rl:kiosk-unknown:${s.tenantId}:${s.kiosk.id}`;
      const userWindow = `rl:kiosk-unknown-user:${s.tenantId}:${s.operator.userId}`;
      clock.set(at('07:50:00'));
      // 31 guesses in a fresh window: refused whole. Learning that all 31 are nobody's spends
      // both windows (the kiosk's and the operator's) to the limit for their 10 minutes.
      await tap(s.operator.token, s.kiosk.id, guesses(KIOSK_UNKNOWN_LIMIT + 1, 0)).expect(429);
      for (const key of [kioskWindow, userWindow]) {
        expect(await h.redis.get(key)).toBe(String(KIOSK_UNKNOWN_LIMIT));
        expect(await h.redis.ttl(key)).toBeGreaterThan(KIOSK_UNKNOWN_WINDOW_SEC - 30);
        expect(await h.redis.ttl(key)).toBeLessThanOrEqual(KIOSK_UNKNOWN_WINDOW_SEC);
      }
      // The pauses over (their 2 minutes are Redis's: their keys gone), the windows still on.
      await h.redis.del(pauseOf(s), userPauseOf(s));
      // The kiosk's window: another operator's one unknown card there is refused, a known card
      // passes once that pause is over too.
      await tap(other.token, s.kiosk.id, guesses(1, 100)).expect(429);
      await h.redis.del(pauseOf(s));
      expect(
        (await tapped(other.token, s.kiosk.id, [{ id: 'k', cardNo: CARDS[0]! }])).taps[0]!.outcome,
      ).toBe('IN');
      // The operator's window: on another kiosk, their one unknown card is refused; a known card
      // passes once that pause is over.
      await tap(s.operator.token, back, guesses(1, 200)).expect(429);
      await h.redis.del(userPauseOf(s));
      expect(
        (await tapped(s.operator.token, back, [{ id: 'k', cardNo: CARDS[1]! }])).taps[0]!.outcome,
      ).toBe('IN');
      // The windows over (their keys gone): one unknown card is answered again, on each.
      await h.redis.del(kioskWindow, userWindow);
      expect((await tapped(other.token, s.kiosk.id, guesses(1, 300))).taps[0]!.outcome).toBe(
        'UNKNOWN_CARD',
      );
      expect((await tapped(s.operator.token, back, guesses(1, 400))).taps[0]!.outcome).toBe(
        'UNKNOWN_CARD',
      );
      // A window already running keeps its end when it is spent.
      await h.redis.expire(kioskWindow, 100);
      await tap(other.token, s.kiosk.id, guesses(KIOSK_UNKNOWN_LIMIT, 500)).expect(429);
      expect(await h.redis.get(kioskWindow)).toBe(String(KIOSK_UNKNOWN_LIMIT));
      expect(await h.redis.ttl(kioskWindow)).toBeLessThanOrEqual(100);
      expect(await h.redis.ttl(kioskWindow)).toBeGreaterThan(0);
    });

    it('one operator has the same 30 across every kiosk of the institute, even at once', async () => {
      const s = await setup();
      const a = s.kiosk.id;
      const b = (await addKiosk(s.admin, { name: 'Back' })).id;
      const second = await login(s.tenantId, ['STAFF']);
      clock.set(at('07:50:00'));
      // Six requests of 12 at once, three on each kiosk: two answered (24), four refused whole.
      const results = await Promise.all(
        [a, b, a, b, a, b].map((k, i) =>
          tap(s.operator.token, k, guesses(12, i * 100)).then((r) => r),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(2);
      expect(results.filter((r) => r.status === 429)).toHaveLength(4);
      expect(results.every((r) => r.status === 200 || r.body.code === 'KIOSK_SLOW_DOWN')).toBe(
        true,
      );
      // The operator is paused on every kiosk, a third one included; another operator is not.
      // (Which of a and b answered depends on the race, so the check uses a kiosk neither used.)
      const c = (await addKiosk(s.admin, { name: 'Side' })).id;
      expect(await h.redis.ttl(userPauseOf(s))).toBeGreaterThan(0);
      for (const k of [a, b, c]) {
        await tap(s.operator.token, k, [{ id: 'k', cardNo: CARDS[0]! }]).expect(429);
      }
      expect(
        (await tapped(second.token, c, [{ id: 'k', cardNo: CARDS[0]! }])).taps[0]!.outcome,
      ).toBe('IN');
    });

    it('a request waiting for the kiosk sees a pause set meanwhile', async () => {
      const s = await setup();
      clock.set(at('07:50:00'));
      // Hold the kiosk's row (as a request storing taps does) until the request waits for it.
      let release!: () => void;
      const kept = new Promise<void>((resolve) => (release = resolve));
      let taken!: () => void;
      const lockTaken = new Promise<void>((resolve) => (taken = resolve));
      const holder = withTenant(
        h.prisma,
        s.tenantId,
        async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM attendance_devices WHERE id = ${s.kiosk.id}::uuid FOR NO KEY UPDATE`;
          taken();
          await kept;
        },
        { timeout: 30_000 },
      );
      await lockTaken;
      const failsafe = setTimeout(release, 15_000);
      const waiting = tap(s.operator.token, s.kiosk.id, [{ id: 'k', cardNo: CARDS[0]! }]).then(
        (r) => r,
      );
      await vi.waitFor(
        async () => {
          const [r] = await h.prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype = 'transactionid'`;
          if (r!.n < 1) throw new Error('the request does not wait yet');
        },
        { timeout: 10_000, interval: 50 },
      );
      // Meanwhile another request paused the kiosk.
      await h.redis.set(pauseOf(s), '1', 'EX', KIOSK_PAUSE_SEC);
      clearTimeout(failsafe);
      release();
      await holder;
      const res = await waiting;
      expect([res.status, res.body.code]).toEqual([429, 'KIOSK_SLOW_DOWN']);
      expect(await punches(s.tenantId)).toEqual([]);
    });
  });

  describe('the cutoff with a kiosk (P2-9.14)', () => {
    it('a student with a device ID and an active card can punch while an active kiosk exists', async () => {
      const s = await setup({ deviceAutoMark: true });
      clock.set(at('08:30:00'));
      expect(await deviceToday(s)).toMatchObject({ enrolled: 3, notOnDevice: 0 });
      // Without a card the student cannot punch here (no terminal has them).
      const card = await inTenant(s.tenantId, (tx) =>
        tx.personCard.findFirstOrThrow({ where: { studentId: s.a[2]!.id } }),
      );
      await post(s.admin, `/attendance/cards/${card.id}/end`, {
        reason: 'LOST',
        updatedAt: card.updatedAt.toISOString(),
      }).expect(200);
      expect(await deviceToday(s)).toMatchObject({ notOnDevice: 1 });
      // With the kiosk switched off, a card is no way to punch: nobody can.
      await patch(s.admin, `/attendance/devices/${s.kiosk.id}`, { isActive: false }).expect(200);
      expect(await deviceToday(s)).toMatchObject({ notOnDevice: 3 });
      await patch(s.admin, `/attendance/devices/${s.kiosk.id}`, { isActive: true }).expect(200);
      await post(s.admin, '/attendance/cards', {
        studentId: s.a[2]!.id,
        cardNo: '3510000199',
      }).expect(201);
      expect(await deviceToday(s)).toMatchObject({ notOnDevice: 0 });

      // Everyone in A taps in; at the cutoff, with the kiosk's heartbeat, the register is written.
      clock.set(at('07:50:00'));
      for (const cardNo of [CARDS[0]!, CARDS[1]!, '3510000199']) await one(s, cardNo);
      await settled(s.tenantId);
      clock.set(at('09:00:00'));
      await post(s.operator.token, `/attendance/kiosk/${s.kiosk.id}/seen`).expect(200);
      await processor.tick(s.tenantId);
      const register = await inTenant(s.tenantId, (tx) =>
        tx.attendanceSession.findFirst({
          where: { sectionId: s.sectionA, date: dateToDb(DAY), periodNo: 0 },
          select: { source: true, records: { select: { status: true } } },
        }),
      );
      expect(register).toMatchObject({ source: 'DEVICE' });
      expect(register!.records.map((r) => r.status)).toEqual(['PRESENT', 'PRESENT', 'PRESENT']);
      expect(await deviceToday(s)).toMatchObject({ state: 'CLOSED' });
    });
  });
});
