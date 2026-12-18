/**
 * The library's request schemas (phase 2 item 4, docs/plans/phase2.md → P2-4); its views and rules:
 * library.ts. Every limit matches a CHECK on the library tables.
 */
import { z } from 'zod';
import { addDays, isIsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import {
  LIBRARY_LANGUAGES,
  LIBRARY_LIMITS as L,
  LIBRARY_MEMBER_KINDS,
  LIBRARY_SETTABLE_STATES,
  LIBRARY_SETTING_RANGES as R,
  normalizeAccessionNo,
  normalizeIsbn,
} from './library.js';

/**
 * Plain text as the CHECKs take it: line breaks only where `breaks` (a pasted `\r\n` becomes
 * `\n`), no other control or direction-override character, trimmed, something besides spaces.
 */
const plain = (max: number, breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim())
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine((v) => [...v].length <= max, { message: `At most ${max} characters` });

/** Optional text: empty or missing is null. */
const optional = (max: number, breaks: boolean) =>
  z
    .union([z.literal(''), z.null(), plain(max, breaks)])
    .optional()
    .transform((v) => v || null);

const id = z.uuid().transform((v) => v.toLowerCase());
const optionalId = id.nullish().transform((v) => v ?? null);

/** A Bangla-digit date typed in is accepted too (০১ → 01). */
const date = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v),
  isoDateSchema,
);

/** A whole number typed with Bangla digits too. */
const int = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? Number(toAsciiDigits(v.trim())) : v),
    z.number().int().min(min).max(max),
  );

/** An accession number as typed or scanned: normalised (upper case, ASCII digits) or refused. */
export const accessionNoSchema = z
  .string()
  .max(L.accessionNo + 10)
  .transform((v, ctx) => {
    const n = normalizeAccessionNo(v);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_accession_no' });
      return z.NEVER;
    }
    return n;
  });

const isbn = z
  .union([z.literal(''), z.null(), z.string().max(40)])
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    const n = normalizeIsbn(v);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_isbn' });
      return z.NEVER;
    }
    return n;
  });

const titleFields = {
  title: plain(L.title, false),
  authors: optional(L.authors, false),
  publisher: optional(L.publisher, false),
  edition: optional(L.edition, false),
  publishedYear: int(1000, 2100)
    .nullish()
    .transform((v) => v ?? null),
  isbn,
  categoryId: optionalId,
  language: z.enum(LIBRARY_LANGUAGES).default('bn'),
  shelf: optional(L.shelf, false),
  note: optional(L.note, true),
};

/**
 * POST /library/titles (OWNER/ADMIN, P2-4.3, P2-4.11): the details and either N auto-numbered
 * copies (0–200) or the accession numbers typed in (each once).
 */
export const createLibraryTitleSchema = z
  .object({
    ...titleFields,
    copies: int(0, L.copiesAtOnce).default(0),
    accessionNos: z.array(accessionNoSchema).max(L.copiesAtOnce).optional(),
  })
  .strict()
  .refine((v) => !v.accessionNos || new Set(v.accessionNos).size === v.accessionNos.length, {
    message: 'Each number once',
    path: ['accessionNos'],
  })
  .refine((v) => !(v.accessionNos?.length && v.copies > 0), {
    message: 'Either a count or the numbers',
    path: ['copies'],
  });
export type CreateLibraryTitleInput = z.input<typeof createLibraryTitleSchema>;
export type CreateLibraryTitle = z.output<typeof createLibraryTitleSchema>;

/** The title's `updatedAt` as the client last read it: an older copy's write is 409 STALE. */
const seen = z.iso.datetime({ offset: true });

/** PATCH /library/titles/:id (OWNER/ADMIN): the details changed, with `updatedAt`. */
export const updateLibraryTitleSchema = z
  .object({
    title: titleFields.title,
    authors: titleFields.authors,
    publisher: titleFields.publisher,
    edition: titleFields.edition,
    publishedYear: titleFields.publishedYear,
    isbn: titleFields.isbn,
    categoryId: titleFields.categoryId,
    language: z.enum(LIBRARY_LANGUAGES),
    shelf: titleFields.shelf,
    note: titleFields.note,
  })
  .partial()
  .extend({ updatedAt: seen })
  .strict();
