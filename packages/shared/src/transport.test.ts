import { describe, expect, it } from 'vitest';
import {
  changeDateProblem,
  earliestChangeDate,
  lastDayBefore,
  overCapacity,
  seatsBelowRiders,
  stopOrderProblem,
  vehicleRegistrationKey,
} from './transport.js';
import {
  assignTransportSchema,
  createTransportStopSchema,
  createTransportVehicleSchema,
  endTransportAssignmentSchema,
  orderTransportStopsSchema,
  transportCandidatesQuerySchema,
  updateTransportRouteSchema,
  updateTransportVehicleSchema,
} from './transport-schema.js';

// Transport's rules (phase 2 item 5, docs/plans/phase2.md → P2-5).

const A = '0190a0b1-0000-7000-8000-000000000001';
const B = '0190a0b1-0000-7000-8000-000000000002';

describe('registration numbers (P2-5.3)', () => {
  it('one plate typed many ways is one key: case, digits, spaces, hyphens and dots', () => {
    const key = vehicleRegistrationKey('ঢাকা মেট্রো-ব ১১-২২৩৩');
    expect(key).toBe('ঢাকামেট্রোব112233');
    expect(vehicleRegistrationKey('ঢাকা মেট্রো ব 11 2233')).toBe(key);
    expect(vehicleRegistrationKey('ঢাকা.মেট্রো–ব ১১২২৩৩')).toBe(key);
    expect(vehicleRegistrationKey('dhaka metro-ba 11-2233')).toBe('DHAKAMETROBA112233');
    expect(vehicleRegistrationKey('Dhaka Metro BA 112233')).toBe('DHAKAMETROBA112233');
  });

  it('nothing but spaces, hyphens and dots is no number', () => {
    expect(vehicleRegistrationKey(' - . ')).toBe('');
    const r = createTransportVehicleSchema.safeParse({
      registrationNo: '- -',
      seats: 40,
      driverName: 'করিম',
      driverPhone: '01711000999',
    });
    expect(r.success).toBe(false);
  });
});

describe('dates of a change (P2-5.5)', () => {
  const today = '2026-12-19';
  it('today or up to 30 days back, never ahead', () => {
    expect(changeDateProblem(today, today)).toBeNull();
    expect(changeDateProblem('2026-11-19', today)).toBeNull();
    expect(changeDateProblem('2026-11-18', today)).toBe('START_DATE');
    expect(changeDateProblem('2026-12-20', today)).toBe('START_DATE');
  });

  it('never before the first day of the assignment it closes', () => {
    expect(changeDateProblem('2026-12-10', today, '2026-12-10')).toBeNull();
    expect(changeDateProblem('2026-12-09', today, '2026-12-10')).toBe('START_DATE');
    expect(earliestChangeDate(today)).toBe('2026-11-19');
    expect(earliestChangeDate(today, '2026-12-10')).toBe('2026-12-10');
    expect(earliestChangeDate(today, '2026-10-01')).toBe('2026-11-19');
  });

  it('the old stop ends the day before', () => {
    expect(lastDayBefore('2026-12-01')).toBe('2026-11-30');
  });
});

describe('capacity (P2-5.6)', () => {
  it('more riders than seats is over; a route without a vehicle has no limit', () => {
    expect(overCapacity(40, 39, 1)).toBe(false);
    expect(overCapacity(40, 40, 1)).toBe(true);
    expect(overCapacity(40, 30, 11)).toBe(true);
    expect(overCapacity(null, 500, 10)).toBe(false);
    // Adding nobody is never over, even past an earlier override.
    expect(overCapacity(40, 45, 0)).toBe(false);
  });

  it('fewer seats than riders is over', () => {
    expect(seatsBelowRiders(30, 31)).toBe(true);
    expect(seatsBelowRiders(30, 30)).toBe(false);
  });
});

