/**
 * Transport's request schemas (phase 2 item 5, docs/plans/phase2.md → P2-5); its views and rules:
 * transport.ts. Every limit matches a CHECK on the transport tables.
 */
import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { bdPhoneSchema } from './phone-schema.js';
import { timeOfDaySchema } from './setup.js';
import {
  TRANSPORT_LIMITS as L,
  TRANSPORT_VEHICLE_KINDS,
  vehicleRegistrationKey,
} from './transport.js';

/**
 * Plain text as the CHECKs take it: line breaks only where `breaks` (a pasted `\r\n` becomes
 * `\n`), no other control or direction-override character, trimmed, something besides spaces.
 */
const plain = (max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => [...v].length <= max, { message: `At most ${max} characters` });

/** Optional text: empty or missing is null. */
const optional = (max: number, breaks: boolean) =>
  z
    .union([z.literal(''), z.null(), plain(max, breaks)])
    .optional()
    .transform((v) => v || null);

const id = z.uuid().transform((v) => v.toLowerCase());

/** A Bangla-digit date typed in is accepted too (০১ → 01). */
const date = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v),
  isoDateSchema,
);

/** A whole number typed with Bangla digits too. */
const int = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? Number(toAsciiDigits(v.trim())) : v),
    z.number().int().min(min).max(max),
  );

/** An optional mobile number: empty or missing is null; otherwise E.164 or refused. */
const optionalPhone = z
  .union([z.literal(''), z.null(), bdPhoneSchema])
  .optional()
  .transform((v) => v || null);

/** An optional "HH:MM" (Bangla digits accepted): empty or missing is null. */
const optionalTime = z
  .union([z.literal(''), z.null(), timeOfDaySchema])
  .optional()
  .transform((v) => v || null);

/** The registration number: plain text with something besides spaces, hyphens and dots. */
const registrationNo = plain(L.registrationNo, false).refine(
  (v) => vehicleRegistrationKey(v).length > 0,
  { message: 'invalid_registration_no' },
);

/** OWNER/ADMIN confirm going over a vehicle's seats (P2-5.6); audited. */
const confirmOverCapacity = z.boolean().default(false);

// ───────────────────────────── Vehicles ─────────────────────────────

const vehicleFields = {
  registrationNo,
  kind: z.enum(TRANSPORT_VEHICLE_KINDS).default('BUS'),
  seats: int(L.seatsMin, L.seatsMax),
  driverName: plain(L.personName, false),
  driverPhone: bdPhoneSchema,
  helperName: optional(L.personName, false),
  helperPhone: optionalPhone,
  note: optional(L.note, true),
};

/** POST /transport/vehicles (OWNER/ADMIN, P2-5.3). */
export const createTransportVehicleSchema = z.object(vehicleFields).strict();
export type CreateTransportVehicleInput = z.input<typeof createTransportVehicleSchema>;
export type CreateTransportVehicle = z.output<typeof createTransportVehicleSchema>;

/**
 * PATCH /transport/vehicles/:id (OWNER/ADMIN): the details changed, turned off or on. Fewer seats
 * than its riders is 409 `VEHICLE_FULL` unless `confirmOverCapacity`.
 */
export const updateTransportVehicleSchema = z
  .object({ ...vehicleFields, kind: z.enum(TRANSPORT_VEHICLE_KINDS), isActive: z.boolean() })
  .partial()
  .extend({ confirmOverCapacity })
  .strict();
export type UpdateTransportVehicleInput = z.input<typeof updateTransportVehicleSchema>;
export type UpdateTransportVehicle = z.output<typeof updateTransportVehicleSchema>;

// ───────────────────────────── Routes and stops ─────────────────────────────

const routeFields = {
  name: plain(L.routeName, false),
  code: optional(L.routeCode, false),
  vehicleId: id.nullish().transform((v) => v ?? null),
  note: optional(L.note, true),
};