export type UpdateLibraryTitleInput = z.input<typeof updateLibraryTitleSchema>;
export type UpdateLibraryTitle = z.output<typeof updateLibraryTitleSchema>;

/** POST /library/titles/:id/copies (OWNER/ADMIN or a keeper): N auto-numbered, or typed ones. */
export const addLibraryCopiesSchema = z
  .object({
    count: int(1, L.copiesAtOnce).optional(),
    accessionNos: z.array(accessionNoSchema).min(1).max(L.copiesAtOnce).optional(),
  })
  .strict()
  .refine((v) => (v.count === undefined) !== (v.accessionNos === undefined), {
    message: 'Either a count or the numbers',
    path: ['count'],
  })
  .refine((v) => !v.accessionNos || new Set(v.accessionNos).size === v.accessionNos.length, {
    message: 'Each number once',
    path: ['accessionNos'],
  });
export type AddLibraryCopiesInput = z.input<typeof addLibraryCopiesSchema>;
export type AddLibraryCopies = z.output<typeof addLibraryCopiesSchema>;

/** POST /library/copies/:id/state: lost, damaged, withdrawn or available again, with `updatedAt`. */
export const libraryCopyStateSchema = z
  .object({
    state: z.enum(LIBRARY_SETTABLE_STATES),
    note: optional(L.stateNote, true),
    updatedAt: seen,
  })
  .strict();
export type LibraryCopyStateInput = z.input<typeof libraryCopyStateSchema>;
export type LibraryCopyStateChange = z.output<typeof libraryCopyStateSchema>;

const search = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => v || undefined);

/** GET /library/titles: search by title, author, ISBN or accession number; a category. */
export const libraryTitlesQuerySchema = z.object({
  q: search,
  categoryId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type LibraryTitlesQuery = z.output<typeof libraryTitlesQuerySchema>;

/** GET /library/copies/lookup?accessionNo=. */
export const libraryLookupQuerySchema = z.object({ accessionNo: accessionNoSchema });
export type LibraryLookupQuery = z.output<typeof libraryLookupQuerySchema>;

/**
 * GET /library/members: by name or student number (`q`, Bangla digits too), or by class, section
 * and roll; `kind` narrows to students or staff.
 */
export const libraryMembersQuerySchema = z.object({
  q: search,
  kind: z.enum(LIBRARY_MEMBER_KINDS).optional(),
  classLevelId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
  roll: int(1, 100_000).optional(),
});
export type LibraryMembersQuery = z.output<typeof libraryMembersQuerySchema>;

/** The borrower: a student by id, or a staff member by user id. */
export const libraryMemberSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('STUDENT'), id }).strict(),
  z.object({ kind: z.literal('STAFF'), id }).strict(),
]);
export type LibraryMemberInput = z.output<typeof libraryMemberSchema>;

/**
 * POST /library/loans (OWNER/ADMIN or a keeper, P2-4.8): a copy by its accession number to a
 * member; the issue date (today when omitted, up to 60 days back) and a due date (the default when
 * omitted, or later). `override` (OWNER/ADMIN only): past the limit or an overdue book, audited.
 */
export const issueLibraryLoanSchema = z
  .object({
    accessionNo: accessionNoSchema,
    member: libraryMemberSchema,
    issuedOn: date.optional(),
    dueOn: date.optional(),
    override: z.boolean().default(false),
  })
  .strict();
export type IssueLibraryLoanInput = z.input<typeof issueLibraryLoanSchema>;
export type IssueLibraryLoan = z.output<typeof issueLibraryLoanSchema>;

const returnFields = { damaged: z.boolean().default(false), note: optional(L.closeNote, true) };

/** POST /library/loans/return: a scanned copy back (its open loan closed). */
export const returnLibraryCopySchema = z
  .object({ accessionNo: accessionNoSchema, ...returnFields })
  .strict();
export type ReturnLibraryCopyInput = z.input<typeof returnLibraryCopySchema>;
export type ReturnLibraryCopy = z.output<typeof returnLibraryCopySchema>;

