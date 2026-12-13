/** The comment bank's request schemas (workload item 10a); its views: exam-remark-bank.ts. */
import { z } from 'zod';
import { isPlainText } from './documents/layout.js';
import {
  REMARK_LANGUAGES,
  REMARK_SNIPPET_MAX,
  REMARK_SNIPPETS_PER_LANGUAGE_MAX,
} from './exam-remark-bank.js';
import { ROUTINE_TEXT_HIDDEN } from './routine.js';

/** A comment's text as the database CHECK takes it: 1–200 plain characters. */
const snippetText = z
  .string()
  // Before trimming: trim() would quietly drop a byte order mark or a separator at the ends.
  .refine((v) => !ROUTINE_TEXT_HIDDEN.test(v) && isPlainText(v, false), {
    message: 'invalid_characters',
  })
  .trim()
  .min(1)
  .max(REMARK_SNIPPET_MAX);

/** POST /exams/remark-snippets: a new comment, at the end of its language's list. */
export const addRemarkSnippetSchema = z.strictObject({
  language: z.enum(REMARK_LANGUAGES),
  text: snippetText,
});
export type AddRemarkSnippetInput = z.infer<typeof addRemarkSnippetSchema>;

/** PATCH /exams/remark-snippets/:id: its text, or on/off. */
export const updateRemarkSnippetSchema = z
  .strictObject({ text: snippetText.optional(), isActive: z.boolean().optional() })
  .refine((v) => v.text !== undefined || v.isActive !== undefined, 'Nothing to change');
export type UpdateRemarkSnippetInput = z.infer<typeof updateRemarkSnippetSchema>;

/** PUT /exams/remark-snippets/order: one language's comments, all of them, in the new order. */
export const orderRemarkSnippetsSchema = z.strictObject({
  language: z.enum(REMARK_LANGUAGES),
  ids: z
    .array(z.uuid())
    .min(1)
    .max(REMARK_SNIPPETS_PER_LANGUAGE_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'An id is listed twice'),
});
export type OrderRemarkSnippetsInput = z.infer<typeof orderRemarkSnippetsSchema>;
