/**
 * The exam invigilation roster (workload item 9, decisions IV-1 to IV-3): who sits in each exam
 * room at each sitting (a date and start time of the exam's papers). docs/exams.md → Invigilation.
 */
import { z } from 'zod';
import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import type { CodedRef } from './exams-api.js';
import type { ExamStatus } from './exams.js';

export const INVIGILATION_ROLES = ['CHIEF', 'ASSISTANT'] as const;
export type InvigilationRole = (typeof INVIGILATION_ROLES)[number];

/** IV-1: a room of more than this many seats gets two invigilators by default, others one. */
export const INVIGILATION_LARGE_ROOM = 40;
/** The most invigilators one room can be given in a sitting. */
export const MAX_INVIGILATORS_PER_ROOM = 4;

/** IV-1's default for a room of `capacity` seats. */
export function defaultInvigilators(capacity: number): number {
  return capacity > INVIGILATION_LARGE_ROOM ? 2 : 1;
}

export interface InvigilationDutyView {
  id: string;
  teacher: PersonRef;
  role: InvigilationRole;
  /** Set or changed by hand: a regeneration keeps it (IV-3). */
  byHand: boolean;
  /** The teacher is on approved leave that day (a leave approved after the duty was given). */
  away: boolean;
  /** A paper sat in the room is a subject the teacher teaches to that class (IV-2). */
  ownSubject: boolean;
}

export interface InvigilationRoomView {
  room: { id: string; name: string; capacity: number };
  /** Seated candidates of the classes sitting a paper now. */
  candidates: number;
  /** IV-1's default for the room. */
  suggested: number;
  duties: InvigilationDutyView[];
}

export interface InvigilationSittingView {
  date: IsoDate;
  startTime: string;
  papers: { classLevel: CodedRef; subject: CodedRef }[];
  rooms: InvigilationRoomView[];
}

export interface InvigilationStaleDuty extends InvigilationDutyView {
  date: IsoDate;
  startTime: string;
  room: { id: string; name: string };
}

export interface InvigilationTeacher extends PersonRef {
  role: 'OWNER' | 'ADMIN' | 'TEACHER';
  /** Duties in this exam. */
  duties: number;
}

export interface InvigilationRoster {
  exam: { id: string; nameBn: string; nameEn: string; status: ExamStatus };
  institute: { name: string };
  sittings: InvigilationSittingView[];
  /**
   * Duties set by hand whose sitting or room is gone (a paper moved, the seat plan redone): kept
   * until removed, never printed.
   */
  stale: InvigilationStaleDuty[];
  /** Staff who can be given a duty (teachers; admins and owners by hand), with their counts. */
  teachers: InvigilationTeacher[];
  /** Papers of the exam without a date or start time: they are in no sitting yet. */
  unscheduledPapers: number;
  /** Enrolled candidates without a seat: their rooms are unknown. */
  unseated: number;
}

/** A teacher's own duties from today, for their dashboard ("my day"). */
export interface MyInvigilationDuty {
  id: string;
  exam: { id: string; nameBn: string; nameEn: string };
  date: IsoDate;
  startTime: string;
  room: { id: string; name: string };
  role: InvigilationRole;
  /** The others in the same room and sitting. */
  colleagues: (PersonRef & { role: InvigilationRole })[];
}

const timeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM');

/** Generate (or regenerate, IV-3) the roster; `perRoom` overrides IV-1's default per room. */
export const generateInvigilationSchema = z.strictObject({
  perRoom: z
    .array(
      z.strictObject({
        roomId: z.uuid(),
        count: z.int().min(0).max(MAX_INVIGILATORS_PER_ROOM),
      }),
    )
    .max(500)
    .refine((rs) => new Set(rs.map((r) => r.roomId)).size === rs.length, 'A room is listed twice')
    .default([]),
});
export type GenerateInvigilationInput = z.infer<typeof generateInvigilationSchema>;

/** Add a duty by hand. */
export const addInvigilationSchema = z.strictObject({
  date: isoDateSchema,
  startTime: timeSchema,
  roomId: z.uuid(),
  teacherId: z.uuid(),
  role: z.enum(INVIGILATION_ROLES),
});
export type AddInvigilationInput = z.infer<typeof addInvigilationSchema>;

/** Give a duty to another teacher, or change its role (it becomes a hand-set duty). */
export const updateInvigilationSchema = z
  .strictObject({
    teacherId: z.uuid().optional(),
    role: z.enum(INVIGILATION_ROLES).optional(),
  })
  .refine((v) => v.teacherId !== undefined || v.role !== undefined, 'Nothing to change');
export type UpdateInvigilationInput = z.infer<typeof updateInvigilationSchema>;

/** Swap the teachers of two duties (both become hand-set). */
export const swapInvigilationSchema = z
  .strictObject({ a: z.uuid(), b: z.uuid() })
  .refine((v) => v.a !== v.b, 'Two different duties');
export type SwapInvigilationInput = z.infer<typeof swapInvigilationSchema>;
