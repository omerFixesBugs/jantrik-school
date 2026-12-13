/**
 * The exam invigilation roster (workload item 9, decisions IV-1 to IV-3): who sits in each exam
 * room at each sitting (a date and start time of the exam's papers). docs/exams.md → Invigilation.
 */
import type { PersonRef } from './attendance.js';
import type { IsoDate } from './dates.js';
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
   * Duties whose sitting or room is gone (a paper moved, the seat plan redone): kept until removed
   * or, for generated ones, the next generation; never printed nor shown to the teacher.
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