/** POST /library/loans/:id/return: one loan back (from the member's page). */
export const returnLibraryLoanSchema = z.object(returnFields).strict();
export type ReturnLibraryLoanInput = z.input<typeof returnLibraryLoanSchema>;
export type ReturnLibraryLoan = z.output<typeof returnLibraryLoanSchema>;

/** POST /library/loans/:id/renew: `override` (OWNER/ADMIN) renews a late loan. */
export const renewLibraryLoanSchema = z.object({ override: z.boolean().default(false) }).strict();
export type RenewLibraryLoan = z.output<typeof renewLibraryLoanSchema>;

/** GET /library/overdue (and .csv): class, section, member kind. */
export const libraryOverdueQuerySchema = z.object({
  kind: z.enum(LIBRARY_MEMBER_KINDS).optional(),
  classLevelId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
});
export type LibraryOverdueQuery = z.output<typeof libraryOverdueQuerySchema>;

/** GET /library/most-borrowed: loans issued from `from` to `to` (both included; P2-4.10). */
export const libraryReportQuerySchema = z
  .object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'The range ends before it starts',
    path: ['to'],
  })
  .refine(
    (v) => !v.from || !v.to || !isIsoDate(v.from) || v.to <= addDays(v.from, L.reportDays - 1),
    { message: `At most ${L.reportDays} days`, path: ['to'] },
  );
export type LibraryReportQuery = z.output<typeof libraryReportQuerySchema>;

/** GET /library/labels: a title's copies, or the newest copies added. */
export const libraryLabelsQuerySchema = z
  .object({ titleId: z.uuid().optional(), recent: z.literal('1').optional() })
  .refine((v) => (v.titleId === undefined) !== (v.recent === undefined), {
    message: 'A title or the newest copies',
    path: ['titleId'],
  });
export type LibraryLabelsQuery = z.output<typeof libraryLabelsQuerySchema>;

/** PUT /library/settings (OWNER/ADMIN, P2-4.7), with the `updatedAt` read (null: never saved). */
export const librarySettingsSchema = z
  .object({
    studentLoanDays: int(R.loanDays.min, R.loanDays.max),
    staffLoanDays: int(R.loanDays.min, R.loanDays.max),
    studentMaxLoans: int(R.maxLoans.min, R.maxLoans.max),
    staffMaxLoans: int(R.maxLoans.min, R.maxLoans.max),
    maxRenewals: int(R.maxRenewals.min, R.maxRenewals.max),
    accessionPrefix: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{0,8}$/, 'invalid_prefix')),
    updatedAt: seen.nullable(),
  })
  .strict();
export type LibrarySettingsInput = z.input<typeof librarySettingsSchema>;
export type LibrarySettingsSave = z.output<typeof librarySettingsSchema>;

/** POST /library/keepers (OWNER/ADMIN). */
export const addLibraryKeeperSchema = z.object({ userId: id }).strict();
export type AddLibraryKeeper = z.output<typeof addLibraryKeeperSchema>;

/** POST /library/categories (OWNER/ADMIN). */
export const createLibraryCategorySchema = z
  .object({ nameBn: plain(L.categoryName, false), nameEn: optional(L.categoryName, false) })
  .strict();
export type CreateLibraryCategoryInput = z.input<typeof createLibraryCategorySchema>;
export type CreateLibraryCategory = z.output<typeof createLibraryCategorySchema>;

/** PATCH /library/categories/:id (OWNER/ADMIN): rename, or turn off or on (never deleted). */
export const updateLibraryCategorySchema = z
  .object({
    nameBn: plain(L.categoryName, false),
    nameEn: optional(L.categoryName, false),
    isActive: z.boolean(),
  })
  .partial()
  .strict();
export type UpdateLibraryCategoryInput = z.input<typeof updateLibraryCategorySchema>;
export type UpdateLibraryCategory = z.output<typeof updateLibraryCategorySchema>;

/** PUT /library/categories/order (OWNER/ADMIN): every category once, in the new order. */
export const orderLibraryCategoriesSchema = z
  .object({ ids: z.array(id).min(1).max(L.categories) })
  .strict()
  .refine((v) => new Set(v.ids).size === v.ids.length, {
    message: 'Each category once',
    path: ['ids'],
  });
export type OrderLibraryCategoriesInput = z.input<typeof orderLibraryCategoriesSchema>;
