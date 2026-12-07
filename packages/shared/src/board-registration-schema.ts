import { z } from 'zod';
import {
  BOARD_ADDRESS_MAX,
  BOARD_GREGORIAN_YEAR_MAX,
  BOARD_GREGORIAN_YEAR_MIN,
  BOARD_HIJRI_YEAR_MAX,
  BOARD_HIJRI_YEAR_MIN,
  BOARD_NAME_MAX,
  BOARD_REGISTER_MAX,
  BOARD_SERIAL_MAX,
  BOARD_SHORT_NAME_MAX,
  BOARD_TEXT_HIDDEN,
  normalizeBoardIdentifier,
} from './board-registration.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { MAX_FEE_PAISA } from './fees.js';
import { ARABIC_LETTER, nameArSchema } from './setup.js';
import { dateOfBirthSchema } from './students.js';

// The board registration API's request schemas (docs/plans/board-registration.md), apart from
// board-registration.ts so the browser can use its rules and types without loading zod.

/** Plain text as the database CHECK takes it: no control, bidi or separator character. */
const plain = (max: number) =>
  z
    .string()
    // Before trimming: trim() would quietly drop a byte order mark or a separator at the ends.
    .refine((v) => !BOARD_TEXT_HIDDEN.test(v) && isPlainText(v, false), {
      message: 'invalid_characters',
    })
    .trim()
    .max(max);
const requiredText = (max: number) => plain(max).min(1);
/** Optional text: empty or null clears it. */
const optionalText = (max: number) =>
  plain(max)
    .nullish()
    .transform((v) => v || null);

const HIDDEN_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** Arabic text (the address): the Arabic-name rule with a longer limit (BR-17). */
const arabicText = (max: number) =>
  z
    .string()
    .refine((v) => !HIDDEN_IN_NAME.test(v) && isPlainText(v, false), {
      message: 'invalid_characters',
    })
    .trim()
    .max(max)
    .refine((v) => v === '' || ARABIC_LETTER.test(v), { message: 'Arabic script only' })
    .nullish()
    .transform((v) => v || null);
/** An Arabic name: the class levels' rule (at most 120); empty or null clears it. */
const arabicName = nameArSchema.optional().transform((v) => v ?? null);

/** The Ilhaq number, the markaz code, the registration number (BR-9); empty or null clears it. */
const identifier = z
  .string()
  .transform((v, ctx) => {
    if (v.trim() === '') return null;
    const value = normalizeBoardIdentifier(v);
    if (value === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_identifier' });
      return z.NEVER;
    }
    return value;
  })
  .nullish()
  .transform((v) => v ?? null);

/** A whole number typed with Bangla or ASCII digits, or sent as a number. */
const wholeNumber = (min: number, max: number) =>
  z
    .union([z.number(), z.string().transform((v) => Number(toAsciiDigits(v.trim()) || NaN))])
    .pipe(z.number().int().min(min).max(max));

const sortOrder = z.number().int().min(0).max(9999);
const fee = z.number().int().min(0).max(MAX_FEE_PAISA);
const uniqueIds = (max: number) =>
  z
    .array(z.uuid())
    .min(1)
    .max(max)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate_ids' });
const someField = (v: object) => Object.keys(v).length > 0;

const boardFields = {
  nameBn: requiredText(BOARD_NAME_MAX),
  nameEn: optionalText(BOARD_NAME_MAX),
  nameAr: arabicName,
  shortName: optionalText(BOARD_SHORT_NAME_MAX),
  addressBn: optionalText(BOARD_ADDRESS_MAX),
  addressEn: optionalText(BOARD_ADDRESS_MAX),
  addressAr: arabicText(BOARD_ADDRESS_MAX),
  ilhaqNo: identifier,
};

/** POST /exam-boards. */
export const createExamBoardSchema = z.object({ ...boardFields, sortOrder: sortOrder.default(0) });
export type CreateExamBoardInput = z.input<typeof createExamBoardSchema>;

