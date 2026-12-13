import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import {
  bellProblems,
  CLASS_ROOM_CAPACITY_MAX,
  CLASS_ROOM_NAME_MAX,
  normalizeClock,
  ROUTINE_LABEL_MAX,
  ROUTINE_MAX_CELLS,
  ROUTINE_MAX_PERIODS,
  ROUTINE_NOTE_MAX,
  ROUTINE_PERIOD_KINDS,
  ROUTINE_TEXT_HIDDEN,
  ROUTINE_VERSION_NOTE_MAX,
  routineSlotKey,
  type RoutinePeriodKind,
} from './routine.js';

// The class routine API's request schemas (docs/plans/class-routine.md), apart from routine.ts so
// the browser can use its rules and types without loading zod.

/** Plain text as the database CHECK takes it: no control, bidi or separator character. */
const plain = (max: number) =>
  z
    .string()
    // Before trimming: trim() would quietly drop a byte order mark or a separator at the ends.
    .refine((v) => !ROUTINE_TEXT_HIDDEN.test(v) && isPlainText(v, false), {
      message: 'invalid_characters',
    })
    .trim()
    .max(max);
/** Optional text: empty or null clears it. */
const optionalText = (max: number) =>
  plain(max)
    .nullish()
    .transform((v) => v || null);

/** A whole number typed with Bangla or ASCII digits, or sent as a number. */
const wholeNumber = (min: number, max: number) =>
  z
    .union([z.number(), z.string().transform((v) => Number(toAsciiDigits(v.trim()) || NaN))])
    .pipe(z.number().int().min(min).max(max));

const optionalId = z
  .uuid()
  .nullish()
  .transform((v) => v ?? null);

/** A time of day typed in either digits ("৯.৩০"), stored as "HH:MM". */
const clock = z.string().transform((v, ctx) => {
  const value = normalizeClock(v);
  if (value === null) {
    ctx.addIssue({ code: 'custom', message: 'invalid_time' });
    return z.NEVER;
  }
  return value;
});

export const createRoutineVersionSchema = z.object({
  academicYearId: z.uuid(),
  validFrom: isoDateSchema,
  note: optionalText(ROUTINE_VERSION_NOTE_MAX),
  /** Copy the bell (and, from the same year, every cell) of this version. */
  copyFromId: optionalId,
});

export const updateRoutineVersionSchema = z.object({
  note: optionalText(ROUTINE_VERSION_NOTE_MAX),
});

export const routineVersionsQuerySchema = z.object({ yearId: z.uuid().optional() });

const bellPeriod = z.object({
  id: optionalId,
  kind: z.enum(ROUTINE_PERIOD_KINDS as [RoutinePeriodKind, ...RoutinePeriodKind[]]),
  label: optionalText(ROUTINE_LABEL_MAX),
  shiftId: optionalId,
  startTime: clock,
  endTime: clock,
});

/** A version's bell, saved as a whole (RT-3): no overlap, start before end, at most 30. */
export const routineBellSchema = z
  .object({ periods: z.array(bellPeriod).max(ROUTINE_MAX_PERIODS) })
  .superRefine((value, ctx) => {
    for (const p of bellProblems(value.periods)) {
      if (p.kind === 'ORDER') {
        ctx.addIssue({
          code: 'custom',
          message: 'end_before_start',
          path: ['periods', p.index, 'endTime'],
        });
      } else if (p.kind === 'OVERLAP') {
        ctx.addIssue({
          code: 'custom',
          message: 'overlap',
          path: ['periods', p.index, 'startTime'],
        });
      } else if (p.kind === 'TIME') {
        ctx.addIssue({
          code: 'custom',
          message: 'invalid_time',
          path: ['periods', p.index, p.field],
        });
      }
    }
    const ids = value.periods.map((p) => p.id).filter((id): id is string => id !== null);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate_period', path: ['periods'] });
    }
  });

export const classRoomSchema = z.object({
  name: plain(CLASS_ROOM_NAME_MAX).min(1),
  capacity: wholeNumber(1, CLASS_ROOM_CAPACITY_MAX)
    .nullish()
    .transform((v) => v ?? null),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export const updateClassRoomSchema = z.object({
  name: plain(CLASS_ROOM_NAME_MAX).min(1).optional(),
  capacity: wholeNumber(1, CLASS_ROOM_CAPACITY_MAX).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});

const routineCell = z
  .object({
    weekday: z.number().int().min(1).max(7),
    periodId: z.uuid(),
    subjectId: optionalId,
    teacherId: optionalId,
    roomId: optionalId,
    note: optionalText(ROUTINE_NOTE_MAX),
  })
  .refine((c) => c.subjectId !== null || c.note !== null, {
    message: 'empty_cell',
    path: ['subjectId'],
  });

/** A section's whole week (RT-14): one cell per day and period. */
export const routineWeekSaveSchema = z
  .object({
    revision: z.string().max(128),
    cells: z.array(routineCell).max(ROUTINE_MAX_CELLS),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.cells.forEach((c, i) => {
      const key = routineSlotKey(c.weekday, c.periodId);
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate_slot', path: ['cells', i] });
      }
      seen.add(key);
    });
  });

export const routineEditorQuerySchema = z.object({ sectionId: z.uuid() });

/** Which version a week shows: one by id, or the one in force on a date (default: today's). */
export const routineWeekQuerySchema = z.object({
  versionId: z.uuid().optional(),
  date: isoDateSchema.optional(),
});

export const routineCsvQuerySchema = z
  .object({
    kind: z.enum(['section', 'teacher', 'room', 'master', 'my']),
    id: z.uuid().optional(),
    versionId: z.uuid().optional(),
    date: isoDateSchema.optional(),
    locale: z.enum(['bn', 'en']).default('bn'),
  })
  .refine((q) => q.kind === 'master' || q.kind === 'my' || q.id !== undefined, {
    message: 'id_required',
    path: ['id'],
  });

export const childRoutineQuerySchema = z.object({ date: isoDateSchema.optional() });

/** GET /routine/substitutes?date (default: today). */
export const substitutesQuerySchema = z.object({ date: isoDateSchema.optional() });

/** PUT /routine/substitutes: a substitute for a cell on a date (replaces the cell's one). */
export const assignSubstituteSchema = z.strictObject({
  date: isoDateSchema,
  entryId: z.uuid(),
  substituteId: z.uuid(),
  /** Left out: a change of substitute keeps the note; empty or null clears it. */
  note: plain(200)
    .nullish()
    .transform((v) => (v === undefined ? undefined : v || null)),
});
export type AssignSubstituteInput = z.output<typeof assignSubstituteSchema>;
