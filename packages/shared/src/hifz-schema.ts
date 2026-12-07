import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import {
  HIFZ_LESSON_KINDS,
  HIFZ_MAX_COUNT,
  HIFZ_MAX_LINES,
  HIFZ_MAX_PAGE,
  HIFZ_NOTE_MAX,
  HIFZ_PARA_STATES,
  HIFZ_PARAS,
  HIFZ_QUALITIES,
  hifzSpanProblems,
} from './hifz.js';

// The Hifz API's request schemas, apart from hifz.ts so the browser can use its rules and types
// without loading zod (see dates-schema.ts).

const para = z.number().int().min(1).max(HIFZ_PARAS);
const page = z.number().int().min(1).max(HIFZ_MAX_PAGE);

/** PUT /hifz/lessons: one student's lesson of a kind on a day. Idempotent per submissionId. */
export const hifzLessonSchema = z
  .object({
    studentId: z.uuid(),
    sectionId: z.uuid(),
    date: isoDateSchema,
    kind: z.enum(HIFZ_LESSON_KINDS),
    paraFrom: para,
    pageFrom: page.nullish().transform((v) => v ?? null),
    paraTo: para,
    pageTo: page.nullish().transform((v) => v ?? null),
    lines: z
      .number()
      .int()
      .min(1)
      .max(HIFZ_MAX_LINES)
      .nullish()
      .transform((v) => v ?? null),
    quality: z.enum(HIFZ_QUALITIES),
    mistakes: z.number().int().min(0).max(HIFZ_MAX_COUNT).default(0),
    stumbles: z.number().int().min(0).max(HIFZ_MAX_COUNT).default(0),
    /** লোকমা (HR-1, HR-3): 0–99; left out (or null) the lesson's lokma stays as it is. */
    lokma: z
      .number()
      .int()
      .min(0)
      .max(HIFZ_MAX_COUNT)
      .nullish()
      .transform((v) => v ?? undefined),
    note: z
      .string()
      .trim()
      .max(HIFZ_NOTE_MAX)
      .nullish()
      .transform((v) => v || null),
    completesPara: z.boolean().default(false),
    /** New for every change on the client; a retry with the same id is answered, not re-applied. */
    submissionId: z.uuid(),
    /** The version the client started from; null for a lesson not heard yet that day. */
    baseVersion: z.number().int().min(1).nullable(),
  })
  .superRefine((l, ctx) => {
    for (const problem of hifzSpanProblems(l.kind, l, l.completesPara)) {
      ctx.addIssue({ code: 'custom', message: problem, path: ['paraTo'] });
    }
  });
export type HifzLessonInput = z.input<typeof hifzLessonSchema>;

/** GET /hifz/halaqas/:sectionId/day and GET /hifz/overview. */
export const hifzDateQuerySchema = z.object({ date: isoDateSchema.optional() });

/** POST /hifz/lessons/:id/void (OWNER/ADMIN). */
export const hifzVoidSchema = z.object({ reason: z.string().trim().min(3).max(300) });

/** PUT /hifz/students/:id/paras/:para: a para's state set by hand. */
export const hifzParaStateSchema = z.object({
  state: z.enum(HIFZ_PARA_STATES),
  weak: z.boolean(),
  /** For MEMORIZED: when (today when left out). Ignored otherwise. */
  memorizedOn: isoDateSchema.nullish().transform((v) => v ?? null),
});
export type HifzParaStateInput = z.input<typeof hifzParaStateSchema>;
