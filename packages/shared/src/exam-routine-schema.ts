/**
 * The exam routine generator's request schemas (exam tools part 4, docs/exams.md → Routine
 * generator). The rules are not kept (ET-6): each preview and apply sends them. The generator
 * itself: exam-routine.ts.
 */
import { z } from 'zod';
import {
  EXAM_ROUTINE_DEFAULT_START_TIME,
  EXAM_ROUTINE_MAX_GAP_DAYS,
  EXAM_ROUTINE_MAX_GAP_RULES,
  EXAM_ROUTINE_MAX_PAPERS_PER_DAY,
  EXAM_ROUTINE_MAX_START_TIMES,
  EXAM_ROUTINE_MAX_TOGETHER_GROUPS,
  EXAM_ROUTINE_MAX_TOGETHER_PAPERS,
} from './exam-routine-values.js';

const timeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM');

export const examRoutineRulesSchema = z.strictObject({
  /** The day's start times, earliest first, each once. */
  startTimes: z
    .array(timeSchema)
    .min(1)
    .max(EXAM_ROUTINE_MAX_START_TIMES)
    .refine(
      (ts) => ts.every((t, i) => i === 0 || ts[i - 1]! < t),
      'Different times, earliest first',
    )
    .default([EXAM_ROUTINE_DEFAULT_START_TIME]),
  /** Papers one student sits in a day at most. */
  papersPerDay: z.int().min(1).max(EXAM_ROUTINE_MAX_PAPERS_PER_DAY).default(1),
  /** "One free day before Maths": the paper's students sit nothing on the days before it. */
  gaps: z
    .array(
      z.strictObject({ paperId: z.uuid(), days: z.int().min(1).max(EXAM_ROUTINE_MAX_GAP_DAYS) }),
    )
    .max(EXAM_ROUTINE_MAX_GAP_RULES)
    .refine((gs) => new Set(gs.map((g) => g.paperId)).size === gs.length, 'A paper is listed twice')
    .default([]),
  /** Combined papers: papers of different classes sat in one sitting. */
  together: z
    .array(
      z
        .array(z.uuid())
        .min(2)
        .max(EXAM_ROUTINE_MAX_TOGETHER_PAPERS)
        .refine((ids) => new Set(ids).size === ids.length, 'A paper is listed twice'),
    )
    .max(EXAM_ROUTINE_MAX_TOGETHER_GROUPS)
    .refine(
      (groups) => new Set(groups.flat()).size === groups.flat().length,
      'A paper is in two groups',
    )
    .default([]),
});
export type ExamRoutineRules = z.output<typeof examRoutineRulesSchema>;
export type ExamRoutineRulesInput = z.input<typeof examRoutineRulesSchema>;

/** POST /exams/:id/routine/apply: the rules previewed and the preview's version. */
export const applyExamRoutineSchema = z.strictObject({
  rules: examRoutineRulesSchema,
  version: z.string().min(1).max(100),
});
export type ApplyExamRoutineInput = z.input<typeof applyExamRoutineSchema>;

/**
 * POST /exams/:id/routine/pattern/preview (ET-6): the exam whose date sheet to start from. Any
 * short text: an id that is not a uuid is not found (404), like another institute's exam.
 */
export const examRoutinePatternSchema = z.strictObject({
  sourceExamId: z.string().min(1).max(100),
});
export type ExamRoutinePatternInput = z.input<typeof examRoutinePatternSchema>;

/** POST /exams/:id/routine/pattern/apply: the source previewed and the preview's version. */
export const applyExamRoutinePatternSchema = examRoutinePatternSchema.extend({
  version: z.string().min(1).max(100),
});
export type ApplyExamRoutinePatternInput = z.input<typeof applyExamRoutinePatternSchema>;
