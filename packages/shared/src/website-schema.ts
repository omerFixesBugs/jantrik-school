/**
 * The website builder's request schemas (item 8c, docs/plans/website-builder.md); its views and
 * rules: website.ts. Every limit matches a CHECK on the website tables, so a value the schema
 * accepts is never refused by the database. Content is data (P2-8c.4): plain text, http(s) links.
 */
import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { THEME_PRESETS } from './themes.js';
import {
  WEBSITE_LIMITS as L,
  WEBSITE_PAGE_KINDS,
  WEBSITE_POST_DATES,
  WEBSITE_SOCIAL_NETWORKS,
  WEBSITE_TEMPLATES,
  safeHref,
  websitePageBytes,
  type BiText,
  type WebsiteBlock,
} from './website.js';

/** Line endings normalised, trimmed (line breaks kept only where `breaks`). */
const clean = (breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim());

const within = (max: number) => (v: string) => [...v].length <= max;

/** Required plain text. */
const plain = (max: number, breaks = false) =>
  clean(breaks)
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine(within(max), { message: `At most ${max} characters` });

/** Optional plain text: empty or missing is null. */
const optional = (max: number, breaks = false) =>
  z
    .union([z.null(), clean(breaks)])
    .optional()
    .transform((v) => v || null)
    .refine((v) => v === null || within(max)(v), { message: `At most ${max} characters` });

/** Text in both languages: Bangla required (bn first), English may be empty (P2-8c.6). */
const bi = (max: number, breaks = false) =>
  z.object({
    bn: plain(max, breaks),
    en: z
      .union([z.null(), clean(breaks)])
      .optional()
      .transform((v) => v ?? '')
      .refine(within(max), { message: `At most ${max} characters` }),
  }) satisfies z.ZodType<BiText, unknown>;

/** An http(s) address, kept as `safeHref` normalises it (P2-8c.4). */
export const websiteUrlSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => [...v].length <= L.url, { message: `At most ${L.url} characters` })
  .transform((v) => safeHref(v) ?? '')
  .refine((v) => v !== '' && v.length <= L.url, { message: 'link_unsafe' });

const optionalUrl = z
  .union([z.literal(''), z.null(), websiteUrlSchema])
  .optional()
  .transform((v) => v || null);

const id = z.uuid().transform((v) => v.toLowerCase());

/** A whole number, Bangla digits too. */
const int = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? Number(toAsciiDigits(v.trim())) : v),
    z.number().int().min(min).max(max),
  );

/** One block (P2-8c, P2-8c.4): unknown types and fields are refused. */
export const websiteBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('heading'), text: bi(L.heading) }),
  z.strictObject({ type: z.literal('text'), text: bi(L.text, true) }),
  z.strictObject({ type: z.literal('image'), itemId: id }),
  z.strictObject({
    type: z.literal('list'),
    items: z.array(bi(L.listItem)).min(1).max(L.listItems),
  }),
  z.strictObject({ type: z.literal('link'), label: bi(L.linkLabel), url: websiteUrlSchema }),
  z.strictObject({ type: z.literal('contact') }),
  z.strictObject({ type: z.literal('posts'), count: int(1, L.postsInBlock) }),
  z.strictObject({
    type: z.literal('gallery'),
    album: z
      .union([z.null(), clean(false)])
      .optional()
      .transform((v) => v || null)
      .refine((v) => v === null || within(L.album)(v), { message: `At most ${L.album}` }),
    count: int(1, L.pictures),
  }),
]) satisfies z.ZodType<WebsiteBlock, unknown>;

/** A page's blocks: at most 30, and at most WEBSITE_LIMITS.pageBytes of JSON (P8-x6). */
export const websiteBlocksSchema = z
  .array(websiteBlockSchema)
  .max(L.blocks)
  .refine((blocks) => websitePageBytes(blocks) <= L.pageBytes, { message: 'page_too_big' });

/** The `updatedAt` the form opened on: an older copy is 409 STALE. */
const updatedAt = z.iso.datetime({ offset: true });

/** PATCH /website/pages/:kind: only what changed, with the copy's `updatedAt`. */
export const updateWebsitePageSchema = z.strictObject({
  title: bi(L.pageTitle).optional(),
  blocks: websiteBlocksSchema.optional(),
  updatedAt,
});
export type UpdateWebsitePage = z.output<typeof updateWebsitePageSchema>;

export const websitePageKindSchema = z.enum(WEBSITE_PAGE_KINDS);

const menuKinds = WEBSITE_PAGE_KINDS.filter((k) => k !== 'HOME') as Exclude<
  (typeof WEBSITE_PAGE_KINDS)[number],
  'HOME'
