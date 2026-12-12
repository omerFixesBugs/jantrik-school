import { dateFromDb, type DeviceLogImportView, type DeviceLogPreview } from '@jantrik/shared';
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
import { dhaka, punchFixtures } from './support/punches.js';
import { school, type School } from './support/school.js';

// The device log import (docs/devices.md → Importing a log file, Tier C): a file-import device,
// the preview (nothing stored), the confirm (import_store_punches, idempotent), the processing
// (past registers and staff days, manual wins, no SMS), roles, module gating, other institutes.
// 2026-10-21 is a Wednesday; school() has no off days; "school starts at" 08:00, 10 minutes'
// grace; staff office 08:00–16:00.

const DAY = '2026-10-21';
const YESTERDAY = '2026-10-20';
const BEFORE = '2026-10-19';

const attlog = (lines: [string, string][]) =>
  lines.map(([id, time]) => `${id.padStart(9, ' ')}\t${time}\t0\t1\t0\t0`).join('\r\n');

describe('device log import', () => {
  const clock = new FakeClock(dhaka(DAY, '10:00:00'));
  let h: Harness;
  const f = punchFixtures(
    () => h,
    () => {
      throw new Error('no receiver here');
    },
    clock,
  );

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => clock.set(dhaka(DAY, '10:00:00')));

  const get = (token: string, path: string) => http(h).get(path).set(bearer(token));
  const upload = (
    token: string,
    path: string,
    query: Record<string, string>,
    body: string,
    name = 'attlog.dat',
  ) => http(h).post(path).query(query).set(bearer(token)).attach('file', Buffer.from(body), name);
  const preview = (token: string, deviceId: string, body: string, name?: string, q = {}) =>
    upload(token, '/attendance/device-imports/preview', { deviceId, ...q }, body, name);
  const confirm = (token: string, deviceId: string, body: string, name?: string, q = {}) =>
    upload(token, '/attendance/device-imports', { deviceId, ...q }, body, name);

  /** Wait until the devices worker has processed every punch of the institute. */
  const processed = (tenantId: string) =>
    vi.waitFor(
      async () => {
        const left = await f.inTenant(tenantId, (tx) =>
          tx.devicePunch.count({ where: { processedAt: null } }),
        );
        if (left > 0) throw new Error('punches not processed yet');
      },
      { timeout: 15_000, interval: 100 },
    );

  /** A school with auto-mark on, a file-import device, IDs 101–103 (A), 201 (B), 9001 (staff). */
  const fixture = async (): Promise<School & { deviceId: string; staffId: string }> => {
    const s = await school(h);
    await f.putSettings(s.admin, { deviceAutoMark: true });
    const device = (
      await http(h)
        .post('/attendance/devices')
        .set(bearer(s.admin))
        .send({ serialNo: null, name: 'Office (no ADMS)', direction: 'BOTH' })
        .expect(201)
    ).body as { id: string; serialNo: string | null; state: string };
    expect(device).toMatchObject({ serialNo: null, state: 'NEVER_CONNECTED' });
    const staffId = await f.staff(s.tenantId, ['TEACHER'], true);
    await f.map(s.tenantId, [
      { deviceUserId: '101', studentId: s.a[0]!.id },
      { deviceUserId: '102', studentId: s.a[1]!.id },
      { deviceUserId: '103', studentId: s.a[2]!.id },
      { deviceUserId: '201', studentId: s.b[0]!.id },
      { deviceUserId: '9001', staffUserId: staffId },
    ]);
    return { ...s, deviceId: device.id, staffId };
  };

  const FILE = [
    attlog([
      ['101', `${YESTERDAY} 07:50:00`],
      ['102', `${YESTERDAY} 08:30:00`],
      ['101', `${YESTERDAY} 07:50:00`],
      ['999', `${YESTERDAY} 08:00:00`],
      ['9001', `${YESTERDAY} 07:55:00`],
      ['9001', `${YESTERDAY} 16:05:00`],
      ['101', '2026-09-01 08:00:00'],
      ['101', `${DAY} 10:30:00`],
    ]),
    'not a punch',
  ].join('\r\n');

  it('a file-import device gets no commands and no OFFLINE alert', async () => {
    const s = await fixture();
    await http(h)
      .post(`/attendance/devices/${s.deviceId}/sync`)
      .set(bearer(s.admin))
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('NO_ADMS'));
    expect((await get(s.admin, '/attendance/devices/alerts').expect(200)).body).toEqual([]);
    const commands = await f.inTenant(s.tenantId, (tx) => tx.deviceCommand.count());
    expect(commands).toBe(0);
  });

  it('previews every row’s group, stores nothing, then stores the new punches once', async () => {
    const s = await fixture();
    const p = (await preview(s.admin, s.deviceId, FILE).expect(200)).body as DeviceLogPreview;
    expect(p).toMatchObject({
      format: 'ATTLOG',
      fileName: 'attlog.dat',
      rows: 9,
      firstDate: YESTERDAY,
      lastDate: YESTERDAY,
      windowFrom: '2026-09-20',
    });
    expect(p.totals).toEqual({
      NEW: 4,
      UNKNOWN_ID: 1,
      DUPLICATE_STORED: 0,
      DUPLICATE_FILE: 1,
      FUTURE: 1,
      OUTSIDE_WINDOW: 1,
      INVALID: 1,
    });
    expect(p.samples.NEW[0]).toMatchObject({
      line: 1,
      id: '101',
      time: `${YESTERDAY} 07:50:00`,
      person: { kind: 'STUDENT' },
    });
    expect(p.samples.UNKNOWN_ID).toEqual([
      { line: 4, id: '999', time: `${YESTERDAY} 08:00:00`, person: null },
    ]);
    expect(await f.inTenant(s.tenantId, (tx) => tx.devicePunch.count())).toBe(0);
    expect(await f.inTenant(s.tenantId, (tx) => tx.deviceLogImport.count())).toBe(0);

    const done = (await confirm(s.admin, s.deviceId, FILE).expect(201)).body as DeviceLogImportView;
    expect(done).toMatchObject({
      device: { id: s.deviceId, name: 'Office (no ADMS)' },
      fileName: 'attlog.dat',
      rowsTotal: 9,
      stored: 4,
      duplicates: 0,
      skipped: 5,
      firstDate: YESTERDAY,
      lastDate: YESTERDAY,
    });
    const punches = await f.inTenant(s.tenantId, (tx) =>
      tx.devicePunch.findMany({ select: { importId: true, receivedAt: true } }),
    );
    expect(punches.length).toBe(4);
    expect(punches.every((p) => p.importId === done.id)).toBe(true);
    const audit = await f.audits(s.tenantId, 'device_log_import', done.id);
    expect(audit).toMatchObject([{ action: 'CREATE', newValues: { stored: 4, skipped: 5 } }]);

    // The same file again, a minute later (two batches of one instant have no order but their
    // random ids): everything is already stored.
    clock.set(dhaka(DAY, '10:01:00'));
    const again = (await confirm(s.admin, s.deviceId, FILE).expect(201))
      .body as DeviceLogImportView;
    expect(again).toMatchObject({ stored: 0, duplicates: 4, skipped: 5 });
    expect(await f.inTenant(s.tenantId, (tx) => tx.devicePunch.count())).toBe(4);
    const p2 = (await preview(s.admin, s.deviceId, FILE).expect(200)).body as DeviceLogPreview;
    expect(p2.totals).toMatchObject({ NEW: 0, DUPLICATE_STORED: 4 });

    const list = (await get(s.admin, '/attendance/device-imports').expect(200))
      .body as DeviceLogImportView[];
    expect(list.map((i) => i.id)).toEqual([again.id, done.id]);
  });

  it('makes the past day’s register and staff day from the punches, with no SMS', async () => {
    const s = await fixture();
    await confirm(s.admin, s.deviceId, FILE).expect(201);
    await processed(s.tenantId);
    await vi.waitFor(
      async () => {
        const reg = await f.inTenant(s.tenantId, (tx) =>
          tx.attendanceSession.findFirst({
            where: { sectionId: s.sectionA, periodNo: 0 },
            select: {
              source: true,
              date: true,
              records: { select: { studentId: true, status: true, source: true } },
            },
          }),
        );
        if (!reg) throw new Error('no register yet');
        expect(dateFromDb(reg.date)).toBe(YESTERDAY);
        expect(reg.source).toBe('DEVICE');
        const status = (id: string) => reg.records.find((r) => r.studentId === id)?.status;
        expect([status(s.a[0]!.id), status(s.a[1]!.id), status(s.a[2]!.id)]).toEqual([
          'PRESENT',
          'LATE',
          'ABSENT',
        ]);
      },
      { timeout: 10_000, interval: 100 },
    );
    // Section B: nobody of it punched in the file, so no register is made for it.
    expect(
      await f.inTenant(s.tenantId, (tx) =>
        tx.attendanceSession.count({ where: { sectionId: s.sectionB } }),
      ),
    ).toBe(0);
    const day = (await f.staffDays(s.tenantId)).find((d) => d.userId === s.staffId);
    expect(day).toMatchObject({ status: 'PRESENT', source: 'DEVICE', lateMinutes: 0 });
    expect(dateFromDb(day!.date)).toBe(YESTERDAY);
    expect(day!.inAt?.toISOString()).toBe(dhaka(YESTERDAY, '07:55:00').toISOString());
    // No absent SMS for a past day, no entry SMS for an imported punch.
    expect(await f.smsLogs(s.tenantId)).toEqual([]);
    const outcomes = await f.inTenant(s.tenantId, (tx) =>
      tx.devicePunch.findMany({ select: { outcome: true } }),
    );
    expect(outcomes.every((o) => o.outcome === 'APPLIED')).toBe(true);
  });

  it('never changes a register record or a staff day set by hand', async () => {
    const s = await fixture();
    const session = await f.deviceRegister(s, BEFORE, [
      { status: 'ABSENT' },
      { status: 'ABSENT', source: 'MANUAL' },
      { status: 'PRESENT' },
    ]);
    await http(h)
      .put(`/staff-attendance/${s.staffId}/${BEFORE}`)
      .set(bearer(s.admin))
      .send({ status: 'ABSENT', reason: 'Told the office', baseVersion: 0 })
      .expect(200);
    await confirm(
      s.admin,
      s.deviceId,
      attlog([
        ['101', `${BEFORE} 07:58:00`],
        ['102', `${BEFORE} 07:59:00`],
        ['9001', `${BEFORE} 07:50:00`],
      ]),
    ).expect(201);
    await processed(s.tenantId);
    await vi.waitFor(async () =>
      expect(await f.statusOf(s.tenantId, session, s.a[0]!.id)).toBe('PRESENT'),
    );
    expect(await f.statusOf(s.tenantId, session, s.a[1]!.id)).toBe('ABSENT');
    const day = (await f.staffDays(s.tenantId)).find(
      (d) => d.userId === s.staffId && dateFromDb(d.date) === BEFORE,
    );
    expect(day).toMatchObject({ status: 'ABSENT', source: 'MANUAL' });
    expect(await f.smsLogs(s.tenantId)).toEqual([]);
  });

  it('reads a CSV by its headers, asks for a mapping when unsure, and takes one', async () => {
    const s = await fixture();
    const csv = `No.,Name,Date/Time,Status\r\n0101,Rahim,20/10/2026 07:50:00,C/In\r\n`;
    const p = (await preview(s.admin, s.deviceId, csv, 'log.csv').expect(200))
      .body as DeviceLogPreview;
    expect(p).toMatchObject({
      format: 'TABLE',
      mappingSure: true,
      mapping: { header: true, id: 0, dateTime: 2, state: 3 },
      totals: { NEW: 1 },
    });
    const bare = `101;20-10-2026;07:50\r\n102;20-10-2026;08:30\r\n`;
    const guess = (await preview(s.admin, s.deviceId, bare, 'log.csv').expect(200))
      .body as DeviceLogPreview;
    expect(guess).toMatchObject({
      mappingSure: false,
      mapping: { header: false, id: 0, date: 1, time: 2 },
      head: [
        ['101', '20-10-2026', '07:50'],
        ['102', '20-10-2026', '08:30'],
      ],
    });
    await preview(s.admin, s.deviceId, 'a,b\r\nc,d\r\n', 'log.csv')
      .expect(422)
      .expect((res) => expect(res.body.code).toBe('MAPPING_NEEDED'));
    const mapped = (
      await confirm(s.admin, s.deviceId, bare, 'log.csv', {
        header: '0',
        id: '0',
        date: '1',
        time: '2',
      }).expect(201)
    ).body as DeviceLogImportView;
    expect(mapped).toMatchObject({ stored: 2, rowsTotal: 2 });
    await preview(s.admin, s.deviceId, bare, 'log.csv', { id: '0' }).expect(400);
  });

  it('refuses another institute’s device, a missing file and an old .xls', async () => {
    const s = await fixture();
    const other = await fixture();
    await preview(s.admin, other.deviceId, FILE).expect(404);
    await confirm(s.admin, other.deviceId, FILE).expect(404);
    expect(await f.inTenant(other.tenantId, (tx) => tx.devicePunch.count())).toBe(0);
    await http(h)
      .post('/attendance/device-imports/preview')
      .query({ deviceId: s.deviceId })
      .set(bearer(s.admin))
      .expect(422)
      .expect((res) => expect(res.body.code).toBe('FILE_MISSING'));
    await preview(s.admin, s.deviceId, 'x', 'log.xls')
      .expect(422)
      .expect((res) => expect(res.body.code).toBe('FILE_TYPE'));
  });

  it('is for owners and admins of an institute with attendance only', async () => {
    const s = await fixture();
    for (const role of ['TEACHER', 'ACCOUNTANT'] as const) {
      const { phone } = await addMember(h, s.tenantId, { roles: [role] });
      const token = (await otpLogin(h, phone)).accessToken;
      await get(token, '/attendance/device-imports').expect(403);
      await preview(token, s.deviceId, FILE).expect(403);
      await confirm(token, s.deviceId, FILE).expect(403);
    }
    expect(await f.inTenant(s.tenantId, (tx) => tx.devicePunch.count())).toBe(0);
    const off = (await createTenant(h)).id;
    const { phone } = await addMember(h, off, { roles: ['ADMIN'] });
    const admin = (await otpLogin(h, phone)).accessToken;
    await get(admin, '/attendance/device-imports').expect(403);
    await preview(admin, s.deviceId, FILE).expect(403);
  });
});
