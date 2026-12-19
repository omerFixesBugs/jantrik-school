/**
 * The asset register's request schemas (phase 2 item 6, docs/plans/phase2.md → P2-6); its views
 * and rules: assets.ts. Every limit matches a CHECK on the asset tables.
 */
import { z } from 'zod';
import {
  ASSET_CONDITIONS,
  ASSET_LIMITS as L,
  ASSET_STATUSES,
  ASSET_WRITTEN_KINDS,
  isAcquiredOnInRange,
  isNextServiceInRange,
  isSerialNo,
  normalizeAssetTag,
  normalizeSerialNo,
} from './assets.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';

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
/** An optional date inside the asset CHECK's range (`inRange`): out of it is `date_range`. */
const optionalDate = (inRange: (on: string) => boolean) =>
  z
    .union([z.literal(''), z.null(), date])
    .optional()
    .transform((v) => v || null)
    .refine((v) => v === null || inRange(v), { message: 'date_range' });

/** A whole number typed with Bangla digits too. */
const int = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? Number(toAsciiDigits(v.trim())) : v),
    z.number().int().min(min).max(max),
  );

/** A tag code as typed or scanned: normalised (upper case, ASCII digits) or refused. */
export const assetTagSchema = z
  .string()
  .max(L.tagCode + 10)
  .transform((v, ctx) => {
    const n = normalizeAssetTag(v);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_tag' });
      return z.NEVER;
    }
    return n;
  });

/** A serial number: Bangla digits to ASCII, printable ASCII only (empty is null). */
const serialNo = z
  .union([z.literal(''), z.null(), z.string().max(L.serialNo + 10)])
  .optional()
  .transform((v, ctx) => {
    const n = v ? normalizeSerialNo(v) : null;
    if (n === null) return null;
    if (!isSerialNo(n)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_serial' });
      return z.NEVER;
    }
    return n;
  });

const assetFields = {
  name: plain(L.name, false),
  categoryId: optionalId,
  locationId: optionalId,
  brandModel: optional(L.brandModel, false),
  serialNo,
  acquiredOn: optionalDate(isAcquiredOnInRange),
  custodianUserId: optionalId,
  note: optional(L.note, true),
  condition: z.enum(ASSET_CONDITIONS),
  status: z.enum(ASSET_STATUSES),
  nextServiceOn: optionalDate(isNextServiceInRange),
};

/**
 * POST /assets (OWNER/ADMIN, P2-6.3, P2-6.5): the details and either `count` alike (1–200), each
 * with its own auto tag, or one asset with a typed `tagCode` (an existing label).
 */
export const createAssetSchema = z
  .object({
    ...assetFields,
    condition: assetFields.condition.default('GOOD'),
    status: assetFields.status.default('IN_USE'),
    count: int(1, L.atOnce).default(1),
    tagCode: assetTagSchema.optional(),
  })
  .strict()
  .refine((v) => !(v.tagCode && v.count !== 1), {
    message: 'A typed tag is for one asset',
    path: ['count'],
  });
export type CreateAssetInput = z.input<typeof createAssetSchema>;
export type CreateAsset = z.output<typeof createAssetSchema>;

/** The row's `updatedAt` as the client last read it: an older copy's write is 409 STALE. */
const seen = z.iso.datetime({ offset: true });

/** PATCH /assets/:id (OWNER/ADMIN): only the fields changed, with `updatedAt`. */
export const updateAssetSchema = z
  .object(assetFields)
  .partial()
  .extend({ updatedAt: seen })
  .strict();
export type UpdateAssetInput = z.input<typeof updateAssetSchema>;
export type UpdateAsset = z.output<typeof updateAssetSchema>;

/**
 * POST /assets/:id/log (P2-6.6): a kind (NOTE or PROBLEM for every staff role; INSPECTION,
 * SERVICE and REPAIR for OWNER/ADMIN), the day (today when omitted, up to 60 days back), a note.
 */
export const addAssetLogSchema = z
  .object({
    kind: z.enum(ASSET_WRITTEN_KINDS),
    happenedOn: date.optional(),
    note: plain(L.logNote, true),
  })
  .strict();
export type AddAssetLogInput = z.input<typeof addAssetLogSchema>;
export type AddAssetLog = z.output<typeof addAssetLogSchema>;

/** POST /assets/problems/:entryId/close (OWNER/ADMIN): what was done, as a note. */
export const closeAssetProblemSchema = z.object({ note: plain(L.logNote, true) }).strict();
export type CloseAssetProblemInput = z.input<typeof closeAssetProblemSchema>;
export type CloseAssetProblem = z.output<typeof closeAssetProblemSchema>;

const search = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => v || undefined);

/** `ids=a,b,c`: assets chosen by id (the labels of a selection), each once. */
const idList = z
  .string()
  .max(L.ids * 40)
  .transform((v, ctx) => {
    const ids = [...new Set(v.toLowerCase().split(',').filter(Boolean))];
    if (ids.length === 0 || ids.length > L.ids || ids.some((x) => !z.uuid().safeParse(x).success)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_ids' });
      return z.NEVER;
    }
    return ids;
  });

/**
 * GET /assets (and the CSV and the labels): search by tag, name or serial (Bangla digits too);
 * filters by category, location, condition, status, custodian; or the assets chosen by id.
 */
export const assetListQuerySchema = z.object({
  q: search,
  categoryId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  condition: z.enum(ASSET_CONDITIONS).optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  custodianUserId: z.uuid().optional(),
  ids: idList.optional(),
});
export type AssetListQueryInput = z.input<typeof assetListQuerySchema>;
export type AssetListQuery = z.output<typeof assetListQuerySchema>;

/** PUT /assets/settings (OWNER/ADMIN, P2-6.4): a new prefix numbers new assets only. */
export const assetSettingsSchema = z
  .object({
    tagPrefix: z
      .string()
      .trim()
      .transform((v) => toAsciiDigits(v).toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{0,8}$/, 'invalid_prefix')),
  })
  .strict();
export type AssetSettingsInput = z.input<typeof assetSettingsSchema>;
export type AssetSettingsSave = z.output<typeof assetSettingsSchema>;

/** POST /assets/categories and /assets/locations (OWNER/ADMIN). */
export const createAssetListNameSchema = z
  .object({ nameBn: plain(L.listName, false), nameEn: optional(L.listName, false) })
  .strict();
export type CreateAssetListNameInput = z.input<typeof createAssetListNameSchema>;
export type CreateAssetListName = z.output<typeof createAssetListNameSchema>;

/**
 * PATCH /assets/categories/:id and /assets/locations/:id (OWNER/ADMIN): rename, or turn off or on
 * (never deleted); only what changed, with `updatedAt`.
 */
export const updateAssetListNameSchema = z
  .object({
    nameBn: plain(L.listName, false),
    nameEn: optional(L.listName, false),
    isActive: z.boolean(),
  })
  .partial()
  .extend({ updatedAt: seen })
  .strict();
export type UpdateAssetListNameInput = z.input<typeof updateAssetListNameSchema>;
export type UpdateAssetListName = z.output<typeof updateAssetListNameSchema>;

/** PUT /assets/categories/order and /assets/locations/order: every item once, in the new order. */
export const orderAssetListSchema = z
  .object({ ids: z.array(id).min(1).max(L.locations) })
  .strict()
  .refine((v) => new Set(v.ids).size === v.ids.length, {
    message: 'Each item once',
    path: ['ids'],
  });
export type OrderAssetListInput = z.input<typeof orderAssetListSchema>;
