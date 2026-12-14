import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import {
  DIARY_BODY_MAX,
  DIARY_CHECK_NOTE_MAX,
  DIARY_CHECK_STATUSES,
  DIARY_COPY_MAX,
  DIARY_KINDS,
  DIARY_REASON_MAX,
  DIARY_REASON_MIN,
  DIARY_EVENING_TIME_RE,
} from './diary.js';
import { ROUTINE_TEXT_HIDDEN as HIDDEN } from './routine.js';

// The class diary API's request schemas, apart from diary.ts so the browser can use its rules and
// types without loading zod (see dates-schema.ts).

const nullableId = z
  .uuid()
  .nullish()
  .transform((v) => v ?? null);

/** Plain text as typed, trimmed at the ends; never empty, never a NUL (HW-7). */
const bodySchema = z
  .string()
  .trim()
  .min(1)
  .max(DIARY_BODY_MAX)
  .refine((v) => /\S/u.test(v) && !v.includes('\u0000'), 'Write something');

/** GET /diary/day: a section's day (today when left out). */
export const diaryDayQuerySchema = z.object({
  sectionId: z.uuid(),
  date: isoDateSchema.optional(),
});

/** PUT /diary/entries: one entry of a section's day, idempotent per submissionId. */
export const diaryEntrySchema = z.object({
  sectionId: z.uuid(),
  /** Null: the section's general note. */
  subjectId: nullableId,
  date: isoDateSchema,
  kind: z.enum(DIARY_KINDS),
  body: bodySchema,
  /** Homework only: the day after to 30 days after (checked by the service). */
  dueOn: isoDateSchema.nullish().transform((v) => v ?? null),
  /** New for every change on the client; a retry with the same id is answered, not re-applied. */
  submissionId: z.uuid(),
  /** The version the client started from; null for a key with no live entry. */
  baseVersion: z.number().int().min(1).nullable(),
});
export type DiaryEntryInput = z.input<typeof diaryEntrySchema>;

/** POST /diary/entries/:id/withdraw. */
export const diaryWithdrawSchema = z.object({
  reason: z.string().trim().min(DIARY_REASON_MIN).max(DIARY_REASON_MAX),
});
export type DiaryWithdrawInput = z.input<typeof diaryWithdrawSchema>;

/** POST /me/children/:id/diary/read (DI-3c): the entries the guardian's page has shown. */
export const diaryReadSchema = z.object({ entryIds: z.array(z.uuid()).max(500) }).strict();
export type DiaryReadInput = z.input<typeof diaryReadSchema>;

/** GET /diary/week: seven days from `from` (the six days before today and today when left out). */
export const diaryWeekQuerySchema = z.object({
  sectionId: z.uuid(),
  from: isoDateSchema.optional(),
});

/** GET /diary/overview: a day (today when left out). */
export const diaryOverviewQuerySchema = z.object({ date: isoDateSchema.optional() });

/** GET /me/children/:id/diary: seven days ending on `to` (today when left out). */
export const childDiaryQuerySchema = z.object({ to: isoDateSchema.optional() });

/**
 * POST /diary/entries/:id/images/copy: the entry's photos onto these entries of the same day,
 * subject and kind in the class's other sections (after "also post to").
 */
export const diaryImageCopySchema = z.object({
  entryIds: z
    .array(z.uuid())
    .min(1)
    .max(DIARY_COPY_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'Each entry once'),
});
export type DiaryImageCopyInput = z.input<typeof diaryImageCopySchema>;

/**
 * PUT /diary/entries/:id/checks: every student of the sheet once (the service compares with the
 * roster: 409 ROSTER_CHANGED), idempotent per submissionId, `baseVersion` null for a first save.
 */
export const diaryChecksSchema = z.object({
  submissionId: z.uuid(),
  baseVersion: z.number().int().min(1).nullable(),
  rows: z
    .array(
      z.object({
        studentId: z.uuid(),
        status: z.enum(DIARY_CHECK_STATUSES),
        note: z
          .string()
          .trim()
          .max(DIARY_CHECK_NOTE_MAX)
          .refine((v) => !HIDDEN.test(v), 'Plain text only')
          .nullish()
          .transform((v) => (v ? v : null)),
      }),
    )
    .max(500)
    .refine(
      (rows) => new Set(rows.map((r) => r.studentId)).size === rows.length,
      'Each student once',
    ),
});
export type DiaryChecksInput = z.input<typeof diaryChecksSchema>;

/**
 * What a photo change expects at the position (DI-1): `empty` (an add never replaces another
 * writer's photo) or the photo's id (a remove or replace never hits one that changed meanwhile).
 * Otherwise 409 POSITION_TAKEN with the entry as it is now. Left out: no check.
 */
export const diaryImageExpectSchema = z.object({
  expect: z.union([z.literal('empty'), z.uuid().transform((id) => id.toLowerCase())]).optional(),
});
export type DiaryImageExpect = z.output<typeof diaryImageExpectSchema>['expect'];

/**
 * PUT /diary/settings (OWNER/ADMIN). The time's format here; the quiet hours are the service's 422
 * `QUIET_HOURS`, so the screen can say why. `baseVersion` is the version read (0: no row yet).
 */
export const diarySettingsSchema = z
  .object({
    eveningSms: z.boolean(),
    eveningTime: z.string().regex(DIARY_EVENING_TIME_RE),
    baseVersion: z.number().int().min(0),
  })
  .strict();
export type DiarySettingsInput = z.output<typeof diarySettingsSchema>;
