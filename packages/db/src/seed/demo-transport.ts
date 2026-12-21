import {
  addDays,
  dateToDb,
  normalizeBdPhone,
  vehicleRegistrationKey,
  type IsoDate,
  type TransportVehicleKind,
} from '@jantrik/shared';
import type { TenantTx } from '../tenancy/context.js';
import { dhakaAt, seedDay, staffUser, type DemoContext } from './demo-common.js';

// Transport's demo data (phase 2 item 5, docs/transport.md): Shapla's bus and microbus, a route
// for each with its stops in order and times, and ten students riding: Tasnim and Tahmid (the demo
// guardian's children) on the Mirpur route's first stop, Arpita on the Mohammadpur route, and
// seven of class 6 ক. Rafi Ahmed (9 ক roll 2) stays off transport: the Playwright spec assigns
// him. One student moved routes ten days before the seed day, for the history.

export interface TransportSeedResult {
  vehicles: number;
  routes: number;
  stops: number;
  riders: number;
}

const VEHICLES: {
  registrationNo: string;
  kind: TransportVehicleKind;
  seats: number;
  driverName: string;
  driverPhone: string;
  helperName?: string;
  helperPhone?: string;
}[] = [
  {
    registrationNo: 'ঢাকা মেট্রো-ব ১১-২২৩৩',
    kind: 'BUS',
    seats: 40,
    driverName: 'আব্দুল করিম',
    driverPhone: '01751000101',
    helperName: 'জসিম উদ্দিন',
    helperPhone: '01751000102',
  },
  {
    registrationNo: 'ঢাকা মেট্রো-ছ ১২-৪৫৬৭',
    kind: 'MICROBUS',
    seats: 12,
    driverName: 'রহিম মিয়া',
    driverPhone: '01751000201',
  },
];

/** [name, code, vehicle index, stops: [name, landmark, pickup, drop]] */
const ROUTES: [string, string, number, [string, string | null, string, string][]][] = [
  [
    'মিরপুর রুট',
    'R-1',
    0,
    [
      ['মিরপুর ১০ গোলচত্বর', 'মেট্রো স্টেশনের নিচে', '07:00', '14:10'],
      ['কাজীপাড়া', null, '07:10', '14:00'],
      ['শেওড়াপাড়া', 'বাসস্ট্যান্ডের পাশে', '07:18', '13:52'],
      ['আগারগাঁও', null, '07:30', '13:40'],
    ],
  ],
  [
    'মোহাম্মদপুর রুট',
    'R-2',
    1,
    [
      ['মোহাম্মদপুর বাসস্ট্যান্ড', null, '07:05', '14:05'],
      ['আসাদগেট', 'আড়ংয়ের সামনে', '07:15', '13:55'],
      ['ধানমন্ডি ২৭', null, '07:25', '13:45'],
    ],
  ],
];

/** [student code, route index, stop index] */
const RIDERS: [string, number, number][] = [
  ['SHS-2026-0001', 0, 0],
  ['SHS-2026-0002', 0, 0],
  ['SHS-2026-0102', 0, 1],
  ['SHS-2026-0103', 0, 1],
  ['SHS-2026-0104', 0, 2],
  ['SHS-2026-0105', 0, 3],
  ['SHS-2026-0003', 1, 0],
  ['SHS-2026-0106', 1, 1],
  ['SHS-2026-0107', 1, 1],
  ['SHS-2026-0108', 1, 2],
];

/** The student who moved: from the Mohammadpur route's last stop to their stop above. */
const MOVED = 'SHS-2026-0105';

export async function seedShaplaTransport(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<TransportSeedResult> {
  const tenantId = ctx.tenantId;
  const owner = staffUser(ctx, '01711000001');
  const year = await tx.academicYear.findFirstOrThrow({
    where: { isCurrent: true },
    select: { startDate: true, endDate: true },
  });
  const today = seedDay(year);
  const at = (day: IsoDate, time = '09:30') => dhakaAt(day, time);
  const phone = (raw: string) => normalizeBdPhone(raw)!;

  const vehicles: string[] = [];
  for (const v of VEHICLES) {
    const row = await tx.transportVehicle.create({
      data: {
        tenantId,
        registrationNo: v.registrationNo,
        registrationKey: vehicleRegistrationKey(v.registrationNo),
        kind: v.kind,
        seats: v.seats,
        driverName: v.driverName,
        driverPhone: phone(v.driverPhone),
        helperName: v.helperName ?? null,
        helperPhone: v.helperPhone ? phone(v.helperPhone) : null,
        createdById: owner,
        createdAt: at(addDays(today, -60)),
      },
      select: { id: true },
    });
    vehicles.push(row.id);
  }

  const stops: { routeId: string; stopIds: string[] }[] = [];
  let stopCount = 0;
  for (const [name, code, vehicle, list] of ROUTES) {
    const route = await tx.transportRoute.create({
      data: {
        tenantId,
        name,
        code,
        vehicleId: vehicles[vehicle]!,
        createdById: owner,
        createdAt: at(addDays(today, -60)),
      },
      select: { id: true },
    });
    const stopIds: string[] = [];
    for (const [i, [stopName, landmark, pickupTime, dropTime]] of list.entries()) {
      const s = await tx.transportStop.create({
        data: {
          tenantId,
          routeId: route.id,
          name: stopName,
          landmark,
          pickupTime,
          dropTime,
          sortOrder: i,
        },
        select: { id: true },
      });
      stopIds.push(s.id);
      stopCount += 1;
    }
    stops.push({ routeId: route.id, stopIds });
  }

  const student = async (code: string) =>
    (await tx.student.findFirstOrThrow({ where: { studentCode: code }, select: { id: true } })).id;
  const assign = (
    studentId: string,
    route: number,
    stop: number,
    fromDate: IsoDate,
    ended?: IsoDate,
  ) =>
    tx.transportAssignment.create({
      data: {
        tenantId,
        studentId,
        routeId: stops[route]!.routeId,
        stopId: stops[route]!.stopIds[stop]!,
        fromDate: dateToDb(fromDate),
        startedById: owner,
        startedAt: at(fromDate),
        ...(ended
          ? {
              toDate: dateToDb(ended),
              endedAt: at(addDays(ended, 1)),
              endedById: owner,
              endReason: 'MOVED' as const,
            }
          : {}),
      },
    });

  const started = addDays(today, -40);
  for (const [code, route, stop] of RIDERS) {
    const id = await student(code);
    if (code === MOVED) {
      const movedOn = addDays(today, -10);
      await assign(id, 1, 2, started, addDays(movedOn, -1));
      await assign(id, route, stop, movedOn);
    } else {
      await assign(id, route, stop, started);
    }
  }
  return {
    vehicles: VEHICLES.length,
    routes: ROUTES.length,
    stops: stopCount,
    riders: RIDERS.length,
  };
}
