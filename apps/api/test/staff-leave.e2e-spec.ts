import { randomUUID } from 'node:crypto';
import { withTenant, type Role } from '@jantrik/db';
import {
  dateToDb,
  type CreateStaffLeaveInput,
  type IsoDate,
  type StaffDayReport,
  type StaffLeaveApplicationView,
  type StaffLeaveMine,
  type StaffLeaveOverview,
  type StaffLeavePerson,
  type StaffLeavePersonYear,
  type StaffLeavePreview,
  type StaffLeaveRegister,
  type StaffLeaveSummary,
  type StaffLeaveTypeView,
  type StaffMonthReport,
} from '@jantrik/shared';
import { timeToDb } from '../src/attendance/attendance-settings.service.js';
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

/**
 * Staff leave (build program item 10a, docs/staff-leave.md; decisions SL-1 to SL-21) through the
 * API: types, applying, deciding, cancelling, who sees what, the register, and the staff day and
 * month showing an approved leave as LEAVE. The database's own rules (RLS, grants, CHECKs, the
 * triggers, nobody deciding their own, concurrent approvals) are tested as jantrik_app in
 * packages/db (staff-leave-rls).
 *
 * Today is Tuesday 8 December 2026, 10:00 in Dhaka (office hours 08:00–16:00, the provisioned
 * defaults). Fridays are the weekly off day (the default); no holidays unless a test adds one.
 * December 2026: Tue 1, Wed 2, Thu 3, Fri 4, Sat 5 … Fri 11 … Fri 18, Fri 25; Fri 1 January 2027.
 */

const TODAY = '2026-12-08';
const at = (day: IsoDate, time = '10:00:00') => new Date(`${day}T${time}+06:00`);
const SINCE = '2026-09-01';

interface Who {
  userId: string;
  token: string;
}
interface Institute {
  tenantId: string;
  owner: Who;
  admin: Who;
  teacher: Who;
  other: Who;
  accountant: Who;
  guardian: Who;
  casual: StaffLeaveTypeView;
  sick: StaffLeaveTypeView;
  unpaid: StaffLeaveTypeView;
}

