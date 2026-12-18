/**
 * Question papers' request schemas (phase 2 item 2b, docs/plans/phase2.md → Item 2 → 2b); their
 * views and rules: question-papers.ts.
 */
import { z } from 'zod';
import { isPlainText } from './documents/layout.js';
import { QUESTION_KINDS } from './question-bank.js';
import {
  PAPER_SET_CODES,
  QUESTION_PAPER_LANGUAGES,
  QUESTION_PAPER_LIMITS as L,
} from './question-papers.js';

/** Plain text as the database CHECKs take it (the bank's rule, P2-2.3): trimmed, not empty. */
const plain = (max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => v.length <= max, { message: `At most ${max} characters` });

/** An id as the database returns it (lower case). */
const id = z.uuid().transform((v) => v.toLowerCase());

const minutes = z
  .number()
  .int()
  .min(1)
  .max(L.minutes)
  .nullish()
  .transform((v) => v ?? null);

const version = z.number().int().min(1);

/** A paper's details: what the create and the details' edit send. */
const details = {
  title: plain(L.title, false),
  language: z.enum(QUESTION_PAPER_LANGUAGES).default('bn'),
  mcqMinutes: minutes,
  cqMinutes: minutes,
  instructions: plain(L.instructions, true)
    .nullish()
    .transform((v) => v ?? null),
  /** "Answer any K" of the CQs; null: every one. */
  cqAnswerCount: z
    .number()
    .int()
    .min(1)
    .max(L.answerCount)
    .nullish()
    .transform((v) => v ?? null),
  setCount: z.number().int().min(1).max(PAPER_SET_CODES.length).default(PAPER_SET_CODES.length),
};

const coveredParts = z
  .array(z.string().min(1).max(L.partKey))
  .min(1)
  .max(L.coveredParts)
  .refine((keys) => new Set(keys).size === keys.length, 'A part is listed twice');

/** POST /exams/:id/subjects/:examSubjectId/papers: the parts default to all a paper can cover. */
export const createQuestionPaperSchema = z.strictObject({
  ...details,
  coveredParts: coveredParts.optional(),
});
export type CreateQuestionPaperInput = z.input<typeof createQuestionPaperSchema>;
export type CreateQuestionPaper = z.output<typeof createQuestionPaperSchema>;

/** PATCH …/papers/:paperId: every detail, from `version` (409 STALE otherwise). */
export const updateQuestionPaperSchema = z.strictObject({ ...details, coveredParts, version });
export type UpdateQuestionPaperInput = z.input<typeof updateQuestionPaperSchema>;
export type UpdateQuestionPaper = z.output<typeof updateQuestionPaperSchema>;

/**
 * PUT …/papers/:paperId/items: the whole list in paper order (MCQs then CQs, the order within each
 * as sent), each question once, with its marks; from `version` (409 STALE otherwise).
 */
export const saveQuestionPaperItemsSchema = z.strictObject({
  version,
  items: z
    .array(
      z.strictObject({
        questionId: id,
        marks: z.number().int().min(1).max(L.itemMarks),
      }),
    )
    .max(L.items)
    .refine(
      (items) => new Set(items.map((i) => i.questionId)).size === items.length,
      'A question is listed twice',
    ),
});
export type SaveQuestionPaperItemsInput = z.input<typeof saveQuestionPaperItemsSchema>;
export type SaveQuestionPaperItems = z.output<typeof saveQuestionPaperItemsSchema>;

/**
 * POST …/papers/:paperId/draw: `count` questions of a kind at random from the chapters (none: every
 * chapter; `none`: the questions in no chapter), never archived ones nor those in `exclude` (the
 * builder's list as it is, saved or not). Nothing is saved.
 */
export const drawQuestionsSchema = z.strictObject({
  kind: z.enum(QUESTION_KINDS),
  count: z.number().int().min(1).max(L.draw),
  chapterIds: z
    .array(z.union([id, z.literal('none')]))
    .max(100)
    .default([]),
  exclude: z.array(id).max(L.items).default([]),
});
export type DrawQuestionsInput = z.input<typeof drawQuestionsSchema>;
export type DrawQuestions = z.output<typeof drawQuestionsSchema>;

/**
 * POST …/papers/:paperId/lock: the paper's version and its questions' as the head reviewed them;
 * `newSets` asks for new sets even when the MCQs are the last lock's (P2-2.18: after a leak).
 */
export const lockQuestionPaperSchema = z.strictObject({
  version,
  questionsVersion: z.string().min(1).max(100),
  newSets: z.boolean().default(false),
});
export type LockQuestionPaperInput = z.input<typeof lockQuestionPaperSchema>;

/** POST …/papers/:paperId/unlock: why (audited, P2-2.18). */
export const unlockQuestionPaperSchema = z.strictObject({
  reason: plain(L.unlockReason, false),
});
export type UnlockQuestionPaperInput = z.input<typeof unlockQuestionPaperSchema>;

/** GET …/papers/:paperId/print?set=: the set (ক by default). */
export const questionPaperPrintQuerySchema = z.object({
  set: z.enum(PAPER_SET_CODES).default('ক'),
});
