import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { HIFZ_MAX_PAGE, HIFZ_PARAS } from './hifz.js';
import {
  HIFZ_REMARK_MAX,
  HIFZ_SHABINA_MAX_COUNT,
  hifzShabinaProblems,
  hifzTilawatProblems,
  isHifzWeekStart,
} from './hifz-register.js';
import { monthSchema } from './reports.js';

// The Hifz register's request schemas (build program item 5), apart from hifz-register.ts so the
// browser can use its rules and types without loading zod (see dates-schema.ts).

const para = z
  .number()
  .int()
  .min(1)
  .max(HIFZ_PARAS)
  .nullish()
  .transform((v) => v ?? null);
const page = z
  .number()
  .int()
  .min(1)
  .max(HIFZ_MAX_PAGE)
  .nullish()
  .transform((v) => v ?? null);
const remark = z
  .string()
  .trim()
  .max(HIFZ_REMARK_MAX)
  .nullish()
  .transform((v) => v || null);
const count = z.number().int().min(0).max(HIFZ_SHABINA_MAX_COUNT).default(0);

/**
 * PUT /hifz/tilawat: one student's tilawat and remark of a day (HR-4). A span (pages optional) or
 * none; empty everywhere clears it. Idempotent per submissionId, as a lesson.
 */
export const hifzTilawatSchema = z
  .object({
    studentId: z.uuid(),
    sectionId: z.uuid(),
    date: isoDateSchema,
    paraFrom: para,
    pageFrom: page,
    paraTo: para,
    pageTo: page,
    remark,
    submissionId: z.uuid(),
    /** The version the client started from; null for a day with no record yet. */
    baseVersion: z.number().int().min(1).nullable(),
  })
  .superRefine((t, ctx) => {
    for (const problem of hifzTilawatProblems(t)) {
      ctx.addIssue({ code: 'custom', message: problem, path: ['paraTo'] });
    }
  });
export type HifzTilawatInput = z.input<typeof hifzTilawatSchema>;

/** PUT /hifz/shabina: one student's week, stored by its Saturday (HR-5). Idempotent. */
export const hifzShabinaSchema = z
  .object({
    studentId: z.uuid(),
    sectionId: z.uuid(),
    weekStart: isoDateSchema.refine(isHifzWeekStart, 'A week starts on a Saturday'),
    parasSet: z.number().int().min(0).max(HIFZ_PARAS),
    parasRecited: z.number().int().min(0).max(HIFZ_PARAS),
    lokma: count,
    mistakes: count,
    remark,
    submissionId: z.uuid(),
    baseVersion: z.number().int().min(1).nullable(),
  })
  .superRefine((s, ctx) => {
    for (const problem of hifzShabinaProblems(s)) {
      ctx.addIssue({ code: 'custom', message: problem, path: ['parasRecited'] });
    }
  });
export type HifzShabinaInput = z.input<typeof hifzShabinaSchema>;

/** GET /hifz/halaqas/:sectionId/week: the week of any day (this week when left out). */
export const hifzWeekQuerySchema = z.object({ weekOf: isoDateSchema.optional() });

/** GET /hifz/students/:id/month and the guardian's: a YYYY-MM month (this month when left out). */
export const hifzMonthQuerySchema = z.object({ month: monthSchema.optional() });

/** PUT /hifz/settings (OWNER/ADMIN). */
export const hifzSettingsSchema = z.object({ guardianView: z.boolean() });
export type HifzSettingsInput = z.input<typeof hifzSettingsSchema>;
