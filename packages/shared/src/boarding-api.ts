/**
 * Boarding API (madrasa pack 2b, docs/boarding.md): request schemas and response shapes. Dates
 * are `YYYY-MM-DD` in the institute's timezone. The rules live in boarding.ts; the charges are fee
 * dues (fees.ts, fees-api.ts).
 */
import { z } from 'zod';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { MAX_ROOM_CAPACITY, MEAL_KINDS, normalizeSeatLabel, type MealKind } from './boarding.js';
import { hasUnsafeText } from './donations.js';

const safe = { message: 'Invisible or control characters are not allowed' };
/** A required single-line text, checked before trimming (trim would drop a hidden character). */
const text = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .min(min)
    .max(max);
/** An optional single-line text: empty clears it (null). */
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), safe)
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

/** An id as Postgres prints it (lower case): the locks' keys are text (review round 2 of #55). */
const id = () => z.uuid().transform((v) => v.toLowerCase());

/** A seat label: typed loosely, stored as `A-12` (an identifier, ASCII); empty = no label. */
const seatLabelSchema = z
  .string()
  .transform((value, ctx) => {
    if (value.trim() === '') return null;
    const label = normalizeSeatLabel(value);
    if (!label) {
      ctx.addIssue({ code: 'custom', message: 'A seat label is 1–10 letters, digits or -' });
      return z.NEVER;
    }
    return label;
  })
  .nullable()
  .optional();

// ─────────────────────────── Rooms ───────────────────────────

/** POST /boarding/rooms (OWNER/ADMIN). */
export const createBoardingRoomSchema = z.object({
  name: text(1, 40),
  building: optionalText(40),
  floor: optionalText(20),
  capacity: z.number().int().min(1).max(MAX_ROOM_CAPACITY),
  note: optionalText(200),
});
export type CreateBoardingRoomInput = z.input<typeof createBoardingRoomSchema>;

/** PATCH /boarding/rooms/:id (OWNER/ADMIN): a capacity below today's or a later day's use is 409. */
export const updateBoardingRoomSchema = z.object({
  name: text(1, 40).optional(),
  building: optionalText(40),
  floor: optionalText(20),
  capacity: z.number().int().min(1).max(MAX_ROOM_CAPACITY).optional(),
  note: optionalText(200),
  isActive: z.boolean().optional(),
});

export interface BoardingStudentRef {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
}

export interface BoardingOccupant {
  allotmentId: string;
  student: BoardingStudentRef;
  seatLabel: string | null;
  fromDate: IsoDate;
  /** Set when the seat already has an end date (still held today). */
  toDate: IsoDate | null;
}

export interface BoardingRoomView {
  id: string;
  name: string;
  building: string | null;
  floor: string | null;
  capacity: number;
  note: string | null;
  isActive: boolean;
  /** Seats held today. */
  occupants: BoardingOccupant[];
  free: number;
}

/** GET /boarding/rooms: rooms with today's occupants (the occupancy and free seats report). */
export interface BoardingRoomsResponse {
  today: IsoDate;
  rooms: BoardingRoomView[];
  totals: { capacity: number; occupied: number; free: number };
}

// ─────────────────────────── Allotments ───────────────────────────

/** POST /boarding/allotments (OWNER/ADMIN): a seat from a day (back-dating allowed). */
export const createAllotmentSchema = z.object({
  studentId: id(),
  roomId: id(),
  seatLabel: seatLabelSchema,
  fromDate: isoDateSchema,
});
export type CreateAllotmentInput = z.input<typeof createAllotmentSchema>;

/**
 * POST /boarding/allotments/:id/move (OWNER/ADMIN): the seat ends the day before `onDate` and the
 * new one starts on it (MB-3), in one step: the month is charged once.
 */
export const moveAllotmentSchema = z.object({
  roomId: id(),
  seatLabel: seatLabelSchema,
  onDate: isoDateSchema,
});

/**
 * PATCH /boarding/allotments/:id/end (OWNER/ADMIN): the last day the seat is held. An end may
 * only move earlier; the day before the start removes an allotment made by mistake. Later boarding
 * dues nobody paid are cancelled; a paid one refuses the end (409 PAID_BOARDING_DUE, MB-7).
 */
export const endAllotmentSchema = z.object({
  toDate: isoDateSchema,
  reason: text(3, 200),
});

export const allotmentsQuerySchema = z.object({
  studentId: id().optional(),
  roomId: id().optional(),
});

export interface BoardingAllotmentView {
  id: string;
  student: BoardingStudentRef;
  room: { id: string; name: string };
  seatLabel: string | null;
  fromDate: IsoDate;
  toDate: IsoDate | null;
  endReason: string | null;
  /** Ended the day before it began: removed as a mistake (never held). */
  removed: boolean;
}

