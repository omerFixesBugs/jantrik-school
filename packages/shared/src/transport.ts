import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

// Transport (phase 2 item 5, docs/plans/phase2.md → P2-5, docs/transport.md): the institute's
// vehicles with their drivers' contacts, routes of ordered stops, and which student rides from
// which stop. No zod here (the browser imports it); the request schemas are in
// transport-schema.ts.

// ───────────────────────────── Kinds and limits ─────────────────────────────

/** What a vehicle is (P2-5.3). */
export const TRANSPORT_VEHICLE_KINDS = [
  'BUS',
  'MINIBUS',
  'MICROBUS',
  'VAN',
  'CNG',
  'OTHER',
] as const;
export type TransportVehicleKind = (typeof TRANSPORT_VEHICLE_KINDS)[number];

/** How an assignment ended (P2-5.5). */
export const TRANSPORT_ASSIGNMENT_ENDS = ['MOVED', 'REMOVED'] as const;
export type TransportAssignmentEnd = (typeof TRANSPORT_ASSIGNMENT_ENDS)[number];

/** Limits; each matches a CHECK on the transport tables (or is the API's own rule). */
export const TRANSPORT_LIMITS = {
  registrationNo: 40,
  seatsMin: 1,
  seatsMax: 100,
  personName: 100,
  note: 500,
  routeName: 100,
  routeCode: 20,
  stopName: 100,
  landmark: 200,
  /** Stops on one route. */
  stops: 100,
  /** A start (or a change) at most this many days back (P2-5.5). */
  backdateDays: 30,
  /** Students assigned to one stop at once (P2-5.5). */
  studentsAtOnce: 100,
  /** A student's earlier assignments on their page. */
  history: 20,
  /** Students the picker lists at once. */
  candidates: 300,
  /** Students a route's page, its print and its CSV list at most (a route without a vehicle has no
   * seat limit); `truncated` says when more ride. */
  rosterRows: 2000,
} as const;

// ───────────────────────────── Rules ─────────────────────────────

/**
 * A registration number as the duplicate check reads it (P2-5.3): Bangla digits as ASCII, ASCII
 * letters in upper case, without spaces, dots or hyphens ("ঢাকা মেট্রো-ব ১১-২২৩৩" and "ঢাকা
 * মেট্রো ব 112233" are one vehicle). Empty when nothing is left.
 */
