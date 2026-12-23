import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createStudent, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 5, transport (docs/plans/phase2.md → P2-5): forced RLS on the four transport tables
// in two institutes; every composite key stays inside the institute (the vehicle, the route, the
// stop with its route, the student); the grants (nothing is deleted, an assignment's history
// columns and a stop's route never change); the CHECKs; one open assignment per student; one
// active route of a name; one vehicle per registration number. Runs as jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  studentId: string;
  vehicleId: string;
  routeId: string;
  stopId: string;
}

describe('transport RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  const vehicleData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    registrationNo: `ঢাকা মেট্রো-ব ${randomUUID().slice(0, 4)}`,
    registrationKey: `K${randomUUID().slice(0, 8).toUpperCase()}`,
    seats: 40,
    driverName: 'করিম মিয়া',
    driverPhone: '+8801711000999',
    createdById: s.userId,
    ...over,
  });

  /** An institute with a staff member, a student, a vehicle, a route on it and one stop. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    const { student } = await createStudent(app, tenantId, `S-${randomUUID().slice(0, 6)}`);
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const vehicle = await tx.transportVehicle.create({
        data: {
          tenantId,
          registrationNo: 'ঢাকা মেট্রো-ব ১১-২২৩৩',
          registrationKey: 'ঢাকামেট্রোব112233',
          seats: 40,
          driverName: 'করিম মিয়া',
          driverPhone: '+8801711000999',
          createdById: userId,
        },
      });
      const route = await tx.transportRoute.create({
        data: { tenantId, name: 'মিরপুর রুট', vehicleId: vehicle.id, createdById: userId },
      });
      const stop = await tx.transportStop.create({
        data: { tenantId, routeId: route.id, name: 'মিরপুর ১০', pickupTime: '07:10' },
      });
      return {
        tenantId,
        userId,
        studentId: student.id,
        vehicleId: vehicle.id,
        routeId: route.id,
        stopId: stop.id,
      };
    });
  };

  const assignmentData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    studentId: s.studentId,
    routeId: s.routeId,
    stopId: s.stopId,
    fromDate: new Date('2026-10-01'),
    startedById: s.userId,
    ...over,
  });
  const assign = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) =>
      tx.transportAssignment.create({ data: assignmentData(s, over) }),
    );
  const closed = (s: Side) => ({
    toDate: new Date('2026-10-09'),
    endedAt: new Date(),
    endedById: s.userId,
    endReason: 'MOVED' as const,
  });
  const newStudent = async (s: Side) =>
    (await createStudent(app, s.tenantId, `S-${randomUUID().slice(0, 6)}`)).student.id;

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's rows", async () => {
    const row = await assign(a, closed(a));
    expect(await app.transportVehicle.findMany()).toEqual([]);
    expect(await app.transportRoute.findMany()).toEqual([]);
    expect(await app.transportStop.findMany()).toEqual([]);
    expect(await app.transportAssignment.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.transportVehicle.findMany({ where: { id: a.vehicleId } })).toEqual([]);
      expect(await tx.transportRoute.findMany({ where: { id: a.routeId } })).toEqual([]);
      expect(await tx.transportStop.findMany({ where: { id: a.stopId } })).toEqual([]);
      expect(await tx.transportAssignment.findMany({ where: { id: row.id } })).toEqual([]);
      expect(
        (await tx.transportVehicle.updateMany({ where: { id: a.vehicleId }, data: { seats: 1 } }))
          .count,
      ).toBe(0);
      expect(
        (await tx.transportRoute.updateMany({ where: { id: a.routeId }, data: { name: 'x' } }))
          .count,
      ).toBe(0);
      expect(
        (
          await tx.transportStop.updateMany({
            where: { id: a.stopId },
            data: { isActive: false },
          })
        ).count,
      ).toBe(0);
    });
    // B cannot write a row into A.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportVehicle.create({ data: vehicleData(b, { tenantId: a.tenantId }) }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportRoute.create({
          data: { tenantId: a.tenantId, name: 'অন্য', createdById: b.userId },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportStop.create({ data: { tenantId: a.tenantId, routeId: a.routeId, name: 'x' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportAssignment.create({ data: assignmentData(a) }),
      ),
    ).rejects.toThrow(RLS);
  });

  it("B's rows cannot point at A's vehicle, route, stop or student", async () => {
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportRoute.create({
          data: {
            tenantId: b.tenantId,
            name: 'ধার',
            vehicleId: a.vehicleId,
            createdById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.transportStop.create({ data: { tenantId: b.tenantId, routeId: a.routeId, name: 'x' } }),
      ),
    ).rejects.toThrow(FK);
    await expect(assign(b, { studentId: a.studentId })).rejects.toThrow(FK);
    await expect(assign(b, { stopId: a.stopId, routeId: a.routeId })).rejects.toThrow(FK);
    // An assignment's route is its stop's: another route of the same institute is refused.
    const other = await withTenant(app, a.tenantId, (tx) =>
      tx.transportRoute.create({
        data: { tenantId: a.tenantId, name: 'অন্য রুট', createdById: a.userId },
      }),
    );
    await expect(assign(a, { studentId: await newStudent(a), routeId: other.id })).rejects.toThrow(
      FK,
    );
  });

  it("nothing is deleted; an assignment keeps its history, a stop its route, a vehicle's creator stays", async () => {
    const studentId = await newStudent(a);
    const row = await assign(a, { studentId });
    const t = a.tenantId;
    await expect(
      withTenant(app, t, (tx) => tx.transportAssignment.delete({ where: { id: row.id } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.transportStop.delete({ where: { id: a.stopId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.transportRoute.delete({ where: { id: a.routeId } })),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) => tx.transportVehicle.delete({ where: { id: a.vehicleId } })),
    ).rejects.toThrow(DENIED);
    const otherRoute = await withTenant(app, t, (tx) =>
      tx.transportRoute.create({ data: { tenantId: t, name: 'দ্বিতীয়', createdById: a.userId } }),
    );
    for (const data of [
      { studentId: a.studentId },
      { fromDate: new Date('2026-09-01') },
      { startedById: b.userId },
      { stopId: a.stopId },
    ]) {
      await expect(
        withTenant(app, t, (tx) => tx.transportAssignment.update({ where: { id: row.id }, data })),
      ).rejects.toThrow(DENIED);
    }
    await expect(
      withTenant(app, t, (tx) =>
        tx.transportStop.update({ where: { id: a.stopId }, data: { routeId: otherRoute.id } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.transportVehicle.update({ where: { id: a.vehicleId }, data: { createdById: b.userId } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t, (tx) =>
        tx.transportRoute.update({ where: { id: a.routeId }, data: { createdById: b.userId } }),
      ),
    ).rejects.toThrow(DENIED);
    // The columns that do change, change: the vehicle's details, the stop's, the closing.
    await withTenant(app, t, (tx) =>
      tx.transportVehicle.update({
        where: { id: a.vehicleId },
        data: { seats: 45, helperName: 'রহিম', helperPhone: '+8801811000998' },
      }),
    );
    await withTenant(app, t, (tx) =>
      tx.transportStop.update({
        where: { id: a.stopId },
        data: { dropTime: '13:40', sortOrder: 3, landmark: 'মসজিদের সামনে' },
      }),
    );
    await withTenant(app, t, (tx) =>
      tx.transportAssignment.update({ where: { id: row.id }, data: closed(a) }),
    );
  });

  it('one open assignment per student; a closed one does not count', async () => {
    const studentId = await newStudent(a);
    await assign(a, { studentId, ...closed(a) });
    await assign(a, { studentId });
    await expect(assign(a, { studentId })).rejects.toThrow(UNIQUE);
    // Another institute's student is its own.
    await assign(b, { studentId: await newStudent(b) });
  });

  it('one active route of a name; one vehicle per registration key in an institute', async () => {
    const route = (s: Side, name: string, isActive = true) =>
      withTenant(app, s.tenantId, (tx) =>
        tx.transportRoute.create({
          data: { tenantId: s.tenantId, name, isActive, createdById: s.userId },
        }),
      );
    await route(a, 'উত্তরা');
    await expect(route(a, 'উত্তরা')).rejects.toThrow(UNIQUE);
    // A route turned off keeps its name; a new one may take it, and another institute's too.
    await route(a, 'উত্তরা', false);
    await route(b, 'উত্তরা');

    const vehicle = (s: Side, registrationKey: string) =>
      withTenant(app, s.tenantId, (tx) =>
        tx.transportVehicle.create({ data: vehicleData(s, { registrationKey }) }),
      );
    await vehicle(a, 'DHAKAMETROBA1234');
    await expect(vehicle(a, 'DHAKAMETROBA1234')).rejects.toThrow(UNIQUE);
    await vehicle(b, 'DHAKAMETROBA1234');
  });

  it('the CHECKs: phones, seats, the key, names, times, closing all at once', async () => {
    const vehicle = (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.transportVehicle.create({ data: vehicleData(a, over) }),
      );
    for (const bad of [
      { driverPhone: '01711000999' },
      { driverPhone: '+8801211000999' },
      { helperPhone: '+880171100099' },
      { seats: 0 },
      { seats: 101 },
      { registrationKey: 'dhaka1' },
      { registrationKey: 'DHAKA 1' },
      { registrationKey: 'DHAKA-1' },
      { registrationKey: 'DHAKA.1' },
      { registrationKey: 'ঢাকা১১' },
      { registrationKey: '' },
      { registrationNo: ' ঢাকা' },
      { registrationNo: 'x'.repeat(41) },
      { driverName: '' },
      { driverName: 'করিম\nমিয়া' },
      { helperName: ' ' },
      { note: ' নোট' },
    ]) {
      await expect(vehicle(bad), JSON.stringify(bad)).rejects.toThrow(CHECK);
    }
    await vehicle({ note: 'সকালে দুই ট্রিপ\nবিকেলে এক ট্রিপ', kind: 'MINIBUS', seats: 100 });

    const route = (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.transportRoute.create({
          data: {
            tenantId: a.tenantId,
            name: `রুট ${randomUUID()}`,
            createdById: a.userId,
            ...over,
          },
        }),
      );
    await expect(route({ name: 'রুট ' })).rejects.toThrow(CHECK);
    await expect(route({ code: 'x'.repeat(21) })).rejects.toThrow(CHECK);
    await route({ code: 'R-2' });

    const stop = (over: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.transportStop.create({
          data: { tenantId: a.tenantId, routeId: a.routeId, name: 'স্টপ', ...over },
        }),
      );
    for (const bad of [
      { pickupTime: '7:10' },
      { pickupTime: '24:00' },
      { dropTime: '13:60' },
      { dropTime: '১৩:৪০' },
      { sortOrder: -1 },
      { name: '' },
      { landmark: 'x'.repeat(201) },
    ]) {
      await expect(stop(bad), JSON.stringify(bad)).rejects.toThrow(CHECK);
    }
    await stop({ pickupTime: '06:45', dropTime: '14:05' });

    const studentId = await newStudent(a);
    // Closed with every column, or none of them.
    await expect(assign(a, { studentId, toDate: new Date('2026-10-05') })).rejects.toThrow(CHECK);
    await expect(
      assign(a, { studentId, endedAt: new Date(), endedById: a.userId, endReason: 'REMOVED' }),
    ).rejects.toThrow(CHECK);
    // The last day is at least the day before the first.
    await expect(
      assign(a, { studentId, ...closed(a), toDate: new Date('2026-09-29') }),
    ).rejects.toThrow(CHECK);
    await assign(a, { studentId, ...closed(a), toDate: new Date('2026-09-30') });
  });
});