/** A boarding or meal due the fees module cancelled because a seat or a membership ended. */
export interface CancelledBoardingDue {
  id: string;
  periodKey: string;
  dueDate: IsoDate;
  head: { id: string; nameBn: string; nameEn: string };
}

/**
 * A due an admin cancelled (fees' own cancel) whose month a new seat or membership holds: fees
 * never makes an admin-cancelled due again, so that month stays uncharged (MB-18). A month a seat's
 * or membership's end cancelled (cancelled_unheld) is not listed: it is made again (review round 1
 * of #55).
 */
export interface UnchargedBoardingDue {
  periodKey: string;
  dueDate: IsoDate;
  head: { id: string; nameBn: string; nameEn: string };
}

/**
 * GET /boarding/allotments/:id/end-preview?toDate and /boarding/meal-members/:id/end-preview: what
 * an end on that day would do, changing nothing: the unpaid later dues it cancels, and the dues
 * with money on them that refuse it (409 PAID_BOARDING_DUE until the payment is voided).
 */
export interface BoardingEndPreview {
  cancels: CancelledBoardingDue[];
  blockedBy: CancelledBoardingDue[];
}

export const endPreviewQuerySchema = z.object({ toDate: isoDateSchema });

export interface BoardingChangeResult<T> {
  item: T;
  cancelledDues: CancelledBoardingDue[];
  unchargedDues: UnchargedBoardingDue[];
}

// ─────────────────────────── Meal plans ───────────────────────────

const mealsSchema = z
  .array(z.enum(MEAL_KINDS))
  .min(1)
  .max(MEAL_KINDS.length)
  .refine((m) => new Set(m).size === m.length, { message: 'A meal is listed twice' })
  .transform((m) => MEAL_KINDS.filter((k) => m.includes(k)));

/** POST /boarding/meal-plans (OWNER/ADMIN). */
export const createMealPlanSchema = z.object({
  nameBn: text(1, 80),
  nameEn: optionalText(80),
  meals: mealsSchema,
});
export type CreateMealPlanInput = z.input<typeof createMealPlanSchema>;

/** PATCH /boarding/meal-plans/:id (OWNER/ADMIN). */
export const updateMealPlanSchema = z.object({
  nameBn: text(1, 80).optional(),
  nameEn: optionalText(80),
  meals: mealsSchema.optional(),
  isActive: z.boolean().optional(),
});

export interface MealPlanView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  meals: MealKind[];
  isActive: boolean;
  /** Members today. */
  members: number;
}

/** POST /boarding/meal-plans/:id/members (OWNER/ADMIN): one plan per student at a time (MB-5). */
export const createMealMemberSchema = z.object({
  studentId: id(),
  fromDate: isoDateSchema,
});

/** PATCH /boarding/meal-members/:id/end (OWNER/ADMIN): as a seat's end (MB-7). */
export const endMealMemberSchema = endAllotmentSchema;

export interface MealPlanMemberView {
  id: string;
  student: BoardingStudentRef;
  plan: { id: string; nameBn: string; nameEn: string | null };
  fromDate: IsoDate;
  toDate: IsoDate | null;
  endReason: string | null;
  removed: boolean;
}

// ─────────────────────────── Absences and the kitchen ───────────────────────────

export const boardingDateQuerySchema = z.object({ date: isoDateSchema.optional() });

/** POST /boarding/absences (OWNER/ADMIN): a member misses a meal (counts only: MB-10). */
export const createMealAbsenceSchema = z.object({
  studentId: id(),
  date: isoDateSchema,
  meal: z.enum(MEAL_KINDS),
  reason: optionalText(200),
});

export interface MealAbsenceView {
  id: string;
  student: BoardingStudentRef;
  date: IsoDate;
  meal: MealKind;
  reason: string | null;
}

/** GET /boarding/absences?date: the day's sheet (members with their meals, and the absences). */
export interface MealAbsenceSheet {
  date: IsoDate;
  members: {
    student: BoardingStudentRef;
    plan: { id: string; nameBn: string };
    meals: MealKind[];
  }[];
  absences: MealAbsenceView[];
}

/** GET /boarding/kitchen?date: how many eat each meal (MB-16). */
export interface KitchenCountView {
  date: IsoDate;
  meals: { meal: MealKind; members: number; absent: number; count: number }[];
}

// ─────────────────────────── One boarder ───────────────────────────

/** GET /boarding/students/:id: a student's seats and meal plans (their charges: the fee ledger). */
export interface BoarderView {
  today: IsoDate;
  student: BoardingStudentRef;
  allotments: BoardingAllotmentView[];
  memberships: MealPlanMemberView[];
}
