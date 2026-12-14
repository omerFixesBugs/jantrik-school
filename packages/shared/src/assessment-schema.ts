import { z } from 'zod';
import {
  ABSENT_RULES,
  ASSESSMENT_AGGREGATIONS,
  ASSESSMENT_KINDS,
  ASSESSMENT_LIMITS,
  FEED_MARKS,
  assessmentSchemeProblems,
} from './assessment.js';
import {
  ASSESSMENT_KEY_RE,
  ASSESSMENT_NAME_MAX,
  assessmentSpecOf,
  findAssessmentPreset,
  type AssessmentSchemeContent,
} from './assessment-api.js';
import { isoDateSchema } from './dates-schema.js';
import { isPlainText } from './documents/layout.js';

// Names print on report cards: no control or invisible characters, no broken surrogates.
const name = z
  .string()
  .trim()
  .min(1)
  .max(ASSESSMENT_NAME_MAX)
  .refine((v) => isPlainText(v, false), { message: 'PLAIN_TEXT' });
const key = z.string().regex(ASSESSMENT_KEY_RE);
// Numbers are checked by assessmentSchemeProblems (whole, within the limits), with its reasons.
const count = z.number().finite();

const componentSchema = z.object({
  key,
  nameBn: name,
  nameEn: name,
  kind: z.enum(ASSESSMENT_KINDS),
  fullMarks: count,
  instances: count,
  aggregation: z.enum(ASSESSMENT_AGGREGATIONS),
  bestN: count.nullable(),
  weight: count,
  absentRule: z.enum(ABSENT_RULES),
  /** A feed's points table (FA4); its exact marks and range are the scheme check's. */
  points: z.partialRecord(z.enum(FEED_MARKS), count).nullable().optional(),
});

/** A scheme's content, refused with the calculation's own reasons (the setup screen shows them). */
export const assessmentSchemeContentSchema = z
  .object({
    terms: z
      .array(
        z.object({
          key,
          nameBn: name,
          nameEn: name,
          weight: count,
          components: z.array(componentSchema).max(50),
        }),
      )
      .max(10),
  })
  .superRefine((content, ctx) => {
    for (const p of assessmentSchemeProblems(
      assessmentSpecOf(content as AssessmentSchemeContent),
    )) {
      ctx.addIssue({
        code: 'custom',
        message: p.code,
        path:
          p.term === undefined
            ? ['terms']
            : p.component === undefined
              ? ['terms', p.term]
              : ['terms', p.term, 'components', p.component],
      });
    }
  });

/** POST /assessment/schemes: a copy of a preset (`presetKey` alone), or the institute's own. */
export const createAssessmentSchemeSchema = z
  .object({
    presetKey: z
      .string()
      .refine((k) => findAssessmentPreset(k) !== undefined, 'UNKNOWN_PRESET')
      .optional(),
    nameBn: name.optional(),
    nameEn: name.optional(),
    content: assessmentSchemeContentSchema.optional(),
  })
  .refine(
    (v) =>
      v.presetKey !== undefined
        ? v.nameBn === undefined && v.nameEn === undefined && v.content === undefined
        : v.nameBn !== undefined && v.nameEn !== undefined && v.content !== undefined,
    'A preset alone, or the names and the content',
  );
export type CreateAssessmentSchemeInput = z.input<typeof createAssessmentSchemeSchema>;

/** PATCH /assessment/schemes/:id: the version edited (409 STALE otherwise), then any field. */
export const updateAssessmentSchemeSchema = z.object({
  version: z.number().int().min(1),
  nameBn: name.optional(),
  nameEn: name.optional(),
  content: assessmentSchemeContentSchema.optional(),
  /** Retired: offered for no new assignment; kept for those it has and for published results. */
  retired: z.boolean().optional(),
});
export type UpdateAssessmentSchemeInput = z.input<typeof updateAssessmentSchemeSchema>;

export const assessmentAssignmentsQuerySchema = z.object({ academicYearId: z.uuid() });

/** PUT /assessment/assignments: set a class's (or one subject's) scheme; null removes it. */
export const putAssessmentAssignmentSchema = z.object({
  academicYearId: z.uuid(),
  classLevelId: z.uuid(),
  subjectId: z.uuid().nullable(),
  schemeId: z.uuid().nullable(),
});
export type PutAssessmentAssignmentInput = z.input<typeof putAssessmentAssignmentSchema>;

