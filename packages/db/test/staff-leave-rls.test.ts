import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// Staff leave (build program item 10a, docs/plans/staff-leave.md): forced RLS on
// staff_leave_types and staff_leave_applications in two institutes; the grants (no DELETE; a
// type's and an application's fixed columns); the CHECKs (date order and span, texts, each
// status's columns, nobody decides their own: SL-9); the triggers (created pending, the status
// paths, a decision written once, final rows frozen, no two approved leaves of one person
// overlapping, also when two approvals race: SL-7). Runs as jantrik_app (and the owner role where
// a rule must hold for it too).

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface Office {
  tenantId: string;
  adminId: string;
  teacherId: string;
  typeId: string;
}

describe('staff leave RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: Office;
  let b: Office;
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

  const staff = async (tx: TenantTx, tenantId: string, role: 'ADMIN' | 'TEACHER', name: string) => {
    const userId = await findOrCreateUser(tx, randomPhone(), name);
    await tx.membership.create({ data: { tenantId, userId, role } });
    await tx.staffProfile.create({ data: { tenantId, userId, name, phone: randomPhone() } });
    return userId;
  };
  const office = async (): Promise<Office> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const adminId = await staff(tx, tenantId, 'ADMIN', 'Office Admin');
      const teacherId = await staff(tx, tenantId, 'TEACHER', 'Teacher');
      const type = await tx.staffLeaveType.create({
        data: { tenantId, nameBn: 'নৈমিত্তিক ছুটি', nameEn: 'Casual leave', yearlyDays: 10 },
        select: { id: true },
      });
      return { tenantId, adminId, teacherId, typeId: type.id };
    });
  };
  const inTenant = <T>(o: Office, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, o.tenantId, fn);

  const applicationData = (
    o: Office,
    over: Partial<Prisma.StaffLeaveApplicationUncheckedCreateInput> = {},
  ): Prisma.StaffLeaveApplicationUncheckedCreateInput => ({
    tenantId: o.tenantId,
    userId: o.teacherId,
    leaveTypeId: o.typeId,
    fromDate: day('2026-12-14'),
    toDate: day('2026-12-15'),
    reason: 'পারিবারিক কাজে বাড়ি যেতে হবে',
    appliedById: o.teacherId,
    clientRequestId: randomUUID(),
    ...over,
  });
  const apply = (o: Office, over: Partial<Prisma.StaffLeaveApplicationUncheckedCreateInput> = {}) =>
    inTenant(o, (tx) =>
      tx.staffLeaveApplication.create({ data: applicationData(o, over), select: { id: true } }),
    ).then((r) => r.id);

  const approve = (tx: TenantTx, id: string, by: string) =>
    tx.$executeRaw`UPDATE staff_leave_applications SET status = 'APPROVED',
      decided_by_id = ${by}::uuid, decided_at = now(), updated_at = now() WHERE id = ${id}::uuid`;
  const refuse = (tx: TenantTx, id: string, by: string, note: string | null = 'এখন পরীক্ষা চলছে') =>
    tx.$executeRaw`UPDATE staff_leave_applications SET status = 'REFUSED',
      decided_by_id = ${by}::uuid, decided_at = now(), decision_note = ${note}, updated_at = now()
      WHERE id = ${id}::uuid`;
  const cancel = (tx: TenantTx, id: string, by: string) =>
    tx.$executeRaw`UPDATE staff_leave_applications SET status = 'CANCELLED',
      closed_by_id = ${by}::uuid, closed_at = now(), updated_at = now() WHERE id = ${id}::uuid`;
  const withdraw = (
    tx: TenantTx,
    id: string,
    by: string,
    reason: string | null = 'জরুরি প্রয়োজন',
  ) =>
    tx.$executeRaw`UPDATE staff_leave_applications SET status = 'WITHDRAWN',
      closed_by_id = ${by}::uuid, closed_at = now(), close_reason = ${reason}, updated_at = now()
      WHERE id = ${id}::uuid`;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await office();
    b = await office();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('no context sees nothing', async () => {
    await apply(a);
    expect(await app.staffLeaveType.findMany()).toEqual([]);
    expect(await app.staffLeaveApplication.findMany()).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's rows, and points at none of them", async () => {
    const id = await apply(a);
    await inTenant(b, async (tx) => {
      expect(await tx.staffLeaveApplication.findMany({ where: { id } })).toEqual([]);
      expect(await tx.staffLeaveType.findMany({ where: { id: a.typeId } })).toEqual([]);
      expect(await approve(tx, id, b.adminId)).toBe(0);
      expect(
        await tx.$executeRaw`UPDATE staff_leave_types SET yearly_days = 1 WHERE id = ${a.typeId}::uuid`,
      ).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) => tx.staffLeaveApplication.create({ data: applicationData(a) })),
    ).rejects.toThrow(RLS);
    await expect(
      inTenant(b, (tx) =>
        tx.staffLeaveType.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য' } }),
      ),
    ).rejects.toThrow(RLS);
    // B's own application naming A's type or A's teacher: the composite keys find nothing.
    await expect(apply(b, { leaveTypeId: a.typeId })).rejects.toThrow(FK);
    await expect(apply(b, { userId: a.teacherId, appliedById: a.teacherId })).rejects.toThrow(FK);
  });

  it('only staff with a profile here may have leave (the composite key to staff_profiles)', async () => {
    const outsider = await inTenant(a, (tx) => findOrCreateUser(tx, randomPhone(), 'No profile'));
    await expect(apply(a, { userId: outsider, appliedById: outsider })).rejects.toThrow(FK);
  });

  it('grants: no DELETE; a type and an application keep their fixed columns', async () => {
    const id = await apply(a);
    await expect(
      inTenant(
        a,
        (tx) => tx.$executeRaw`DELETE FROM staff_leave_applications WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      inTenant(
        a,
        (tx) => tx.$executeRaw`DELETE FROM staff_leave_types WHERE id = ${a.typeId}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    for (const set of [
      "from_date = '2026-12-01'",
      "to_date = '2026-12-31'",
      "reason = 'অন্য কারণ'",
      `user_id = '${a.adminId}'`,
      `applied_by_id = '${a.adminId}'`,
      `leave_type_id = '${a.typeId}'`,
      `client_request_id = '${randomUUID()}'`,
      'tenant_id = tenant_id',
    ]) {
      await expect(
        inTenant(a, (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE staff_leave_applications SET ${set} WHERE id = $1::uuid`,
            id,
          ),
        ),
      ).rejects.toThrow(DENIED);
    }
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_types SET tenant_id = tenant_id WHERE id = ${a.typeId}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    // What may change does.
    await inTenant(a, async (tx) => {
      await tx.staffLeaveType.update({
        where: { id: a.typeId },
        data: {
          nameBn: 'নৈমিত্তিক ছুটি',
          yearlyDays: 12,
          paid: true,
          sortOrder: 1,
          isActive: true,
        },
      });
      await tx.staffLeaveApplication.update({
        where: { id },
        data: { decisionSeenAt: new Date() },
      });
    });
  });

  it('a type: names 1–40 without hidden characters, unique per institute; 0–366 days or none', async () => {
    const add = (data: Partial<Prisma.StaffLeaveTypeUncheckedCreateInput>) =>
      inTenant(a, (tx) =>
        tx.staffLeaveType.create({
          data: { tenantId: a.tenantId, nameBn: `ধরন ${randomUUID()}`.slice(0, 30), ...data },
        }),
      );
    await expect(add({ nameBn: '   ' })).rejects.toThrow(CHECK('staff_leave_types_name_bn'));
    await expect(add({ nameBn: 'x'.repeat(41) })).rejects.toThrow(
      CHECK('staff_leave_types_name_bn'),
    );
    await expect(add({ nameBn: 'ছুটি‮' })).rejects.toThrow(CHECK('staff_leave_types_name_bn'));
    await expect(add({ nameEn: ' ' })).rejects.toThrow(CHECK('staff_leave_types_name_en'));
    await expect(add({ yearlyDays: -1 })).rejects.toThrow(CHECK('staff_leave_types_yearly_days'));
    await expect(add({ yearlyDays: 367 })).rejects.toThrow(CHECK('staff_leave_types_yearly_days'));
    await expect(add({ sortOrder: 1000 })).rejects.toThrow(CHECK('staff_leave_types_sort_order'));
    await expect(add({ yearlyDays: null })).resolves.toBeTruthy();
    await expect(add({ yearlyDays: 0 })).resolves.toBeTruthy();
    await expect(add({ nameBn: 'নৈমিত্তিক ছুটি' })).rejects.toThrow(UNIQUE);
    // Another institute may use the same name.
    await expect(
      inTenant(b, (tx) =>
        tx.staffLeaveType.create({ data: { tenantId: b.tenantId, nameBn: 'অসুস্থতাজনিত ছুটি' } }),
      ),
    ).resolves.toBeTruthy();
  });

  it.each<[string, Partial<Prisma.StaffLeaveApplicationUncheckedCreateInput>, string]>([
    [
      'to before from',
      { fromDate: day('2026-12-15'), toDate: day('2026-12-14') },
      'staff_leave_applications_dates',
    ],
    [
      'more than 366 days',
      { fromDate: day('2026-01-01'), toDate: day('2027-01-02') },
      'staff_leave_applications_dates',
    ],
    [
      'a day before 2000',
      { fromDate: day('1999-12-31'), toDate: day('2000-01-02') },
      'staff_leave_applications_dates',
    ],
    ['a short reason', { reason: ' ab ' }, 'staff_leave_applications_reason'],
    ['a reason over 500', { reason: 'x'.repeat(501) }, 'staff_leave_applications_reason'],
    [
      'a control character in the reason',
      { reason: 'অসুস্থ\u0007তা' },
      'staff_leave_applications_reason',
    ],
  ])('refuses %s', async (_name, over, rule) => {
    await expect(apply(a, over)).rejects.toThrow(CHECK(rule));
  });

  it('366 days in one application is the most', async () => {
    await expect(
      apply(a, { fromDate: day('2027-01-01'), toDate: day('2027-12-31') }),
    ).resolves.toBeTruthy();
    await expect(
      apply(a, { fromDate: day('2028-01-01'), toDate: day('2028-12-31') }),
    ).resolves.toBeTruthy(); // a leap year: 366 days
  });

  it('one request id once per institute; two institutes may share one', async () => {
    const clientRequestId = randomUUID();
    await apply(a, { clientRequestId });
    await expect(apply(a, { clientRequestId })).rejects.toThrow(UNIQUE);
    await expect(apply(b, { clientRequestId })).resolves.toBeTruthy();
  });

  it('created pending only, with nothing decided, asked, ended or seen', async () => {
    for (const over of [
      { status: 'APPROVED' as const, decidedById: a.adminId, decidedAt: new Date() },
      { decisionNote: 'আগে থেকেই' },
      { decisionSeenAt: new Date() },
      { closeReason: 'অন্য' },
    ]) {
      await expect(apply(a, over)).rejects.toThrow(/STAFF_LEAVE_CREATED_PENDING/);
    }
  });

  it('the paths: pending → approved → withdrawn; pending → refused (with a note); pending → cancelled', async () => {
    const one = await apply(a, { fromDate: day('2027-02-01'), toDate: day('2027-02-02') });
    const two = await apply(a, { fromDate: day('2027-02-03'), toDate: day('2027-02-03') });
    const three = await apply(a, { fromDate: day('2027-02-04'), toDate: day('2027-02-04') });
    await inTenant(a, async (tx) => {
      expect(await approve(tx, one, a.adminId)).toBe(1);
      expect(await withdraw(tx, one, a.adminId)).toBe(1);
    });
    await expect(inTenant(a, (tx) => refuse(tx, two, a.adminId, null))).rejects.toThrow(
      CHECK('staff_leave_applications_status'),
    );
    await inTenant(a, (tx) => refuse(tx, two, a.adminId));
    await inTenant(a, (tx) => cancel(tx, three, a.teacherId));
    // Final: no status moves on, nothing but the seen time changes.
    for (const id of [one, two, three]) {
      await expect(inTenant(a, (tx) => approve(tx, id, a.adminId))).rejects.toThrow(
        /STAFF_LEAVE_FINAL/,
      );
      await expect(
        inTenant(
          a,
          (tx) =>
            tx.$executeRaw`UPDATE staff_leave_applications SET cancel_request_reason = 'x' WHERE id = ${id}::uuid`,
        ),
      ).rejects.toThrow(/STAFF_LEAVE_FINAL|staff_leave_applications_cancel_request/);
      await inTenant(a, (tx) =>
        tx.staffLeaveApplication.update({ where: { id }, data: { decisionSeenAt: new Date() } }),
      );
    }
    // A withdrawal needs its reason.
    const four = await apply(a, { fromDate: day('2027-02-08'), toDate: day('2027-02-08') });
    await inTenant(a, (tx) => approve(tx, four, a.adminId));
    await expect(inTenant(a, (tx) => withdraw(tx, four, a.adminId, null))).rejects.toThrow(
      CHECK('staff_leave_applications_status'),
    );
  });

  it('a status cannot jump: pending → withdrawn, approved → refused, approved → pending', async () => {
    const id = await apply(a, { fromDate: day('2027-03-01'), toDate: day('2027-03-01') });
    await expect(inTenant(a, (tx) => withdraw(tx, id, a.adminId))).rejects.toThrow(
      /STAFF_LEAVE_STATUS/,
    );
    await inTenant(a, (tx) => approve(tx, id, a.adminId));
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET status = 'REFUSED', decision_note = 'না' WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/STAFF_LEAVE_STATUS|STAFF_LEAVE_DECIDED_ONCE/);
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET status = 'PENDING', decided_by_id = NULL, decided_at = NULL WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/STAFF_LEAVE_STATUS/);
    // A decision is written once: not changed to another decider or note afterwards.
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET decision_note = 'পরে লেখা' WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/STAFF_LEAVE_DECIDED_ONCE/);
  });

  it('nobody decides their own: approval, refusal, withdrawal, a cancel request answered (SL-9)', async () => {
    const own = await apply(a, {
      userId: a.adminId,
      appliedById: a.adminId,
      fromDate: day('2027-04-01'),
      toDate: day('2027-04-02'),
    });
    await expect(inTenant(a, (tx) => approve(tx, own, a.adminId))).rejects.toThrow(
      CHECK('staff_leave_applications_not_own'),
    );
    await expect(inTenant(a, (tx) => refuse(tx, own, a.adminId))).rejects.toThrow(
      CHECK('staff_leave_applications_not_own'),
    );
    // Another decider (here the teacher's id stands in for one) may; then the applicant can
    // neither withdraw it, nor accept or decline a cancel request of it.
    await inTenant(a, (tx) => approve(tx, own, a.teacherId));
    await expect(inTenant(a, (tx) => withdraw(tx, own, a.adminId))).rejects.toThrow(
      CHECK('staff_leave_applications_not_own'),
    );
    await inTenant(
      a,
      (tx) =>
        tx.$executeRaw`UPDATE staff_leave_applications SET cancel_requested_at = now() WHERE id = ${own}::uuid`,
    );
    await expect(inTenant(a, (tx) => cancel(tx, own, a.adminId))).rejects.toThrow(
      CHECK('staff_leave_applications_not_own'),
    );
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET cancel_declined_at = now(),
            cancel_declined_by_id = ${a.adminId}::uuid, cancel_decline_note = 'থাকুক'
            WHERE id = ${own}::uuid`,
      ),
    ).rejects.toThrow(CHECK('staff_leave_applications_not_own'));
    // The other decider answers it.
    await inTenant(a, (tx) => cancel(tx, own, a.teacherId));
    // The applicant cancels their own pending application.
    const pending = await apply(a, { fromDate: day('2027-04-05'), toDate: day('2027-04-05') });
    await expect(inTenant(a, (tx) => cancel(tx, pending, a.teacherId))).resolves.toBe(1);
  });

  it('a cancel request only once decided, and its decline whole and after it', async () => {
    const id = await apply(a, { fromDate: day('2027-05-03'), toDate: day('2027-05-03') });
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET cancel_requested_at = now() WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/staff_leave_applications_cancel_request|staff_leave_applications_status/);
    await inTenant(a, (tx) => approve(tx, id, a.adminId));
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET cancel_declined_at = now(),
            cancel_declined_by_id = ${a.adminId}::uuid, cancel_decline_note = 'না, থাকুক'
            WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(CHECK('staff_leave_applications_cancel_request'));
    await inTenant(
      a,
      (tx) =>
        tx.$executeRaw`UPDATE staff_leave_applications SET cancel_requested_at = now(),
          cancel_request_reason = 'যাওয়া হচ্ছে না' WHERE id = ${id}::uuid`,
    );
    await expect(
      inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE staff_leave_applications SET cancel_declined_at = now(),
            cancel_declined_by_id = ${a.adminId}::uuid WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(CHECK('staff_leave_applications_cancel_request'));
    await inTenant(
      a,
      (tx) =>
        tx.$executeRaw`UPDATE staff_leave_applications SET cancel_declined_at = now(),
          cancel_declined_by_id = ${a.adminId}::uuid, cancel_decline_note = 'না, থাকুক'
          WHERE id = ${id}::uuid`,
    );
  });

  it('two approved leaves of one person never overlap; pending ones and other people may', async () => {
    const first = await apply(a, { fromDate: day('2027-06-01'), toDate: day('2027-06-05') });
    const second = await apply(a, { fromDate: day('2027-06-05'), toDate: day('2027-06-07') });
    const after = await apply(a, { fromDate: day('2027-06-06'), toDate: day('2027-06-07') });
    const admins = await apply(a, {
      userId: a.adminId,
      appliedById: a.adminId,
      fromDate: day('2027-06-01'),
      toDate: day('2027-06-05'),
    });
    await inTenant(a, (tx) => approve(tx, first, a.adminId));
    await expect(inTenant(a, (tx) => approve(tx, second, a.adminId))).rejects.toThrow(
      /STAFF_LEAVE_OVERLAP/,
    );
    await expect(inTenant(a, (tx) => approve(tx, after, a.adminId))).resolves.toBe(1);
    await expect(inTenant(a, (tx) => approve(tx, admins, a.teacherId))).resolves.toBe(1);
    // Withdrawn, the days are free again.
    await inTenant(a, (tx) => withdraw(tx, first, a.adminId));
    await expect(inTenant(a, (tx) => approve(tx, second, a.adminId))).rejects.toThrow(
      /STAFF_LEAVE_OVERLAP/,
    ); // still overlaps `after` (6–7 June)
  });

  it('the owner role finds no tenant row to change (forced RLS)', async () => {
    const one = await apply(a, { fromDate: day('2027-07-01'), toDate: day('2027-07-02') });
    const two = await apply(a, { fromDate: day('2027-07-02'), toDate: day('2027-07-03') });
    await inTenant(a, (tx) => approve(tx, one, a.adminId));
    // The owner sees no tenant rows (forced RLS): its update finds nothing, never bypasses.
    expect(
      await owner.$executeRaw`UPDATE staff_leave_applications SET status = 'APPROVED',
        decided_by_id = ${a.adminId}::uuid, decided_at = now() WHERE id = ${two}::uuid`,
    ).toBe(0);
  });

  it('two approvals of overlapping leaves at once: one wins, the other waits and is refused', async () => {
    const one = await apply(a, { fromDate: day('2027-08-02'), toDate: day('2027-08-04') });
    const two = await apply(a, { fromDate: day('2027-08-04'), toDate: day('2027-08-06') });
    const second = appClient();
    try {
      const results = await Promise.allSettled([
        inTenant(a, async (tx) => {
          await approve(tx, one, a.adminId);
          // Hold the approval a moment, so the other waits for this commit.
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(second, a.tenantId, (tx) => approve(tx, two, a.adminId));
        })(),
      ]);
      expect(results[0]!.status).toBe('fulfilled');
      expect(results[1]!.status).toBe('rejected');
      expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/STAFF_LEAVE_OVERLAP/);
    } finally {
      await second.$disconnect();
    }
    await inTenant(a, async (tx) => {
      const rows = await tx.staffLeaveApplication.findMany({
        where: { id: { in: [one, two] } },
        select: { id: true, status: true },
      });
      expect(rows.find((r) => r.id === one)?.status).toBe('APPROVED');
      expect(rows.find((r) => r.id === two)?.status).toBe('PENDING');
    });
  });
});
