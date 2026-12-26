/**
 * OMR sheets' request schemas (exam tools part 3a, docs/plans/exam-tools.md → 2 → 3a); their views
 * and rules: omr.ts.
 */
import { z } from 'zod';
import { OMR_LIMITS as L, OMR_MULTI, OMR_SET_CODES } from './omr.js';

/** An id as the database returns it (lower case). */
const id = z.uuid().transform((v) => v.toLowerCase());

const partKey = z.string().trim().min(1).max(L.partKey);
const setCode = z.enum(OMR_SET_CODES);
/** A key's `updatedAt` as the API sent it (409 STALE when it has moved on). */
const stamp = z.iso.datetime({ offset: true });

/** A key: one option (0–3) per question, 1–100 questions. */
const keyAnswers = z.array(z.number().int().min(0).max(3)).min(1).max(L.questions);

/** A student's answers: an option (0–3), blank (−1) or more than one (−2) per question. */
const answers = z.array(z.number().int().min(OMR_MULTI).max(3)).min(1).max(L.questions);

/**
 * PUT /exams/:id/subjects/:examSubjectId/omr/keys: one set's key of an MCQ part, from the
 * `updatedAt` it was read with (null: there was none).
 */
export const saveOmrKeySchema = z.strictObject({
  partKey,
  setCode,
  answers: keyAnswers,
  updatedAt: stamp.nullable(),
});
export type SaveOmrKeyInput = z.input<typeof saveOmrKeySchema>;
export type SaveOmrKey = z.output<typeof saveOmrKeySchema>;

/**
 * POST …/omr/keys/from-paper: every set's key of a locked paper into the part (ET-3a.9), from the
 * keys the screen holds (a set it has no key for: absent or null).
 */
export const omrKeysFromPaperSchema = z.strictObject({
  partKey,
  paperId: id,
  keys: z.array(z.strictObject({ setCode, updatedAt: stamp.nullable() })).max(OMR_SET_CODES.length),
});
export type OmrKeysFromPaperInput = z.input<typeof omrKeysFromPaperSchema>;
export type OmrKeysFromPaper = z.output<typeof omrKeysFromPaperSchema>;

/** GET …/omr/results?sectionId=&part=. */
export const omrResultsQuerySchema = z.object({ sectionId: id, part: partKey });

/** GET …/omr/print?sectionId=. */
export const omrPrintQuerySchema = z.object({ sectionId: id });

/** POST …/omr/results/preview: a section's results CSV, read and matched (nothing saved). */
export const omrPreviewSchema = z.strictObject({
  sectionId: id,
  partKey,
  csv: z.string().min(1).max(L.csvChars),
});
export type OmrPreviewInput = z.input<typeof omrPreviewSchema>;

/** A mark as the screens show it: hundredths, or absent. */
const markCell = z.strictObject({
  scoreH: z.number().int().min(0).max(1_000_000).nullable(),
  absent: z.boolean(),
});

/**
 * POST …/omr/results/confirm: students' answers, typed or from a previewed CSV, scored against the
 * keys sent (as the screen showed them; 409 KEY_CHANGED otherwise) and written into the MCQ part
 * through the marks sheet's save, with its `submissionId` (a retry is answered from what it saved).
 * Each entry says the MCQ mark the screen showed (`mark`, null: none; 409 MARKS_CHANGED when it
 * moved on) and whether to write over an absent (`overwriteAbsent`; else it is kept, ET-3a.10).
 */
export const omrConfirmSchema = z.strictObject({
  sectionId: id,
  partKey,
  submissionId: id,
  source: z.enum(['TYPED', 'CSV']),
  entries: z
    .array(
      z.strictObject({
        studentId: id,
        setCode,
        answers,
        mark: markCell.nullable(),
        overwriteAbsent: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(L.entries)
    .refine(
      (es) => new Set(es.map((e) => e.studentId)).size === es.length,
      'A student is listed twice',
    ),
  keys: z.array(z.strictObject({ setCode, updatedAt: stamp })).max(OMR_SET_CODES.length),
});
export type OmrConfirmInput = z.input<typeof omrConfirmSchema>;
export type OmrConfirm = z.output<typeof omrConfirmSchema>;

/**
 * POST …/omr/keys/rescore (ET-3a.11): a set's confirmed answers scored again with its key as the
 * screen showed it (409 KEY_CHANGED otherwise), through the marks sheet's save of each section.
 */
export const omrRescoreSchema = z.strictObject({
  partKey,
  setCode,
  submissionId: id,
  updatedAt: stamp,
});
export type OmrRescoreInput = z.input<typeof omrRescoreSchema>;
export type OmrRescore = z.output<typeof omrRescoreSchema>;