export function vehicleRegistrationKey(raw: string): string {
  return toAsciiDigits(raw)
    .replace(/[\s.\-\u2010-\u2015]/gu, '')
    .replace(/[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Whether a change may take effect on `date` (P2-5.5): today or up to 30 days back, and never
 * before `earliest` (the first day of the assignment it closes). `START_DATE` or null.
 */
export function changeDateProblem(
  date: IsoDate,
  today: IsoDate,
  earliest: IsoDate | null = null,
): 'START_DATE' | null {
  if (date > today) return 'START_DATE';
  if (date < addDays(today, -TRANSPORT_LIMITS.backdateDays)) return 'START_DATE';
  if (earliest !== null && date < earliest) return 'START_DATE';
  return null;
}

/** The earliest date a change may take effect (`earliest` the closed assignment's first day). */
export function earliestChangeDate(today: IsoDate, earliest: IsoDate | null = null): IsoDate {
  const back = addDays(today, -TRANSPORT_LIMITS.backdateDays);
  return earliest !== null && earliest > back ? earliest : back;
}

/** The last day on the old stop when a change takes effect on `date` (the day before). */
export const lastDayBefore = (date: IsoDate): IsoDate => addDays(date, -1);

/**
 * Over a vehicle's seats (P2-5.6): `adding` more riders on top of `riders` would pass `seats`. A
 * route without a vehicle (`seats` null) has no limit; adding nobody is never over, even when an
 * earlier override left the vehicle over.
 */
export const overCapacity = (seats: number | null, riders: number, adding: number): boolean =>
  seats !== null && adding > 0 && riders + adding > seats;

/** Lowering a vehicle's seats below the riders it carries now is over capacity too (P2-5.6). */
export const seatsBelowRiders = (seats: number, riders: number): boolean => riders > seats;

/**
 * A new order of a route's stops (P2-5.4): exactly its active stops, each once. `null` when
 * fine, else what is wrong.
 */
export function stopOrderProblem(
  ids: readonly string[],
  activeIds: readonly string[],
): 'DUPLICATE' | 'MISMATCH' | null {
  if (new Set(ids).size !== ids.length) return 'DUPLICATE';
  const want = new Set(activeIds);
  if (ids.length !== want.size || ids.some((id) => !want.has(id))) return 'MISMATCH';
  return null;
}

// ───────────────────────────── Views ─────────────────────────────

interface Named {
  id: string;
  nameBn: string;
  nameEn: string | null;
}

/** A vehicle as a route and a guardian see it: its number and who drives it. */
export interface TransportVehicleRef {
  id: string;
  registrationNo: string;
  kind: TransportVehicleKind;
  seats: number;
  driverName: string;
  /** E.164; shown as 01XXX-XXXXXX (`formatBdPhone`). */
  driverPhone: string;
  helperName: string | null;
  helperPhone: string | null;
  isActive: boolean;
}

/** GET /transport/vehicles: a vehicle with its routes and how many ride it. */
export interface TransportVehicleView extends TransportVehicleRef {
  note: string | null;
  /** Open assignments on its active routes (P2-5.6). */
  riders: number;
  /** Its active routes. */
  routes: { id: string; name: string; code: string | null }[];
}

/** A stop of a route, in order. */
export interface TransportStopView {
  id: string;
  name: string;
  landmark: string | null;
  /** "HH:MM" on the institute's clock. */
  pickupTime: string | null;
  dropTime: string | null;
  sortOrder: number;
  isActive: boolean;
  /** Students riding from it now (open assignments). */
  riders: number;
}

/** GET /transport/routes: a route with its vehicle, stops and counts. */
export interface TransportRouteListItem {
  id: string;
  name: string;
  code: string | null;
  note: string | null;
  isActive: boolean;
  vehicle: TransportVehicleRef | null;
  /** Riders on the vehicle across its active routes (null without a vehicle, P2-5.6). */
  vehicleRiders: number | null;
  /** Riders on this route (open assignments). */
  riders: number;
  /** Every stop, active first in order, then those turned off. */
  stops: TransportStopView[];
}

/** A student on a route's roster. */
export interface TransportRider {
  assignmentId: string;
  studentId: string;
  nameBn: string | null;
  nameEn: string | null;
  /** ASCII. */
  studentCode: string;
  /** This year's class, section and roll (null when not enrolled this year). */
  classLevel: Named | null;
  section: { id: string; name: string } | null;
  roll: number | null;
  /** The primary guardian's phone: OWNER/ADMIN only (P2-5.2), else null. */
  guardianPhone: string | null;
  fromDate: IsoDate;
}

/** A stop on the route page, with its students. */
export interface TransportRosterStop extends TransportStopView {
  students: TransportRider[];
}

/** GET /transport/routes/:id: the route page and the driver's print. */
export interface TransportRouteDetail extends Omit<TransportRouteListItem, 'stops'> {
  today: IsoDate;
  stops: TransportRosterStop[];
  /** Open assignments of students who left (no current enrolment), to close (P2-5.5). */
  left: (TransportRider & { stop: { id: string; name: string } })[];
  /** Whether the guardians' phones are shown (OWNER/ADMIN). */
  phones: boolean;
  /** More students ride than the page lists (`TRANSPORT_LIMITS.rosterRows`); the counts are whole. */
  truncated: boolean;
}

/** One assignment as the student's page and the guardian's card show it. */
export interface TransportAssignmentView {
  id: string;
  route: { id: string; name: string; code: string | null };
  stop: {
    id: string;
    name: string;
    landmark: string | null;
    pickupTime: string | null;
    dropTime: string | null;
  };
  vehicle: TransportVehicleRef | null;
  fromDate: IsoDate;
  /** The last day on it (closed only). */
  toDate: IsoDate | null;
  endReason: TransportAssignmentEnd | null;
}

/** GET /transport/students/:id (staff): the current route and stop, and the earlier ones. */
export interface StudentTransport {
  today: IsoDate;
  current: TransportAssignmentView | null;
  history: TransportAssignmentView[];
}

/** GET /me/children/:id/transport (the guardian, P2-5.2): read-only. */
export interface ChildTransport {
  assignment: TransportAssignmentView | null;
}

/** GET /transport/classes: the active classes with this year's sections. */
export interface TransportClassOption extends Named {
  sections: { id: string; name: string }[];
}

/** GET /transport/candidates: a student with a current enrolment, and where they ride now. */
export interface TransportCandidate {
  studentId: string;
  nameBn: string | null;
  nameEn: string | null;
  studentCode: string;
  classLevel: Named;
  section: { id: string; name: string } | null;
  roll: number | null;
  current: {
    assignmentId: string;
    routeId: string;
    routeName: string;
    stopId: string;
    stopName: string;
  } | null;
}

/** POST /transport/assignments: what happened to each student. */
export interface TransportAssignResult {
  today: IsoDate;
  /** Newly on transport. */
  assigned: number;
  /** Moved from another stop. */
  moved: number;
  /** Already on this stop: left as they were. */
  unchanged: number;
}

/** The body of a 409 VEHICLE_FULL (P2-5.6). */
export interface TransportVehicleFull {
  code: 'VEHICLE_FULL';
  seats: number;
  riders: number;
  adding: number;
}