describe('staff leave', () => {
  const clock = new FakeClock(at(TODAY));
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => clock.set(at(TODAY)));

  const get = (who: Who, path: string, query: Record<string, string> = {}) =>
    http(h).get(path).query(query).set(bearer(who.token));
  const post = (who: Who, path: string, body: object = {}) =>
    http(h).post(path).set(bearer(who.token)).send(body);
  const patch = (who: Who, path: string, body: object) =>
    http(h).patch(path).set(bearer(who.token)).send(body);
  const put = (who: Who, path: string, body: object) =>
    http(h).put(path).set(bearer(who.token)).send(body);

  const login = async (tenantId: string, roles: Role[], name = 'Staff Member'): Promise<Who> => {
    const m = await addMember(h, tenantId, { roles, name });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };

  /** An institute (attendance on, so the staff views answer) with its people and the usual types. */
  const institute = async (): Promise<Institute> => {
    const t = await createTenant(h, { modules: ['ATTENDANCE'] });
    const owner = await login(t.id, ['OWNER'], 'Owner');
    const admin = await login(t.id, ['ADMIN'], 'Admin');
    const teacher = await login(t.id, ['TEACHER'], 'Teacher One');
    const other = await login(t.id, ['TEACHER'], 'Teacher Two');
    const accountant = await login(t.id, ['ACCOUNTANT'], 'Accountant');
    const guardian = await login(t.id, ['GUARDIAN'], 'Guardian');
    await withTenant(h.prisma, t.id, (tx) =>
      tx.staffProfile.updateMany({ data: { createdAt: at(SINCE, '00:00:00') } }),
    );
    const types = (await post(admin, '/staff-leave/types/defaults').expect(201))
      .body as StaffLeaveTypeView[];
    return {
      tenantId: t.id,
      owner,
      admin,
      teacher,
      other,
      accountant,
      guardian,
      casual: types[0]!,
      sick: types[1]!,
      unpaid: types[2]!,
    };
  };

  const body = (
    typeId: string,
    from: IsoDate,
    to: IsoDate,
    over: Partial<CreateStaffLeaveInput> = {},
  ): CreateStaffLeaveInput => ({
    clientRequestId: randomUUID(),
    typeId,
    from,
    to,
    reason: 'পারিবারিক অনুষ্ঠান',
    ...over,
  });
  const apply = async (
    who: Who,
    typeId: string,
    from: IsoDate,
    to: IsoDate,
    over: Partial<CreateStaffLeaveInput> = {},
  ) =>
    (await post(who, '/staff-leave/applications', body(typeId, from, to, over)).expect(201))
      .body as StaffLeaveApplicationView;
  const act = async (who: Who, id: string, action: string, payload: object = {}) =>
    (await post(who, `/staff-leave/applications/${id}/${action}`, payload).expect(200))
      .body as StaffLeaveApplicationView;
  /** An approved leave (applied by `who`, approved by `decider`). */
  const approved = async (who: Who, decider: Who, typeId: string, from: IsoDate, to: IsoDate) =>
    act(decider, (await apply(who, typeId, from, to)).id, 'approve');
  const mine = async (who: Who, year?: number) =>
    (await get(who, '/staff-leave/me', year ? { year: String(year) } : {}).expect(200))
      .body as StaffLeaveMine;
  const summary = async (who: Who) =>
    (await get(who, '/staff-leave/summary').expect(200)).body as StaffLeaveSummary;
  const audit = (tenantId: string, entity: string, entityId: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity, entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const csv = async (who: Who, path: string, query: Record<string, string>) => {
    const res = await get(who, path, query)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
      })
      .expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
    const text = res.body as string;
    expect(text.startsWith('﻿')).toBe(true);
    // The test data has no commas or quotes.
    return text
      .slice(1, -2)
      .split('\r\n')
      .map((line) => line.split(','));
  };
  const noActions = {
    cancel: false,
    requestCancel: false,
    decide: false,
    withdraw: false,
    acceptCancel: false,
    declineCancel: false,
  };

  describe('who may', () => {
    it('every staff role has its own leave; deciders’ routes are OWNER/ADMIN; guardians none', async () => {
      const s = await institute();
      const id = randomUUID();
      for (const path of ['/staff-leave/me', '/staff-leave/types', '/staff-leave/summary']) {
        await get(s.guardian, path).expect(403);
        await get(s.teacher, path).expect(200);
        await get(s.accountant, path).expect(200);
        await http(h).get(path).expect(401);
      }
      await post(s.guardian, '/staff-leave/applications', body(s.casual.id, TODAY, TODAY)).expect(
        403,
      );
      await get(s.guardian, `/staff-leave/applications/${id}`).expect(403);
      for (const path of [
        '/staff-leave/people',
        '/staff-leave/register',
        '/staff-leave/register/csv',
        '/staff-leave/overview',
      ]) {
        await get(s.teacher, path).expect(403);
        await get(s.accountant, path).expect(403);
        await get(s.admin, path).expect(200);
        await get(s.owner, path).expect(200);
      }
      await post(s.teacher, '/staff-leave/types', { nameBn: 'বিশেষ ছুটি' }).expect(403);
      await patch(s.teacher, `/staff-leave/types/${s.casual.id}`, { yearlyDays: 30 }).expect(403);
      await post(s.teacher, '/staff-leave/types/defaults').expect(403);
      for (const action of [
        'approve',
        'refuse',
        'withdraw',
        'cancel-request/accept',
        'cancel-request/decline',
      ]) {
        await post(s.teacher, `/staff-leave/applications/${id}/${action}`, {
          note: 'চলবে না',
          reason: 'চলবে না',
        }).expect(403);
      }
    });
  });

  describe('types', () => {
    it('the usual types once; add, rename, change the allowance, retire and bring back; audited', async () => {
      const s = await institute();
      expect([s.casual, s.sick, s.unpaid]).toMatchObject([
        { nameBn: 'নৈমিত্তিক ছুটি', nameEn: 'Casual leave', yearlyDays: 10, paid: true },
        { nameBn: 'অসুস্থতাজনিত ছুটি', nameEn: 'Sick leave', yearlyDays: 14, paid: true },
        { nameBn: 'বিনা বেতনে ছুটি', nameEn: 'Unpaid leave', yearlyDays: null, paid: false },
      ]);
      const again = await post(s.owner, '/staff-leave/types/defaults').expect(409);
      expect(again.body.code).toBe('TYPES_EXIST');

      const made = (
        await post(s.admin, '/staff-leave/types', {
          nameBn: 'মাতৃত্বকালীন ছুটি',
          nameEn: 'Maternity leave',
          yearlyDays: '১১২',
          sortOrder: 4,
        }).expect(201)
      ).body as StaffLeaveTypeView;
      expect(made).toMatchObject({ yearlyDays: 112, paid: true, sortOrder: 4, isActive: true });
      const taken = await post(s.admin, '/staff-leave/types', { nameBn: 'মাতৃত্বকালীন ছুটি' });
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('NAME_TAKEN');
      await post(s.admin, '/staff-leave/types', { nameBn: 'x', yearlyDays: 367 }).expect(400);

      const renamed = (
        await patch(s.admin, `/staff-leave/types/${made.id}`, {
          nameBn: 'প্রসূতি ছুটি',
          yearlyDays: '',
        }).expect(200)
      ).body as StaffLeaveTypeView;
      expect(renamed).toMatchObject({ nameBn: 'প্রসূতি ছুটি', yearlyDays: null });
      const clash = await patch(s.admin, `/staff-leave/types/${made.id}`, {
        nameBn: 'নৈমিত্তিক ছুটি',
      });
      expect(clash.status).toBe(409);
      expect(clash.body.code).toBe('NAME_TAKEN');

      await patch(s.owner, `/staff-leave/types/${made.id}`, { isActive: false }).expect(200);
      const forStaff = (await get(s.teacher, '/staff-leave/types').expect(200))
        .body as StaffLeaveTypeView[];
      expect(forStaff.map((t) => t.id)).toEqual([s.casual.id, s.sick.id, s.unpaid.id]);
      const forAdmin = (await get(s.admin, '/staff-leave/types').expect(200))
        .body as StaffLeaveTypeView[];
      expect(forAdmin.map((t) => [t.nameBn, t.isActive])).toEqual([
        ['নৈমিত্তিক ছুটি', true],
        ['অসুস্থতাজনিত ছুটি', true],
        ['বিনা বেতনে ছুটি', true],
        ['প্রসূতি ছুটি', false],
      ]);
      const retired = await post(
        s.teacher,
        '/staff-leave/applications',
        body(made.id, '2026-12-09', '2026-12-09'),
      );
      expect(retired.status).toBe(422);
      expect(retired.body.code).toBe('TYPE_RETIRED');
      await patch(s.owner, `/staff-leave/types/${made.id}`, { isActive: true }).expect(200);
      await apply(s.teacher, made.id, '2026-12-09', '2026-12-09');

      const logs = await audit(s.tenantId, 'staff_leave_type', made.id);
      expect(logs.map((l) => l.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE', 'UPDATE']);
      expect(logs[1]!.oldValues).toMatchObject({ nameBn: 'মাতৃত্বকালীন ছুটি', yearlyDays: 112 });
      expect(logs[1]!.newValues).toMatchObject({ nameBn: 'প্রসূতি ছুটি', yearlyDays: null });

      const elsewhere = await institute();
      await patch(elsewhere.admin, `/staff-leave/types/${made.id}`, { yearlyDays: 1 }).expect(404);
    });
  });

  describe('applying', () => {
    it('a teacher applies: the working days, pending, what each may do; a retry is the same application', async () => {
      const s = await institute();
      const sent = body(s.casual.id, '2026-12-09', '2026-12-14');
      const res = await post(s.teacher, '/staff-leave/applications', sent).expect(201);
      const a = res.body as StaffLeaveApplicationView;
      expect(a).toMatchObject({
        person: { id: s.teacher.userId, name: 'Teacher One', nameBn: null },
        type: { id: s.casual.id, nameBn: 'নৈমিত্তিক ছুটি' },
        from: '2026-12-09',
        to: '2026-12-14',
        // Wed 9, Thu 10, (Fri 11 off), Sat 12, Sun 13, Mon 14.
        workingDays: 5,
        reason: 'পারিবারিক অনুষ্ঠান',
        status: 'PENDING',
        appliedBy: { id: s.teacher.userId, name: 'Teacher One' },
        decidedBy: null,
        cancelRequest: null,
        closedBy: null,
        actions: { ...noActions, cancel: true },
        unseen: false,
      });
      expect(a.replayed).toBeUndefined();

      const replay = await post(s.teacher, '/staff-leave/applications', sent).expect(201);
      expect(replay.body).toMatchObject({ id: a.id, replayed: true });
      const changed = await post(s.teacher, '/staff-leave/applications', {
        ...sent,
        reason: 'অন্য কারণ',
      });
      expect(changed.status).toBe(422);
      expect(changed.body.code).toBe('IDEMPOTENCY_MISMATCH');

      const forAdmin = (await get(s.admin, `/staff-leave/applications/${a.id}`).expect(200))
        .body as StaffLeaveApplicationView;
      expect(forAdmin.actions).toEqual({ ...noActions, decide: true });
      const logs = await audit(s.tenantId, 'staff_leave_application', a.id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        action: 'CREATE',
        newValues: { userId: s.teacher.userId, from: '2026-12-09', to: '2026-12-14' },
      });
    });

    it('the dates: order, length, how far back and ahead, no working day, no overlap', async () => {
      const s = await institute();
      const refused = async (from: IsoDate, to: IsoDate, status: number, code: string) => {
        const res = await post(s.teacher, '/staff-leave/applications', body(s.casual.id, from, to));
        expect([res.status, res.body.code]).toEqual([status, code]);
        return res.body as Record<string, unknown>;
      };
      await refused('2026-12-10', '2026-12-09', 422, 'DATE_ORDER');
      await refused(TODAY, '2027-12-09', 422, 'TOO_LONG');
      await refused('2026-09-08', '2026-09-08', 422, 'TOO_OLD');
      await refused('2027-12-09', '2027-12-09', 422, 'TOO_FAR');
      await refused('2026-12-11', '2026-12-11', 422, 'NO_WORKING_DAYS');
      await post(
        s.teacher,
        '/staff-leave/applications',
        body(s.casual.id, '2026-02-30', TODAY),
      ).expect(400);
      // 90 days back and 365 ahead are the edges.
      await apply(s.teacher, s.sick.id, '2026-09-09', '2026-09-09');
      await apply(s.teacher, s.casual.id, '2027-12-08', '2027-12-08');

      // A holiday is not a working day either (the calendar as it is now).
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.holiday.create({
          data: {
            tenantId: s.tenantId,
            startDate: dateToDb('2026-12-16'),
            endDate: dateToDb('2026-12-17'),
            nameBn: 'বিজয় দিবস',
            nameEn: 'Victory Day',
          },
        }),
      );
      await refused('2026-12-16', '2026-12-18', 422, 'NO_WORKING_DAYS');
      const across = await apply(s.teacher, s.casual.id, '2026-12-15', '2026-12-19');
      expect(across.workingDays).toBe(2); // Tue 15 and Sat 19

      const first = await apply(s.teacher, s.casual.id, '2026-12-13', '2026-12-14');
      const clash = await refused('2026-12-12', '2026-12-13', 409, 'OVERLAP');
      expect(clash['overlap']).toMatchObject({ id: first.id, status: 'PENDING' });
      await act(s.teacher, first.id, 'cancel');
      await apply(s.teacher, s.casual.id, '2026-12-12', '2026-12-14');
    });

    it('two overlapping applications sent at once: one is made, the other is an overlap', async () => {
      const s = await institute();
      for (let round = 0; round < 3; round += 1) {
        const day = (['2026-12-14', '2026-12-15', '2026-12-16'] as const)[round]!;
        const results = await Promise.all([
          post(s.teacher, '/staff-leave/applications', body(s.casual.id, day, day)),
          post(s.teacher, '/staff-leave/applications', body(s.sick.id, day, day)),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(results.find((r) => r.status === 409)!.body.code).toBe('OVERLAP');
      }
      const all = (await get(s.teacher, '/staff-leave/applications').expect(200))
        .body as StaffLeaveApplicationView[];
      expect(all.map((a) => [a.from, a.status]).sort()).toEqual([
        ['2026-12-14', 'PENDING'],
        ['2026-12-15', 'PENDING'],
        ['2026-12-16', 'PENDING'],
      ]);
    });

    it('on behalf: an admin enters a paper application; a teacher cannot; who may have leave', async () => {
      const s = await institute();
      const paper = await apply(s.admin, s.sick.id, '2026-12-01', '2026-12-02', {
        userId: s.teacher.userId,
      });
      expect(paper).toMatchObject({
        person: { id: s.teacher.userId },
        appliedBy: { id: s.admin.userId, name: 'Admin' },
        status: 'PENDING',
        // Whoever entered it may cancel it; a decider decides it (it is not their own leave).
        actions: { ...noActions, cancel: true, decide: true },
      });
      expect((await mine(s.teacher)).applications.map((a) => a.id)).toEqual([paper.id]);

      const notMine = await post(
        s.teacher,
        '/staff-leave/applications',
        body(s.casual.id, '2026-12-09', '2026-12-09', { userId: s.other.userId }),
      );
      expect([notMine.status, notMine.body.code]).toEqual([403, 'ON_BEHALF_NOT_ALLOWED']);
      await apply(s.teacher, s.casual.id, '2026-12-09', '2026-12-09', { userId: s.teacher.userId });

      for (const userId of [s.guardian.userId, randomUUID()]) {
        const res = await post(
          s.admin,
          '/staff-leave/applications',
          body(s.casual.id, '2026-12-09', '2026-12-09', { userId }),
        );
        expect([res.status, res.body.code]).toEqual([422, 'NOT_ELIGIBLE']);
      }
      // An owner with no other role only once their attendance is kept (SL-5).
      const ownerOwn = await post(
        s.owner,
        '/staff-leave/applications',
        body(s.casual.id, '2026-12-09', '2026-12-09'),
      );
      expect([ownerOwn.status, ownerOwn.body.code]).toEqual([422, 'NOT_ELIGIBLE']);
      expect((await mine(s.owner)).eligible).toBe(false);
      let people = (await get(s.admin, '/staff-leave/people').expect(200))
        .body as StaffLeavePerson[];
      expect(people.map((p) => p.name).sort()).toEqual([
        'Accountant',
        'Admin',
        'Teacher One',
        'Teacher Two',
      ]);
      await put(s.admin, `/staff-attendance/${s.owner.userId}/tracked`, { tracked: true }).expect(
        200,
      );
      expect((await mine(s.owner)).eligible).toBe(true);
      await apply(s.owner, s.casual.id, '2026-12-09', '2026-12-09');
      people = (await get(s.admin, '/staff-leave/people').expect(200)).body as StaffLeavePerson[];
      expect(people.find((p) => p.userId === s.owner.userId)).toMatchObject({ roles: ['OWNER'] });

      const elsewhere = await institute();
      const foreignType = await post(
        s.teacher,
        '/staff-leave/applications',
        body(elsewhere.casual.id, '2026-12-13', '2026-12-13'),
      );
      expect([foreignType.status, foreignType.body.code]).toEqual([422, 'UNKNOWN_TYPE']);
      const foreignPerson = await post(
        elsewhere.admin,
        '/staff-leave/applications',
        body(elsewhere.casual.id, '2026-12-13', '2026-12-13', { userId: s.teacher.userId }),
      );
      expect([foreignPerson.status, foreignPerson.body.code]).toEqual([422, 'NOT_ELIGIBLE']);

      // Whoever entered it cancels it too.
      expect(await act(s.admin, paper.id, 'cancel')).toMatchObject({
        status: 'CANCELLED',
        closedBy: { id: s.admin.userId },
      });
    });

    it('the preview: working days per year and the allowance before and after; over warns, never blocks', async () => {
      const s = await institute();
      const special = (
        await post(s.admin, '/staff-leave/types', { nameBn: 'বিশেষ ছুটি', yearlyDays: 2 }).expect(
          201,
        )
      ).body as StaffLeaveTypeView;
      const preview = (
        await get(s.teacher, '/staff-leave/preview', {
          typeId: special.id,
          from: '2026-12-13',
          to: '2026-12-17',
        }).expect(200)
      ).body as StaffLeavePreview;
      expect(preview).toEqual({
        problem: null,
        workingDays: 5,
        byYear: [{ year: 2026, days: 5 }],
        balances: [
          {
            year: 2026,
            before: { typeId: special.id, allowance: 2, taken: 0, pending: 0, left: 2, over: 0 },
            after: { typeId: special.id, allowance: 2, taken: 5, pending: 0, left: 0, over: 3 },
          },
        ],
        overlap: null,
      });
      const a = await apply(s.teacher, special.id, '2026-12-13', '2026-12-17');
      await act(s.admin, a.id, 'approve');
      const year = await mine(s.teacher);
      expect(year.balances.find((b) => b.typeId === special.id)).toMatchObject({
        allowance: 2,
        taken: 5,
        left: 0,
        over: 3,
      });

      // Across the year end: Wed 30, Thu 31, (Fri 1 off), Sat 2, Sun 3.
      const across = (
        await get(s.teacher, '/staff-leave/preview', {
          typeId: s.casual.id,
          from: '2026-12-30',
          to: '2027-01-03',
        }).expect(200)
      ).body as StaffLeavePreview;
      expect(across.workingDays).toBe(4);
      expect(across.byYear).toEqual([
        { year: 2026, days: 2 },
        { year: 2027, days: 2 },
      ]);
      await apply(s.teacher, s.casual.id, '2026-12-30', '2027-01-03');
      expect(
        (await mine(s.teacher, 2027)).balances.find((b) => b.typeId === s.casual.id),
      ).toMatchObject({ taken: 0, pending: 2, left: 10 });
      const overlap = (
        await get(s.teacher, '/staff-leave/preview', {
          typeId: s.casual.id,
          from: '2026-12-31',
          to: '2026-12-31',
        }).expect(200)
      ).body as StaffLeavePreview;
      expect(overlap.overlap).toMatchObject({ from: '2026-12-30', status: 'PENDING' });
      const bad = (
        await get(s.teacher, '/staff-leave/preview', {
          typeId: s.casual.id,
          from: '2026-12-31',
          to: '2026-12-30',
        }).expect(200)
      ).body as StaffLeavePreview;
      expect(bad).toMatchObject({ problem: 'DATE_ORDER', workingDays: 0 });
      // Someone else's preview is for deciders only.
      await get(s.teacher, '/staff-leave/preview', {
        typeId: s.casual.id,
        from: TODAY,
        to: TODAY,
        userId: s.other.userId,
      }).expect(403);
      await get(s.admin, '/staff-leave/preview', {
        typeId: s.casual.id,
        from: TODAY,
        to: TODAY,
        userId: s.other.userId,
      }).expect(200);
    });
  });

  describe('deciding and cancelling', () => {
    it('approve with an optional note, refuse with a note, withdraw with a reason: each once, audited', async () => {
      const s = await institute();
      const a = await apply(s.teacher, s.casual.id, '2026-12-09', '2026-12-10');
      const yes = await act(s.admin, a.id, 'approve', { note: 'ঠিক আছে' });
      expect(yes).toMatchObject({
        status: 'APPROVED',
        decidedBy: { id: s.admin.userId, name: 'Admin' },
        decisionNote: 'ঠিক আছে',
        actions: { ...noActions, withdraw: true },
      });
      for (const action of ['approve', 'refuse']) {
        const res = await post(s.owner, `/staff-leave/applications/${a.id}/${action}`, {
          note: 'আবার',
        });
        expect([res.status, res.body.code]).toEqual([409, 'NOT_PENDING']);
      }

      const b = await apply(s.teacher, s.casual.id, '2026-12-13', '2026-12-14');
      await post(s.admin, `/staff-leave/applications/${b.id}/refuse`, {}).expect(400);
      expect(await act(s.admin, b.id, 'refuse', { note: 'পরীক্ষার সপ্তাহ' })).toMatchObject({
        status: 'REFUSED',
        decisionNote: 'পরীক্ষার সপ্তাহ',
        actions: noActions,
      });

      await post(s.admin, `/staff-leave/applications/${a.id}/withdraw`, {}).expect(400);
      expect(await act(s.owner, a.id, 'withdraw', { reason: 'জরুরি প্রয়োজন' })).toMatchObject({
        status: 'WITHDRAWN',
        decidedBy: { id: s.admin.userId },
        closedBy: { id: s.owner.userId, name: 'Owner' },
        closeReason: 'জরুরি প্রয়োজন',
      });
      const again = await post(s.owner, `/staff-leave/applications/${a.id}/withdraw`, {
        reason: 'আবার',
      });
      expect([again.status, again.body.code]).toEqual([409, 'NOT_APPROVED']);

      const logs = await audit(s.tenantId, 'staff_leave_application', a.id);
      expect(logs.map((l) => [l.action, (l.newValues as { status?: string }).status])).toEqual([
        ['CREATE', 'PENDING'],
        ['UPDATE', 'APPROVED'],
        ['UPDATE', 'WITHDRAWN'],
      ]);
      expect(logs[2]!.oldValues).toMatchObject({ status: 'APPROVED' });
    });

    it('someone who has since left: a decider still decides what they applied for; nothing new (SL-5)', async () => {
      const s = await institute();
      const a = await apply(s.teacher, s.casual.id, '2026-12-01', '2026-12-02');
      const b = await apply(s.teacher, s.sick.id, '2026-12-14', '2026-12-14');
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.membership.updateMany({
          where: { userId: s.teacher.userId },
          data: { status: 'DISABLED' },
        }),
      );
      expect(await act(s.admin, a.id, 'approve')).toMatchObject({ status: 'APPROVED' });
      expect(await act(s.admin, b.id, 'refuse', { note: 'আর কর্মরত নন' })).toMatchObject({
        status: 'REFUSED',
      });
      const again = await post(
        s.admin,
        '/staff-leave/applications',
        body(s.casual.id, '2026-12-15', '2026-12-15', { userId: s.teacher.userId }),
      );
      expect([again.status, again.body.code]).toEqual([422, 'NOT_ELIGIBLE']);
    });

    it('nobody decides their own: an admin’s goes to the owner', async () => {
      const s = await institute();
      const own = await apply(s.admin, s.casual.id, '2026-12-09', '2026-12-09');
      expect(own.actions).toEqual({ ...noActions, cancel: true });
      for (const [action, payload] of [
        ['approve', {}],
        ['refuse', { note: 'নিজেরটা' }],
      ] as const) {
        const res = await post(s.admin, `/staff-leave/applications/${own.id}/${action}`, payload);
        expect([res.status, res.body.code]).toEqual([403, 'OWN_APPLICATION']);
      }
      await act(s.owner, own.id, 'approve');
      const withdraw = await post(s.admin, `/staff-leave/applications/${own.id}/withdraw`, {
        reason: 'নিজেরটা',
      });
      expect([withdraw.status, withdraw.body.code]).toEqual([403, 'OWN_APPLICATION']);
      await post(s.admin, `/staff-leave/applications/${own.id}/cancel-request`, {}).expect(200);
      const accept = await post(
        s.admin,
        `/staff-leave/applications/${own.id}/cancel-request/accept`,
      );
      expect([accept.status, accept.body.code]).toEqual([403, 'OWN_APPLICATION']);
      expect(await act(s.owner, own.id, 'cancel-request/accept')).toMatchObject({
        status: 'CANCELLED',
        closedBy: { id: s.owner.userId },
      });
    });

    it('the applicant or whoever entered it cancels a pending one; nobody else', async () => {
      const s = await institute();
      const a = await apply(s.teacher, s.casual.id, '2026-12-09', '2026-12-09');
      await post(s.other, `/staff-leave/applications/${a.id}/cancel`).expect(404);
      const byAdmin = await post(s.admin, `/staff-leave/applications/${a.id}/cancel`);
      expect([byAdmin.status, byAdmin.body.code]).toEqual([403, 'NOT_ALLOWED']);
      expect(await act(s.teacher, a.id, 'cancel')).toMatchObject({
        status: 'CANCELLED',
        closedBy: { id: s.teacher.userId },
        actions: noActions,
      });
      const again = await post(s.teacher, `/staff-leave/applications/${a.id}/cancel`);
      expect([again.status, again.body.code]).toEqual([409, 'NOT_PENDING']);
    });

    it('asking to cancel an approved leave: declined with a note, asked again, accepted; not once it started', async () => {
      const s = await institute();
      const a = await approved(s.teacher, s.admin, s.casual.id, '2026-12-13', '2026-12-14');
      const cancel = await post(s.teacher, `/staff-leave/applications/${a.id}/cancel`);
      expect([cancel.status, cancel.body.code]).toEqual([409, 'NOT_PENDING']);
      const notTheirs = await post(s.admin, `/staff-leave/applications/${a.id}/cancel-request`, {});
      expect([notTheirs.status, notTheirs.body.code]).toEqual([403, 'NOT_ALLOWED']);
      await post(s.other, `/staff-leave/applications/${a.id}/cancel-request`, {}).expect(404);

      const asked = await act(s.teacher, a.id, 'cancel-request', { reason: 'অনুষ্ঠান বাতিল' });
      expect(asked).toMatchObject({
        status: 'APPROVED',
        cancelRequest: { reason: 'অনুষ্ঠান বাতিল', declined: null },
        actions: noActions,
      });
      const twice = await post(s.teacher, `/staff-leave/applications/${a.id}/cancel-request`, {});
      expect([twice.status, twice.body.code]).toEqual([409, 'CANCEL_REQUEST_OPEN']);
      expect((await summary(s.admin)).waiting).toBe(1);

      await post(s.admin, `/staff-leave/applications/${a.id}/cancel-request/decline`, {}).expect(
        400,
      );
      const declined = await act(s.admin, a.id, 'cancel-request/decline', {
        note: 'বদলি শিক্ষক নেই',
      });
      expect(declined).toMatchObject({
        status: 'APPROVED',
        cancelRequest: {
          reason: 'অনুষ্ঠান বাতিল',
          declined: { by: { id: s.admin.userId }, note: 'বদলি শিক্ষক নেই' },
        },
      });
      const none = await post(s.admin, `/staff-leave/applications/${a.id}/cancel-request/accept`);
      expect([none.status, none.body.code]).toEqual([409, 'NO_CANCEL_REQUEST']);
      expect((await summary(s.admin)).waiting).toBe(0);

      const askedAgain = await act(s.teacher, a.id, 'cancel-request');
      expect(askedAgain.cancelRequest).toMatchObject({ reason: null, declined: null });
      expect(await act(s.owner, a.id, 'cancel-request/accept')).toMatchObject({
        status: 'CANCELLED',
        closedBy: { id: s.owner.userId },
      });

      // Once it started: no request, no accepting one; a decider withdraws it instead.
      const b = await approved(s.teacher, s.admin, s.sick.id, '2026-12-09', '2026-12-10');
      await act(s.teacher, b.id, 'cancel-request');
      clock.set(at('2026-12-09'));
      const late = await post(s.admin, `/staff-leave/applications/${b.id}/cancel-request/accept`);
      expect([late.status, late.body.code]).toEqual([409, 'LEAVE_STARTED']);
      await act(s.admin, b.id, 'cancel-request/decline', { note: 'ছুটি শুরু হয়ে গেছে' });
      const started = await post(s.teacher, `/staff-leave/applications/${b.id}/cancel-request`, {});
      expect([started.status, started.body.code]).toEqual([409, 'LEAVE_STARTED']);
      await act(s.admin, b.id, 'withdraw', { reason: 'কাজে ফিরে এসেছেন' });
    });

    it('an approval never overlaps another approved leave of the person', async () => {
      const s = await institute();
      // The API refuses an application over an approved (or pending) one; the database refuses
      // a second overlapping approval under the person's lock (packages/db, staff-leave-rls).
      const a = await approved(s.teacher, s.admin, s.casual.id, '2026-12-09', '2026-12-10');
      const res = await post(
        s.admin,
        '/staff-leave/applications',
        body(s.sick.id, '2026-12-10', '2026-12-12', { userId: s.teacher.userId }),
      );
      expect([res.status, res.body.code]).toEqual([409, 'OVERLAP']);
      expect(res.body.overlap).toMatchObject({ id: a.id, status: 'APPROVED' });
    });
  });

  describe('who sees what', () => {
    it('a teacher sees only their own; another’s is 404; another institute is refused', async () => {
      const s = await institute();
      const a = await apply(s.teacher, s.casual.id, '2026-12-09', '2026-12-09');
      const b = await apply(s.other, s.casual.id, '2026-12-09', '2026-12-09');

      const own = (
        await get(s.teacher, '/staff-leave/applications', { userId: s.other.userId }).expect(200)
      ).body as StaffLeaveApplicationView[];
      expect(own.map((x) => x.id)).toEqual([a.id]);
      await get(s.teacher, `/staff-leave/applications/${b.id}`).expect(404);
      await post(s.teacher, `/staff-leave/applications/${b.id}/cancel`).expect(404);
      await get(s.teacher, `/staff-leave/register/${s.other.userId}`).expect(404);
      const myYear = (await get(s.teacher, `/staff-leave/register/${s.teacher.userId}`).expect(200))
        .body as StaffLeavePersonYear;
      expect(myYear.applications.map((x) => x.id)).toEqual([a.id]);

      const all = (await get(s.admin, '/staff-leave/applications').expect(200))
        .body as StaffLeaveApplicationView[];
      expect(all.map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
      const theirs = (
        await get(s.admin, '/staff-leave/applications', { userId: s.other.userId }).expect(200)
      ).body as StaffLeaveApplicationView[];
      expect(theirs.map((x) => x.id)).toEqual([b.id]);
      await act(s.admin, a.id, 'approve');
      const waiting = (
        await get(s.admin, '/staff-leave/applications', { waiting: '1' }).expect(200)
      ).body as StaffLeaveApplicationView[];
      expect(waiting.map((x) => x.id)).toEqual([b.id]);
      // What waits, for one person: both conditions hold.
      for (const [who, ids] of [
        [s.teacher, []],
        [s.other, [b.id]],
      ] as const) {
        const theirsWaiting = (
          await get(s.admin, '/staff-leave/applications', {
            waiting: '1',
            userId: who.userId,
          }).expect(200)
        ).body as StaffLeaveApplicationView[];
        expect(theirsWaiting.map((x) => x.id)).toEqual(ids);
      }
      const approvedOnes = (
        await get(s.admin, '/staff-leave/applications', { status: 'APPROVED' }).expect(200)
      ).body as StaffLeaveApplicationView[];
      expect(approvedOnes.map((x) => x.id)).toEqual([a.id]);

      const elsewhere = await institute();
      await get(elsewhere.admin, `/staff-leave/applications/${a.id}`).expect(404);
      await post(elsewhere.admin, `/staff-leave/applications/${b.id}/approve`).expect(404);
      await post(elsewhere.admin, `/staff-leave/applications/${a.id}/withdraw`, {
        reason: 'অন্য প্রতিষ্ঠান',
      }).expect(404);
      await get(elsewhere.admin, `/staff-leave/register/${s.teacher.userId}`).expect(404);
      expect(
        ((await get(elsewhere.admin, '/staff-leave/applications').expect(200)).body as unknown[])
          .length,
      ).toBe(0);
    });

    it('the menu count and the dashboard card: what waits for a decider, new decisions for the applicant', async () => {
      const s = await institute();
      const a = await apply(s.teacher, s.casual.id, '2026-12-09', '2026-12-10');
      await apply(s.other, s.casual.id, '2026-12-13', '2026-12-13');
      await apply(s.admin, s.casual.id, '2026-12-13', '2026-12-13');
      expect(await summary(s.admin)).toMatchObject({ isDecider: true, waiting: 2, unseen: 0 });
      expect(await summary(s.owner)).toMatchObject({ isDecider: true, waiting: 3 });
      expect(await summary(s.teacher)).toMatchObject({
        today: TODAY,
        isDecider: false,
        waiting: 0,
        unseen: 0,
        onLeaveToday: [],
        upcoming: [{ id: a.id, from: '2026-12-09', status: 'PENDING' }],
      });

      await act(s.admin, a.id, 'approve');
      expect((await summary(s.teacher)).unseen).toBe(1);
      expect(
        (
          (await get(s.teacher, `/staff-leave/applications/${a.id}`).expect(200)).body as {
            unseen: boolean;
          }
        ).unseen,
      ).toBe(true);
      await post(s.teacher, '/staff-leave/me/seen').expect(204);
      expect((await summary(s.teacher)).unseen).toBe(0);
      expect((await mine(s.teacher)).applications[0]!.unseen).toBe(false);

      // Someone on leave today: on the deciders' card.
      const today = await approved(s.accountant, s.admin, s.sick.id, TODAY, TODAY);
      expect((await summary(s.owner)).onLeaveToday).toEqual([
        expect.objectContaining({
          applicationId: today.id,
          person: expect.objectContaining({ id: s.accountant.userId }),
          days: 1,
        }),
      ]);
      expect((await summary(s.teacher)).onLeaveToday).toEqual([]);
    });

    it('a new decision in another year, or on an ended application, is on this year’s page until seen', async () => {
      const s = await institute();
      // On 8 December she applies for 5 January; the admin refuses it.
      const next = await apply(s.teacher, s.casual.id, '2027-01-05', '2027-01-05');
      await act(s.admin, next.id, 'refuse', { note: 'জানুয়ারিতে পরীক্ষা' });
      expect((await summary(s.teacher)).unseen).toBe(1);
      const page = await mine(s.teacher);
      expect(page.year).toBe(2026);
      expect(page.applications.find((a) => a.id === next.id)).toMatchObject({
        status: 'REFUSED',
        unseen: true,
      });
      await post(s.teacher, '/staff-leave/me/seen').expect(204);
      expect((await summary(s.teacher)).unseen).toBe(0);
      // Seen and ended in another year: off this year's page again.
      expect((await mine(s.teacher)).applications.map((a) => a.id)).not.toContain(next.id);

      // A late-December leave, approved and seen; withdrawn after New Year.
      const late = await approved(s.teacher, s.admin, s.casual.id, '2026-12-28', '2026-12-29');
      await post(s.teacher, '/staff-leave/me/seen').expect(204);
      clock.set(at('2027-01-04'));
      await act(s.admin, late.id, 'withdraw', { reason: 'ভুল করে অনুমোদন' });
      expect((await summary(s.teacher)).unseen).toBe(1);
      const after = await mine(s.teacher);
      expect(after.year).toBe(2027);
      expect(after.applications.find((a) => a.id === late.id)).toMatchObject({
        status: 'WITHDRAWN',
        unseen: true,
      });
      // The 2026 days count in no 2027 balance.
      expect(after.balances.find((b) => b.type.id === s.casual.id)).toMatchObject({
        taken: 0,
        pending: 0,
      });
      await post(s.teacher, '/staff-leave/me/seen').expect(204);
      expect((await summary(s.teacher)).unseen).toBe(0);
      expect((await mine(s.teacher)).applications.map((a) => a.id)).not.toContain(late.id);
    });
  });

  describe('the register', () => {
    it('the year by person and type, a person’s year, the CSV, and who is on leave today and this month', async () => {
      const s = await institute();
      await approved(s.teacher, s.admin, s.casual.id, '2026-12-01', '2026-12-03');
      await apply(s.teacher, s.sick.id, '2026-12-13', '2026-12-14');
      const today = await approved(s.other, s.admin, s.casual.id, TODAY, TODAY);
      await apply(s.other, s.unpaid.id, '2026-12-20', '2026-12-20').then((x) =>
        act(s.admin, x.id, 'refuse', { note: 'এখন নয়' }),
      );

      const reg = (await get(s.admin, '/staff-leave/register', { year: '2026' }).expect(200))
        .body as StaffLeaveRegister;
      expect(reg.types.map((t) => t.id)).toEqual([s.casual.id, s.sick.id, s.unpaid.id]);
      const teacherRow = reg.people.find((p) => p.userId === s.teacher.userId)!;
      expect(teacherRow).toMatchObject({ name: 'Teacher One', taken: 3, pending: 2 });
      expect(teacherRow.balances).toEqual([
        { typeId: s.casual.id, allowance: 10, taken: 3, pending: 0, left: 7, over: 0 },
        { typeId: s.sick.id, allowance: 14, taken: 0, pending: 2, left: 14, over: 0 },
        { typeId: s.unpaid.id, allowance: null, taken: 0, pending: 0, left: null, over: 0 },
      ]);
      expect(reg.people.find((p) => p.userId === s.other.userId)).toMatchObject({
        taken: 1,
        pending: 0,
      });
      expect(reg.people.map((p) => p.name).sort()).toEqual([
        'Accountant',
        'Admin',
        'Teacher One',
        'Teacher Two',
      ]);
      const before = (await get(s.admin, '/staff-leave/register', { year: '2025' }).expect(200))
        .body as StaffLeaveRegister;
      expect(before.people.find((p) => p.userId === s.teacher.userId)).toMatchObject({
        taken: 0,
        pending: 0,
      });

      const year = (
        await get(s.admin, `/staff-leave/register/${s.teacher.userId}`, { year: '2026' }).expect(
          200,
        )
      ).body as StaffLeavePersonYear;
      expect(year.person).toMatchObject({ userId: s.teacher.userId, roles: ['TEACHER'] });
      expect(year.applications.map((a) => [a.from, a.status])).toEqual([
        ['2026-12-13', 'PENDING'],
        ['2026-12-01', 'APPROVED'],
      ]);
      expect(year.balances.map((b) => [b.type.nameBn, b.taken, b.left])).toEqual([
        ['নৈমিত্তিক ছুটি', 3, 7],
        ['অসুস্থতাজনিত ছুটি', 0, 14],
        ['বিনা বেতনে ছুটি', 0, null],
      ]);

      const bn = await csv(s.admin, '/staff-leave/register/csv', { year: '2026' });
      expect(bn[0]).toEqual([
        'নাম',
        'নৈমিত্তিক ছুটি: নেওয়া',
        'নৈমিত্তিক ছুটি: বাকি',
        'অসুস্থতাজনিত ছুটি: নেওয়া',
        'অসুস্থতাজনিত ছুটি: বাকি',
        'বিনা বেতনে ছুটি: নেওয়া',
        'বিনা বেতনে ছুটি: বাকি',
        'মোট নেওয়া',
        'অপেক্ষায়',
        'বরাদ্দের বেশি',
      ]);
      expect(bn.find((r) => r[0] === 'Teacher One')).toEqual([
        'Teacher One',
        '3',
        '7',
        '0',
        '14',
        '0',
        '',
        '3',
        '2',
        '0',
      ]);
      const en = await csv(s.admin, '/staff-leave/register/csv', { year: '2026', locale: 'en' });
      expect(en[0]!.slice(0, 3)).toEqual(['Name', 'Casual leave: taken', 'Casual leave: left']);

      const overview = (
        await get(s.admin, '/staff-leave/overview', { month: '2026-12' }).expect(200)
      ).body as StaffLeaveOverview;
      expect(overview.today).toBe(TODAY);
      expect(overview.onLeaveToday.map((x) => x.applicationId)).toEqual([today.id]);
      expect(overview.inMonth.map((x) => [x.person.name, x.from, x.days])).toEqual([
        ['Teacher One', '2026-12-01', 3],
        ['Teacher Two', TODAY, 1],
      ]);
    });
  });

  describe('the register across 31 December', () => {
    it('a leave across New Year counts its working days in each year (SL-2)', async () => {
      const s = await institute();
      // Wed 30 and Thu 31 December; Fri 1 January off; Sat 2 and Sun 3 January.
      const leave = await approved(s.teacher, s.admin, s.casual.id, '2026-12-30', '2027-01-03');
      expect(leave.workingDays).toBe(4);
      for (const [year, taken] of [
        [2025, 0],
        [2026, 2],
        [2027, 2],
      ] as const) {
        const reg = (
          await get(s.admin, '/staff-leave/register', { year: String(year) }).expect(200)
        ).body as StaffLeaveRegister;
        const row = reg.people.find((p) => p.userId === s.teacher.userId)!;
        expect([year, row.taken, row.balances[0]]).toEqual([
          year,
          taken,
          { typeId: s.casual.id, allowance: 10, taken, pending: 0, left: 10 - taken, over: 0 },
        ]);
        const person = (
          await get(s.admin, `/staff-leave/register/${s.teacher.userId}`, {
            year: String(year),
          }).expect(200)
        ).body as StaffLeavePersonYear;
        expect(person.applications.map((a) => a.id)).toEqual(taken > 0 ? [leave.id] : []);
      }
      const csv2027 = await csv(s.admin, '/staff-leave/register/csv', { year: '2027' });
      expect(csv2027.find((r) => r[0] === 'Teacher One')!.slice(1, 3)).toEqual(['2', '8']);
    });
  });

  describe('attendance', () => {
    /** A day the device wrote: came in at `inAt`, late by `late` minutes. */
    const deviceDay = (s: Institute, userId: string, date: IsoDate, late: number) =>
      withTenant(h.prisma, s.tenantId, (tx) =>
        tx.staffAttendanceDay.create({
          data: {
            tenantId: s.tenantId,
            userId,
            date: dateToDb(date),
            status: 'PRESENT',
            inAt: at(date, '08:25:00'),
            officeStart: timeToDb('08:00'),
            officeEnd: timeToDb('16:00'),
            lateMinutes: late,
            source: 'DEVICE',
          },
        }),
      );
    const month = async (s: Institute) =>
      (await get(s.admin, '/staff-attendance/month', { month: '2026-12' }).expect(200))
        .body as StaffMonthReport;
    const day = async (s: Institute, date: IsoDate) =>
      (await get(s.admin, '/staff-attendance/day', { date }).expect(200)).body as StaffDayReport;

    it('the staff month and day show an approved leave as LEAVE, never absent or late; a day set by hand wins', async () => {
      const s = await institute();
      // Tue 1 … Mon 7 (Fri 4 off): approved after the fact (sick leave applied for on return).
      const leave = await approved(s.teacher, s.admin, s.sick.id, '2026-12-01', '2026-12-07');
      // The device saw them come in late on the 2nd; an admin set the 3rd by hand.
      await deviceDay(s, s.teacher.userId, '2026-12-02', 25);
      await put(s.admin, `/staff-attendance/${s.teacher.userId}/2026-12-03`, {
        status: 'PRESENT',
        inAt: '08:00',
        outAt: '16:00',
        reason: 'খাতায় সই আছে',
        baseVersion: 0,
      }).expect(200);
      // Another's leave still to come (Mon 14 and Tue 15): it shows, but is not counted yet.
      const coming = await approved(s.other, s.admin, s.casual.id, '2026-12-14', '2026-12-15');

      let report = await month(s);
      let row = report.people.find((p) => p.userId === s.teacher.userId)!;
      // 1 2 3 4 5 6 7 8(today, before office end) 9 …
      expect(row.cells.slice(0, 9)).toEqual([
        'LEAVE',
        'LEAVE',
        'PRESENT',
        'OFF',
        'LEAVE',
        'LEAVE',
        'LEAVE',
        'NONE',
        'NONE',
      ]);
      expect(row.totals).toEqual({
        present: 1,
        late: 0,
        early: 0,
        absent: 0,
        leave: 5,
        lateMinutes: 0,
        earlyMinutes: 0,
      });
      // The 3rd was set by hand: no leave day there, in the side panel or the days CSV.
      expect(row.leaveDays.map((d) => d.date)).toEqual([
        '2026-12-01',
        '2026-12-02',
        '2026-12-05',
        '2026-12-06',
        '2026-12-07',
      ]);
      expect(row.leaveDays[0]).toMatchObject({
        applicationId: leave.id,
        type: { id: s.sick.id, nameBn: 'অসুস্থতাজনিত ছুটি' },
        from: '2026-12-01',
        to: '2026-12-07',
      });
      // Someone without leave is absent on those days, as before.
      const other = report.people.find((p) => p.userId === s.other.userId)!;
      expect(other.cells.slice(0, 2)).toEqual(['ABSENT', 'ABSENT']);
      expect(other.cells.slice(13, 15)).toEqual(['LEAVE', 'LEAVE']);
      expect(other.totals).toMatchObject({ absent: 6, leave: 0 });
      expect(other.leaveDays.map((d) => [d.date, d.applicationId])).toEqual([
        ['2026-12-14', coming.id],
        ['2026-12-15', coming.id],
      ]);

      const clash = (await day(s, '2026-12-02')).people.find((p) => p.userId === s.teacher.userId)!;
      expect(clash).toMatchObject({
        state: 'LEAVE',
        day: { status: 'PRESENT', source: 'DEVICE', lateMinutes: 25 },
        leave: { applicationId: leave.id, from: '2026-12-01', to: '2026-12-07' },
      });
      const plain = (await day(s, '2026-12-05')).people.find((p) => p.userId === s.teacher.userId)!;
      expect(plain).toMatchObject({
        state: 'LEAVE',
        day: null,
        leave: { applicationId: leave.id },
      });
      const byHand = (await day(s, '2026-12-03')).people.find(
        (p) => p.userId === s.teacher.userId,
      )!;
      expect(byHand).toMatchObject({ state: null, day: { source: 'MANUAL' } });
      expect(
        (await day(s, '2026-12-04')).people.find((p) => p.userId === s.teacher.userId),
      ).toMatchObject({ state: 'OFF', leave: null });

      // Both CSVs.
      const grid = await csv(s.admin, '/staff-attendance/month/csv', {
        month: '2026-12',
        kind: 'grid',
      });
      const gridRow = grid.find((r) => r[0] === 'Teacher One')!;
      expect(gridRow.slice(1, 8)).toEqual(['ছু', 'ছু', 'উ', '', 'ছু', 'ছু', 'ছু']);
      // After the 31 days: present, late, early, absent, leave.
      expect(gridRow.slice(32, 37)).toEqual(['1', '0', '0', '0', '5']);
      const otherGrid = grid.find((r) => r[0] === 'Teacher Two')!;
      expect(otherGrid.slice(14, 16)).toEqual(['ছু', 'ছু']);
      expect(otherGrid.slice(32, 37)).toEqual(['0', '0', '0', '6', '0']);
      const days = await csv(s.admin, '/staff-attendance/month/csv', {
        month: '2026-12',
        kind: 'days',
        locale: 'en',
      });
      const leaveRows = days.filter((r) => r[1] === 'Teacher One' && r[7] === 'Leave application');
      expect(leaveRows.map((r) => [r[0], r[2], r[8]])).toEqual([
        ['2026-12-01', 'Leave', 'Sick leave'],
        ['2026-12-02', 'Leave', 'Sick leave'],
        ['2026-12-05', 'Leave', 'Sick leave'],
        ['2026-12-06', 'Leave', 'Sick leave'],
        ['2026-12-07', 'Leave', 'Sick leave'],
      ]);
      // One row on the 3rd: the hand-set day.
      expect(
        days
          .filter((r) => r[0] === '2026-12-03' && r[1] === 'Teacher One')
          .map((r) => [r[2], r[7]]),
      ).toEqual([['Present', 'Manual']]);

      // Withdrawn: the days are what they were (absent, or the device's late day).
      await act(s.owner, leave.id, 'withdraw', { reason: 'ভুল করে মঞ্জুর' });
      report = await month(s);
      row = report.people.find((p) => p.userId === s.teacher.userId)!;
      expect(row.cells.slice(0, 7)).toEqual([
        'ABSENT',
        'LATE',
        'PRESENT',
        'OFF',
        'ABSENT',
        'ABSENT',
        'ABSENT',
      ]);
      expect(row.leaveDays).toEqual([]);
    });

    it('a leave shows for someone whose attendance is not kept (SL-20)', async () => {
      const s = await institute();
      await put(s.admin, `/staff-attendance/${s.accountant.userId}/tracked`, {
        tracked: false,
      }).expect(200);
      expect((await month(s)).people.find((p) => p.userId === s.accountant.userId)).toBeUndefined();
      await approved(s.accountant, s.admin, s.casual.id, '2026-12-05', '2026-12-05');
      const row = (await month(s)).people.find((p) => p.userId === s.accountant.userId)!;
      expect(row.cells.slice(0, 6)).toEqual(['NONE', 'NONE', 'NONE', 'OFF', 'LEAVE', 'NONE']);
      expect(row.totals).toMatchObject({ absent: 0, leave: 1 });
      expect(
        (await day(s, '2026-12-05')).people.find((p) => p.userId === s.accountant.userId),
      ).toMatchObject({ tracked: false, state: 'LEAVE' });
    });
  });
});