/** POST /transport/routes (OWNER/ADMIN, P2-5.4): a new route has no riders yet. */
export const createTransportRouteSchema = z.object(routeFields).strict();
export type CreateTransportRouteInput = z.input<typeof createTransportRouteSchema>;
export type CreateTransportRoute = z.output<typeof createTransportRouteSchema>;

/**
 * PATCH /transport/routes/:id (OWNER/ADMIN): details, the vehicle (or none), turned off or on.
 * A vehicle (or opening the route again) that would carry more than its seats is 409
 * `VEHICLE_FULL` unless `confirmOverCapacity`.
 */
export const updateTransportRouteSchema = z
  .object({ ...routeFields, isActive: z.boolean() })
  .partial()
  .extend({ confirmOverCapacity })
  .strict();
export type UpdateTransportRouteInput = z.input<typeof updateTransportRouteSchema>;
export type UpdateTransportRoute = z.output<typeof updateTransportRouteSchema>;

const stopFields = {
  name: plain(L.stopName, false),
  landmark: optional(L.landmark, false),
  pickupTime: optionalTime,
  dropTime: optionalTime,
};

/** POST /transport/routes/:id/stops (OWNER/ADMIN): a stop at the end of the route. */
export const createTransportStopSchema = z.object(stopFields).strict();
export type CreateTransportStopInput = z.input<typeof createTransportStopSchema>;
export type CreateTransportStop = z.output<typeof createTransportStopSchema>;

/** PATCH /transport/stops/:id (OWNER/ADMIN): details, turned off (only when empty) or on. */
export const updateTransportStopSchema = z
  .object({ ...stopFields, isActive: z.boolean() })
  .partial()
  .strict();
export type UpdateTransportStopInput = z.input<typeof updateTransportStopSchema>;
export type UpdateTransportStop = z.output<typeof updateTransportStopSchema>;

/** PUT /transport/routes/:id/stops/order (OWNER/ADMIN): the route's active stops, in order. */
export const orderTransportStopsSchema = z
  .object({ ids: z.array(id).min(1).max(L.stops) })
  .strict()
  .refine((v) => new Set(v.ids).size === v.ids.length, {
    message: 'Each stop once',
    path: ['ids'],
  });
export type OrderTransportStops = z.output<typeof orderTransportStopsSchema>;

// ───────────────────────────── Students ─────────────────────────────

/**
 * POST /transport/assignments (OWNER/ADMIN, P2-5.5): students to one stop from a date (today when
 * omitted; up to 30 days back). A student on another stop is moved; one already on this stop is
 * left as is.
 */
export const assignTransportSchema = z
  .object({
    stopId: id,
    studentIds: z.array(id).min(1).max(L.studentsAtOnce),
    fromDate: date.optional(),
    confirmOverCapacity,
  })
  .strict()
  .refine((v) => new Set(v.studentIds).size === v.studentIds.length, {
    message: 'Each student once',
    path: ['studentIds'],
  });
export type AssignTransportInput = z.input<typeof assignTransportSchema>;
export type AssignTransport = z.output<typeof assignTransportSchema>;

/**
 * POST /transport/assignments/:id/end (OWNER/ADMIN): the student no longer rides from `fromDate`
 * (today when omitted; up to 30 days back, not before the assignment's first day).
 */
export const endTransportAssignmentSchema = z.object({ fromDate: date.optional() }).strict();
export type EndTransportAssignment = z.output<typeof endTransportAssignmentSchema>;

/** GET /transport/candidates: this year's students of a class (and section), or by name. */
export const transportCandidatesQuerySchema = z
  .object({
    classLevelId: z.uuid().optional(),
    sectionId: z.uuid().optional(),
    q: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((v) => v || undefined),
  })
  .refine((v) => v.classLevelId || v.sectionId || v.q, {
    message: 'A class, a section or a name',
    path: ['classLevelId'],
  });
export type TransportCandidatesQuery = z.output<typeof transportCandidatesQuerySchema>;

/** GET /transport/routes/:id/roster.csv: the headings' language. */
export const transportRosterCsvQuerySchema = z.object({
  locale: z.enum(['bn', 'en']).default('bn'),
});