describe('the order of stops (P2-5.4)', () => {
  it('exactly the active stops, each once', () => {
    expect(stopOrderProblem([B, A], [A, B])).toBeNull();
    expect(stopOrderProblem([A, A], [A, B])).toBe('DUPLICATE');
    expect(stopOrderProblem([A], [A, B])).toBe('MISMATCH');
    expect(stopOrderProblem([A, B], [A])).toBe('MISMATCH');
  });

  it('the schema refuses a stop twice', () => {
    expect(orderTransportStopsSchema.safeParse({ ids: [A, A] }).success).toBe(false);
    expect(orderTransportStopsSchema.safeParse({ ids: [A, B] }).success).toBe(true);
  });
});

describe('request schemas', () => {
  it('a vehicle: phones normalised (Bangla digits too), names trimmed, empties null', () => {
    const v = createTransportVehicleSchema.parse({
      registrationNo: ' ঢাকা মেট্রো-ব ১১-২২৩৩ ',
      seats: '৪০',
      driverName: ' করিম মিয়া ',
      driverPhone: '০১৭১১-০০০৯৯৯',
      helperName: '',
      helperPhone: '',
      note: '',
    });
    expect(v).toEqual({
      registrationNo: 'ঢাকা মেট্রো-ব ১১-২২৩৩',
      kind: 'BUS',
      seats: 40,
      driverName: 'করিম মিয়া',
      driverPhone: '+8801711000999',
      helperName: null,
      helperPhone: null,
      note: null,
    });
    for (const bad of [
      { seats: 0 },
      { seats: 101 },
      { driverPhone: '12345' },
      { helperPhone: '017' },
      { kind: 'TRAIN' },
      { driverName: 'করিম\nমিয়া' },
    ]) {
      const r = createTransportVehicleSchema.safeParse({
        registrationNo: 'ঢাকা ১',
        seats: 40,
        driverName: 'করিম',
        driverPhone: '01711000999',
        ...bad,
      });
      expect(r.success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an edit changes only what it names', () => {
    expect(updateTransportVehicleSchema.parse({ seats: 30 })).toEqual({
      seats: 30,
      confirmOverCapacity: false,
    });
    expect(updateTransportRouteSchema.parse({ vehicleId: null })).toEqual({
      vehicleId: null,
      confirmOverCapacity: false,
    });
    expect(
      updateTransportRouteSchema.parse({ isActive: false, confirmOverCapacity: true }),
    ).toEqual({ isActive: false, confirmOverCapacity: true });
  });

  it('a stop: times as HH:MM, Bangla digits accepted, each optional', () => {
    expect(
      createTransportStopSchema.parse({ name: 'মিরপুর ১০', pickupTime: '০৭:১০', dropTime: '' }),
    ).toEqual({ name: 'মিরপুর ১০', landmark: null, pickupTime: '07:10', dropTime: null });
    for (const t of ['7:10', '24:00', '07:60', 'সকাল']) {
      expect(createTransportStopSchema.safeParse({ name: 'x', pickupTime: t }).success, t).toBe(
        false,
      );
    }
  });

  it('assigning: 1 to 100 students, each once, a date with Bangla digits', () => {
    const r = assignTransportSchema.parse({
      stopId: A,
      studentIds: [B],
      fromDate: '২০২৬-১২-০১',
    });
    expect(r).toEqual({
      stopId: A,
      studentIds: [B],
      fromDate: '2026-12-01',
      confirmOverCapacity: false,
    });
    expect(assignTransportSchema.safeParse({ stopId: A, studentIds: [] }).success).toBe(false);
    expect(assignTransportSchema.safeParse({ stopId: A, studentIds: [B, B] }).success).toBe(false);
    expect(endTransportAssignmentSchema.parse({})).toEqual({});
  });

  it('the picker needs a class, a section or a name', () => {
    expect(transportCandidatesQuerySchema.safeParse({}).success).toBe(false);
    expect(transportCandidatesQuerySchema.safeParse({ q: ' ' }).success).toBe(false);
    expect(transportCandidatesQuerySchema.safeParse({ classLevelId: A }).success).toBe(true);
  });
});