/** PATCH /exam-boards/:id: any field; (de)activate. */
export const updateExamBoardSchema = z
  .object({
    nameBn: boardFields.nameBn.optional(),
    nameEn: boardFields.nameEn.optional(),
    nameAr: nameArSchema.optional(),
    shortName: boardFields.shortName.optional(),
    addressBn: boardFields.addressBn.optional(),
    addressEn: boardFields.addressEn.optional(),
    addressAr: boardFields.addressAr.optional(),
    ilhaqNo: identifier.optional(),
    sortOrder: sortOrder.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(someField, { message: 'nothing_to_change' });
export type UpdateExamBoardInput = z.input<typeof updateExamBoardSchema>;

const nullableId = z
  .uuid()
  .nullish()
  .transform((v) => v ?? null);

/** POST /exam-boards/:id/marhalas. */
export const createBoardMarhalaSchema = z.object({
  nameBn: requiredText(BOARD_NAME_MAX),
  nameEn: optionalText(BOARD_NAME_MAX),
  nameAr: arabicName,
  classLevelId: nullableId,
  sortOrder: sortOrder.default(0),
});
export type CreateBoardMarhalaInput = z.input<typeof createBoardMarhalaSchema>;

/** PATCH /exam-boards/marhalas/:id. */
export const updateBoardMarhalaSchema = z
  .object({
    nameBn: requiredText(BOARD_NAME_MAX).optional(),
    nameEn: optionalText(BOARD_NAME_MAX).optional(),
    nameAr: nameArSchema.optional(),
    classLevelId: z.uuid().nullable().optional(),
    sortOrder: sortOrder.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(someField, { message: 'nothing_to_change' });
export type UpdateBoardMarhalaInput = z.input<typeof updateBoardMarhalaSchema>;

const yearFields = {
  hijriYear: wholeNumber(BOARD_HIJRI_YEAR_MIN, BOARD_HIJRI_YEAR_MAX),
  gregorianYear: wholeNumber(BOARD_GREGORIAN_YEAR_MIN, BOARD_GREGORIAN_YEAR_MAX),
};

/** POST /exam-boards/:id/years: both years (BR-4). */
export const boardExamYearSchema = z.object(yearFields);
export type BoardExamYearInput = z.input<typeof boardExamYearSchema>;

/** PATCH /exam-boards/years/:id. */
export const updateBoardExamYearSchema = z
  .object({
    hijriYear: yearFields.hijriYear.optional(),
    gregorianYear: yearFields.gregorianYear.optional(),
  })
  .refine(someField, { message: 'nothing_to_change' });
export type UpdateBoardExamYearInput = z.input<typeof updateBoardExamYearSchema>;

/** PUT /exam-boards/years/:id/marhalas/:marhalaId: the markaz and the fees (BR-5), whole. */
export const boardListSettingsSchema = z.object({
  markazNameBn: optionalText(BOARD_NAME_MAX),
  markazNameAr: arabicName,
  markazCode: identifier,
  registrationFeePaisa: fee,
  examFeePaisa: fee,
});
export type BoardListSettingsInput = z.input<typeof boardListSettingsSchema>;

/** GET …/students: a class's students, optionally one section. */
export const boardRegisterStudentsQuerySchema = z.object({
  classLevelId: z.uuid(),
  sectionId: z.uuid().optional(),
});

/** POST …/candidates: appended in the order sent (BR-7). */
export const boardRegisterSchema = z.object({ studentIds: uniqueIds(BOARD_REGISTER_MAX) });
export type BoardRegisterInput = z.input<typeof boardRegisterSchema>;

/**
 * PUT …/order: every candidate of the list in the new order, and the order the client saw
 * (`expectedIds`): a list that changed since is refused (409 LIST_CHANGED), so a stale reorder
 * never wins.
 */
export const boardOrderSchema = z.object({
  candidateIds: uniqueIds(BOARD_SERIAL_MAX),
  expectedIds: uniqueIds(BOARD_SERIAL_MAX),
});
export type BoardOrderInput = z.input<typeof boardOrderSchema>;

/** PATCH /exam-boards/candidates/:id: the form's fields and the registration number. */
export const boardCandidateUpdateSchema = z
  .object({
    nameBn: optionalText(BOARD_NAME_MAX).optional(),
    nameEn: optionalText(BOARD_NAME_MAX).optional(),
    nameAr: nameArSchema.optional(),
    fatherNameBn: optionalText(BOARD_NAME_MAX).optional(),
    fatherNameEn: optionalText(BOARD_NAME_MAX).optional(),
    fatherNameAr: nameArSchema.optional(),
    motherNameBn: optionalText(BOARD_NAME_MAX).optional(),
    motherNameEn: optionalText(BOARD_NAME_MAX).optional(),
    motherNameAr: nameArSchema.optional(),
    dateOfBirth: dateOfBirthSchema.nullable().optional(),
    registrationNo: identifier.optional(),
  })
  .refine(someField, { message: 'nothing_to_change' });
export type BoardCandidateUpdateInput = z.input<typeof boardCandidateUpdateSchema>;
