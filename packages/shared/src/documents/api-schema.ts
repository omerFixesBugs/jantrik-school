import { z } from 'zod';
import { PHOTOS_PER_REQUEST, VERSIONS_PAGE_SIZE } from './api.js';
import { isPlainText } from './layout.js';
import { DOCUMENT_KINDS, DOCUMENT_ORIENTATIONS, DOCUMENT_PAGES } from './pages.js';

// Request bodies of the documents API (sprint 1 P8). The layouts inside a save are checked by the
// service with the template's kind (parseLayout, 422 LAYOUT_INVALID with paths), not here.

/**
 * A template's name: whitespace (line breaks and tabs too) folded into one space, trimmed, 1–80
 * (the CHECK document_templates_name), and plain text only (no controls, lone surrogates or bidi
 * overrides: PostgreSQL refuses a NUL, the others only hide or reorder the name).
 */
const templateName = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(80)
      .refine((v) => isPlainText(v, false), 'Plain text only'),
  );

const locale = z.enum(['bn', 'en']);
const presetKey = z.string().regex(/^[a-z0-9-]{3,60}$/);

/**
 * POST /documents/templates, one of three (one object, so the API's DTO can carry it):
 * `{presetKey}` a copy of a preset; `{copyOf, name}` a copy of a template; `{kind, page,
 * orientation, name, locale?}` a blank one.
 */
export const createTemplateSchema = z
  .strictObject({
    presetKey: presetKey.optional(),
    copyOf: z.uuid().optional(),
    kind: z.enum(DOCUMENT_KINDS).optional(),
    page: z.enum(DOCUMENT_PAGES).optional(),
    orientation: z.enum(DOCUMENT_ORIENTATIONS).optional(),
    name: templateName.optional(),
    locale: locale.optional(),
  })
  .superRefine((v, ctx) => {
    const has = (k: keyof typeof v) => v[k] !== undefined;
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', message, path: path ? [path] : [] });
    const modes = [has('presetKey'), has('copyOf'), has('kind')].filter(Boolean).length;
    if (modes !== 1) return issue('', 'Give one of presetKey, copyOf or kind');
    if (has('presetKey')) {
      for (const k of ['page', 'orientation', 'name', 'locale'] as const) {
        if (has(k)) issue(k, 'Not with presetKey');
      }
    } else if (has('copyOf')) {
      if (!has('name')) issue('name', 'Required');
      for (const k of ['page', 'orientation', 'locale'] as const) {
        if (has(k)) issue(k, 'Not with copyOf');
      }
    } else {
      for (const k of ['page', 'orientation', 'name'] as const) {
        if (!has(k)) issue(k, 'Required');
      }
    }
  });
export type CreateTemplateInput = z.output<typeof createTemplateSchema>;

/**
 * PUT /documents/templates/:id: the whole template with the version it was edited from. Every key
 * must be given, `sheet` and `back` as `null` for none (zod 4 treats a missing `z.unknown()`
 * key as an error), so a client that leaves one out never drops a back side or a sheet.
 */
export const saveTemplateSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: templateName,
  locale,
  page: z.enum(DOCUMENT_PAGES),
  orientation: z.enum(DOCUMENT_ORIENTATIONS),
  /** Checked by the service: sheetSchema, sheetFits, none on A4. */
  sheet: z.unknown(),
  /** Checked by the service: layoutSchema for the template's kind. */
  front: z.unknown(),
  back: z.unknown(),
});
export type SaveTemplateInput = z.output<typeof saveTemplateSchema>;

/** GET /documents/templates. */
export const templateListQuerySchema = z.object({
  kind: z.enum(DOCUMENT_KINDS).optional(),
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

/** GET /documents/templates/:id/versions: pages of at most 100, as the other lists. */
export const versionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(VERSIONS_PAGE_SIZE),
});

/** GET /documents/presets. */
export const presetListQuerySchema = z.object({ kind: z.enum(DOCUMENT_KINDS).optional() });

/** GET /documents/preview-data. */
export const previewDataQuerySchema = z.object({
  kind: z.enum(DOCUMENT_KINDS),
  studentId: z.uuid(),
});

/**
 * POST /documents/id-cards/print-data: a section (in parts of 100, by roll) or chosen students.
 * The id list is bounded here only loosely, so more than 100 is answered with TOO_MANY and the
 * count.
 */
export const idCardPrintSchema = z
  .strictObject({
    templateId: z.uuid(),
    sectionId: z.uuid().optional(),
    /** The section's part, from 1 (100 students each, by roll). */
    part: z.number().int().min(1).max(100).optional(),
    studentIds: z.array(z.uuid()).min(1).max(2000).optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.sectionId === undefined) === (v.studentIds === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Give sectionId or studentIds', path: [] });
    }
    if (v.part !== undefined && v.sectionId === undefined) {
      ctx.addIssue({ code: 'custom', message: 'A part is of a section', path: ['part'] });
    }
  });
export type IdCardPrintInput = z.output<typeof idCardPrintSchema>;

/** POST /documents/photos: at most 20 by the service (422 TOO_MANY with the count). */
export const documentPhotosSchema = z.strictObject({
  studentIds: z
    .array(z.uuid())
    .min(1)
    .max(PHOTOS_PER_REQUEST * 10),
});
