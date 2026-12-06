import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { LESSON_BOOK_NAME_MAX, LESSON_MARKS } from './lesson-eval.js';
import { monthSchema } from './reports.js';
import { nameArSchema } from './setup.js';

// The lesson evaluation API's request schemas, apart from lesson-eval.ts so the browser can use
// its rules and types without loading zod (see dates-schema.ts).

const nullableId = z
  .uuid()
  .nullish()
  .transform((v) => v ?? null);

/** GET /lesson-eval/sheet. A book exactly when the subject has active books. */
export const lessonEvalSheetQuerySchema = z.object({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  bookId: nullableId,
  month: monthSchema,
});

/** PUT /lesson-eval/entries: one student's mark on a day; null clears it. Idempotent. */
export const lessonEvalEntrySchema = z.object({
  sectionId: z.uuid(),
  subjectId: z.uuid(),
  bookId: nullableId,
  studentId: z.uuid(),
  date: isoDateSchema,
  mark: z.enum(LESSON_MARKS).nullable(),
  /** New for every change on the client; a retry with the same id is answered, not re-applied. */
  submissionId: z.uuid(),
  /** The version the client started from; null for a day never marked. */
  baseVersion: z.number().int().min(1).nullable(),
});
export type LessonEvalEntryInput = z.input<typeof lessonEvalEntrySchema>;

/** GET /me/children/:id/lesson-eval: the month (the institute's this month when left out). */
export const childLessonEvalQuerySchema = z.object({ month: monthSchema.optional() });

/** GET /lesson-eval/books. */
export const lessonEvalBooksQuerySchema = z.object({ classLevelId: z.uuid() });

const bookName = z.string().trim().min(1).max(LESSON_BOOK_NAME_MAX);
const optionalName = z
  .string()
  .trim()
  .max(LESSON_BOOK_NAME_MAX)
  .nullish()
  .transform((v) => v || null);
const sortOrder = z.number().int().min(0).max(9999);

/** POST /lesson-eval/books: a book under a subject. */
export const createLessonBookSchema = z.object({
  subjectId: z.uuid(),
  nameBn: bookName,
  nameEn: optionalName,
  nameAr: nameArSchema.optional().transform((v) => v ?? null),
  sortOrder: sortOrder.default(0),
});
export type CreateLessonBookInput = z.input<typeof createLessonBookSchema>;

/** PATCH /lesson-eval/books/:id: names, order, or (de)activate. Never deleted. */
export const updateLessonBookSchema = z.object({
  nameBn: bookName.optional(),
  nameEn: optionalName.optional(),
  nameAr: nameArSchema.optional(),
  sortOrder: sortOrder.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateLessonBookInput = z.input<typeof updateLessonBookSchema>;
