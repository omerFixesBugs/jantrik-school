import { z } from 'zod';
import {
  ABSENT_RULES,
  ASSESSMENT_AGGREGATIONS,
  ASSESSMENT_KINDS,
  assessmentSchemeProblems,
} from './assessment.js';
import {
  ASSESSMENT_KEY_RE,
  ASSESSMENT_NAME_MAX,
  assessmentSpecOf,
  findAssessmentPreset,
  type AssessmentSchemeContent,
} from './assessment-api.js';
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