>[];

/** A phone as typed (Bangla digits too): digits, an optional leading +, 5–15 digits. */
const phone = z
  .union([z.null(), z.string()])
  .optional()
  .transform((v) =>
    v
      ? toAsciiDigits(v)
          .trim()
          .replace(/[\s\-().]/g, '')
      : null,
  )
  .refine((v) => v === null || /^\+?\d{5,15}$/.test(v), { message: 'phone_invalid' });

/** Characters that print nothing (zero-width spaces and joiners, marks, the BOM). */
const ZERO_WIDTH = /[\u200b-\u200f\u2060-\u2064\ufeff]/;

/**
 * An e-mail address: one plain word around an @ (no control, direction or zero-width character;
 * the CHECK refuses the same, and its "space" is exactly this \s).
 */
const email = z
  .union([z.null(), z.string()])
  .optional()
  .transform((v) => v?.trim() || null)
  .refine(
    (v) =>
      v === null ||
      (v.length <= L.email &&
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) &&
        isPlainText(v, false) &&
        !ZERO_WIDTH.test(v)),
    { message: 'email_invalid' },
  );

/** PUT /website/settings: the whole form, with the copy's `updatedAt` (null: never saved). */
export const websiteSettingsSchema = z.strictObject({
  template: z.enum(WEBSITE_TEMPLATES),
  themePreset: z
    .enum(THEME_PRESETS)
    .nullish()
    .transform((v) => v ?? null),
  addressBn: optional(L.address, true),
  addressEn: optional(L.address, true),
  phone,
  email,
  mapUrl: optionalUrl,
  social: z
    .array(
      z.strictObject({
        network: z.enum(WEBSITE_SOCIAL_NETWORKS),
        url: websiteUrlSchema.refine((v) => v.startsWith('https://'), { message: 'https_only' }),
      }),
    )
    .max(L.socialLinks)
    .refine((list) => new Set(list.map((s) => s.network)).size === list.length, {
      message: 'social_twice',
    })
    .default([]),
  searchDescriptionBn: optional(L.searchDescription),
  searchDescriptionEn: optional(L.searchDescription),
  /** The five pages after home, each once, in order (P2-8c.14). */
  menu: z
    .array(z.strictObject({ kind: z.enum(menuKinds), inMenu: z.boolean() }))
    .length(menuKinds.length)
    .refine((list) => new Set(list.map((m) => m.kind)).size === list.length, {
      message: 'menu_twice',
    }),
  updatedAt: updatedAt.nullable(),
});
export type WebsiteSettingsSave = z.output<typeof websiteSettingsSchema>;
export type WebsiteSettingsBody = z.input<typeof websiteSettingsSchema>;

/** A post's day: YYYY-MM-DD (Bangla digits too), within the CHECK's range. */
const postedOn = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v),
  isoDateSchema.refine(
    (d) => d >= WEBSITE_POST_DATES.min && d <= WEBSITE_POST_DATES.max,
    'date_out_of_range',
  ),
);

/** POST /website/posts. */
export const createWebsitePostSchema = z.strictObject({
  title: bi(L.postTitle),
  body: bi(L.postBody, true),
  postedOn,
  pinned: z.boolean().default(false),
});
export type CreateWebsitePost = z.output<typeof createWebsitePostSchema>;

/**
 * PATCH /website/posts/:id: only what changed. Written out, not `.partial()` of the create
 * schema: an optional field keeps its default under zod 4, so a save without `pinned` would unpin.
 */
export const updateWebsitePostSchema = z.strictObject({
  title: bi(L.postTitle).optional(),
  body: bi(L.postBody, true).optional(),
  postedOn: postedOn.optional(),
  pinned: z.boolean().optional(),
  updatedAt,
});
export type UpdateWebsitePost = z.output<typeof updateWebsitePostSchema>;

/** The album an upload goes into (POST /website/gallery?albumBn=…&albumEn=…). */
export const websiteUploadQuerySchema = z.object({
  albumBn: plain(L.album),
  albumEn: optional(L.album),
});
export type WebsiteUploadQuery = z.output<typeof websiteUploadQuerySchema>;

/** PATCH /website/gallery/:id: only what changed. */
export const updateWebsitePictureSchema = z.strictObject({
  album: bi(L.album).optional(),
  caption: z
    .object({
      bn: optional(L.caption).transform((v) => v ?? ''),
      en: optional(L.caption).transform((v) => v ?? ''),
    })
    .optional(),
  sortOrder: int(0, 10_000).optional(),
  updatedAt,
});
export type UpdateWebsitePicture = z.output<typeof updateWebsitePictureSchema>;