// ── Entering the small assessments (FA2) ──

/** GET /assessment/grid */
export const assessmentGridQuerySchema = z.object({ sectionId: z.uuid(), subjectId: z.uuid() });

const title = name;
const instanceFullMarks = z.number().int().min(1).max(ASSESSMENT_LIMITS.fullMarks);

/** POST /assessment/instances: a new column, for a part (entered by hand) of the scheme in use. */
export const createAssessmentSchema = z.object({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  termKey: key,
  componentKey: key,
  title,
  heldOn: isoDateSchema,
  fullMarks: instanceFullMarks,
});
export type CreateAssessmentInput = z.input<typeof createAssessmentSchema>;

/** PATCH /assessment/instances/:id: the column's version, as for its marks. */
export const updateAssessmentSchema = z.object({
  version: z.number().int().min(0),
  title: title.optional(),
  heldOn: isoDateSchema.optional(),
  fullMarks: instanceFullMarks.optional(),
});
export type UpdateAssessmentInput = z.input<typeof updateAssessmentSchema>;

/**
 * PUT /assessment/instances/:id/marks: the whole column (every student of the grid once), as
 * typed: marks (Bangla digits allowed), `a`/`অ` for absent, blank for not entered; `madeUp` only
 * with an absence, under the MAKE_UP rule. Idempotent per submissionId.
 */
export const saveAssessmentMarksSchema = z.object({
  submissionId: z.uuid(),
  baseVersion: z.number().int().min(0),
  entries: z
    .array(
      z.object({
        studentId: z.uuid(),
        value: z.string().max(12),
        madeUp: z.string().max(12).nullable().optional(),
      }),
    )
    .max(1000)
    .refine((es) => new Set(es.map((e) => e.studentId)).size === es.length, 'Each student once'),
});
export type SaveAssessmentMarksInput = z.input<typeof saveAssessmentMarksSchema>;

// ── Teacher overrides (FA3b) ──

const overrideNote = z
  .string()
  .trim()
  .max(500)
  .refine((v) => isPlainText(v, true), { message: 'PLAIN_TEXT' });

/** GET /assessment/overrides (the office: a year's overrides). */
export const assessmentOverridesQuerySchema = z.object({ academicYearId: z.uuid() });

/** POST /assessment/overrides: a copy of the subject's scheme with the teacher's numbers. */
export const proposeAssessmentOverrideSchema = z.object({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  content: assessmentSchemeContentSchema,
  note: overrideNote.nullable().optional(),
});
export type ProposeAssessmentOverrideInput = z.input<typeof proposeAssessmentOverrideSchema>;

/** PATCH /assessment/overrides/:id: new numbers (proposed again). */
export const updateAssessmentOverrideSchema = z.object({
  version: z.number().int().min(1),
  content: assessmentSchemeContentSchema,
  note: overrideNote.nullable().optional(),
});
export type UpdateAssessmentOverrideInput = z.input<typeof updateAssessmentOverrideSchema>;

/** POST /assessment/overrides/:id/decision (OWNER/ADMIN): a rejection says why. */
export const decideAssessmentOverrideSchema = z
  .object({
    version: z.number().int().min(1),
    approve: z.boolean(),
    note: overrideNote.nullable().optional(),
  })
  .refine((d) => d.approve || (d.note ?? '').length > 0, {
    path: ['note'],
    message: 'NOTE_REQUIRED',
  });
export type DecideAssessmentOverrideInput = z.input<typeof decideAssessmentOverrideSchema>;

/** DELETE /assessment/overrides/:id?version= */
export const withdrawAssessmentOverrideSchema = z.object({
  version: z.coerce.number().int().min(1),
});

// ── The recalculation preview (FA3b-2) ──

/**
 * POST /exams/:id/classes/:examClassId/scheme-preview: a class's results if an override were
 * approved (`overrideId`), or a scheme had these numbers (`schemeId` and `content`).
 */
export const schemePreviewSchema = z
  .object({
    overrideId: z.uuid().optional(),
    schemeId: z.uuid().optional(),
    content: assessmentSchemeContentSchema.optional(),
  })
  .strict()
  .refine(
    (v) => (v.overrideId ? !v.schemeId && !v.content : !!v.schemeId && !!v.content),
    'Either overrideId, or schemeId with content',
  );
export type SchemePreviewInput = z.input<typeof schemePreviewSchema>;
