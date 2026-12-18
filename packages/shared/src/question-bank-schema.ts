/**
 * The question bank's request schemas (phase 2 item 2a, docs/plans/phase2.md → Item 2); its views
 * and rules: question-bank.ts.
 */
import { z } from 'zod';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import {
  CQ_TEMPLATES,
  CQ_LEVEL_MARKS,
  QUESTION_DIFFICULTIES,
  QUESTION_KINDS,
  QUESTION_LANGUAGES,
  QUESTION_LIMITS as L,
  normalizeQuestionTag,
} from './question-bank.js';

/**
 * Plain text as the database CHECKs take it (P2-2.3): line breaks only where `breaks` (a pasted
 * `\r\n` becomes `\n`), no other control or direction-override character, trimmed at the ends,
 * something besides spaces, at most `max` characters.
 */
const plain = (max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => v.length <= max, { message: `At most ${max} characters` });

const tagSchema = z
  .string()
  .refine((v) => isPlainText(v, false), { message: 'invalid_characters' })
  .transform(normalizeQuestionTag)
  .refine((v) => v.length >= 1 && v.length <= L.tag, {
    message: `A tag has 1 to ${L.tag} characters`,
  });

const tagsSchema = z
  .array(tagSchema)
  .max(L.tags)
  .default([])
  .refine((tags) => new Set(tags).size === tags.length, 'Each tag once');

/** An id as the database returns it (lower case), so the API compares it with what it reads. */
const id = z.uuid().transform((v) => v.toLowerCase());

const nullableText = (max: number) =>
  plain(max, true)
    .nullish()
    .transform((v) => v ?? null);

/** What every question has, whatever its kind. */
const content = {
  /** Null: no chapter yet (P2-2.7). */
  chapterId: id.nullish().transform((v) => v ?? null),
  language: z.enum(QUESTION_LANGUAGES),
  /** The MCQ's question, or the CQ's stimulus. */
  stem: plain(L.stem, true),
  explanation: nullableText(L.explanation),
  difficulty: z.enum(QUESTION_DIFFICULTIES).default('MEDIUM'),
  tags: tagsSchema,
};

/** MCQ (P2-2.4): exactly four options and the right one; 2–5 statements for multiple completion. */
const mcq = {
  kind: z.literal('MCQ'),
  statements: z
    .array(plain(L.statement, false))
    .min(L.statementsMin)
    .max(L.statementsMax)
    .nullish()
    .transform((v) => v ?? null),
  options: z.array(plain(L.option, false)).length(L.mcqOptions),
  answer: z
    .number()
    .int()
    .min(0)
    .max(L.mcqOptions - 1),
};

const partSchema = z.strictObject({
  text: plain(L.part, true),
  marks: z.number().int().min(L.partMarksMin).max(L.partMarksMax),
});

/** CQ (P2-2.5): NCTB's four parts of 1-2-3-4 marks, or 1–10 free parts of 1–20 marks each. */
const cq = {
  kind: z.literal('CQ'),
  cqTemplate: z.enum(CQ_TEMPLATES),
  parts: z.array(partSchema).min(1).max(L.freePartsMax),
};

/** NCTB's template: exactly four parts, marked 1, 2, 3 and 4 in that order. */
function levelParts(
  v: { kind: string; cqTemplate?: string; parts?: { marks: number }[] },
  ctx: z.RefinementCtx,
) {
  if (v.kind !== 'CQ' || v.cqTemplate !== 'FOUR_LEVELS') return;
  const marks = (v.parts ?? []).map((p) => p.marks);
  if (marks.length !== CQ_LEVEL_MARKS.length || marks.some((m, i) => m !== CQ_LEVEL_MARKS[i])) {
    ctx.addIssue({
      code: 'custom',
      path: ['parts'],
      message: 'The four-level template has four parts of 1, 2, 3 and 4 marks',
    });
  }
}

/** POST /question-bank/questions: a new question of a subject. */
export const createQuestionSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ subjectId: id, ...content, ...mcq }),
    z.strictObject({ subjectId: id, ...content, ...cq }),
  ])
  .superRefine(levelParts);
export type CreateQuestionInput = z.input<typeof createQuestionSchema>;
export type CreateQuestion = z.output<typeof createQuestionSchema>;

/**
 * PATCH /question-bank/questions/:id: the question's whole content as edited (its subject and kind
 * never change; the kind is sent to say which shape it is), with the version the edit started
 * from (409 STALE when someone saved meanwhile, P2-2.2).
 */
const version = z.number().int().min(1);
export const updateQuestionSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ version, ...content, ...mcq }),
    z.strictObject({ version, ...content, ...cq }),
  ])
  .superRefine(levelParts);
export type UpdateQuestionInput = z.input<typeof updateQuestionSchema>;
export type UpdateQuestion = z.output<typeof updateQuestionSchema>;

/** GET /question-bank/questions: the filters; `q` searches the text, `tag` is one exact tag. */
export const questionListQuerySchema = z.object({
  subjectId: id.optional(),
  /** A chapter, or `none` for the questions in no chapter. */
  chapterId: z.union([id, z.literal('none')]).optional(),
  kind: z.enum(QUESTION_KINDS).optional(),
  difficulty: z.enum(QUESTION_DIFFICULTIES).optional(),
  tag: tagSchema.optional(),
  /**
   * Plain text on one line (a NUL or another control character is 400, never a database error),
   * searched with ASCII digits as the stored text is read (review of #161).
   */
  q: z
    .string()
    .refine((v) => isPlainText(v, false), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => v.length <= L.search, { message: `At most ${L.search} characters` })
    .optional()
    .transform((v) => (v ? toAsciiDigits(v) : undefined)),
  /** `false` (default): the live ones; `true`: the archived ones; `all`: both. */
  archived: z.enum(['false', 'true', 'all']).default('false'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type QuestionListQuery = z.input<typeof questionListQuerySchema>;

/** GET /question-bank/chapters?subjectId=. */
export const questionChaptersQuerySchema = z.object({ subjectId: id });

/**
 * PUT /question-bank/chapters: a subject's chapters as one ordered list. A listed id keeps its
 * chapter (renamed, moved); a new one has no id; a chapter left out is removed, refused while it
 * has questions (409 CHAPTER_IN_USE). `version`: the list's, as the GET gave it (409 STALE when
 * the list changed since).
 */
export const saveQuestionChaptersSchema = z.strictObject({
  subjectId: id,
  version: z.string().min(1).max(100),
  chapters: z
    .array(
      z.strictObject({
        id: id.nullish().transform((v) => v ?? null),
        name: plain(L.chapterName, false),
      }),
    )
    .max(L.chapters)
    .refine((list) => {
      const ids = list.flatMap((c) => (c.id ? [c.id] : []));
      return new Set(ids).size === ids.length;
    }, 'A chapter is listed twice')
    .refine(
      (list) => new Set(list.map((c) => c.name)).size === list.length,
      'Two chapters have the same name',
    ),
});
export type SaveQuestionChaptersInput = z.input<typeof saveQuestionChaptersSchema>;
export type SaveQuestionChapters = z.output<typeof saveQuestionChaptersSchema>;
